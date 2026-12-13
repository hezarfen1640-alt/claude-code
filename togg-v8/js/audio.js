// Ses çıkışı: AudioWorklet (düşük gecikme), desteklenmezse ScriptProcessor yedeği.
import { EngineDSP } from './engine-dsp.js';

export class EngineAudio {
  constructor() {
    this.ctx = null;
    this.node = null;
    this.send = () => {};
    this.real = new Set();   // gerçek kaydı yüklenmiş motorlar
  }

  async start() {
    if (this.ctx) {
      await this.ctx.resume();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    this.ctx = new AC({ latencyHint: 'interactive' });
    try {
      await this.ctx.audioWorklet.addModule(new URL('./engine-worklet.js', import.meta.url));
      this.node = new AudioWorkletNode(this.ctx, 'v8-engine', { outputChannelCount: [2] });
      this.send = (p) => this.node.port.postMessage(p);
      this.node.port.onmessage = (e) => { if (e.data.real) this.real.add(e.data.real); };
    } catch (err) {
      console.warn('AudioWorklet yok, ScriptProcessor kullanılıyor', err);
      const dsp = new EngineDSP(this.ctx.sampleRate);
      this.node = this.ctx.createScriptProcessor(512, 0, 2);
      this.node.onaudioprocess = (e) =>
        dsp.process(e.outputBuffer.getChannelData(0), e.outputBuffer.getChannelData(1));
      this.send = (p) => { dsp.set(p); if (p.realBank) this.real.add(p.realBank.id); };
    }
    this.node.connect(this.ctx.destination);
    await this.ctx.resume();
  }

  get latencyMs() {
    if (!this.ctx) return 0;
    return Math.round(((this.ctx.baseLatency || 0) + (this.ctx.outputLatency || 0)) * 1000);
  }
}
