/* global AudioWorkletProcessor, registerProcessor, sampleRate */
'use strict';

// The input is mixed to mono by the node. Integrate exact sample intervals
// even on 44.1 kHz hardware, and leave the output silent (no mic monitoring).
class VoicePCM extends AudioWorkletProcessor {
  constructor({ processorOptions: { rate, limit } }) {
    super();
    this.rate = rate;
    this.left = limit;
    this.weight = sampleRate;
    this.sum = 0;
    this.block = new DataView(new ArrayBuffer((rate / 10) * 2));
    this.offset = 0;
    this.port.onmessage = () => this.flush(true);
  }

  flush(done) {
    if (!this.block) return;
    const buffer = this.block.buffer;
    this.port.postMessage({ buffer, length: this.offset, done }, [buffer]);
    this.block = done ? null : new DataView(new ArrayBuffer((this.rate / 10) * 2));
    this.offset = 0;
  }

  process(inputs, outputs) {
    if (!this.block) return false;
    // Firefox can omit a silent input block entirely. The zero-filled
    // output preserves pauses and keeps the timer on the audio clock.
    const mono = inputs[0][0] || outputs[0][0];
    for (let i = 0; i < mono.length; i++) {
      let span = this.rate;
      while (span > 0) {
        const weight = Math.min(span, this.weight);
        this.sum += weight * mono[i];
        span -= weight;
        this.weight -= weight;
        if (this.weight) continue;
        const value = Math.round((this.sum / sampleRate) * 32768);
        this.block.setInt16(this.offset, Math.max(-32768, Math.min(32767, value)), true);
        this.offset += 2;
        this.weight = sampleRate;
        this.sum = 0;
        if (!--this.left) {
          this.flush(true);
          return false;
        }
        if (this.offset === this.block.byteLength) this.flush(false);
      }
    }
    return true;
  }
}
registerProcessor('voice-pcm', VoicePCM);
