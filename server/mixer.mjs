import { closeSync, fstatSync, openSync, readSync, writeSync } from "node:fs";
import { FRAMES_PER_SECOND, findBleed } from "./bleed.mjs";

// Builds final-mix.wav from each person's lossless -voice.wav track:
//  1. timing: each track's sample index is mapped to the host clock with a straight-line fit of its
//     checkpoints, which corrects both the start offset and the device's audio-clock drift;
//  2. every track is resampled onto one shared 48 kHz timeline (cubic interpolation);
//  3. a microphone that is only picking up someone else's voice from its owner's speakers is turned
//     down (see bleed.mjs), so nobody is heard twice when a guest doesn't wear headphones;
//  4. a 70 Hz high-pass removes rumble, each voice is brought to the same loudness, and a gentle
//     downward expander lowers background noise between phrases;
//  5. the sum goes through a 5 ms look-ahead limiter so it never clips (−1 dBFS ceiling).

export const OUT_RATE = 48000;
const TARGET_DB = -20, CEILING = Math.pow(10, -1 / 20);

export function readWavInfo(path) {
  const fd = openSync(path, "r");
  try {
    const size = fstatSync(fd).size, head = Buffer.alloc(Math.min(size, 4096)); readSync(fd, head, 0, head.length, 0);
    if (head.toString("ascii", 0, 4) !== "RIFF" || head.toString("ascii", 8, 12) !== "WAVE") throw new Error("not a WAV file");
    let offset = 12, rate = 0, channels = 0, bits = 0;
    while (offset + 8 <= head.length) {
      const id = head.toString("ascii", offset, offset + 4), length = head.readUInt32LE(offset + 4);
      if (id === "fmt ") { channels = head.readUInt16LE(offset + 10); rate = head.readUInt32LE(offset + 12); bits = head.readUInt16LE(offset + 22); }
      if (id === "data") {
        if (bits !== 16 || !rate || !channels) throw new Error("unsupported WAV format");
        // An unfinished upload may still have a zero size in the header: use what is on disk.
        const dataOffset = offset + 8, bytes = length && dataOffset + length <= size ? length : size - dataOffset;
        return { rate, channels, dataOffset, frames: Math.floor(bytes / (2 * channels)) };
      }
      offset += 8 + length + (length & 1);
    }
    throw new Error("WAV data not found");
  } finally { closeSync(fd); }
}

/**
 * Fits host-clock time (ms) = a + b × sampleIndex.
 * The rate b comes from precise audio-clock checkpoints (tc) when the browser provides them; otherwise from arrival
 * times (t). The start a always comes from arrival times (median), which carry no device-latency bias.
 */
export function fitTiming(points, rate, fallbackStart = 0) {
  const nominal = 1000 / rate, precise = points.filter(p => Number.isFinite(p.frame) && Number.isFinite(p.tc) && Number.isFinite(p.t));
  if (precise.length >= 3) {
    const slope = fitTiming(precise.map(p => ({ frame: p.frame, t: p.tc })), rate);
    if (slope.ppm !== 0 || slope.points >= 3) {
      const starts = precise.map(p => p.t - slope.b * p.frame).sort((x, y) => x - y);
      return { a: starts[Math.floor(starts.length / 2)], b: slope.b, ppm: slope.ppm, points: precise.length };
    }
  }
  let use = points.filter(p => Number.isFinite(p.frame) && Number.isFinite(p.t));
  if (use.length < 2) return { a: use.length ? use[0].t - nominal * use[0].frame : fallbackStart, b: nominal, ppm: 0, points: use.length };
  let a = 0, b = nominal;
  for (let round = 0; round < 3; round++) {
    const n = use.length, mf = use.reduce((s, p) => s + p.frame, 0) / n, mt = use.reduce((s, p) => s + p.t, 0) / n;
    let num = 0, den = 0; for (const p of use) { num += (p.frame - mf) * (p.t - mt); den += (p.frame - mf) ** 2; }
    b = den ? num / den : nominal; a = mt - b * mf;
    const residuals = use.map(p => p.t - (a + b * p.frame)), sorted = residuals.map(Math.abs).sort((x, y) => x - y), mad = sorted[Math.floor(sorted.length / 2)];
    const keep = use.filter((p, i) => Math.abs(residuals[i]) <= Math.max(8, 4 * mad));
    if (keep.length === use.length || keep.length < 2) break; use = keep;
  }
  let ppm = (b / nominal - 1) * 1e6;
  if (!Number.isFinite(ppm) || Math.abs(ppm) > 1000) { // implausible: keep the nominal rate, fit only the start
    b = nominal; const starts = use.map(p => p.t - b * p.frame).sort((x, y) => x - y); a = starts[Math.floor(starts.length / 2)]; ppm = 0;
  }
  return { a, b, ppm, points: use.length };
}

export class Biquad {
  static highpass(cutoff, rate, q = Math.SQRT1_2) { const w = 2 * Math.PI * cutoff / rate, c = Math.cos(w), al = Math.sin(w) / (2 * q), a0 = 1 + al; return new Biquad((1 + c) / 2 / a0, -(1 + c) / a0, (1 + c) / 2 / a0, -2 * c / a0, (1 - al) / a0); }
  constructor(b0, b1, b2, a1, a2) { Object.assign(this, { b0, b1, b2, a1, a2, x1: 0, x2: 0, y1: 0, y2: 0 }); }
  run(x) { const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2; this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y; return y; }
}

/** Gentle downward expander: lowers noise and speaker bleed between words by up to 12 dB, never cuts speech. */
export class Expander {
  constructor(rate, thresholdDb = TARGET_DB - 22, rangeDb = 12) { this.env = 0; this.gain = 1; this.att = Math.exp(-1 / (0.001 * rate)); this.rel = Math.exp(-1 / (0.12 * rate)); this.open = Math.exp(-1 / (0.005 * rate)); this.close = Math.exp(-1 / (0.06 * rate)); this.threshold = thresholdDb; this.range = rangeDb; }
  run(x) {
    const a = Math.abs(x); this.env = a > this.env ? this.att * this.env + (1 - this.att) * a : this.rel * this.env + (1 - this.rel) * a;
    const below = this.threshold - 20 * Math.log10(this.env + 1e-9), target = below > 0 ? Math.pow(10, -Math.min(this.range, below) / 20) : 1;
    const k = target > this.gain ? this.open : this.close; this.gain = k * this.gain + (1 - k) * target; return x * this.gain;
  }
}

/** Look-ahead peak limiter: output is delayed by `lookahead` samples and never exceeds the ceiling. */
export class Limiter {
  constructor(rate, ceiling = CEILING, lookahead = Math.round(0.005 * rate)) {
    this.ceiling = ceiling; this.L = lookahead; this.delay = new Float32Array(lookahead + 1); this.pos = 0; this.gain = 1;
    this.queue = []; this.index = 0; this.attack = Math.exp(-1 / Math.max(1, lookahead / 5)); this.release = Math.exp(-1 / (0.1 * rate));
  }
  push(x) {
    const need = Math.min(1, this.ceiling / Math.max(Math.abs(x), 1e-9)), i = this.index++;
    while (this.queue.length && this.queue[this.queue.length - 1][1] >= need) this.queue.pop();
    this.queue.push([i, need]); while (this.queue[0][0] <= i - this.delay.length) this.queue.shift();
    const target = this.queue[0][1];
    this.gain = target < this.gain ? this.attack * this.gain + (1 - this.attack) * target : this.release * this.gain + (1 - this.release) * target;
    const out = this.delay[this.pos]; this.delay[this.pos] = x; this.pos = (this.pos + 1) % this.delay.length;
    const y = out * Math.min(this.gain, 1); return y > this.ceiling ? this.ceiling : y < -this.ceiling ? -this.ceiling : y;
  }
}

function reader(path) {
  const info = readWavInfo(path), fd = openSync(path, "r");
  return { info, fd, read(from, count) { // mono float samples [from, from+count); zeros outside the file
    const out = new Float32Array(count), start = Math.max(0, from), end = Math.min(info.frames, from + count);
    if (end > start) {
      const bytes = (end - start) * 2 * info.channels, buffer = Buffer.alloc(bytes); readSync(fd, buffer, 0, bytes, info.dataOffset + start * 2 * info.channels);
      for (let i = 0; i < end - start; i++) { let v = 0; for (let c = 0; c < info.channels; c++) v += buffer.readInt16LE((i * info.channels + c) * 2); out[start - from + i] = v / info.channels / 32768; }
    }
    return out;
  }, close() { closeSync(fd); } };
}

/** Speech loudness of a track in dBFS (mean power of 50 ms windows above a relative gate), after a 70 Hz high-pass.
 *  counts(sample) can leave out moments that aren't this person talking. */
export function measureLevel(src, counts = () => true) {
  const hp = Biquad.highpass(70, src.info.rate), win = Math.round(src.info.rate * 0.05), powers = [];
  let acc = 0, n = 0, at = 0;
  for (let from = 0; from < src.info.frames; from += src.info.rate) {
    const block = src.read(from, Math.min(src.info.rate, src.info.frames - from));
    for (const x of block) { const y = hp.run(x); acc += y * y; if (++n === win) { if (counts(at)) powers.push(acc / win); acc = 0; n = 0; } at++; }
  }
  if (!powers.length) return null;
  const sorted = [...powers].sort((x, y) => x - y), p95 = sorted[Math.floor(sorted.length * 0.95)], gate = Math.max(Math.pow(10, -55 / 10), p95 * Math.pow(10, -25 / 10));
  const active = powers.filter(p => p >= gate);
  return active.length ? 10 * Math.log10(active.reduce((s, p) => s + p, 0) / active.length) : null;
}

export function wavHeader16(dataBytes, rate, channels = 1) {
  const b = Buffer.alloc(44); b.write("RIFF", 0); b.writeUInt32LE(Math.min(0xffffffff, 36 + dataBytes), 4); b.write("WAVE", 8); b.write("fmt ", 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(channels, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * channels * 2, 28); b.writeUInt16LE(channels * 2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(Math.min(0xffffffff, dataBytes), 40); return b;
}

/** Samples of one track on the shared timeline: `len` samples from output sample n0. Null outside the track. */
function onTimeline(s, T0, n0, len) {
  // Position (in this track's samples) of output sample n: (T0 + n·msPerOut − a) / b
  const msPerOut = 1000 / OUT_RATE, s0 = (T0 + n0 * msPerOut - s.fit.a) / s.fit.b, step = msPerOut / s.fit.b, first = Math.floor(s0) - 1, last = Math.floor(s0 + step * (len - 1)) + 3;
  if (last < 0 || first >= s.src.info.frames) return null;
  const data = s.src.read(first, last - first + 1), out = new Float32Array(len);
  for (let k = 0; k < len; k++) {
    const pos = s0 + step * k, i = Math.floor(pos), t = pos - i, j = i - first;
    const x0 = data[j - 1] ?? 0, x1 = data[j] ?? 0, x2 = data[j + 1] ?? 0, x3 = data[j + 2] ?? 0;
    out[k] = x1 + 0.5 * t * (x2 - x0 + t * (2 * x0 - 5 * x1 + 4 * x2 - x3 + t * (3 * (x1 - x2) + x3 - x0)));
  }
  return out;
}
/** A whole track at 8 kHz on the shared timeline, for finding bleed. */
function voiceAt8k(s, T0, total) {
  const out = new Float32Array(Math.ceil(total / 6)), hp = Biquad.highpass(70, OUT_RATE);
  for (let n0 = 0; n0 < total; n0 += OUT_RATE) {
    const block = onTimeline(s, T0, n0, OUT_RATE); if (!block) continue;
    for (let k = 0; k < OUT_RATE; k++) { const i = Math.floor((n0 + k) / 6); if (i < out.length) out[i] += hp.run(block[k]) / 6; }
  }
  return out;
}

/**
 * tracks: [{ name, path, points: [{frame, t}], startedAt }]  →  writes outPath (mono 48 kHz 16-bit WAV).
 * Returns the timeline start (host-clock ms), duration and per-track details.
 */
export function mixTracks({ tracks, outPath, onProgress = () => {}, leveling = true, expander = true, bleed = true }) {
  const sources = tracks.map(t => { const src = reader(t.path), fit = fitTiming(t.points || [], src.info.rate, t.startedAt ?? 0); return { ...t, src, fit, start: fit.a, end: fit.a + fit.b * src.info.frames }; });
  try {
    const usable = sources.filter(s => s.src.info.frames > 0); if (!usable.length) throw new Error("No recorded voice tracks to mix.");
    const T0 = Math.min(...usable.map(s => s.start)), T1 = Math.max(...usable.map(s => s.end)), total = Math.max(0, Math.round((T1 - T0) * OUT_RATE / 1000));
    if (bleed && usable.length > 1) findBleed(usable.map(s => voiceAt8k(s, T0, total)), p => onProgress(p * 0.3)).forEach((found, i) => { usable[i].bleed = found; });
    const share = bleed && usable.length > 1 ? 0.3 : 0;
    for (const s of usable) {
      // Loudness is this person's own voice only; otherwise a mic full of bleed would be turned up.
      s.level = measureLevel(s.src, s.bleed ? at => (s.bleed.gain[Math.floor((s.fit.a + s.fit.b * at - T0) * FRAMES_PER_SECOND / 1000)] ?? 1) === 1 : undefined);
      s.gainDb = leveling && s.level !== null ? Math.max(-24, Math.min(24, TARGET_DB - s.level)) : 0; s.gain = Math.pow(10, s.gainDb / 20); s.hp = Biquad.highpass(70, OUT_RATE); s.exp = expander ? new Expander(OUT_RATE) : null; s.duck = 1;
    }
    const smooth = 1 - Math.exp(-1 / (0.008 * OUT_RATE)), perFrame = OUT_RATE / FRAMES_PER_SECOND;
    const limiter = new Limiter(OUT_RATE), fd = openSync(outPath, "w"), B = OUT_RATE;
    try {
      writeSync(fd, wavHeader16(0, OUT_RATE)); let written = 0;
      const emit = block => { const out = Buffer.alloc(block.length * 2); for (let i = 0; i < block.length; i++) { const v = Math.round(block[i] * 32767 + Math.random() - Math.random()); out.writeInt16LE(v > 32767 ? 32767 : v < -32768 ? -32768 : v, i * 2); } writeSync(fd, out); written += block.length; };
      for (let n0 = 0; n0 < total + limiter.L; n0 += B) {
        const len = Math.min(B, total + limiter.L - n0), mix = new Float32Array(len);
        for (const s of usable) {
          const data = onTimeline(s, T0, n0, len);
          if (!data) { for (let k = 0; k < len; k++) { s.hp.run(0); s.exp?.run(0); } continue; }
          for (let k = 0; k < len; k++) {
            let y = s.hp.run(data[k]) * s.gain; if (s.exp) y = s.exp.run(y);
            if (s.bleed) { s.duck += smooth * ((s.bleed.gain[Math.floor((n0 + k) / perFrame)] ?? 1) - s.duck); y *= s.duck; }
            mix[k] += y;
          }
        }
        const out = new Float32Array(len); for (let k = 0; k < len; k++) out[k] = limiter.push(mix[k]);
        // The limiter delays by L samples: drop the first L outputs so the file lines up with the timeline.
        emit(n0 === 0 ? out.subarray(Math.min(limiter.L, len)) : out);
        onProgress(Math.min(1, share + (1 - share) * (n0 + len) / (total + limiter.L)));
      }
      writeSync(fd, wavHeader16(written * 2, OUT_RATE), 0, 44, 0);
      return { start: T0, duration: written / OUT_RATE, samples: written, tracks: usable.map(s => ({ name: s.name, file: s.file, offsetMs: Math.round(s.start - T0), driftPpm: Math.round(s.fit.ppm * 10) / 10, levelDb: s.level === null ? null : Math.round(s.level * 10) / 10, gainDb: Math.round(s.gainDb * 10) / 10, checkpoints: s.fit.points, bleedSeconds: Math.round((s.bleed?.seconds ?? 0) * 10) / 10 })) };
    } finally { closeSync(fd); }
  } finally { for (const s of sources) s.src.close(); }
}
