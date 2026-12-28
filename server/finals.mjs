import { spawn, spawnSync } from "node:child_process";
import { createReadStream, existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { Worker } from "node:worker_threads";

// Finished files for a recorded take, built on the host computer:
//   final-mix.wav   — every person's lossless voice track, lined up (drift-corrected), levelled and limited
//   final-video.mp4 — every person's own camera, side by side at a constant 30 fps, with final-mix.wav as sound
// The mix needs nothing extra. The video needs the free ffmpeg tool (found on PATH, in tools/, or via FFMPEG_PATH).

export function findFfmpeg(appRoot, env = process.env) {
  const candidates = [env.FFMPEG_PATH, join(appRoot, "tools", "ffmpeg.exe"), join(appRoot, "tools", "ffmpeg"),
    env.LOCALAPPDATA && join(env.LOCALAPPDATA, "Microsoft", "WinGet", "Links", "ffmpeg.exe"), "/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "ffmpeg"].filter(Boolean);
  for (const candidate of candidates) {
    if (candidate !== "ffmpeg" && !existsSync(candidate)) continue;
    try { if (spawnSync(candidate, ["-hide_banner", "-version"], { timeout: 8000, windowsHide: true }).status === 0) return candidate; } catch { /* try the next one */ }
  }
  return null;
}

/** ffmpeg arguments for the side-by-side video. Each video is shifted by its offset (seconds from the start of the mix). */
export function videoArgs({ videos, mixPath, duration, out }) {
  const list = videos.slice(0, 4), n = list.length, W = 1280, H = 720, tw = n === 1 ? W : W / 2, th = n <= 2 ? H : H / 2;
  const fit = n === 1 ? `scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=0x11151b` : `scale=${tw}:${th}:force_original_aspect_ratio=increase,crop=${tw}:${th}`;
  // setpts keeps each camera on the shared timeline; fps converts variable frame rate from the browser into a steady 30 fps.
  const chains = list.map((v, i) => `[${i}:v]setpts=PTS+${v.offset.toFixed(3)}/TB,trim=start=0,fps=30:start_time=0,${fit},setsar=1,format=yuv420p[v${i}]`);
  let stack;
  if (n === 1) stack = `[v0]null[vout]`;
  else if (n === 2) stack = `[v0][v1]hstack=inputs=2[vout]`;
  else { if (n === 3) chains.push(`color=c=0x11151b:s=${tw}x${th}:r=30,format=yuv420p[v3]`); stack = `[v0][v1][v2][v3]xstack=inputs=4:layout=0_0|w0_0|0_h0|w0_h0[vout]`; }
  return ["-hide_banner", "-y", ...list.flatMap(v => ["-i", v.path]), "-i", mixPath, "-filter_complex", [...chains, stack].join(";"),
    "-map", "[vout]", "-map", `${n}:a`, "-t", duration.toFixed(3), "-r", "30", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", out];
}

export function createFinals({ db, root, appRoot }) {
  const recordingsRoot = resolve(root), jobs = new Map();
  let ffmpeg = null;
  const ffmpegPath = () => (ffmpeg ||= findFfmpeg(appRoot));
  const inside = path => { const full = resolve(path); if (!full.startsWith(recordingsRoot + sep)) throw new Error("Invalid path"); return full; };
  const rows = (takeId, kind) => db.sql.prepare("SELECT * FROM uploads WHERE take_id = ? AND kind = ? ORDER BY role DESC, name").all(takeId, kind);
  const readJson = path => { try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; } };

  function takeFor(takeId, identity) {
    if (typeof takeId !== "string" || !/^[0-9a-f-]{36}$/.test(takeId) || !identity) return null;
    const take = db.sql.prepare("SELECT t.*, r.owner_id FROM takes t JOIN rooms r ON r.id = t.room_id WHERE t.id = ?").get(takeId);
    return take && take.owner_id === identity ? take : null;
  }
  function status(take) {
    const folder = inside(join(recordingsRoot, take.folder)), voices = rows(take.id, "track-pcm"), cameras = rows(take.id, "track-video");
    const mixInfo = readJson(join(folder, "final-mix.json")), videoInfo = readJson(join(folder, "final-video.json"));
    const view = (what, info, file) => jobs.get(`${take.id}:${what}`) ?? (info && existsSync(join(folder, file)) ? { state: "done", result: info } : { state: "idle" });
    const mix = view("mix", mixInfo, "final-mix.wav");
    return {
      folder, mix, video: view("video", videoInfo, "final-video.mp4"), ffmpeg: !!ffmpegPath(),
      voices: voices.map(r => ({ name: r.name, role: r.role, done: !!r.done, bytes: r.bytes })), cameras: cameras.map(r => ({ name: r.name, done: !!r.done })),
      // A voice track finished after the mix was built: offer a rebuild.
      stale: mix.state === "done" && voices.some(r => r.done && r.updated > (mixInfo?.built ?? 0)),
    };
  }
  function startMix(take) {
    const key = `${take.id}:mix`; if (jobs.get(key)?.state === "running") return;
    const folder = inside(join(recordingsRoot, take.folder)), done = rows(take.id, "track-pcm").filter(r => r.done);
    if (!done.length) throw new Error("No finished voice (WAV) tracks yet. Wait until every track shows as arrived.");
    const tracks = done.map(r => {
      const timing = join(folder, r.file + ".timing");
      const points = existsSync(timing) ? readFileSync(timing, "utf8").split("\n").filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean) : [];
      return { name: r.name, file: r.file, path: inside(join(folder, r.file)), points, startedAt: r.started_at };
    });
    const job = { state: "running", progress: 0, started: Date.now() }; jobs.set(key, job);
    const part = join(folder, "final-mix.part.wav");
    const worker = new Worker(new URL("./mix-worker.mjs", import.meta.url), { workerData: { tracks, outPath: part } });
    worker.on("message", message => {
      if (message.progress !== undefined) job.progress = message.progress;
      if (message.done) {
        renameSync(part, join(folder, "final-mix.wav"));
        const info = { built: Date.now(), file: "final-mix.wav", ...message.done, note: "Built from each person's lossless voice track, aligned by recorded timing (clock drift corrected), levelled to about −20 dBFS speech, microphones that only pick up someone else's voice from a speaker are turned down (bleedSeconds), 70 Hz high-pass, gentle noise expander, −1 dBFS limiter. Mono 48 kHz 16-bit." };
        writeFileSync(join(folder, "final-mix.json"), JSON.stringify(info, null, 2));
        jobs.set(key, { state: "done", result: info });
      }
      if (message.error) { rmSync(part, { force: true }); jobs.set(key, { state: "error", error: message.error }); }
    });
    worker.on("error", error => { rmSync(part, { force: true }); jobs.set(key, { state: "error", error: error.message }); });
  }
  function startVideo(take) {
    const key = `${take.id}:video`; if (jobs.get(key)?.state === "running") return;
    const folder = inside(join(recordingsRoot, take.folder)), mix = readJson(join(folder, "final-mix.json"));
    if (!mix || !existsSync(join(folder, "final-mix.wav"))) throw new Error("Build the final mix first.");
    const tool = ffmpegPath(); if (!tool) throw new Error("ffmpeg is not installed on this computer.");
    const videos = rows(take.id, "track-video").filter(r => r.done).map(r => ({ name: r.name, path: inside(join(folder, r.file)), offset: ((r.started_at ?? mix.start) - mix.start) / 1000 }));
    if (!videos.length) throw new Error("No finished camera recordings in this take.");
    const part = join(folder, "final-video.part.mp4"), args = videoArgs({ videos, mixPath: join(folder, "final-mix.wav"), duration: mix.duration, out: part });
    const job = { state: "running", progress: 0, started: Date.now() }; jobs.set(key, job);
    const child = spawn(tool, args, { windowsHide: true }); let tail = "";
    child.stderr.on("data", chunk => { const text = chunk.toString(); tail = (tail + text).slice(-4000); const m = /time=(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text); if (m) job.progress = Math.min(1, (+m[1] * 3600 + +m[2] * 60 + +m[3]) / mix.duration); });
    child.on("error", error => jobs.set(key, { state: "error", error: error.message }));
    child.on("close", code => {
      if (code === 0 && existsSync(part)) {
        renameSync(part, join(folder, "final-video.mp4"));
        const info = { built: Date.now(), file: "final-video.mp4", people: videos.map(v => ({ name: v.name, offsetSeconds: Math.round(v.offset * 1000) / 1000 })), duration: mix.duration };
        writeFileSync(join(folder, "final-video.json"), JSON.stringify(info, null, 2)); jobs.set(key, { state: "done", result: info });
      } else { rmSync(part, { force: true }); jobs.set(key, { state: "error", error: `ffmpeg failed (${code}): ${tail.split("\n").filter(Boolean).slice(-3).join(" | ").slice(0, 400)}` }); }
    });
  }
  function serveFile(take, name, req, res) {
    if (!["final-mix.wav", "final-video.mp4"].includes(name)) { res.writeHead(404); res.end(); return; }
    const path = inside(join(recordingsRoot, take.folder, name)); if (!existsSync(path)) { res.writeHead(404); res.end(); return; }
    const size = statSync(path).size, type = name.endsWith(".wav") ? "audio/wav" : "video/mp4", range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || "");
    if (range) {
      const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2])), end = range[1] && range[2] ? Math.min(size - 1, Number(range[2])) : size - 1;
      if (start >= size || start > end) { res.writeHead(416, { "Content-Range": `bytes */${size}` }); res.end(); return; }
      res.writeHead(206, { "Content-Type": type, "Content-Length": end - start + 1, "Content-Range": `bytes ${start}-${end}/${size}`, "Accept-Ranges": "bytes", "Cache-Control": "no-store" });
      createReadStream(path, { start, end }).pipe(res); return;
    }
    res.writeHead(200, { "Content-Type": type, "Content-Length": size, "Accept-Ranges": "bytes", "Cache-Control": "no-store", "Content-Disposition": `inline; filename="${name}"` });
    createReadStream(path).pipe(res);
  }
  return { takeFor, status, startMix, startVideo, serveFile, jobs };
}
