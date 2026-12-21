export type Session = { roomId: string; peerId: string; token: string; invite?: string; title: string; mode: "audio" | "video"; role: "host" | "guest" };
export type Link = { route: "direct" | "relay" | null; receivingAudio: boolean; audioLevel: number | null; bytes: number };
export type GuestReport = { v: 1; recording: boolean; take?: string | null; chunks?: number; pendingBytes?: number; sentBytes?: number; delivered?: boolean; error?: string | null; mic?: string; level?: number; platform?: string; links?: Record<string, { state: string; route: string | null; hearing: boolean }> };
export type Person = { id: string; name: string; role: string; consent: number; state?: string; stream?: MediaStream; link?: Link; report?: GuestReport | null; reportAge?: number | null };
type Signal = { id: number; sender: string; kind: string; payload: string };
export type Delivery = { peerId: string; name: string; role: string; kind: string; bytes: number; done: number; updated: number };
export type JoinAttempt = { id: number; name: string; report: string; created: number };
export type RoomStatus = { take: string | null; uploads: Delivery[]; attempts: JoinAttempt[] };
export async function studioApi<T = { title: string; mode: "audio" | "video" }>(body: Record<string, unknown>, session?: Session): Promise<T> {
  const res = await fetch("/api/studio", { method: "POST", headers: { "Content-Type": "application/json", ...(session ? { "X-Peer-Token": session.token } : {}) }, body: JSON.stringify({ ...(session ? { roomId: session.roomId, peerId: session.peerId } : {}), ...body }) });
  const data = await res.json() as T & { error?: string }; if (!res.ok) throw new Error(data.error || "The session is unavailable."); return data;
}
export class RemoteRoom {
  private peers = new Map<string, { pc: RTCPeerConnection; person: Person; stream: MediaStream; pending: RTCIceCandidateInit[]; link: Link }>();
  private statsTimer: ReturnType<typeof setInterval> | null = null;
  /** Supplies this participant's status report, sent with each poll so the host can see it. */
  reporter: (() => GuestReport) | null = null;
  private after = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private errors = 0;
  private config: RTCConfiguration = {};
  private signalling: Promise<unknown> = Promise.resolve();
  /** Estimated milliseconds to add to this device's clock to match the host server (best of the lowest-latency samples). */
  clockOffset = 0;
  private bestRoundTrip = Infinity;
  private status: RoomStatus = { take: null, uploads: [], attempts: [] };
  constructor(public session: Session, private local: MediaStream, private changed: (people: Person[], hostRecording: boolean, status: RoomStatus) => void, private warning: (message: string) => void, private ended: () => void = () => {}) {}
  async start() {
    const query = new URLSearchParams({ action: "config", roomId: this.session.roomId, peerId: this.session.peerId });
    const res = await fetch(`/api/studio?${query}`, { headers: { "X-Peer-Token": this.session.token } }); const config = await res.json() as { error?: string; iceServers: RTCIceServer[] };
    if (!res.ok) throw new Error(config.error || "Could not prepare the connection.");
    this.config = { iceServers: config.iceServers, iceCandidatePoolSize: 2 };
    this.statsTimer = setInterval(() => void this.sample(), 2000); await this.poll(); if (this.closed) throw new Error("This session is no longer available.");
  }
  private send(person: string, kind: string, payload: unknown) {
    this.signalling = this.signalling.catch(() => {}).then(() => studioApi({ action: "signal", recipient: person, kind, payload }, this.session));
    return this.signalling;
  }
  private async add(person: Person) {
    const existing = this.peers.get(person.id); if (existing) { existing.person = person; return existing; }
    const pc = new RTCPeerConnection(this.config), stream = new MediaStream();
    const item = { pc, person, stream, pending: [] as RTCIceCandidateInit[], link: { route: null, receivingAudio: false, audioLevel: null, bytes: 0 } as Link }; this.peers.set(person.id, item);
    this.local.getTracks().forEach(track => pc.addTrack(track, this.local));
    pc.onicecandidate = event => { if (event.candidate && !this.closed) void this.send(person.id, "ice", event.candidate.toJSON()).catch(() => {}); };
    pc.ontrack = event => { if (!stream.getTracks().some(t => t.id === event.track.id)) stream.addTrack(event.track); event.track.onmute = () => this.emit(); event.track.onunmute = () => this.emit(); this.emit(); };
    pc.onconnectionstatechange = () => {
      this.emit();
      if (pc.connectionState === "failed") this.warning(`${person.name}'s connection failed. Ask them to leave and rejoin. If this persists across networks, configure a TURN relay in the host's .env file.`);
    };
    return item;
  }
  private hostRecording = false;
  private emit() { this.changed([...this.peers.values()].map(v => ({ ...v.person, state: v.pc.connectionState, stream: v.stream, link: v.link })), this.hostRecording, this.status); }
  /** Reads WebRTC stats: is the call direct or relayed, and is the other person's audio actually arriving? */
  private async sample() {
    if (this.closed) return; let changed = false;
    for (const item of this.peers.values()) {
      try {
        const stats = await item.pc.getStats(); let pairId: string | undefined, bytes = 0, level: number | null = null; const all = new Map<string, Record<string, unknown>>();
        stats.forEach((r: Record<string, unknown>) => { all.set(r.id as string, r); if (r.type === "transport" && r.selectedCandidatePairId) pairId = r.selectedCandidatePairId as string; if (r.type === "inbound-rtp" && r.kind === "audio") { bytes += Number(r.bytesReceived) || 0; if (typeof r.audioLevel === "number") level = r.audioLevel; } });
        if (!pairId) stats.forEach((r: Record<string, unknown>) => { if (r.type === "candidate-pair" && r.state === "succeeded" && (r.nominated || r.selected)) pairId = r.id as string; });
        const pair = pairId ? all.get(pairId) : undefined, local = pair ? all.get(pair.localCandidateId as string) : undefined, remote = pair ? all.get(pair.remoteCandidateId as string) : undefined;
        const route = local || remote ? (local?.candidateType === "relay" || remote?.candidateType === "relay" ? "relay" : "direct") : null;
        const next: Link = { route, receivingAudio: bytes > item.link.bytes, audioLevel: level, bytes };
        if (next.route !== item.link.route || next.receivingAudio !== item.link.receivingAudio || next.audioLevel !== item.link.audioLevel) changed = true;
        item.link = next;
      } catch { /* Stats are diagnostic only. */ }
    }
    if (changed) this.emit();
  }
  /** Summary of every live link from this participant's side, for its status report. */
  links() { return Object.fromEntries([...this.peers.entries()].map(([id, v]) => [id, { state: v.pc.connectionState, route: v.link.route, hearing: v.link.receivingAudio }])); }
  /** Swap the microphone/camera being sent, without reconnecting. */
  async replaceLocal(next: MediaStream) {
    this.local = next;
    for (const item of this.peers.values()) for (const sender of item.pc.getSenders()) {
      const track = sender.track ? next.getTracks().find(t => t.kind === sender.track!.kind) : undefined;
      if (track) await sender.replaceTrack(track);
    }
  }
  private async poll() {
    if (this.closed) return;
    try {
      const query = new URLSearchParams({ roomId: this.session.roomId, peerId: this.session.peerId, after: String(this.after) });
      if (this.reporter) { try { const status = JSON.stringify(this.reporter()); if (status.length <= 1500) query.set("status", status); } catch { /* Diagnostic only. */ } }
      const sent = Date.now(), res = await fetch(`/api/studio?${query}`, { headers: { "X-Peer-Token": this.session.token }, cache: "no-store" });
      const data = await res.json() as { error?: string; recording: boolean; peers: (Person & { report?: string | null })[]; signals: Signal[]; take?: string | null; now?: number; uploads?: Delivery[]; attempts?: JoinAttempt[] };
      const received = Date.now();
      if (res.ok && typeof data.now === "number" && received - sent <= this.bestRoundTrip * 1.2 + 5) {
        if (received - sent < this.bestRoundTrip) this.bestRoundTrip = received - sent;
        this.clockOffset = data.now - (sent + received) / 2;
      }
      if (!res.ok) {
        if (res.status === 410 || res.status === 403 || res.status === 401) { this.warning(data.error || "The session has ended."); this.close(); this.changed([], false, this.status); this.ended(); return; }
        throw new Error(data.error || "Connection interrupted.");
      }
      this.errors = 0; this.hostRecording = data.recording; this.status = { take: data.take ?? null, uploads: data.uploads ?? [], attempts: data.attempts ?? [] };
      const people = data.peers.filter(p => p.id !== this.session.peerId).map(p => { let report: GuestReport | null = null; try { report = typeof p.report === "string" ? JSON.parse(p.report) : null; } catch { report = null; } return { ...p, report }; }), present = new Set(people.map(p => p.id));
      for (const [id, item] of this.peers) if (!present.has(id)) { item.pc.close(); this.peers.delete(id); }
      const newIds: string[] = [];
      for (const person of people) { if (!this.peers.has(person.id)) newIds.push(person.id); await this.add(person); }
      for (const signal of data.signals as Signal[]) {
        const item = this.peers.get(signal.sender);
        if (item) {
          const payload = JSON.parse(signal.payload);
          if (signal.kind === "ice") {
            if (item.pc.remoteDescription) await item.pc.addIceCandidate(payload); else item.pending.push(payload);
          } else {
            await item.pc.setRemoteDescription(payload);
            for (const candidate of item.pending.splice(0)) await item.pc.addIceCandidate(candidate);
            if (signal.kind === "offer") { const answer = await item.pc.createAnswer(); await item.pc.setLocalDescription(answer); await this.send(signal.sender, "answer", item.pc.localDescription); }
          }
        }
        this.after = signal.id;
      }
      for (const remoteId of newIds) if (this.session.peerId < remoteId) {
        const item = this.peers.get(remoteId)!; if (item.pc.signalingState !== "stable" || item.pc.remoteDescription) continue;
        const offer = await item.pc.createOffer(); await item.pc.setLocalDescription(offer); await this.send(remoteId, "offer", item.pc.localDescription);
      }
      this.emit();
    } catch (error) {
      this.errors++; if (this.errors === 3) this.warning("Your session connection is interrupted. Reconnecting… Local recording continues.");
      if (this.errors >= 10) { this.warning(error instanceof Error ? error.message : "Connection failed."); this.close(); this.changed([], false, this.status); this.ended(); return; }
    }
    if (!this.closed) this.timer = setTimeout(() => void this.poll(), this.errors ? 3000 : 1500);
  }
  close() { this.closed = true; if (this.timer) clearTimeout(this.timer); if (this.statsTimer) clearInterval(this.statsTimer); for (const peer of this.peers.values()) peer.pc.close(); this.peers.clear(); }
}
