import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fitTiming, Limiter, mixTracks, readWavInfo, wavHeader16, OUT_RATE } from "../server/mixer.mjs";

const dir = mkdtempSync(join(tmpdir(), "mixer-"));
test.after(() => rmSync(dir, { recursive: true, force: true }));
function writeWav(name, samples, rate = 48000, finished = true) {
  const pcm = Buffer.alloc(samples.length * 2); samples.forEach((v, i) => pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v * 32767))), i * 2));
  const path = join(dir, name); writeFileSync(path, Buffer.concat([wavHeader16(finished ? pcm.length : 0, rate), pcm])); return path;
}
function readOut(path) { const info = readWavInfo(path), buf = require_read(path, info); return { info, buf }; }
import { readFileSync } from "node:fs";
function require_read(path, info) { const b = readFileSync(path).subarray(info.dataOffset), out = new Float32Array(info.frames); for (let i = 0; i < info.frames; i++) out[i] = b.readInt16LE(i * 2) / 32768; return out; }
// Checkpoints like the browser sends: one per second of audio, stamped on arrival (sometimes late).
function checkpoints(start, frames, trueRate, rate, lateEvery = 0) {
  const pts = []; for (let f = rate; f <= frames; f += rate) { let t = start + f * 1000 / trueRate + 3; if (lateEvery && (f / rate) % lateEvery === 0) t += 40 + (f % 7) * 20; pts.push({ frame: f, t }); } return pts;
}

test("timing fit recovers start and clock drift despite late checkpoints", () => {
  const pts = checkpoints(1000, 48000 * 600, 48009.6, 48000, 9);
  const fit = fitTiming(pts, 48000);
  assert.ok(Math.abs(fit.ppm - (-200)) < 3, `drift ${fit.ppm.toFixed(1)} ppm (a device whose clock runs 200 ppm fast produces samples 200 ppm "early")`);
  assert.ok(Math.abs(fit.a - 1003) < 2, `start ${fit.a.toFixed(1)}`);
  assert.equal(fitTiming([], 48000, 5000).a, 5000, "no checkpoints: falls back to the recorded start time");
});

test("final mix lines up two tracks to the sample even when one device's clock drifts 200 ppm", () => {
  const seconds = 70, startA = 10000, startB = 10750; // B joined 0.75 s later
  const clickAt = [5000 + startA, 65000 + startA]; // host-clock ms when both people clapped
  const a = new Float32Array(48000 * seconds), bRate = 48009.6, b = new Float32Array(Math.round(bRate * (seconds - 1)));
  for (const t of clickAt) { a[Math.round((t - startA) * 48)] = 0.4; b[Math.round((t - startB) * bRate / 1000)] = 0.4; }
  const pa = writeWav("a.wav", a), pb = writeWav("b.wav", b);
  const result = mixTracks({ outPath: join(dir, "mix.wav"), leveling: false, expander: false, tracks: [
    { name: "A", path: pa, points: checkpoints(startA - 3, a.length, 48000, 48000) },
    { name: "B", path: pb, points: checkpoints(startB - 3, b.length, bRate, 48000, 7) } ] });
  assert.ok(Math.abs(result.tracks[1].offsetMs - 750) <= 2, `B offset ${result.tracks[1].offsetMs} ms`);
  assert.ok(Math.abs(result.tracks[1].driftPpm + 200) < 3, `B drift ${result.tracks[1].driftPpm} ppm`);
  const { buf } = readOut(join(dir, "mix.wav"));
  for (const t of clickAt) {
    const expected = Math.round((t - result.start) * OUT_RATE / 1000); let best = 0, at = 0;
    for (let i = expected - 2000; i < expected + 2000; i++) if (Math.abs(buf[i]) > best) { best = Math.abs(buf[i]); at = i; }
    assert.ok(Math.abs(at - expected) <= 2, `click at ${t} lands at sample ${at}, expected ${expected}`);
    assert.ok(best > 0.6, `both clicks add up in one place (peak ${best.toFixed(2)}); separate clicks would peak at ~0.4`);
  }
});

test("voices are levelled to the same loudness and the mix never clips", () => {
  const n = 48000 * 8, quiet = new Float32Array(n), loud = new Float32Array(n);
  for (let i = 0; i < n; i++) { const env = (Math.floor(i / 9600) % 2) ? 1 : 0; quiet[i] = 0.02 * env * Math.sin(2 * Math.PI * 220 * i / 48000); loud[i] = 0.9 * (1 - env) * Math.sin(2 * Math.PI * 330 * i / 48000); }
  const result = mixTracks({ outPath: join(dir, "level.wav"), tracks: [{ name: "Quiet", path: writeWav("q.wav", quiet), points: checkpoints(0, n, 48000, 48000) }, { name: "Loud", path: writeWav("l.wav", loud), points: checkpoints(0, n, 48000, 48000) }] });
  const { buf } = readOut(join(dir, "level.wav"));
  const rms = (from, to) => Math.sqrt(buf.subarray(from, to).reduce((s, v) => s + v * v, 0) / (to - from));
  const quietPart = 20 * Math.log10(rms(9600 + 2400, 19200 - 2400)), loudPart = 20 * Math.log10(rms(19200 + 2400, 28800 - 2400));
  assert.ok(Math.abs(quietPart - loudPart) < 1.5, `levelled: quiet speaker ${quietPart.toFixed(1)} dB vs loud ${loudPart.toFixed(1)} dB (were 33 dB apart)`);
  assert.ok(result.tracks[0].gainDb > 10 && result.tracks[1].gainDb < 0);
  const peak = buf.reduce((m, v) => Math.max(m, Math.abs(v)), 0); assert.ok(peak <= 0.892, `peak ${peak.toFixed(3)} stays under −1 dBFS`);
});

test("limiter holds a ceiling on sudden peaks; unfinished WAV headers are read from the file size", () => {
  const lim = new Limiter(48000); let max = 0; for (let i = 0; i < 48000; i++) { const x = i > 24000 ? 1.8 * Math.sin(i / 3) : 0.1 * Math.sin(i / 3); max = Math.max(max, Math.abs(lim.push(x))); }
  assert.ok(max <= 0.8913 + 1e-6, `max ${max}`);
  const info = readWavInfo(writeWav("open.wav", new Float32Array(4800), 44100, false)); assert.equal(info.frames, 4800); assert.equal(info.rate, 44100);
});

test("short takes: precise audio-clock checkpoints give the drift; jittery arrival times only set the start", () => {
  let seed = 7; const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const pts = []; for (let k = 1; k <= 15; k++) { const f = k * 48000, truth = 5000 + f * 1000 / 48004.8; pts.push({ frame: f, tc: truth - 23 + (rand() - 0.5) * 0.2, t: truth + 2 + rand() * 18 + (k % 5 === 0 ? 120 : 0) }); }
  const fit = fitTiming(pts, 48000);
  assert.ok(Math.abs(fit.ppm + 100) < 10, `drift ${fit.ppm.toFixed(1)} ppm from a 15 s take (truth −100)`);
  assert.ok(Math.abs(fit.a - 5000) < 15, `start ${fit.a.toFixed(1)} (output-latency bias in tc is not used for the start)`);
  const jitterOnly = fitTiming(pts.map(({ frame, t }) => ({ frame, t })), 48000);
  assert.ok(Math.abs(jitterOnly.ppm + 100) > Math.abs(fit.ppm + 100), `arrival times alone are worse (${jitterOnly.ppm.toFixed(0)} ppm)`);
});
