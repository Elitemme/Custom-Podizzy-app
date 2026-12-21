// Live audio through the studio server (WebSocket at /api/relay), used whenever the direct browser-to-browser
// call isn't delivering someone's audio. Everyone always sends a small relay stream; each listener decides, per
// person, whether to play the direct (WebRTC) audio or the relay audio. See server/relay.mjs for the protocol.

export type RelayCredentials = { roomId: string; peerId: string; token: string };
export type RelayMode = "relay" | "off";
type Player = { node: AudioWorkletNode; gain: GainNode; mixOut: MediaStreamAudioDestinationNode; last: number; frames: number; buffered: number; underruns: number };

export const relayUrl = () => `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/relay`;

export class AudioRelay {
  private ws: WebSocket | null = null;
  private closed = false;
  private retries = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private authed = false;
  private indexToPeer = new Map<number, string>();
  private players = new Map<string, Player>();
  private modes = new Map<string, RelayMode>();
  private capture: AudioWorkletNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private silent: GainNode | null = null;
  sentFrames = 0;
  connected = false;

  constructor(readonly context: AudioContext, private credentials: RelayCredentials, private changed: () => void = () => {}, private url: string = relayUrl()) {}

  async start(local: MediaStream) {
    await this.context.audioWorklet.addModule("/relay-worklet.js");
    if (this.closed) return;
    this.capture = new AudioWorkletNode(this.context, "relay-capture", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
    // Keep the capture node in the rendered graph (silently) so the browser keeps running it.
    this.silent = this.context.createGain(); this.silent.gain.value = 0; this.capture.connect(this.silent).connect(this.context.destination);
    this.capture.port.onmessage = event => {
      if (!this.authed || this.ws?.readyState !== WebSocket.OPEN) return;
      const frame = event.data as Uint8Array, packet = new Uint8Array(frame.length + 1); packet[0] = 1; packet.set(frame, 1);
      // Skip sending if the connection is backed up (keeps delay low on a slow uplink).
      if (this.ws.bufferedAmount < 64 * 1024) { this.ws.send(packet); this.sentFrames++; }
    };
    this.setLocal(local);
    this.connect();
  }

  /** Use a different microphone stream (e.g. after switching devices). */
  setLocal(stream: MediaStream) {
    if (!this.capture) return;
    this.source?.disconnect();
    this.source = stream.getAudioTracks().length ? this.context.createMediaStreamSource(new MediaStream(stream.getAudioTracks())) : null;
    this.source?.connect(this.capture);
  }

  private connect() {
    if (this.closed) return;
    const ws = new WebSocket(this.url); ws.binaryType = "arraybuffer"; this.ws = ws; this.authed = false;
    ws.onopen = () => ws.send(JSON.stringify({ t: "auth", ...this.credentials }));
    ws.onmessage = event => {
      if (typeof event.data === "string") {
        let message: { t?: string; peers?: Record<string, number> }; try { message = JSON.parse(event.data); } catch { return; }
        if (message.t === "ready") { this.authed = true; this.connected = true; this.retries = 0; this.changed(); }
        if (message.t === "peers" && message.peers) { this.indexToPeer = new Map(Object.entries(message.peers).map(([peer, index]) => [index, peer])); this.changed(); }
        return;
      }
      const data = new Uint8Array(event.data as ArrayBuffer);
      if (data.length < 3 || data[0] !== 1) return;
      const peer = this.indexToPeer.get(data[1]); if (!peer || peer === this.credentials.peerId) return;
      const player = this.player(peer), payload = data.slice(2);
      player.node.port.postMessage(payload, [payload.buffer]);
      const wasFresh = this.isFresh(peer); player.last = performance.now(); player.frames++;
      if (!wasFresh) this.changed();
    };
    ws.onclose = event => {
      this.connected = false; this.authed = false; this.changed();
      if (this.closed || event.code === 4003) return; // 4003: not allowed (left or session ended)
      const delay = Math.min(10000, 1000 * 2 ** this.retries++);
      this.retryTimer = setTimeout(() => this.connect(), delay);
    };
    ws.onerror = () => {};
  }

  private player(peer: string): Player {
    const existing = this.players.get(peer); if (existing) return existing;
    const node = new AudioWorkletNode(this.context, "relay-player", { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] });
    const smooth = this.context.createBiquadFilter(); smooth.type = "lowpass"; smooth.frequency.value = 7500;
    const gain = this.context.createGain(); gain.gain.value = this.modes.get(peer) === "relay" ? 1 : 0;
    const mixOut = this.context.createMediaStreamDestination();
    node.connect(smooth).connect(gain); gain.connect(this.context.destination); gain.connect(mixOut);
    const player: Player = { node, gain, mixOut, last: 0, frames: 0, buffered: 0, underruns: 0 };
    node.port.onmessage = event => { const s = event.data as { buffered: number; underruns: number }; player.buffered = s.buffered; player.underruns = s.underruns; };
    this.players.set(peer, player); return player;
  }

  /** Play (relay) or silence (off) this person's relayed audio. */
  setMode(peer: string, mode: RelayMode) {
    if (this.modes.get(peer) === mode) return; this.modes.set(peer, mode);
    const player = this.players.get(peer);
    if (player) player.gain.gain.setTargetAtTime(mode === "relay" ? 1 : 0, this.context.currentTime, 0.03);
  }
  /** Relay audio from this person arrived recently. */
  isFresh(peer: string, ms = 1500) { const p = this.players.get(peer); return !!p && performance.now() - p.last < ms; }
  /** This person's relayed audio as a stream (only carries sound while their mode is "relay"), for the host's mix. */
  streamFor(peer: string) { return this.players.get(peer)?.mixOut.stream ?? null; }
  async resume() { if (this.context.state !== "running") await this.context.resume(); }
  stats() {
    return { connected: this.connected, sent: this.sentFrames, state: this.context.state,
      peers: Object.fromEntries([...this.players.entries()].map(([id, p]) => [id, { frames: p.frames, fresh: this.isFresh(id), buffered: Math.round(p.buffered * 1000), underruns: p.underruns, mode: this.modes.get(id) ?? "off" }])) };
  }
  close() {
    this.closed = true; if (this.retryTimer) clearTimeout(this.retryTimer);
    try { this.ws?.close(); } catch { /* already closed */ }
    this.source?.disconnect(); this.capture?.disconnect(); this.silent?.disconnect();
    for (const p of this.players.values()) { p.node.disconnect(); p.gain.disconnect(); }
    this.players.clear();
  }
}
