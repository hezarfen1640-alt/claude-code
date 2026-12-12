// Performans ölçümleri: 0-100 km/s, 80-120 (ara hızlanma), 100-0 fren mesafesi,
// 402 m (çeyrek mil) süresi ve çıkış hızı, azami hız, en büyük ivme/fren/yanal g, yol.
// Sürüşte Togg hızından (kamera) ya da füzyon hızından; garajda sanal hızdan.

const KEY = 'togg-v8-perf';

export class PerfMeter {
  constructor() {
    this.best = this.load();
    this.reset();
  }

  load() {
    try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (_) { return {}; }
  }
  save() { try { localStorage.setItem(KEY, JSON.stringify(this.best)); } catch (_) {} }

  reset() {
    this.cur = { t0100: null, t80120: null, d1000: null, q: null, qv: null, vmax: 0, gAcc: 0, gBrk: 0, gLat: 0, dist: 0 };
    this.run = null;       // 0-100 / 402 m denemesi {t, d}
    this.mid = null;       // 80-120
    this.brk = null;       // 100-0 {d}
    this.prevV = 0;
  }

  clearBest() { this.best = {}; this.save(); }

  /** dt sn, kmh, aLon/aLat m/s² */
  update(t, dt, kmh, aLon, aLat) {
    const c = this.cur, v = kmh / 3.6;
    c.dist += v * dt;
    c.vmax = Math.max(c.vmax, kmh);
    if (kmh > 3) {
      c.gAcc = Math.max(c.gAcc, aLon / 9.81);
      c.gBrk = Math.max(c.gBrk, -aLon / 9.81);
      c.gLat = Math.max(c.gLat, Math.abs(aLat) / 9.81);
    }
    // 0-100 ve 402 m: dururken başlar, ilk harekette saat çalışır
    if (kmh < 1) this.run = { armed: true };
    else if (this.run && this.run.armed && kmh >= 1) this.run = { t, d: 0 };
    if (this.run && this.run.t != null) {
      this.run.d += v * dt;
      const el = t - this.run.t;
      if (kmh >= 100 && c.t0100 == null && !this.run.done100) { c.t0100 = el; this.run.done100 = true; this.keepBest('t0100', el, true); }
      if (this.run.d >= 402.3 && !this.run.doneQ) { c.q = el; c.qv = kmh; this.run.doneQ = true; this.keepBest('q', el, true); this.keepBest('qv', kmh, false); }
      if (aLon < -1.5 || el > 60) this.run = null;      // fren: deneme bitti
    }
    // 80-120
    if (kmh < 80) this.mid = { armed: true };
    else if (this.mid && this.mid.armed && kmh >= 80) this.mid = { t };
    if (this.mid && this.mid.t != null && kmh >= 120) { c.t80120 = t - this.mid.t; this.keepBest('t80120', c.t80120, true); this.mid = null; }
    // 100-0 fren mesafesi
    if (this.prevV >= 100 && kmh < 100 && aLon < -1) this.brk = { d: 0 };
    if (this.brk) {
      this.brk.d += v * dt;
      if (kmh < 1) { c.d1000 = this.brk.d; this.keepBest('d1000', this.brk.d, true); this.brk = null; }
      else if (aLon > 0.5) this.brk = null;
    }
    this.prevV = kmh;
    this.keepBest('vmax', c.vmax, false);
  }

  keepBest(k, v, lower) {
    const b = this.best[k];
    if (b == null || (lower ? v < b : v > b)) { this.best[k] = v; this.save(); }
  }
}
