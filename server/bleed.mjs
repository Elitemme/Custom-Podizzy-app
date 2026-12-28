// Finds the moments where one person's microphone is only picking up somebody else (their voice coming out of this
// person's speakers), so the final mix can turn that microphone down instead of playing the same voice twice.
//
// For each pair of tracks, in 8-second blocks on the shared timeline:
//  1. a whitened cross-correlation looks for a copy of A's voice inside B's track, up to MAX_LAG later (the copy is late
//     by the call's delay, which changes during a session, hence the blocks);
//  2. if there is one, its loudness relative to the original is measured from the quietest matching frames;
//  3. a 10 ms frame of B no louder than that expected copy is only bleed; anything louder is B talking, and is kept.
// Bleed underneath someone who is talking at the same time is left alone: that is the echo canceller's job.

export const FRAMES_PER_SECOND = 100;
const RATE = 8000, FRAME = RATE / FRAMES_PER_SECOND, SIZE = 65536, BLOCK = 64000, MIN_LAG = -240, MAX_LAG = 8000;
const PEAK = 9, MARGIN = Math.pow(10, 0.7), FLOOR = 1e-9, BLEED_GAIN = Math.pow(10, -36 / 20);
// Bleed is always quieter than its original. This also means a sound two microphones hear equally (a clap) is never removed from both.
const LOUDEST = 0.7;

const COS = new Float64Array(SIZE / 2), SIN = new Float64Array(SIZE / 2);
for (let i = 0; i < SIZE / 2; i++) { COS[i] = Math.cos(2 * Math.PI * i / SIZE); SIN[i] = Math.sin(2 * Math.PI * i / SIZE); }
/** In-place forward FFT of SIZE points. */
function fft(re, im) {
  for (let i = 1, j = 0; i < SIZE; i++) {
    let bit = SIZE >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= SIZE; len <<= 1) {
    const half = len >> 1, step = SIZE / len;
    for (let i = 0; i < SIZE; i += len) for (let k = 0; k < half; k++) {
      const c = COS[k * step], s = -SIN[k * step], a = i + k, b = a + half, xr = re[b] * c - im[b] * s, xi = re[b] * s + im[b] * c;
      re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
    }
  }
}
const LOW = Math.round(200 * SIZE / RATE), HIGH = Math.round(3400 * SIZE / RATE);
/** Unit-magnitude spectrum of the speech band. */
function whiten(samples, from) {
  const re = new Float64Array(SIZE), im = new Float64Array(SIZE); let energy = 0;
  for (let i = 0; i < BLOCK; i++) { const v = samples[from + i] ?? 0; re[i] = v; energy += v * v; }
  if (energy / BLOCK < 1e-8) return null; // silence
  fft(re, im);
  let loudest = 0; for (let i = LOW; i <= HIGH; i++) loudest = Math.max(loudest, Math.hypot(re[i], im[i]));
  let used = 0;
  for (let i = LOW; i <= HIGH; i++) { const m = Math.hypot(re[i], im[i]); if (m > loudest * 0.004) { re[i] /= m; im[i] /= m; used++; } else re[i] = im[i] = 0; }
  if (used < (HIGH - LOW) * 0.1) return null; // a hum or a tone, not a voice: nothing reliable to compare
  return { re, im };
}
/** Delays (samples at RATE) at which A's voice appears inside B: normally one, two or three if the call's delay changed; none without a copy. */
function findCopies(a, b) {
  const re = new Float64Array(SIZE), im = new Float64Array(SIZE);
  // The inverse transform is a forward transform of the conjugate; the result is real, so its sign conventions cancel out.
  for (let i = LOW; i <= HIGH; i++) { re[i] = b.re[i] * a.re[i] + b.im[i] * a.im[i]; im[i] = -(b.im[i] * a.re[i] - b.re[i] * a.im[i]); }
  fft(re, im);
  const strength = new Float32Array(MAX_LAG - MIN_LAG + 1); let sum = 0;
  for (let i = 0; i < strength.length; i++) { const v = Math.abs(re[(i + MIN_LAG + SIZE) % SIZE]); strength[i] = v; sum += v * v; }
  const needed = PEAK * Math.sqrt(sum / strength.length), lags = []; let clarity = 0;
  while (lags.length < 3) {
    let at = 0; for (let i = 1; i < strength.length; i++) if (strength[i] > strength[at]) at = i;
    if (strength[at] <= needed) break;
    clarity ||= strength[at]; lags.push(at + MIN_LAG); strength.fill(0, Math.max(0, at - 2 * FRAME), at + 2 * FRAME);
  }
  return { lags, clarity };
}
/** Power per 10 ms frame. */
function framePower(samples) {
  const out = new Float32Array(Math.ceil(samples.length / FRAME));
  for (let f = 0; f < out.length; f++) { let p = 0; for (let i = f * FRAME, end = Math.min(samples.length, i + FRAME); i < end; i++) p += samples[i] * samples[i]; out[f] = p / FRAME; }
  return out;
}

/** For each second of the block, the delays that fit, and how well (0–1): how closely B's loudness follows A's at each one. */
function fittingLags(a, b, lags, first, last) {
  const chosen = [];
  for (let from = first; from < last; from += FRAMES_PER_SECOND) {
    const to = Math.min(last, from + FRAMES_PER_SECOND), n = to - from;
    const fits = lags.map(lag => {
      const shift = Math.round(lag / FRAME); let ma = 0, mb = 0, ab = 0, aa = 0, bb = 0;
      for (let f = from; f < to; f++) { ma += Math.sqrt(a[f - shift] ?? 0) / n; mb += Math.sqrt(b[f] ?? 0) / n; }
      for (let f = from; f < to; f++) { const x = Math.sqrt(a[f - shift] ?? 0) - ma, y = Math.sqrt(b[f] ?? 0) - mb; ab += x * y; aa += x * x; bb += y * y; }
      return aa && bb ? ab / Math.sqrt(aa * bb) : 0;
    }), best = Math.max(...fits);
    chosen.push({ lags: lags.filter((_, i) => fits[i] >= best - 0.15), fit: best });
  }
  return chosen;
}

/**
 * voices: one Float32Array per person, 8 kHz, all on the same timeline.
 * Returns, per person, a gain for every 10 ms (1 = leave alone) and how many seconds were only bleed.
 */
export function findBleed(voices, onProgress = () => {}) {
  const power = voices.map(framePower), frames = Math.max(0, ...power.map(p => p.length)), only = voices.map(() => new Uint8Array(frames));
  const blocks = Math.ceil(frames * FRAME / BLOCK), perBlock = BLOCK / FRAME;
  for (let block = 0; block < blocks && voices.length > 1; block++) {
    const spectra = voices.map(v => whiten(v, block * BLOCK)), first = block * perBlock, last = Math.min(frames, first + perBlock), expected = voices.map(() => null);
    const copies = voices.map((_, a) => voices.map((_, b) => a !== b && spectra[a] && spectra[b] ? findCopies(spectra[a], spectra[b]) : { lags: [], clarity: 0 }));
    for (let a = 0; a < voices.length; a++) for (let b = 0; b < voices.length; b++) {
      // A much clearer match the other way round means B's voice is the one leaking, and this match is only a side effect.
      const { lags, clarity } = copies[a][b]; if (!lags.length || clarity < copies[b][a].clarity / 2) continue;
      // A's loudness as heard by B: delayed, with a little spread and a decaying tail for the room.
      const heard = new Float32Array(last - first), direct = new Uint8Array(last - first); let tail = 0, peak = 0;
      const fitting = fittingLags(power[a], power[b], lags, first, last);
      for (let f = first - 30; f < last; f++) {
        let p = 0; for (const lag of fitting[Math.floor(Math.max(0, f - first) / FRAMES_PER_SECOND)]?.lags ?? lags) { const at = Math.round(f - lag / FRAME); for (let d = -2; d <= 2; d++) p = Math.max(p, power[a][at + d] ?? 0); }
        tail = Math.max(p, tail * 0.87); if (f >= first) { heard[f - first] = tail; direct[f - first] = p >= tail ? 1 : 0; if (tail > peak) peak = tail; }
      }
      const ratios = []; for (let f = first; f < last; f++) if (direct[f - first] && heard[f - first] > peak * 0.01) ratios.push((power[b][f] ?? 0) / heard[f - first]);
      if (ratios.length < 20) continue;
      ratios.sort((x, y) => x - y);
      const loss = ratios[Math.floor(ratios.length * 0.2)];
      if (loss > LOUDEST) continue; // as loud as the original: B is the one talking, or it can't be told apart
      const sum = expected[b] ||= new Float32Array(last - first);
      fitting.forEach(({ fit }, second) => {
        // The call's automatic volume can make the copy louder for a while. A second that rises and falls exactly with A's voice is still bleed.
        const from = second * FRAMES_PER_SECOND, to = Math.min(sum.length, from + FRAMES_PER_SECOND); let local = loss;
        if (fit > 0.8) { const here = []; for (let i = from; i < to; i++) if (heard[i] > peak * 0.01) here.push((power[b][first + i] ?? 0) / heard[i]); here.sort((x, y) => x - y); local = Math.max(loss, here[here.length >> 1] ?? 0); }
        for (let i = from; i < to; i++) sum[i] += heard[i] * Math.min(LOUDEST, local * MARGIN);
      });
    }
    for (let b = 0; b < voices.length; b++) if (expected[b]) for (let f = first; f < last; f++) if ((power[b][f] ?? 0) <= expected[b][f - first] + FLOOR) only[b][f] = 1;
    onProgress((block + 1) / blocks);
  }
  return only.map(flags => {
    // Bleed flickers around the threshold; real speech lasts. Ignore gaps under 60 ms, then keep 60 ms before and 120 ms after speech.
    const talk = Uint8Array.from(flags, v => v ? 0 : 1), keep = new Uint8Array(frames);
    for (let f = 0; f < frames;) { let end = f; while (end < frames && talk[end]) end++; if (end - f >= 6) keep.fill(1, Math.max(0, f - 6), Math.min(frames, end + 12)); f = end + 1; }
    let bleed = 0; const gain = new Float32Array(frames); for (let f = 0; f < frames; f++) { gain[f] = keep[f] ? 1 : BLEED_GAIN; bleed += keep[f] ? 0 : 1; }
    return { gain, seconds: bleed / FRAMES_PER_SECOND };
  });
}
