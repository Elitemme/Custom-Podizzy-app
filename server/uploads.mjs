import { createHash, timingSafeEqual } from "node:crypto";
import { appendFileSync, closeSync, mkdirSync, openSync, renameSync, writeFileSync, writeSync } from "node:fs";
import { join, resolve, sep } from "node:path";

// Each participant's own full-quality track arrives here in ~2 second chunks and is
// appended, strictly in order, to a file in the host computer's recordings folder.
export const MAX_CHUNK_BYTES = 16 * 1024 * 1024;
const KINDS = { "track": "audio", "track-video": "video", "track-pcm": "audio", "mix-audio": "audio", "mix-video": "video" };
const TYPES = { "audio/wav": "wav", "audio/webm": "webm", "audio/ogg": "ogg", "audio/mp4": "m4a", "audio/x-m4a": "m4a", "audio/aac": "aac", "video/webm": "webm", "video/mp4": "mp4", "video/quicktime": "mov", "video/x-matroska": "mkv" };
const TAKE_WINDOW = 13 * 3600000;
const hex = value => createHash("sha256").update(value).digest("hex");
const safeName = text => String(text).replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "guest";
/** 44-byte header for 16-bit PCM WAV; rewritten with the final sizes when the track completes. */
export function wavHeader(dataBytes, rate, channels = 1) {
  const b = Buffer.alloc(44); b.write("RIFF", 0); b.writeUInt32LE(Math.min(0xffffffff, 36 + dataBytes), 4); b.write("WAVE", 8); b.write("fmt ", 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(channels, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * channels * 2, 28); b.writeUInt16LE(channels * 2, 32); b.writeUInt16LE(16, 34);
  b.write("data", 36); b.writeUInt32LE(Math.min(0xffffffff, dataBytes), 40); return b;
}
export const rateOf = mime => { const r = Number(/rate=(\d+)/.exec(mime || "")?.[1]); return r >= 8000 && r <= 192000 ? r : 48000; };
class UploadError extends Error { constructor(message, status = 400, extra = {}) { super(message); this.status = status; this.extra = extra; } }

export function createUploadHandler({ db, root }) {
  const recordingsRoot = resolve(root);
  const inside = path => { const full = resolve(path); if (!full.startsWith(recordingsRoot + sep)) throw new UploadError("Invalid recording path.", 400); return full; };

  function writeManifest(take) {
    const rows = db.sql.prepare("SELECT name, role, kind, file, mime, bytes, done, started_at FROM uploads WHERE take_id = ? ORDER BY role DESC, name, kind").all(take.id);
    const starts = rows.map(r => r.started_at).filter(Number.isFinite), earliest = starts.length ? Math.min(...starts) : null;
    const manifest = {
      app: "custom-podcast-studio", title: take.title, folder: take.folder, created: new Date(take.created).toISOString(),
      note: "Use final-mix.wav (built from the -voice.wav tracks) and final-video.mp4. Each person's track was recorded on their own device and uploaded here; backup-call-* files are recordings of the live call (lower quality). offsetSeconds is the estimated start of each track relative to the earliest one (clock-estimated, typically accurate to a fraction of a second). Confirm alignment by ear or with a clap at the start.",
      tracks: rows.map(r => ({ name: r.name, role: r.role, kind: r.kind, file: r.file, mime: r.mime, bytes: r.bytes, complete: !!r.done,
        startedAt: Number.isFinite(r.started_at) ? new Date(r.started_at).toISOString() : null,
        offsetSeconds: Number.isFinite(r.started_at) && earliest !== null ? Math.round(r.started_at - earliest) / 1000 : null })),
    };
    const folder = inside(join(recordingsRoot, take.folder)), target = join(folder, "session.json"), temporary = target + ".tmp";
    mkdirSync(folder, { recursive: true }); writeFileSync(temporary, JSON.stringify(manifest, null, 2)); renameSync(temporary, target);
  }

  function accept({ url, token, identity, body }) {
    const params = url.searchParams, now = Date.now();
    const roomId = params.get("roomId") || "", peerId = params.get("peerId") || "", takeId = params.get("take") || "", kind = params.get("kind") || "";
    const seq = Number(params.get("seq")), final = params.get("final") === "1";
    if (!/^[a-f0-9]{32}$/.test(roomId) || !/^[a-f0-9]{32}$/.test(peerId) || !/^[0-9a-f-]{36}$/.test(takeId)) throw new UploadError("Invalid upload.");
    if (!(kind in KINDS) || !Number.isInteger(seq) || seq < 0 || seq > 1000000) throw new UploadError("Invalid upload.");
    const peer = db.sql.prepare("SELECT * FROM peers WHERE id = ? AND room_id = ?").get(peerId, roomId);
    const valid = peer && typeof token === "string" && token.length === 64 && timingSafeEqual(Buffer.from(hex(token)), Buffer.from(peer.token_hash));
    if (!valid || (peer.role === "host" && peer.user_id !== identity)) throw new UploadError("Reconnect to the session to continue.", 403);
    if (kind.startsWith("mix-") && peer.role !== "host") throw new UploadError("Only the host uploads the mixed recording.", 403);
    const take = db.sql.prepare("SELECT * FROM takes WHERE id = ? AND room_id = ?").get(takeId, roomId);
    if (!take || take.created < now - TAKE_WINDOW) throw new UploadError("This recording is no longer accepting uploads.", 410);
    const row = db.sql.prepare("SELECT * FROM uploads WHERE take_id = ? AND peer_id = ? AND kind = ?").get(takeId, peerId, kind);

    if (final) {
      if (!row) throw new UploadError("Nothing was received for this track.", 409, { expected: 0 });
      if (row.done) return { ok: true, done: true, bytes: row.bytes };
      if (seq !== row.next_seq) throw new UploadError("Some chunks have not arrived yet.", 409, { expected: row.next_seq });
      if (kind === "track-pcm") { const fd = openSync(inside(join(recordingsRoot, take.folder, row.file)), "r+"); try { writeSync(fd, wavHeader(row.bytes, rateOf(row.mime)), 0, 44, 0); } finally { closeSync(fd); } }
      db.sql.prepare("UPDATE uploads SET done = 1, updated = ? WHERE take_id = ? AND peer_id = ? AND kind = ?").run(now, takeId, peerId, kind);
      writeManifest(take); return { ok: true, done: true, bytes: row.bytes };
    }
    if (!body.length) throw new UploadError("Empty chunk.");
    if (kind === "track-pcm" && body.length % 2) throw new UploadError("Invalid audio chunk.");
    const frame = Number(params.get("frame")), at = Number(params.get("t")), tc = Number(params.get("tc"));
    const checkpoint = (folder, file) => { if (kind === "track-pcm" && Number.isFinite(frame) && Number.isFinite(at) && frame > 0) appendFileSync(inside(join(folder, file + ".timing")), JSON.stringify({ seq, frame: Math.round(frame), t: Math.round(at), ...(Number.isFinite(tc) && tc > 0 ? { tc: Math.round(tc * 100) / 100 } : {}) }) + "\n"); };
    if (row && seq < row.next_seq) return { ok: true, duplicate: true, expected: row.next_seq };
    if (row?.done) throw new UploadError("This track is already complete.", 409, { expected: row.next_seq });
    const expected = row ? row.next_seq : 0;
    if (seq !== expected) throw new UploadError("Chunks must arrive in order.", 409, { expected });

    if (!row) {
      const mime = (params.get("mime") || "").toLowerCase(), base = mime.split(";")[0].trim(), ext = TYPES[base];
      if (!ext || !base.startsWith(KINDS[kind] + "/")) throw new UploadError("Unsupported recording format.");
      const file = kind === "mix-audio" ? `backup-call-audio.${ext}` : kind === "mix-video" ? `backup-call-video.${ext}` : `${peer.role}-${safeName(peer.name)}-${peer.id.slice(0, 6)}${kind === "track-video" ? "-video" : kind === "track-pcm" ? "-voice" : ""}.${ext}`;
      const started = Number(params.get("startedAt")), startedAt = Number.isFinite(started) && Math.abs(started - take.created) < 3600000 ? Math.round(started) : null;
      const folder = inside(join(recordingsRoot, take.folder)); mkdirSync(folder, { recursive: true });
      writeFileSync(inside(join(folder, file)), kind === "track-pcm" ? Buffer.concat([wavHeader(0, rateOf(mime)), body]) : body);
      checkpoint(folder, file);
      db.sql.prepare("INSERT INTO uploads (take_id, peer_id, kind, name, role, file, mime, next_seq, bytes, started_at, done, updated) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 0, ?)").run(takeId, peerId, kind, peer.name, peer.role, file, mime.slice(0, 80), body.length, startedAt, now);
      writeManifest(take); return { ok: true, expected: 1 };
    }
    appendFileSync(inside(join(recordingsRoot, take.folder, row.file)), body);
    checkpoint(join(recordingsRoot, take.folder), row.file);
    db.sql.prepare("UPDATE uploads SET next_seq = next_seq + 1, bytes = bytes + ?, updated = ? WHERE take_id = ? AND peer_id = ? AND kind = ?").run(body.length, now, takeId, peerId, kind);
    return { ok: true, expected: row.next_seq + 1 };
  }

  return async function handleUpload(req, url, headers, identity, json) {
    try {
      const chunks = []; let size = 0;
      for await (const chunk of req) { size += chunk.length; if (size > MAX_CHUNK_BYTES) throw new UploadError("Chunk too large.", 413); chunks.push(chunk); }
      json(200, accept({ url, token: headers.get("X-Peer-Token"), identity, body: Buffer.concat(chunks) }));
    } catch (error) {
      if (error instanceof UploadError) { if (error.status === 413) req.resume(); json(error.status, { error: error.message, ...error.extra }); return; }
      console.error("Upload failed:", error instanceof Error ? error.message : "unknown error");
      json(500, { error: "The host computer could not save this chunk. It will be retried." });
    }
  };
}
