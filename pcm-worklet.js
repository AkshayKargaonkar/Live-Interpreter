// AudioWorklet: mixes all input channels to mono, downsamples to 16 kHz,
// converts to 16-bit PCM and posts ~100 ms chunks (1600 samples) to the panel.
class PcmCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;   // e.g. 48000/16000 = 3
    this.pos = 0;
    this.acc = 0;
    this.cnt = 0;
    this.chunk = new Int16Array(1600);
    this.n = 0;
    this.sumSq = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const ch = input.length;
    const len = input[0].length;

    for (let i = 0; i < len; i++) {
      let s = 0;
      for (let c = 0; c < ch; c++) s += input[c][i];
      s /= ch;
      // box-filter decimation (cheap anti-aliasing)
      this.acc += s;
      this.cnt++;
      this.pos += 1;
      if (this.pos >= this.ratio) {
        this.pos -= this.ratio;
        let v = this.acc / this.cnt;
        this.acc = 0;
        this.cnt = 0;
        if (v > 1) v = 1; else if (v < -1) v = -1;
        this.sumSq += v * v;
        this.chunk[this.n++] = v < 0 ? v * 0x8000 : v * 0x7fff;
        if (this.n === this.chunk.length) {
          const rms = Math.sqrt(this.sumSq / this.n);
          const out = this.chunk.slice(0);
          this.port.postMessage({ pcm: out.buffer, rms }, [out.buffer]);
          this.n = 0;
          this.sumSq = 0;
        }
      }
    }
    return true;
  }
}

registerProcessor('pcm-capture', PcmCapture);
