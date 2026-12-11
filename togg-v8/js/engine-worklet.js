import { EngineDSP } from './engine-dsp.js';

class V8Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.dsp = new EngineDSP(sampleRate);
    this.port.onmessage = (e) => this.dsp.set(e.data);
  }
  process(_inputs, outputs) {
    const out = outputs[0];
    this.dsp.process(out[0], out[1] || null);
    return true;
  }
}

registerProcessor('v8-engine', V8Processor);
