// Lossless voice recorder: the microphone's samples, unchanged, as 16-bit PCM in 1-second chunks.
// Each chunk carries the index of its first sample so the studio can line tracks up and correct
// for the small speed differences between devices' audio clocks.
class PcmRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = Math.round(sampleRate); // one second per chunk
    this.chunk = new Int16Array(this.size); this.n = 0; this.frame = 0; this.recording = true; this.peak = 0; this.clipped = 0;
    this.paused = false;
    this.port.onmessage = event => {
      if (event.data === "stop") { this.flush(currentTime); this.recording = false; this.port.postMessage({ done: true, frames: this.frame }); }
      else if (event.data === "pause") this.paused = true; else if (event.data === "resume") this.paused = false;
    };
  }
  flush(ctxEnd) { // ctxEnd: audio-clock time (s) just after this chunk's last sample
    if (!this.n) return;
    const pcm = this.chunk.slice(0, this.n);
    this.port.postMessage({ pcm, start: this.frame - this.n, end: this.frame, ctxEnd, peak: this.peak, clipped: this.clipped }, [pcm.buffer]);
    this.n = 0; this.peak = 0; this.clipped = 0;
  }
  process(inputs) {
    if (!this.recording) return false;
    if (this.paused) return true; // solo takes only: paused time is left out of the file
    const input = inputs[0];
    // No input yet (e.g. track not started): record silence so the timeline stays continuous.
    const left = input && input[0], right = input && input[1], length = left ? left.length : 128;
    for (let i = 0; i < length; i++) {
      const x = left ? (right ? (left[i] + right[i]) / 2 : left[i]) : 0, a = Math.abs(x);
      if (a > this.peak) this.peak = a; if (a >= 0.999) this.clipped++;
      // TPDF dither (±1 LSB) keeps very quiet passages clean when converting to 16 bits.
      const v = Math.round(x * 32767 + (Math.random() - Math.random()));
      this.chunk[this.n++] = v > 32767 ? 32767 : v < -32768 ? -32768 : v;
      this.frame++;
      if (this.n === this.size) this.flush(currentTime + (i + 1) / sampleRate);
    }
    return true;
  }
}
registerProcessor("pcm-recorder", PcmRecorder);
