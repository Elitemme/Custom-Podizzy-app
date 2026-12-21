export type Take = {
  id: string; title: string; created: number; duration: number; mode: "audio" | "video";
  status: "recording" | "complete" | "interrupted"; bytes: number;
  tracks: { kind: "audio" | "video" | "track" | "track-video" | "track-pcm"; mime: string }[]; markers: { time: number; label: string }[];
  temporary?: boolean;
  diskSaved?: boolean;
  diskFolder?: string;
};
import type { TrackUploader } from "./uploader";
type Chunk = { takeId: string; kind: string; seq: number; blob: Blob };
const memory = new Map<string, { take: Take; chunks: Chunk[] }>();
let database: Promise<IDBDatabase> | null = null;
export function openRecordings(): Promise<IDBDatabase> {
  if (!database) database = new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) { reject(new Error("Device storage is unavailable.")); return; }
    const req = indexedDB.open("custom-podcast-recordings", 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore("takes", { keyPath: "id" });
      const chunks = db.createObjectStore("chunks", { keyPath: ["takeId", "kind", "seq"] });
      chunks.createIndex("takeId", "takeId");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("Cannot open recording storage."));
    req.onblocked = () => reject(new Error("Close other studio tabs and try again."));
  });
  return database;
}
function completed(tx: IDBTransaction) {
  return new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error ?? new Error("Storage was interrupted.")); });
}
export async function saveTake(take: Take) {
  if (memory.has(take.id)) { memory.get(take.id)!.take = { ...take, temporary: true }; return; }
  const db = await openRecordings(); const tx = db.transaction("takes", "readwrite");
  const done = completed(tx); tx.objectStore("takes").put(take); await done;
}
export async function saveChunk(take: Take, kind: string, seq: number, blob: Blob) {
  if (memory.has(take.id)) { const item = memory.get(take.id)!; item.take = { ...take, temporary: true }; if (!item.chunks.some(c => c.kind === kind && c.seq === seq)) item.chunks.push({ takeId: take.id, kind, seq, blob }); return; }
  const db = await openRecordings(), tx = db.transaction(["takes", "chunks"], "readwrite"), done = completed(tx);
  tx.objectStore("chunks").put({ takeId: take.id, kind, seq, blob }); tx.objectStore("takes").put(take); await done;
}
export function useTemporaryStorage(take: Take, chunks: Chunk[]) { memory.set(take.id, { take: { ...take, temporary: true }, chunks: [...chunks] }); }
export async function listTakes(): Promise<Take[]> {
  let saved: Take[] = [];
  try { const db = await openRecordings(); saved = await new Promise<Take[]>((resolve, reject) => { const req = db.transaction("takes").objectStore("takes").getAll(); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); }); } catch { /* Temporary recording remains downloadable. */ }
  const merged = new Map(saved.map(t => [t.id, t])); for (const [key, value] of memory) merged.set(key, value.take);
  return [...merged.values()].sort((a, b) => b.created - a.created);
}
export async function takeBlob(take: Take, kind: string): Promise<Blob> {
  const stored = async () => { const db = await openRecordings(); return new Promise<Chunk[]>((resolve, reject) => { const req = db.transaction("chunks").objectStore("chunks").index("takeId").getAll(take.id); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); }); };
  let chunks: Chunk[];
  if (memory.has(take.id)) {
    // A take that fell back to memory part-way through keeps its earlier chunks in device storage.
    chunks = [...memory.get(take.id)!.chunks]; const have = new Set(chunks.map(c => `${c.kind}:${c.seq}`));
    try { for (const c of await stored()) if (!have.has(`${c.kind}:${c.seq}`)) chunks.push(c); } catch { /* Memory copy only. */ }
  } else chunks = await stored();
  const track = take.tracks.find(t => t.kind === kind), parts = chunks.filter(c => c.kind === kind).sort((a, b) => a.seq - b.seq).map(c => c.blob);
  if (kind === "track-pcm") { const rate = Number(/rate=(\d+)/.exec(track?.mime || "")?.[1]) || 48000; return new Blob([wavHeader(parts.reduce((n, b) => n + b.size, 0), rate), ...parts], { type: "audio/wav" }); }
  return new Blob(parts, { type: track?.mime || "application/octet-stream" });
}
/** 44-byte header for 16-bit mono PCM WAV. */
export function wavHeader(dataBytes: number, rate: number, channels = 1) {
  const b = new DataView(new ArrayBuffer(44)), text = (o: number, t: string) => { for (let i = 0; i < 4; i++) b.setUint8(o + i, t.charCodeAt(i)); };
  text(0, "RIFF"); b.setUint32(4, 36 + dataBytes, true); text(8, "WAVE"); text(12, "fmt "); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, channels, true);
  b.setUint32(24, rate, true); b.setUint32(28, rate * channels * 2, true); b.setUint16(32, channels * 2, true); b.setUint16(34, 16, true); text(36, "data"); b.setUint32(40, dataBytes, true);
  return b.buffer;
}
export async function deleteTake(id: string) {
  memory.delete(id); const db = await openRecordings(), tx = db.transaction(["takes", "chunks"], "readwrite"), done = completed(tx);
  tx.objectStore("takes").delete(id);
  const cursor = tx.objectStore("chunks").index("takeId").openCursor(IDBKeyRange.only(id));
  cursor.onsuccess = () => { const c = cursor.result; if (c) { c.delete(); c.continue(); } }; await done;
}
export const extension = (mime: string, kind: string) => mime.includes("mp4") ? (kind === "audio" ? "m4a" : "mp4") : mime.includes("ogg") ? "ogg" : mime.includes("wav") ? "wav" : "webm";
export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob), a = document.createElement("a"); a.href = url; a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(url), 60000);
}
export const safeName = (text: string) => text.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-|-$/g, "").slice(0, 80) || "podcast";

export type RecordSource = { id: string; name: string; stream: MediaStream; video?: HTMLVideoElement | null };
type RecordingOptions = {
  mode: "audio" | "video"; title: string; resolution: number; sources: () => RecordSource[]; onWarning: (message: string) => void; directory?: FileSystemDirectoryHandle | null;
  /** Record the mixed conversation (and composite video). Guests set this to false. */
  mix?: boolean;
  /** This person's own microphone/camera, recorded untouched as separate "track" files. */
  own?: MediaStream | null;
  /** Sends every chunk to the host computer as it is recorded. */
  uploader?: TrackUploader | null;
  /** Milliseconds to add to Date.now() to estimate the host server's clock. */
  clockOffset?: () => number;
  id?: string;
  /** Use one recorder per person (camera+mic together in video mode). Safer on iPhone/iPad/Safari and phones. */
  singleRecorder?: boolean;
  /** Lossless recording of this person's microphone (16-bit PCM WAV) through an AudioWorklet in this context. */
  pcm?: { stream: MediaStream; context: AudioContext } | null;
};
/** Creates a MediaRecorder, stepping down through simpler options if the browser rejects them (common on Safari). */
export function createRecorder(stream: MediaStream, mime: string, bitrates: MediaRecorderOptions): MediaRecorder {
  const attempts: MediaRecorderOptions[] = [{ ...(mime ? { mimeType: mime } : {}), ...bitrates }, mime ? { mimeType: mime } : {}, {}];
  let last: unknown;
  for (const options of attempts) { try { return new MediaRecorder(stream, options); } catch (error) { last = error; } }
  throw last instanceof Error ? new Error(`This browser could not start recording (${last.message}).`) : new Error("This browser could not start recording.");
}
const UPLOAD_KIND: Record<string, string> = { audio: "mix-audio", video: "mix-video", track: "track", "track-video": "track-video", "track-pcm": "track-pcm" };
export const trackLabel = (kind: string) => ({ audio: "Call recording (backup)", video: "Call video (backup)", track: "My voice (compressed)", "track-video": "My camera", "track-pcm": "My voice (WAV, best)" } as Record<string, string>)[kind] || kind;
export function supportedMime(kind: string) {
  if (typeof MediaRecorder === "undefined") throw new Error("Recording is unavailable in this browser. Try a current version of Chrome, Edge or Safari.");
  const types = kind === "audio" ? ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus", "audio/webm"] : ["video/webm;codecs=vp8,opus", "video/mp4", "video/webm"];
  return types.find(t => MediaRecorder.isTypeSupported(t)) || "";
}
export class Recording {
  take: Take;
  private context: AudioContext | null = null;
  private destination: MediaStreamAudioDestinationNode | null = null;
  private bus: DynamicsCompressorNode | null = null;
  private inputs = new Map<string, { node: MediaStreamAudioSourceNode; gain: GainNode; stream: MediaStream }>();
  private recorders: MediaRecorder[] = [];
  private canvasStream: MediaStream | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private queue: Promise<void> = Promise.resolve();
  private counts = new Map<string, number>();
  private chunkWatch: ReturnType<typeof setTimeout> | null = null;
  private pcmNode: AudioWorkletNode | null = null;
  private pcmSource: MediaStreamAudioSourceNode | null = null;
  private pcmSilent: GainNode | null = null;
  private pcmDone: Promise<void> | null = null;
  private clipWarned = false;
  /** Chunks recorded so far, across all of this take's recorders. */
  get chunks() { let n = 0; for (const v of this.counts.values()) n += v; return n; }
  private startTime = 0;
  private pausedAt = 0;
  private pausedTime = 0;
  private stopping: Promise<Take> | null = null;
  private stopped = false;
  private diskWriters = new Map<string, FileSystemWritableFileStream>();
  private diskFailed = false;
  constructor(private options: RecordingOptions) {
    this.take = { id: options.id || crypto.randomUUID(), title: options.title || "Untitled session", created: Date.now(), duration: 0, mode: options.mode, status: "recording", bytes: 0, tracks: [], markers: [] };
  }
  async start() {
    const mix = this.options.mix !== false, own = this.options.own;
    const Audio = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (mix && !Audio) throw new Error("This browser cannot mix audio. Please use a current browser.");
    try {
      const streams: { kind: Take["tracks"][number]["kind"]; media: "audio" | "video"; stream: MediaStream }[] = [];
      if (own) {
        const mics = own.getAudioTracks().filter(t => t.readyState === "live");
        if (!mics.length) throw new Error("Enable a microphone before recording.");
        streams.push({ kind: "track", media: "audio", stream: new MediaStream(mics) });
        const cameras = own.getVideoTracks().filter(t => t.readyState === "live");
        if (this.options.mode === "video" && cameras.length) streams.push({ kind: "track-video", media: "video", stream: new MediaStream([...cameras, ...mics]) });
        // One recorder per device: the camera file already contains this person's voice.
        if (this.options.singleRecorder && streams.length > 1) streams.splice(0, 1);
      }
      if (mix) {
      this.context = new Audio(); await this.context.resume(); this.destination = this.context.createMediaStreamDestination();
      // Limiter on the live mix so two people talking at once can't clip (crackle).
      this.bus = this.context.createDynamicsCompressor(); this.bus.threshold.value = -3; this.bus.knee.value = 0; this.bus.ratio.value = 20; this.bus.attack.value = 0.002; this.bus.release.value = 0.12; this.bus.connect(this.destination);
      this.syncInputs();
      if (!this.inputs.size) throw new Error("Enable a microphone before recording.");
      const audio = this.destination.stream; streams.unshift({ kind: "audio", media: "audio", stream: audio });
      if (this.options.mode === "video") {
        this.canvas = document.createElement("canvas"); this.canvas.width = this.options.resolution === 1080 ? 1920 : 1280; this.canvas.height = this.options.resolution;
        if (!this.canvas.captureStream) throw new Error("Video recording is unavailable here. Try audio mode or a current desktop browser.");
        this.draw(); this.canvasStream = this.canvas.captureStream(25);
        streams.splice(1, 0, { kind: "video", media: "video", stream: new MediaStream([...this.canvasStream.getVideoTracks(), ...audio.getAudioTracks()]) });
      }
      }
      const starts: { kind: string; mime: string }[] = [];
      for (const { kind, media, stream } of streams) {
        const mime = supportedMime(media), recorder = createRecorder(stream, mime, { ...(media === "video" ? { videoBitsPerSecond: this.options.resolution === 1080 ? 5000000 : 2500000 } : {}), audioBitsPerSecond: kind.startsWith("track") ? 160000 : 128000 });
        const track = { kind, mime: recorder.mimeType || mime }; this.take.tracks.push(track); starts.push(track); let seq = 0;
        if (this.options.directory && !this.diskFailed) {
          try {
            this.take.diskFolder ||= `${new Date(this.take.created).toISOString().replace(/[:.]/g, '-')}-${safeName(this.take.title)}-${this.take.id.slice(0, 8)}`;
            const folder = await this.options.directory.getDirectoryHandle(this.take.diskFolder, { create: true });
            const file = await folder.getFileHandle(`${kind}.${extension(recorder.mimeType || mime, media)}`, { create: true });
            this.diskWriters.set(kind, await file.createWritable());
          } catch { this.diskWarning(); }
        }
        recorder.ondataavailable = event => {
          if (!event.data.size) return;
          // The data's own type is the truth (some browsers report one format and deliver another).
          if (event.data.type && (seq === 0 || !track.mime)) track.mime = event.data.type;
          const chunk = { takeId: this.take.id, kind, seq: seq++, blob: event.data }; this.counts.set(kind, seq);
          this.take.bytes += event.data.size; this.take.duration = this.elapsed(); const snapshot = structuredClone(this.take);
          this.options.uploader?.push(UPLOAD_KIND[kind], chunk.seq, event.data);
          this.queue = this.queue.then(async () => {
            try { await saveChunk(snapshot, kind, chunk.seq, event.data); }
            catch {
              // Earlier chunks stay in device storage; only chunks from now on are held in memory.
              if (!this.take.temporary) { this.take.temporary = true; useTemporaryStorage(this.take, [chunk]); this.options.onWarning("Device storage failed. Keep this tab open and download this take before leaving."); }
            }
            const writer = this.diskWriters.get(kind);
            if (writer && !this.diskFailed) try { await writer.write(event.data); } catch { this.diskWarning(); }
          });
        };
        recorder.onerror = () => { this.options.onWarning("Recording was interrupted by your browser. Stop and download the saved portion."); };
        this.recorders.push(recorder);
      }
      if (this.options.pcm) await this.startPcm(this.options.pcm, starts);
      try { await saveTake(this.take); } catch { this.take.temporary = true; useTemporaryStorage(this.take, []); this.options.onWarning("Device storage is unavailable. Download your recording before closing this tab."); }
      const startedAt = Date.now() + (this.options.clockOffset?.() ?? 0);
      for (const { kind, mime } of starts) this.options.uploader?.begin(UPLOAD_KIND[kind], mime, startedAt);
      this.startTime = performance.now();
      for (const recorder of this.recorders) { try { recorder.start(2000); } catch (error) { throw new Error(`This browser could not start recording (${error instanceof Error ? error.message : "unknown error"}).`); } }
      this.chunkWatch = setTimeout(() => { if (!this.counts.size && !this.stopped) this.options.onWarning("No recording data yet. Keep this tab open and in front; if this persists, leave and rejoin."); }, 7000);
      if (mix) this.timer = setInterval(() => { this.syncInputs(); if (this.options.mode === "video") this.draw(); }, 40);
    } catch (error) { for (const recorder of this.recorders) if (recorder.state !== "inactive") recorder.stop(); this.take.status = "interrupted"; await this.queue; await this.dispose(); throw error; }
  }
  /** Lossless track: 1-second 16-bit PCM chunks, each with a timing checkpoint (last sample index ↔ host-clock time) for drift correction. */
  private async startPcm({ stream, context }: { stream: MediaStream; context: AudioContext }, starts: { kind: string; mime: string }[]) {
    const mics = stream.getAudioTracks().filter(t => t.readyState === "live"); if (!mics.length) return;
    try {
      if (context.state !== "running") await Promise.race([context.resume(), new Promise(r => setTimeout(r, 1500))]);
      if (context.state !== "running") throw new Error("audio engine suspended");
      await context.audioWorklet.addModule("/recorder-worklet.js");
      const node = new AudioWorkletNode(context, "pcm-recorder", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
      const track = { kind: "track-pcm" as const, mime: `audio/wav;rate=${context.sampleRate}` }; this.take.tracks.push(track); starts.push(track);
      let seq = 0, finish: () => void = () => {};
      this.pcmDone = new Promise<void>(resolve => { finish = resolve; });
      node.port.onmessage = event => {
        const data = event.data as { pcm?: Int16Array; end?: number; ctxEnd?: number; clipped?: number; done?: boolean };
        if (data.done) { finish(); return; }
        if (!data.pcm) return;
        const blob = new Blob([data.pcm.buffer as ArrayBuffer], { type: "application/octet-stream" }), chunk = { takeId: this.take.id, kind: "track-pcm", seq: seq++, blob };
        this.counts.set("track-pcm", seq); this.take.bytes += blob.size;
        // Checkpoint: this chunk's last sample was captured just now (to within the page's event-loop delay).
        const offset = this.options.clockOffset?.() ?? 0, at = Math.round(Date.now() + offset);
        // Precise audio-clock checkpoint (no event-loop jitter) for measuring drift: map audio time to wall time.
        const stamp = typeof context.getOutputTimestamp === "function" ? context.getOutputTimestamp() : null;
        const tc = stamp?.contextTime && stamp.performanceTime && typeof data.ctxEnd === "number" ? performance.timeOrigin + stamp.performanceTime + (data.ctxEnd - stamp.contextTime) * 1000 + offset : null;
        this.options.uploader?.push("track-pcm", chunk.seq, blob, { frame: String(data.end), t: String(at), ...(tc ? { tc: tc.toFixed(2) } : {}) });
        if ((data.clipped ?? 0) > 20 && !this.clipWarned) { this.clipWarned = true; this.options.onWarning("Your microphone is too loud and is distorting. Move back a little or lower its input level."); }
        const snapshot = structuredClone(this.take);
        this.queue = this.queue.then(async () => { try { await saveChunk(snapshot, "track-pcm", chunk.seq, blob); } catch { if (!this.take.temporary) { this.take.temporary = true; useTemporaryStorage(this.take, [chunk]); } } });
      };
      const source = context.createMediaStreamSource(new MediaStream(mics)), silent = context.createGain(); silent.gain.value = 0;
      source.connect(node); node.connect(silent).connect(context.destination);
      this.pcmNode = node; this.pcmSource = source; this.pcmSilent = silent;
    } catch (error) {
      this.take.tracks = this.take.tracks.filter(t => t.kind !== "track-pcm");
      const i = starts.findIndex(s => s.kind === "track-pcm"); if (i >= 0) starts.splice(i, 1);
      this.options.onWarning(`Lossless recording isn't available here (${error instanceof Error ? error.message : "unknown"}); the standard recording is still running.`);
    }
  }
  private syncInputs() {
    if (!this.context || !this.destination) return;
    const sources = this.options.sources().filter(s => s.stream.getAudioTracks().some(t => t.readyState === "live"));
    const ids = new Set(sources.map(s => s.id));
    for (const [key, input] of this.inputs) if (!ids.has(key) || sources.find(s => s.id === key)?.stream !== input.stream) { input.node.disconnect(); input.gain.disconnect(); this.inputs.delete(key); }
    for (const source of sources) if (!this.inputs.has(source.id)) {
      const node = this.context.createMediaStreamSource(source.stream), gain = this.context.createGain();
      node.connect(gain); gain.connect(this.bus ?? this.destination); this.inputs.set(source.id, { node, gain, stream: source.stream });
    }
    const gainValue = sources.length > 1 ? 0.7 : 1; for (const input of this.inputs.values()) input.gain.gain.value = gainValue;
  }
  private draw() {
    if (!this.canvas) return; const ctx = this.canvas.getContext("2d"); if (!ctx) return;
    const width = this.canvas.width, height = this.canvas.height, sources = this.options.sources().slice(0, 4);
    ctx.fillStyle = "#11151b"; ctx.fillRect(0, 0, width, height);
    const cols = sources.length > 1 ? 2 : 1, rows = sources.length > 2 ? 2 : 1;
    sources.forEach((source, index) => {
      const x = (index % cols) * width / cols, y = Math.floor(index / cols) * height / rows, w = width / cols, h = height / rows;
      ctx.save(); ctx.beginPath(); ctx.rect(x + 4, y + 4, w - 8, h - 8); ctx.clip();
      const video = source.video;
      if (video && video.readyState >= 2 && source.stream.getVideoTracks().some(t => t.enabled && !t.muted)) {
        const scale = Math.max(w / video.videoWidth, h / video.videoHeight), dw = video.videoWidth * scale, dh = video.videoHeight * scale;
        ctx.drawImage(video, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
      } else {
        ctx.fillStyle = "#202a30"; ctx.fillRect(x, y, w, h); ctx.fillStyle = "#e4f3a4"; ctx.beginPath(); ctx.arc(x + w / 2, y + h / 2, h * .15, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = "#1c221d"; ctx.font = `600 ${Math.round(h * .13)}px system-ui`; ctx.textAlign = "center"; ctx.fillText(source.name.slice(0, 1).toUpperCase() || "P", x + w / 2, y + h / 2 + h * .045);
      }
      ctx.fillStyle = "rgba(0,0,0,.65)"; ctx.fillRect(x + 18, y + h - 55, Math.min(w - 36, 300), 36); ctx.fillStyle = "#fff"; ctx.font = "500 19px system-ui"; ctx.textAlign = "left"; ctx.fillText(source.name.slice(0, 24), x + 30, y + h - 30); ctx.restore();
    });
  }
  elapsed() { return this.startTime ? Math.max(0, ((this.pausedAt || performance.now()) - this.startTime - this.pausedTime) / 1000) : 0; }
  pause() { if (this.pausedAt) return; this.pausedAt = performance.now(); for (const r of this.recorders) if (r.state === "recording") r.pause(); this.pcmNode?.port.postMessage("pause"); }
  resume() { if (!this.pausedAt) return; this.pausedTime += performance.now() - this.pausedAt; this.pausedAt = 0; for (const r of this.recorders) if (r.state === "paused") r.resume(); this.pcmNode?.port.postMessage("resume"); }
  marker(label = "Chapter") { this.take.markers.push({ time: this.elapsed(), label }); }
  stop(): Promise<Take> {
    if (this.stopping) return this.stopping;
    this.stopping = (async () => {
      this.take.duration = this.elapsed(); this.stopped = true;
      if (this.pcmNode && this.pcmDone) { this.pcmNode.port.postMessage("stop"); await Promise.race([this.pcmDone, new Promise(r => setTimeout(r, 3000))]); }
      await Promise.all(this.recorders.map(r => new Promise<void>(resolve => { if (r.state === "inactive") return resolve(); r.addEventListener("stop", () => resolve(), { once: true }); r.stop(); })));
      await this.queue; this.take.status = "complete";
      for (const { kind } of this.take.tracks) this.options.uploader?.finish(UPLOAD_KIND[kind], this.counts.get(kind) ?? 0);
      for (const writer of this.diskWriters.values()) {
        try { if (this.diskFailed) await writer.abort(); else await writer.close(); } catch { this.diskWarning(); }
      }
      if (this.options.directory) this.take.diskSaved = !this.diskFailed && this.diskWriters.size === this.take.tracks.length;
      this.diskWriters.clear();
      try { await saveTake(this.take); } catch { this.take.temporary = true; useTemporaryStorage(this.take, []); this.options.onWarning("Download this take now; it could not be saved on your device."); }
      await this.dispose(); return this.take;
    })(); return this.stopping;
  }
  private async dispose() {
    if (this.timer) clearInterval(this.timer); this.timer = null; if (this.chunkWatch) clearTimeout(this.chunkWatch);
    this.canvasStream?.getTracks().forEach(t => t.stop());
    this.pcmSource?.disconnect(); this.pcmNode?.disconnect(); this.pcmSilent?.disconnect(); this.pcmNode = null;
    for (const input of this.inputs.values()) { input.node.disconnect(); input.gain.disconnect(); } this.inputs.clear();
    if (this.context && this.context.state !== "closed") await this.context.close();
    for (const writer of this.diskWriters.values()) try { await writer.abort(); } catch {}
    this.diskWriters.clear();
  }
  private diskWarning() {
    if (!this.diskFailed) this.options.onWarning('The computer-folder save failed. Keep this tab open and download the audio/video from My recordings.');
    this.diskFailed = true;
  }
  get active() { return !this.stopped && this.recorders.some(r => r.state !== "inactive"); }
}
