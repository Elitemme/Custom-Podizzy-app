// Audio worklet for the studio's live-audio relay (used when a direct browser-to-browser call can't connect).
// relay-capture: microphone → 16 kHz mono → µ-law bytes in 40 ms frames (≈128 kbit/s), posted to the page.
// relay-player:  µ-law frames from one remote person → jitter buffer → the device's sample rate.
// This is a monitoring path for the conversation only; recordings are made separately at full quality.

const RELAY_RATE = 16000, FRAME = 640;
const MU_DECODE = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const u = ~i & 0xff, sign = u & 0x80, exponent = (u >> 4) & 7, mantissa = u & 0x0f;
  const magnitude = (((mantissa << 3) + 0x84) << exponent) - 0x84;
  MU_DECODE[i] = (sign ? -magnitude : magnitude) / 32768;
}
function muEncode(sample) {
  let s = Math.round(Math.max(-1, Math.min(1, sample)) * 32767);
  const sign = (s >> 8) & 0x80; if (sign) s = -s; if (s > 32635) s = 32635; s += 0x84;
  let exponent = 7; for (let mask = 0x4000; (s & mask) === 0 && exponent > 0; exponent--, mask >>= 1);
  return ~(sign | (exponent << 4) | ((s >> (exponent + 3)) & 0x0f)) & 0xff;
}
class Biquad { // low-pass section (RBJ cookbook)
  constructor(cutoff, rate, q) { const w = 2 * Math.PI * cutoff / rate, c = Math.cos(w), alpha = Math.sin(w) / (2 * q), a0 = 1 + alpha; this.b0 = (1 - c) / 2 / a0; this.b1 = (1 - c) / a0; this.b2 = this.b0; this.a1 = -2 * c / a0; this.a2 = (1 - alpha) / a0; this.x1 = this.x2 = this.y1 = this.y2 = 0; }
  run(x) { const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2; this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y; return y; }
}

class RelayCapture extends AudioWorkletProcessor {
  constructor() {
    super(); this.step = sampleRate / RELAY_RATE; this.t = 0; this.prev = 0;
    // 4th-order Butterworth anti-alias filter at 7 kHz before dropping to 16 kHz.
    this.f1 = new Biquad(7000, sampleRate, 0.5412); this.f2 = new Biquad(7000, sampleRate, 1.3066);
    this.out = new Uint8Array(FRAME); this.n = 0;
  }
  process(inputs, outputs) {
    const input = inputs[0];
    if (input && input.length) {
      const left = input[0], right = input[1];
      for (let i = 0; i < left.length; i++) {
        const raw = right ? (left[i] + right[i]) / 2 : left[i], x = this.step > 1.0001 ? this.f2.run(this.f1.run(raw)) : raw;
        while (this.t < 1) {
          this.out[this.n++] = muEncode(this.prev + (x - this.prev) * this.t);
          if (this.n === FRAME) { this.port.postMessage(this.out, [this.out.buffer]); this.out = new Uint8Array(FRAME); this.n = 0; }
          this.t += this.step;
        }
        this.t -= 1; this.prev = x;
      }
    }
    if (outputs[0]) for (const channel of outputs[0]) channel.fill(0);
    return true;
  }
}

class RelayPlayer extends AudioWorkletProcessor {
  constructor() {
    super(); this.capacity = 32768; this.buffer = new Float32Array(this.capacity); this.read = 0; this.write = 0; this.count = 0;
    this.t = 0; this.step = RELAY_RATE / sampleRate; this.target = 1600; this.maxLag = 5600; // start after 100 ms; never fall more than 350 ms behind
    this.playing = false; this.underruns = 0; this.drops = 0; this.received = 0; this.lastReport = 0;
    this.port.onmessage = event => this.push(event.data);
  }
  push(frame) {
    const bytes = frame instanceof Uint8Array ? frame : new Uint8Array(frame);
    for (let i = 0; i < bytes.length; i++) {
      if (this.count === this.capacity) { this.read = (this.read + 1) % this.capacity; this.count--; }
      this.buffer[this.write] = MU_DECODE[bytes[i]]; this.write = (this.write + 1) % this.capacity; this.count++;
    }
    this.received += bytes.length;
    // Catch up after a network stall instead of letting the delay grow.
    if (this.count > this.maxLag) { const drop = this.count - this.target; this.read = (this.read + drop) % this.capacity; this.count -= drop; this.drops++; }
  }
  process(inputs, outputs) {
    const out = outputs[0] && outputs[0][0]; if (!out) return true;
    if (!this.playing && this.count >= this.target) this.playing = true;
    for (let i = 0; i < out.length; i++) {
      if (!this.playing) { out[i] = 0; continue; }
      if (this.count < 2) { this.playing = false; this.underruns++; out[i] = 0; continue; }
      const a = this.buffer[this.read], b = this.buffer[(this.read + 1) % this.capacity];
      out[i] = a + (b - a) * this.t;
      this.t += this.step;
      while (this.t >= 1) { this.t -= 1; this.read = (this.read + 1) % this.capacity; this.count--; }
    }
    for (let c = 1; c < outputs[0].length; c++) outputs[0][c].set(out);
    if (currentTime - this.lastReport >= 1) { this.lastReport = currentTime; this.port.postMessage({ buffered: this.count / RELAY_RATE, underruns: this.underruns, drops: this.drops, received: this.received }); }
    return true;
  }
}

registerProcessor("relay-capture", RelayCapture);
registerProcessor("relay-player", RelayPlayer);
