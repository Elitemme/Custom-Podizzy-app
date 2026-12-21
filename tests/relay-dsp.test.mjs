import test from "node:test";
import assert from "node:assert/strict";

// Run the real worklet code in Node by providing the few AudioWorklet globals it uses.
const registry = {};
globalThis.sampleRate = 48000; globalThis.currentTime = 0;
globalThis.AudioWorkletProcessor = class { constructor() { this.posted = []; this.port = { postMessage: message => this.posted.push(message), onmessage: null }; } };
globalThis.registerProcessor = (name, cls) => { registry[name] = cls; };
await import("../public/relay-worklet.js");
const Capture = registry["relay-capture"], Player = registry["relay-player"];

function capture(rate, seconds, signal) {
  globalThis.sampleRate = rate; const node = new Capture(), total = Math.round(rate * seconds);
  for (let start = 0; start < total; start += 128) {
    const block = new Float32Array(Math.min(128, total - start)); for (let i = 0; i < block.length; i++) block[i] = signal((start + i) / rate);
    node.process([[block]], [[new Float32Array(128)]]);
  }
  return node.posted;
}
function play(rate, frames, seconds) { // frames arrive at real-time pace (one per 40 ms), after 3 frames of network delay
  globalThis.sampleRate = rate; const node = new Player(), out = []; let next = 0, played = 0;
  while (next < 3 && next < frames.length) node.push(frames[next++]);
  for (let i = 0; i < Math.round(rate * seconds / 128); i++) {
    const block = new Float32Array(128); node.process([], [[block]]); out.push(...block); played += 128;
    while (next < frames.length && played >= (next - 2) * 0.04 * rate) node.push(frames[next++]);
  }
  return { node, out: Float32Array.from(out) };
}
const tone = (hz, amp) => t => amp * Math.sin(2 * Math.PI * hz * t);
function measure(samples, rate, hz) { // amplitude of one frequency via correlation
  let re = 0, im = 0; for (let i = 0; i < samples.length; i++) { re += samples[i] * Math.cos(2 * Math.PI * hz * i / rate); im += samples[i] * Math.sin(2 * Math.PI * hz * i / rate); }
  return 2 * Math.hypot(re, im) / samples.length;
}

test("capture turns 48 kHz or 44.1 kHz microphone audio into 16 kHz µ-law frames of 40 ms", () => {
  const a = capture(48000, 1, tone(1000, 0.5)), b = capture(44100, 1, tone(1000, 0.5));
  assert.ok(a.every(f => f.length === 640) && b.every(f => f.length === 640));
  assert.equal(a.length, 25); assert.equal(b.length, 25, "16,000 samples per second whatever the device rate");
});

test("speech-band audio survives capture → relay → playback at the right level and pitch", () => {
  for (const [inRate, outRate] of [[48000, 48000], [44100, 48000], [48000, 44100]]) {
    const frames = capture(inRate, 1, tone(1000, 0.5)), { out } = play(outRate, frames, 0.8);
    const steady = out.slice(Math.round(outRate * 0.1), Math.round(outRate * 0.7));
    const level = measure(steady, outRate, 1000), wrong = measure(steady, outRate, 1100);
    assert.ok(Math.abs(level - 0.5) < 0.05, `1 kHz level ${level.toFixed(3)} (${inRate}→${outRate})`);
    assert.ok(wrong < 0.02, `no pitch shift (${wrong.toFixed(3)} at 1.1 kHz)`);
  }
});

test("frequencies above the relay's range are filtered instead of folding back as noise", () => {
  const frames = capture(48000, 1, tone(12000, 0.5)), { out } = play(48000, frames, 0.8);
  const steady = out.slice(4800, 33600);
  assert.ok(measure(steady, 48000, 4000) < 0.03, "12 kHz must not alias to 4 kHz"); // 16k − 12k = 4k
});

test("player waits for a small buffer, rides out gaps with silence, and drops old audio rather than drifting late", () => {
  const frames = capture(48000, 1, tone(500, 0.4));
  globalThis.sampleRate = 48000; const p = new Player(), block = () => { const b = new Float32Array(128); p.process([], [[b]]); return b; };
  p.push(frames[0]); assert.ok(block().every(v => v === 0), "40 ms buffered is below the 100 ms start threshold: silence");
  p.push(frames[1]); p.push(frames[2]); assert.ok(block().some(v => v !== 0), "plays once 120 ms is buffered");
  for (let i = 0; i < 60; i++) block(); assert.ok(p.underruns >= 1 && block().every(v => v === 0), "silence on underrun, then waits to re-buffer");
  for (let i = 0; i < 12; i++) p.push(frames[i]); // 480 ms arrive at once after a stall
  assert.equal(p.drops, 1, "one catch-up trim"); assert.equal(p.count, 1600 + 3 * 640, "trimmed to 100 ms, then the 3 later frames were kept");
});
