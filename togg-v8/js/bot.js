// Kalibrasyon botu: GPS hızından "gerçek" ivmeyi hesaplar ve telefonun
// ivmeölçerini sürüş boyunca buna göre düzeltir.
//  - İleri/geri: GPS dv/dt  ≈ ölçek · ivmeölçer + sapma  (unutmalı en küçük kareler)
//  - Yanal:      GPS v · ω (yön değişimi) ≈ ±ölçek · ivmeölçer yanal  (yön işareti öğrenilir)
//  - Titreşim:   yol/tutucu titreşimi ölçülür; süzgeç ve ileri tahmin buna göre ayarlanır.

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

export class CalibrationBot {
  constructor() {
    this.reset();
  }

  reset() {
    this.th = [1, 0];               // [ölçek, sapma]
    this.P = [[4, 0], [0, 1]];
    this.nL = 0;                    // ileri/geri ölçüm sayısı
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
      const y = (v - prev.v) / dt;
      const phi = [x, 1], P = this.P, lam = 0.99;
      const Pphi = [P[0][0] * phi[0] + P[0][1], P[1][0] * phi[0] + P[1][1]];
      const den = lam + phi[0] * Pphi[0] + Pphi[1];
      const k = [Pphi[0] / den, Pphi[1] / den];
      const e = y - (this.th[0] * x + this.th[1]);
      this.th = [this.th[0] + k[0] * e, this.th[1] + k[1] * e];
      this.P = [
        [(P[0][0] - k[0] * Pphi[0]) / lam, (P[0][1] - k[0] * Pphi[1]) / lam],
        [(P[1][0] - k[1] * Pphi[0]) / lam, (P[1][1] - k[1] * Pphi[1]) / lam],
      ];
      if (this.nL >= 6) this.res += (e * e - this.res) * 0.1;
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

  get scale() { return this.nL >= 6 ? clamp(this.th[0], 0.75, 1.3) : 1; }
  get bias() { return this.nL >= 6 ? clamp(this.th[1], -0.8, 0.8) : 0; }
  get latSign() { return this.latXY >= 0 ? 1 : -1; }
  get latScale() { return this.latN >= 4 && this.latXX > 0 ? clamp(Math.abs(this.latXY) / this.latXX, 0.7, 1.3) : 1; }

  /** Düzeltilmiş ileri ivme */
  fwd(aF) { return this.scale * aF + this.bias; }
  /** Düzeltilmiş yanal ivme (sağ +) */
  lat(aL) { return this.latSign * this.latScale * aL; }

  /** 0..1 öğrenme ilerlemesi */
  get progress() { return Math.min(1, this.nL / 15) * 0.7 + Math.min(1, this.latN / 6) * 0.3; }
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
