import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStudioServer } from "../server/app.mjs";
import { openDatabase } from "../server/database.mjs";
import { readWavInfo, wavHeader16 } from "../server/mixer.mjs";
import { findFfmpeg, videoArgs } from "../server/finals.mjs";
const accessKey = "test-only-host-access-code-not-used-for-deployment-001";
const ffmpeg = findFfmpeg(process.cwd());

async function studio(t) {
  const root = mkdtempSync(join(tmpdir(), "finals-")), db = openDatabase(":memory:");
  const server = createStudioServer({ accessKey, production: false, database: db, recordingsDir: root });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); rmSync(root, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, data, headers = {}) => fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", Origin: base, ...headers }, body: JSON.stringify(data) });
  const cookie = (await post("/api/auth/login", { accessKey })).headers.get("set-cookie").split(";")[0];
  const host = await (await post("/api/studio", { action: "create", mode: "audio", title: "Final mix test", name: "James" }, { Cookie: cookie })).json();
  const guest = await (await post("/api/studio", { action: "join", roomId: host.roomId, invite: host.invite, name: "Sam", consent: true })).json();
  const upload = (who, take, seq, body, extra = {}, headers = {}) => fetch(`${base}/api/upload?${new URLSearchParams({ roomId: who.roomId, peerId: who.peerId, take, kind: "track-pcm", seq: String(seq), ...extra })}`, { method: "POST", headers: { Origin: base, "X-Peer-Token": who.token, ...headers }, body });
  return { root, base, cookie, host, guest, post, upload };
}
const tone = (hz, seconds, amp = 0.3, rate = 48000) => { const b = Buffer.alloc(Math.round(seconds * rate) * 2); for (let i = 0; i < b.length / 2; i++) b.writeInt16LE(Math.round(amp * 32767 * Math.sin(2 * Math.PI * hz * i / rate)), i * 2); return b; };

test("lossless voice tracks upload as valid WAV files with timing, and the host builds a lined-up final mix", async t => {
  const { root, base, cookie, host, guest, post, upload } = await studio(t);
  const take = crypto.randomUUID(), start = Date.now();
  await post("/api/studio", { action: "state", recording: true, takeId: take, roomId: host.roomId, peerId: host.peerId }, { Cookie: cookie, "X-Peer-Token": host.token });
  for (let i = 0; i < 3; i++) {
    const extra = { frame: String((i + 1) * 48000), t: String(start + (i + 1) * 1000), ...(i === 0 ? { mime: "audio/wav;rate=48000", startedAt: String(start) } : {}) };
    assert.equal((await upload(host, take, i, tone(440, 1), extra, { Cookie: cookie })).status, 200);
    assert.equal((await upload(guest, take, i, tone(1000, 1), { ...extra, t: String(start + 500 + (i + 1) * 1000) })).status, 200, "guest started 0.5 s later");
  }
  assert.equal((await upload(guest, take, 3, Buffer.alloc(3))).status, 400, "odd-length PCM is refused");
  assert.equal((await upload(host, take, 3, "", { final: "1" }, { Cookie: cookie })).status, 200);
  assert.equal((await upload(guest, take, 3, "", { final: "1" })).status, 200);
  const [folder] = readdirSync(root), files = readdirSync(join(root, folder)), voice = files.find(f => f.startsWith("guest-Sam-") && f.endsWith("-voice.wav"));
  assert.ok(voice, files.join()); const info = readWavInfo(join(root, folder, voice));
  assert.deepEqual([info.rate, info.channels, info.frames], [48000, 1, 144000], "header patched with the final size");
  assert.equal(readFileSync(join(root, folder, voice + ".timing"), "utf8").trim().split("\n").length, 3, "one timing checkpoint per chunk");

  assert.equal((await fetch(`${base}/api/final?take=${take}`)).status, 401, "finished files are for the signed-in host only");
  const status = await (await fetch(`${base}/api/final?take=${take}`, { headers: { Cookie: cookie } })).json();
  assert.deepEqual(status.voices.map(v => [v.name, v.done]), [["James", true], ["Sam", true]]); assert.equal(status.mix.state, "idle");
  assert.equal((await post("/api/final", { take, what: "mix" }, { Cookie: cookie })).status, 200);
  let s; for (let i = 0; i < 100; i++) { s = await (await fetch(`${base}/api/final?take=${take}`, { headers: { Cookie: cookie } })).json(); if (s.mix.state !== "running") break; await new Promise(r => setTimeout(r, 100)); }
  assert.equal(s.mix.state, "done", JSON.stringify(s.mix));
  assert.ok(Math.abs(s.mix.result.duration - 3.5) < 0.02, `3 s + 0.5 s offset = ${s.mix.result.duration}`);
  assert.equal(s.mix.result.tracks.find(tr => tr.name === "Sam").offsetMs, 500);
  const wav = await fetch(`${base}/api/final/file?take=${take}&name=final-mix.wav`, { headers: { Cookie: cookie, Range: "bytes=0-43" } });
  assert.equal(wav.status, 206); assert.equal(Buffer.from(await wav.arrayBuffer()).toString("ascii", 0, 4), "RIFF");
  assert.equal((await post("/api/final", { take, what: "video" }, { Cookie: cookie })).status, 409, "no cameras in an audio take");
});

test("final video keeps each camera in sync with the final mix (flash vs beep within one frame)", { skip: !ffmpeg && "ffmpeg not installed" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "finalvideo-")); t_cleanup(dir);
  const run = args => { const r = spawnSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", ...args]); assert.equal(r.status, 0, r.stderr?.toString()); return r.stdout; };
  // Camera A starts with the mix; camera B started 0.75 s later. Both flash at mix time 2.0 s; the mix beeps at 2.0 s.
  const camera = (file, flashAt) => run(["-f", "lavfi", "-i", "color=c=black:s=640x480:r=30:d=6", "-f", "lavfi", "-i", "color=c=white:s=640x480:r=30:d=6", "-filter_complex", `[0][1]overlay=enable='between(t,${flashAt},${flashAt + 0.1})'`, "-c:v", "libx264", "-pix_fmt", "yuv420p", join(dir, file)]);
  camera("a.mp4", 2.0); camera("b.mp4", 1.25);
  const mix = Buffer.alloc(48000 * 6 * 2); for (let i = 96000; i < 96000 + 2400; i++) mix.writeInt16LE(Math.round(12000 * Math.sin(2 * Math.PI * 1000 * i / 48000)), i * 2);
  writeFileSync(join(dir, "mix.wav"), Buffer.concat([wavHeader16(mix.length, 48000), mix]));
  const args = videoArgs({ videos: [{ path: join(dir, "a.mp4"), offset: 0 }, { path: join(dir, "b.mp4"), offset: 0.75 }], mixPath: join(dir, "mix.wav"), duration: 6, out: join(dir, "out.mp4") });
  run(args.filter(a => a !== "-hide_banner" && a !== "-y"));
  const frames = run(["-i", join(dir, "out.mp4"), "-vf", "scale=64:36,format=gray", "-f", "rawvideo", "-"]), size = 64 * 36, n = frames.length / size;
  const brightest = (x0, x1) => { let best = -1, at = 0; for (let f = 0; f < n; f++) { let sum = 0; for (let y = 0; y < 36; y++) for (let x = x0; x < x1; x++) sum += frames[f * size + y * 64 + x]; if (sum > best) { best = sum; at = f; } } return at / 30; };
  const audio = run(["-i", join(dir, "out.mp4"), "-vn", "-ac", "1", "-ar", "8000", "-f", "f32le", "-"]); let beep = -1;
  for (let i = 0; i < audio.length / 4; i++) if (Math.abs(audio.readFloatLE(i * 4)) > 0.1) { beep = i / 8000; break; }
  const left = brightest(0, 32), right = brightest(32, 64);
  assert.ok(Math.abs(left - 2.0) <= 1 / 30 + 0.001, `camera A flash at ${left.toFixed(3)} s`);
  assert.ok(Math.abs(right - 2.0) <= 1 / 30 + 0.001, `camera B flash at ${right.toFixed(3)} s (it started 0.75 s late)`);
  assert.ok(Math.abs(beep - 2.0) <= 0.03, `beep at ${beep.toFixed(3)} s`);
});
function t_cleanup(dir) { test.after(() => rmSync(dir, { recursive: true, force: true })); }
