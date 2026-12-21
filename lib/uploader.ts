// Delivers a participant's recorded chunks to the host computer, strictly in order,
// retrying through network drops. The browser keeps its own copy of every chunk too.
export type UploadCredentials = { roomId: string; peerId: string; token: string };
export type UploadState = { pendingChunks: number; pendingBytes: number; sentBytes: number; finished: boolean; retrying: boolean; error: string | null };
type Item = { seq: number; blob?: Blob; final?: boolean; extra?: Record<string, string> };
type Lane = { items: Item[]; running: boolean; mime: string; startedAt: number; done: boolean; failures: number };

export class TrackUploader {
  private lanes = new Map<string, Lane>();
  private sentBytes = 0;
  private error: string | null = null;
  private stopped = false;
  private waiters: (() => void)[] = [];
  constructor(private credentials: UploadCredentials, readonly takeId: string, private changed: (state: UploadState) => void = () => {},
    private options: { endpoint?: string; fetcher?: typeof fetch; delay?: (ms: number) => Promise<void> } = {}) {}

  begin(kind: string, mime: string, startedAt: number) { this.lanes.set(kind, { items: [], running: false, mime, startedAt: Math.round(startedAt), done: false, failures: 0 }); }
  push(kind: string, seq: number, blob: Blob, extra?: Record<string, string>) { const lane = this.lanes.get(kind); if (!lane || this.stopped) return; if (blob.type && blob.type !== "application/octet-stream" && (seq === 0 || !lane.mime)) lane.mime = blob.type; lane.items.push({ seq, blob, extra }); this.emit(); void this.run(kind, lane); }
  finish(kind: string, total: number) { const lane = this.lanes.get(kind); if (!lane || this.stopped) return; lane.items.push({ seq: total, final: true }); this.emit(); void this.run(kind, lane); }
  cancel() { this.stopped = true; this.emit(); }

  state(): UploadState {
    let pendingChunks = 0, pendingBytes = 0, retrying = false;
    for (const lane of this.lanes.values()) { for (const item of lane.items) if (item.blob) { pendingChunks++; pendingBytes += item.blob.size; } if (lane.failures) retrying = true; }
    const finished = !!this.lanes.size && [...this.lanes.values()].every(lane => lane.done);
    return { pendingChunks, pendingBytes, sentBytes: this.sentBytes, finished, retrying, error: this.error };
  }
  /** Resolves when every track has been fully delivered, or delivery has permanently failed. */
  settled() { return new Promise<void>(resolve => { if (this.isSettled()) resolve(); else this.waiters.push(resolve); }); }
  private isSettled() { const s = this.state(); return s.finished || !!this.error || this.stopped; }
  private emit() { this.changed(this.state()); if (this.isSettled()) for (const resolve of this.waiters.splice(0)) resolve(); }

  private async run(kind: string, lane: Lane) {
    if (lane.running) return; lane.running = true;
    const fetcher = this.options.fetcher ?? fetch.bind(globalThis), delay = this.options.delay ?? (ms => new Promise<void>(r => setTimeout(r, ms)));
    try {
      while (lane.items.length && !this.stopped && !this.error) {
        const item = lane.items[0];
        const query = new URLSearchParams({ roomId: this.credentials.roomId, peerId: this.credentials.peerId, take: this.takeId, kind, seq: String(item.seq) });
        if (item.final) query.set("final", "1");
        for (const [key, value] of Object.entries(item.extra ?? {})) query.set(key, value);
        if (item.seq === 0 && !item.final) { query.set("mime", lane.mime); query.set("startedAt", String(lane.startedAt)); }
        let res: Response | null = null;
        try { res = await fetcher(`${this.options.endpoint ?? "/api/upload"}?${query}`, { method: "POST", headers: { "X-Peer-Token": this.credentials.token }, body: item.blob ?? null, cache: "no-store" }); }
        catch { res = null; }
        if (res?.ok) {
          lane.items.shift(); lane.failures = 0; if (item.blob) this.sentBytes += item.blob.size; if (item.final) lane.done = true; this.emit(); continue;
        }
        const data = res ? await res.json().catch(() => ({})) as { error?: string; expected?: number } : {};
        if (res && res.status === 409 && typeof data.expected === "number") {
          // The host already has chunks below `expected`; anything else missing cannot be re-sent from here.
          if (data.expected > item.seq) { while (lane.items.length && lane.items[0].seq < data.expected && !lane.items[0].final) lane.items.shift(); this.emit(); continue; }
          this.error = "Part of your track did not reach the host. Your full copy is still saved in this browser under My recordings."; this.emit(); return;
        }
        if (res && [400, 403, 410, 413].includes(res.status)) { this.error = `${data.error || "The host computer refused your track."} Your copy is still saved in this browser under My recordings.`; this.emit(); return; }
        lane.failures++; this.emit();
        await delay(Math.min(15000, 1000 * 2 ** Math.min(lane.failures - 1, 4)));
      }
    } finally { lane.running = false; }
  }
}
