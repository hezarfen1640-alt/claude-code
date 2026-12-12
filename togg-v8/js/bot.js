// Kalibrasyon botu: GPS hızından "gerçek" ivmeyi hesaplar ve telefonun
// ivmeölçerini sürüş boyunca buna göre düzeltir.
//  - İleri/geri: GPS dv/dt  ≈ ölçek · ivmeölçer + sapma  (unutmalı en küçük kareler)
//  - Yanal:      GPS v · ω (yön değişimi) ≈ ±ölçek · ivmeölçer yanal  (yön işareti öğrenilir)
//  - Titreşim:   yol/tutucu titreşimi ölçülür; süzgeç ve ileri tahmin buna göre ayarlanır.

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

export class CalibrationBot {
  /** opts: {minScale, maxScale, signed} — kamera topu için geniş aralık ve öğrenilen yön */
  constructor(opts = {}) {
    this.minScale = opts.minScale ?? 0.75;
    this.maxScale = opts.maxScale ?? 1.3;
    this.signed = !!opts.signed;
    this.reset();
  }

  reset() {
    this.th = [1, 0];               // [ölçek, sapma]
    this.P = [[4, 0], [0, 1]];
    this.nL = 0;                    // ileri/geri ölçüm sayısı
    this.nR = 0;                    // kamera (Togg ekranı) referans ölçüm sayısı
    this.res = 0.25;                // kalan hata² (m/s²)² EMA
    this.latXY = 0; this.latXX = 0; this.latN = 0;
    this.hist = [];                 // [t, ileri, yanal]
    this.last = null;               // önceki GPS {t, v, h}
    this.lp = 0; this.vib = 0.02;   // titreşim (yüksek frekans enerjisi)
  }

  /** t: sn, aF: ileri ivme, aL: yanal ivme (ham, m/s²) */
  imu(t, aF, aL, dt) {
    this.hist.push([t, aF, aL]);
    while (this.hist.length && t - this.hist[0][0] > 5) this.hist.shift();
    if (dt > 0 && dt < 0.2) {
      this.lp += (aF - this.lp) * (1 - Math.exp(-dt / 0.25));
      const h = aF - this.lp;
      this.vib += (h * h - this.vib) * (1 - Math.exp(-dt / 2));
    }
  }

  /** İki zaman arasındaki ortalama ivme (GPS gecikmesine hizalı pencere) */
  mean(t0, t1) {
    let f = 0, l = 0, n = 0;
    for (const [t, a, b] of this.hist) if (t > t0 && t <= t1) { f += a; l += b; n++; }
    return n >= 5 ? [f / n, l / n] : null;
  }

  /** tMeas: GPS ölçümünün gerçek zamanı, v: m/s, heading: derece (yoksa null) */
  gps(tMeas, v, heading) {
    const prev = this.last;
    this.last = { t: tMeas, v, h: Number.isFinite(heading) ? heading : null };
    if (!prev) return;
    const dt = tMeas - prev.t;
    if (dt < 0.4 || dt > 3) return;
    const m = this.mean(prev.t, tMeas);
    if (!m) return;
    const [x, xl] = m;

    // ileri/geri: RLS, unutma katsayısı 0.99
    if (Math.max(v, prev.v) > 2) {
      this.fit(x, (v - prev.v) / dt, 0.99);
      this.nL++;
    }

    // yanal: merkezcil ivme = v · ω
    if (this.last.h != null && prev.h != null && v > 4 && prev.v > 4) {
      const dh = ((this.last.h - prev.h + 540) % 360) - 180;
      const yl = 0.5 * (v + prev.v) * (dh * Math.PI / 180) / dt; // sağa dönüş +
      if (Math.abs(yl) > 0.6) {
        this.latXY += xl * yl;
        this.latXX += xl * xl;
        this.latN++;
      }
    }
  }

  /** Unutmalı en küçük kareler: y ≈ ölçek · x + sapma */
  fit(x, y, lam) {
    const phi = [x, 1], P = this.P;
    const Pphi = [P[0][0] * phi[0] + P[0][1], P[1][0] * phi[0] + P[1][1]];
    const den = lam + phi[0] * Pphi[0] + Pphi[1];
    const k = [Pphi[0] / den, Pphi[1] / den];
    const e = y - (this.th[0] * x + this.th[1]);
    this.th = [this.th[0] + k[0] * e, this.th[1] + k[1] * e];
    this.P = [
      [(P[0][0] - k[0] * Pphi[0]) / lam, (P[0][1] - k[0] * Pphi[1]) / lam],
      [(P[1][0] - k[1] * Pphi[0]) / lam, (P[1][1] - k[1] * Pphi[1]) / lam],
    ];
    if (this.nL + this.nR >= 6) this.res += (e * e - this.res) * 0.05;
  }

  /**
   * Yüksek hızlı referans: Togg ekranından okunan aracın kendi ivmesi (m/s², ileri, sağ +).
   * tMeas: o ivmenin gerçek zamanı. GPS'ten çok daha sık geldiği için bot hızlı öğrenir.
   */
  ref(tMeas, aF, aL) {
    const m = this.mean(tMeas - 0.15, tMeas + 0.05);
    if (!m) return;
    if (Math.abs(aF) > 0.25 || Math.abs(m[0]) > 0.25) {
      this.fit(m[0], aF, 0.997);
      this.nR++;
    }
    if (Math.abs(aL) > 0.6) {
      // kısa pencere: tek okuma daha az ağırlık taşısın
      this.latXY += 0.25 * m[1] * aL;
      this.latXX += 0.25 * m[1] * m[1];
      this.latN += 0.25;
    }
  }

  get learned() { return this.nL + this.nR / 8 >= 6; }

  get scale() {
    if (!this.learned) return 1;
    const t = this.th[0];
    if (!this.signed) return clamp(t, this.minScale, this.maxScale);
    return (t < 0 ? -1 : 1) * clamp(Math.abs(t), this.minScale, this.maxScale);
  }
  get bias() { return this.learned ? clamp(this.th[1], -0.8, 0.8) : 0; }
  get latSign() { return this.latXY >= 0 ? 1 : -1; }
  get latScale() { return this.latN >= 4 && this.latXX > 0 ? clamp(Math.abs(this.latXY) / this.latXX, 0.7, 1.3) : 1; }

  /** Düzeltilmiş ileri ivme */
  fwd(aF) { return this.scale * aF + this.bias; }
  /** Düzeltilmiş yanal ivme (sağ +) */
  lat(aL) { return this.latSign * this.latScale * aL; }

  /** 0..1 öğrenme ilerlemesi */
  get progress() { return Math.min(1, (this.nL + this.nR / 8) / 15) * 0.7 + Math.min(1, this.latN / 6) * 0.3; }
  /** Tahmin hatası (g) */
  get errG() { return Math.sqrt(this.res) / 9.81; }
  /** Titreşim (m/s² rms) */
  get vibration() { return Math.sqrt(this.vib); }
  /** Titreşime göre süzgeç zaman sabiti ve ileri tahmin süresi */
  get tune() {
    const v = this.vibration;
    return { tau: clamp(0.03 + 0.06 * v, 0.03, 0.1), lead: v > 0.6 ? 0.04 : v > 0.35 ? 0.055 : 0.07 };
  }
}

/**
 * Togg güç halkasının ölçeği: yayın açısı (derece) -> güç (azami gücün kesri).
 * Togg tam ölçeği yayınlamadığı için sürüşte fizikten öğrenilir:
 *   güç kesri ≈ (m·a + dirençler) · v / verim / Pmax ≈ k · açı   (orijinden geçen, unutmalı)
 * Ön kabul ağırlığı birkaç ölçüm kadardır; öğrenilen değer saklanır.
 */
export class ArcScale {
  constructor(prior, { lo = 0.35, hi = 3, key = null } = {}) {
    this.prior = prior;
    this.lo = lo; this.hi = hi;
    this.key = key;
    this.reset(true);
  }

  reset(load = false) {
    let k0 = this.prior, n0 = 0;
    if (load && this.key) {
      try {
        const o = JSON.parse(localStorage.getItem(this.key));
        if (o && o.k > this.prior * this.lo && o.k < this.prior * this.hi) { k0 = o.k; n0 = Math.min(o.n, 60); }
      } catch (_) {}
    }
    const W = 4 * 30 * 30;          // ön kabul: 30°'lik 4 ölçüm ağırlığı
    this.sxx = W; this.sxy = k0 * W;
    this.n = n0;
    this.res = 0.01;
  }

  /** x: yay açısı (derece), y: fizikten güç kesri */
  add(x, y, lam = 0.995) {
    if (!(x > 3) || !(y > 0.03)) return;
    const e = y - this.k * x;
    this.sxx = lam * this.sxx + x * x;
    this.sxy = lam * this.sxy + x * y;
    this.res += (e * e - this.res) * 0.05;
    this.n++;
    if (this.key && this.n % 25 === 0) {
      try { localStorage.setItem(this.key, JSON.stringify({ k: this.k, n: this.n })); } catch (_) {}
    }
  }

  get k() { return clamp(this.sxy / this.sxx, this.prior * this.lo, this.prior * this.hi); }
  get learned() { return this.n >= 20; }
  /** Tam güce karşılık gelen yay açısı (derece) */
  get fullDeg() { return 1 / this.k; }
  frac(deg) { return this.k * deg; }
}
