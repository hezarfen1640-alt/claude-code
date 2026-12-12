// Elde tutulan telefon için sensör füzyonu: kamera (Togg hızı) + GPS + ivmeölçer/jiroskop
// aynı anda. Telefon elde sallanırken, dönerken de çalışır:
//
//  1) Ahrs: jiroskop + yerçekiminden telefonun dünyaya göre yönü (manyetometre yok: araçtaki
//     çelik pusulayı bozar). İvme, telefonun o anki duruşundan bağımsız "dünya" eksenine
//     çevrilir: telefonu elde döndürmek ileri ekseni bozmaz.
//  2) ForwardEarth: aracın ileri yönü dünya ekseninde, Togg hızının değişimiyle (kamera) ya da
//     GPS ile karşılaştırılarak öğrenilir (unutma çarpanlı en küçük kareler); viraj ve
//     jiroskop sapması izlenir.
//  3) MotionFusion: [hız, ivme, ivmeölçer sapması] Kalman süzgeci. Kamera hızı (gecikme
//     telafili), kamera ivmesi (ivme botu), GPS hızı ve ivmeölçer birlikte. Sarsıntı
//     arttıkça ivmeölçerin ölçüm gürültüsü (yenilik dizisinden) otomatik büyür: telefon çok
//     sallanırken ivmeölçer devreden çıkar, sakin tutulunca anında tepkiyi o verir.

const D2R = Math.PI / 180;

/** Kuaterniyon [w,x,y,z] ile vektör döndür (cihaz -> dünya) */
function rot(q, v) {
  const [w, x, y, z] = q;
  const ix = w * v[0] + y * v[2] - z * v[1];
  const iy = w * v[1] + z * v[0] - x * v[2];
  const iz = w * v[2] + x * v[1] - y * v[0];
  const iw = -x * v[0] - y * v[1] - z * v[2];
  return [
    ix * w + iw * -x + iy * -z - iz * -y,
    iy * w + iw * -y + iz * -x - ix * -z,
    iz * w + iw * -z + ix * -y - iy * -x,
  ];
}

export class Ahrs {
  constructor() {
    this.q = [1, 0, 0, 0]; this.init = false; this.kp = 0.5; this.gyroBias = [0, 0, 0];
    this.hs = [0, 0]; this.hl = [0, 0];   // dünya yatay ivmesi: kısa (0,4 sn) ve uzun (6 sn) ortalama
    this.gateFloor = 0.2; this.gateScale = 0.4;
  }

  /**
   * gyro: rad/s (cihaz x,y,z), acc: yerçekimli ivme m/s² (cihaz; durgunken yukarı +g),
   * dt: sn, linEarth: bilinen doğrusal ivme (dünya; aracın ileri ivmesi). Mahony tümleyici
   * süzgeç. Aracın uzun süren ivmesi çıkarılmazsa yerçekimi yönü sanılıp eğime karışırdı.
   */
  update(gyro, acc, dt, linEarth = null, carAcc = 0) {
    if (linEarth && this.init) {
      const l = rot([this.q[0], -this.q[1], -this.q[2], -this.q[3]], linEarth);
      acc = [acc[0] - l[0], acc[1] - l[1], acc[2] - l[2]];
    }
    const n = Math.hypot(acc[0], acc[1], acc[2]);
    if (!this.init && n > 5) {
      // ilk duruş: yerçekimini dünya z'ye hizala
      const u = [acc[0] / n, acc[1] / n, acc[2] / n];
      const ax = [u[1], -u[0], 0], s = Math.hypot(ax[0], ax[1]);
      const ang = Math.acos(Math.max(-1, Math.min(1, u[2])));
      this.q = s > 1e-6 ? [Math.cos(ang / 2), (ax[0] / s) * Math.sin(ang / 2), (ax[1] / s) * Math.sin(ang / 2), 0] : [1, 0, 0, 0];
      this.init = true;
      return;
    }
    let [gx, gy, gz] = gyro;
    gx -= this.gyroBias[0]; gy -= this.gyroBias[1]; gz -= this.gyroBias[2];
    if (n > 3) {
      // tahmini yukarı ekseni (cihazda) ile ölçülen arasındaki fark -> düzeltme. Elde
      // sarsıntı büyükse (|a| g'den uzak) yerçekimine daha az güvenilir.
      const [w, x, y, z] = this.q;
      const vx = 2 * (x * z - w * y), vy = 2 * (w * x + y * z), vz = w * w - x * x - y * y + z * z;
      const ux = acc[0] / n, uy = acc[1] / n, uz = acc[2] / n;
      const ex = uy * vz - uz * vy, ey = uz * vx - ux * vz, ez = ux * vy - uy * vx;
      // araç belirgin hızlanırken/frenlerken (kameradan bilinir) yerçekimine güvenme: o kısa
      // sürede yön yalnız jiroskopla izlenir
      // ani yatay ivme (fren/gaz başlangıcı, kısa ortalama uzun ortalamadan sapınca): o sırada
      // yerçekimi yönü düzeltilmez. Kalıcı küçük eğim hatası uzun ortalamada kaybolur, düzeltilir.
      const he = rot(this.q, acc);
      const ks = 1 - Math.exp(-dt / 0.4), kl = 1 - Math.exp(-dt / 6);
      this.hs[0] += (he[0] - this.hs[0]) * ks; this.hs[1] += (he[1] - this.hs[1]) * ks;
      this.hl[0] += (he[0] - this.hl[0]) * kl; this.hl[1] += (he[1] - this.hl[1]) * kl;
      const trans = Math.hypot(this.hs[0] - this.hl[0], this.hs[1] - this.hl[1]);
      const trust = Math.max(0, 1 - Math.abs(n - 9.81) / 4) * Math.exp(-Math.abs(carAcc) / 0.6) * (linEarth ? 1 : Math.max(this.gateFloor, Math.exp(-trans / this.gateScale)));
      const k = this.kp * trust;
      gx += k * ex; gy += k * ey; gz += k * ez;
      // yavaş jiroskop sapması öğrenimi
      const ki = 0.02 * trust * dt;
      this.gyroBias[0] -= ki * ex; this.gyroBias[1] -= ki * ey; this.gyroBias[2] -= ki * ez;
    }
    const [w, x, y, z] = this.q, h = 0.5 * dt;
    const q = [w + h * (-x * gx - y * gy - z * gz), x + h * (w * gx + y * gz - z * gy), y + h * (w * gy - x * gz + z * gx), z + h * (w * gz + x * gy - y * gx)];
    const m = Math.hypot(...q);
    this.q = q.map((v) => v / m);
  }

  /** Cihaz koordinatındaki vektörü dünyaya çevir (z yukarı) */
  toEarth(v) { return rot(this.q, v); }
  /** Dünya yukarı ekseni cihaz koordinatında */
  upInDevice() {
    const [w, x, y, z] = this.q;
    return [2 * (x * z - w * y), 2 * (w * x + y * z), w * w - x * x - y * y + z * z];
  }
}

/** Aracın ileri yönü (dünya yatay düzleminde) — referans ivmeyle en küçük kareler */
export class ForwardEarth {
  constructor() { this.reset(); }
  reset() {
    this.buf = [];                 // [t, ex, ey] dünya yatay ivme geçmişi
    this.P = [[4, 0], [0, 4]];
    this.w = [0, 0];
    this.exc = 0;                  // biriken uyarım (Σ a_ref²)
    this.res = 1;
    this.n = 0;
  }

  push(t, ex, ey) {
    this.buf.push([t, ex, ey]);
    while (this.buf.length && t - this.buf[0][0] > 4) this.buf.shift();
  }

  mean(t0, t1) {
    let x = 0, y = 0, n = 0;
    for (const [t, a, b] of this.buf) if (t >= t0 && t <= t1) { x += a; y += b; n++; }
    return n >= 3 ? [x / n, y / n] : null;
  }

  /**
   * aRef: [t0, t1] aralığında ölçülen ortalama ileri ivme (kamera hız eğimi ya da GPS).
   * Aynı aralıkta dünya yatay ivmesi ortalanarak eşlenir (zaman hizası tam).
   */
  ref(t0, t1, aRef) {
    const m = this.mean(t0, t1);
    if (!m) return;
    this.fit(m, aRef);
  }

  /**
   * Fark ile öğrenme: iki aralığın ivmeölçer ortalamaları farkı ↔ referans ivme farkı.
   * Yön takibindeki yavaş eğim hatası (dünya ekseninde sabit sapma) farkta kaybolur; GPS
   * modunda (aracın ivmesi anlık bilinmediği için eğim hatası olabilir) bu kullanılır.
   */
  refPair(a0, a1, b0, b1, aA, aB) {
    const ma = this.mean(a0, a1), mb = this.mean(b0, b1);
    if (!ma || !mb) return;
    this.fit([mb[0] - ma[0], mb[1] - ma[1]], aB - aA);
  }

  fit(x, aRef) {
    const P = this.P, lam = 0.996;
    const Px = [P[0][0] * x[0] + P[0][1] * x[1], P[1][0] * x[0] + P[1][1] * x[1]];
    const den = lam + x[0] * Px[0] + x[1] * Px[1];
    const k = [Px[0] / den, Px[1] / den];
    const e = aRef - (this.w[0] * x[0] + this.w[1] * x[1]);
    const lim = 3 * Math.sqrt(this.res) + 0.5;
    const ec = Math.max(-lim, Math.min(lim, e));
    this.w = [this.w[0] + k[0] * ec, this.w[1] + k[1] * ec];
    this.P = [[(P[0][0] - k[0] * Px[0]) / lam, (P[0][1] - k[0] * Px[1]) / lam], [(P[1][0] - k[1] * Px[0]) / lam, (P[1][1] - k[1] * Px[1]) / lam]];
    this.res += (e * e - this.res) * 0.03;
    this.exc = this.exc * lam + aRef * aRef;
    this.n++;
  }

  /** Güven 0..1: yeterli hızlanma/frenleme görüldü ve ölçek ~1 */
  get confidence() {
    const s = Math.hypot(this.w[0], this.w[1]);
    const scaleOk = s > 0.4 && s < 2 ? 1 : 0.5;
    return Math.min(1, this.exc / 25) * scaleOk;
  }

  /** Araç döndü (GPS rotası ya da tahmin): öğrenilmiş yönü de döndür */
  rotate(d) {
    const c = Math.cos(d), s = Math.sin(d);
    this.w = [c * this.w[0] - s * this.w[1], s * this.w[0] + c * this.w[1]];
  }

  /** İleri birim yön (dünya) ya da null */
  dir() {
    const s = Math.hypot(this.w[0], this.w[1]);
    return s > 1e-3 ? [this.w[0] / s, this.w[1] / s] : null;
  }

  /** Dünya yatay ivmesinden ileri ivme */
  forward(ex, ey) {
    const s = Math.hypot(this.w[0], this.w[1]);
    if (s < 1e-3) return 0;
    return (this.w[0] * ex + this.w[1] * ey) / s;     // birim yön (ölçek değil)
  }
}

/** [v, a, b] Kalman: hız, ivme (aracın), ivmeölçer sapması */
export class MotionFusion {
  constructor() {
    this.x = [0, 0, 0];
    this.P = [[25, 0, 0], [0, 4, 0], [0, 0, 1]];
    this.qJerk = 12;               // ivme değişimi (m/s³)² — sürüşte gaz/fren hızlı değişir
    this.qBias = 0.02;
    this.Rimu = 0.3;               // ivmeölçer ölçüm gürültüsü (uyarlanır)
    this.shake = 0;                // sarsıntı düzeyi (m/s² RMS)
    this.t = null;
  }

  get v() { return this.x[0]; }
  get a() { return this.x[1]; }
  get b() { return this.x[2]; }

  predict(dt) {
    if (dt <= 0) return;
    const [v, a, b] = this.x, P = this.P;
    this.x = [Math.max(0, v + a * dt), a, b];
    // F = [[1, dt, 0], [0, 1, 0], [0, 0, 1]]
    const F = [[1, dt, 0], [0, 1, 0], [0, 0, 1]];
    const FP = F.map((r) => [0, 1, 2].map((j) => r[0] * P[0][j] + r[1] * P[1][j] + r[2] * P[2][j]));
    const N = FP.map((r) => [0, 1, 2].map((j) => r[0] * F[j][0] + r[1] * F[j][1] + r[2] * F[j][2]));
    const q = this.qJerk;
    N[0][0] += (q * dt ** 3) / 3; N[0][1] += (q * dt ** 2) / 2; N[1][0] += (q * dt ** 2) / 2; N[1][1] += q * dt;
    N[2][2] += this.qBias * dt;
    this.P = N;
  }

  /** Genel skaler ölçüm: z = H·x + gürültü(R). Dönüş: yenilik */
  upd(H, z, R) {
    const P = this.P;
    const PH = [0, 1, 2].map((i) => P[i][0] * H[0] + P[i][1] * H[1] + P[i][2] * H[2]);
    const S = H[0] * PH[0] + H[1] * PH[1] + H[2] * PH[2] + R;
    const e = z - (H[0] * this.x[0] + H[1] * this.x[1] + H[2] * this.x[2]);
    const K = PH.map((v) => v / S);
    this.x = this.x.map((v, i) => v + K[i] * e);
    if (this.x[0] < 0) this.x[0] = 0;
    this.P = P.map((r, i) => r.map((v, j) => v - K[i] * PH[j]));
    return { e, S };
  }

  /** Togg hızı (m/s), ölçüm zamanı tMeas; şimdi tNow (gecikme durumdan geri tahminle telafi) */
  speed(z, R, tMeas, tNow) {
    const lag = Math.max(0, tNow - tMeas);
    return this.upd([1, -lag, 0], z, R);
  }

  /** Doğrudan ivme ölçümü (kamera ivme botu) */
  accel(z, R) { return this.upd([0, 1, 0], z, R); }

  /**
   * Sarsıntı ölçüsü: ivmeölçerin (aynı pencerede ortalanmış) ileri ivmesi ile kameranın
   * ölçtüğü ivme farkı. El sallanması yavaş bileşenler de içerir (kol salınımı): bunlar
   * ancak kamerayla ayırt edilir. Hızlı yükselir, yavaş iner.
   */
  imuCheck(d) {
    // kameranın kendi eğim gürültüsü (1 km/s adım, 0,5 sn pencere) ~0,18 m/s²: çıkarılır;
    // geçişlerde (adım ivme) tek büyük fark sarsıntı sayılmasın diye kırpılır
    const e2 = Math.min(d * d, 9 * this.shake + 0.5);
    this.shake += (e2 - this.shake) * 0.12;
    // 20 Hz örnek, 0,5 sn pencere = 10 örnek: pencere varyansı örnek başına R'ye
    this.Rimu = 0.03 + Math.max(0, this.shake - 0.05) * 12;
  }

  /** İvmeölçerin ileri bileşeni (sapmalı), ~20 Hz blok ortalaması */
  imu(z) { return this.upd([0, 1, 1], z, this.Rimu); }

  /** İvmeölçerin şu anki ağırlığı 0..1 (gösterim için) */
  get imuWeight() { return 1 / (1 + this.Rimu / 0.3); }
}

/**
 * GPS hızından ivme: [hız, ivme] Kalman süzgeci (sabit ivme modeli, sarsıntı/jerk gürültüsü).
 * Ham farkların ortalamasından (eski yöntem) hem daha az gürültülü hem daha az gecikmeli;
 * fiziksel olarak imkânsız sıçramalar (bozuk GPS ölçümü) kapıdan geçmez.
 */
export class GpsAccel {
  constructor(q = 4) { this.q = q; this.gate = 16; this.reset(); }
  reset() { this.x = [0, 0]; this.P = [[25, 0], [0, 9]]; this.t = null; this.n = 0; this.rej = 0; }

  /** tMeas: ölçüm zamanı, v: m/s, sigma: m/s. Dönüş: kabul edildi mi */
  update(tMeas, v, sigma = 0.3) {
    if (this.t == null || tMeas - this.t > 6) { this.reset(); this.x = [v, 0]; this.t = tMeas; this.n = 1; return true; }
    const dt = tMeas - this.t;
    if (dt <= 0) return false;
    const [p00, p01] = this.P[0], p11 = this.P[1][1], q = this.q;
    let P00 = p00 + 2 * dt * p01 + dt * dt * p11 + (q * dt ** 3) / 3;
    let P01 = p01 + dt * p11 + (q * dt * dt) / 2;
    let P11 = p11 + q * dt;
    const xv = this.x[0] + this.x[1] * dt, xa = this.x[1];
    const R = sigma * sigma, S = P00 + R, e = v - xv;
    // kapı: 4 sigma dışı ya da >12 m/s² ivme ima eden ölçüm reddedilir. Üst üste ikinci
    // reddedişte süzgecin kendisi yanılıyordur: son kabul edilen ölçümden yeniden başlar.
    if (this.n >= 3 && (e * e > this.gate * S || Math.abs(e / dt) > 12)) {
      if (this.rej < 1) {
        this.rej++;
        this.x = [xv, xa]; this.P = [[P00, P01], [P01, P11]]; this.t = tMeas;
        return false;
      }
      const L = this.lastOk;
      const a0 = L && tMeas - L[0] > 0.3 ? Math.max(-10, Math.min(8, (v - L[1]) / (tMeas - L[0]))) : 0;
      this.x = [v, a0]; this.P = [[R, 0], [0, 4]]; this.t = tMeas; this.rej = 0; this.n = 3; this.lastOk = [tMeas, v];
      return true;
    }
    this.rej = 0;
    this.lastOk = [tMeas, v];
    const ec = e;
    const k0 = P00 / S, k1 = P01 / S;
    this.x = [Math.max(0, xv + k0 * ec), Math.max(-12, Math.min(10, xa + k1 * ec))];
    this.P = [[(1 - k0) * P00, (1 - k0) * P01], [(1 - k0) * P01, P11 - k1 * P01]];
    this.t = tMeas; this.n++;
    return true;
  }
  get a() { return this.n >= 2 ? this.x[1] : 0; }
  get ok() { return this.n >= 3; }
  speedAt(t) { return this.t == null ? 0 : Math.max(0, this.x[0] + this.x[1] * Math.min(2, t - this.t)); }
}

/**
 * Hepsi bir arada: uygulama ve test aynı yolu kullanır.
 *  motion(t, gyro rad/s, accG m/s², dt) · camSpeed(t, tMeas, v, bot) · gps(t, v, course)
 */
export class HandheldFusion {
  constructor() {
    this.ahrs = new Ahrs();
    this.fwd = new ForwardEarth();
    this.kf = new MotionFusion();
    this.blk = [0, 0]; this.blkT = 0;
    this.lastT = null;
    this.camT = -1e9; this.gpsT = -1e9; this.course = null;
    this.imuFwd = 0;
    this.fh = [];               // [t, ileri ivme] 20 Hz blok ortalamaları
    this.hpVar = 1;             // ivmeölçerin kameraya göre hızlı değişim hatası (varyans)
    this.mh = [];               // [measT, kamera ivmesi, ivmeölçer pencere ortalaması]
    this.gacc = new GpsAccel();
    this.gfix = [];             // [ölçüm zamanı, Doppler hızı] son GPS ölçümleri
    this.gRef = null;           // {t0, t1, a, imu}: son GPS aralığının ortalama ivmesi
    this.gl = null;             // son tek GPS aralığı (ileri yön öğrenimi için)
    this.gh = [];               // GPS ile sarsıntı ölçümü için önceki aralıklar
    this.hfVar = 1;             // ivmeölçerin kendi hızlı titreşimi (varyans, kayan medyan)
    this.hq = [];
    this.hfK = 0.7; this.winMax = 0.5; this.wLo = 0.3; this.emaK = 0.6; this.emaLim = 3;
  }

  /**
   * Sarsıntı ölçümü: 0,5 sn arayla kameranın ölçtüğü ivme değişimi ile ivmeölçerin aynı
   * pencerelerdeki değişimi karşılaştırılır. Aracın gerçek ivme değişimi ikisinde de aynıdır
   * ve farkta gider; kalan, elin sarsıntısı ve sensör hatasıdır.
   */
  checkShake(bot) {
    const m = this.fwdMean(bot.measT - bot.win, bot.measT);
    if (m == null) return;
    this.mh.push([bot.measT, bot.meas, m]);
    while (this.mh.length && bot.measT - this.mh[0][0] > 0.55) {
      const o = this.mh.shift();
      if (bot.measT - o[0] < 0.45) continue;
      const d = (m - o[2]) - (bot.meas - o[1]);
      const e2 = Math.max(0, Math.min(d * d, 6 * this.hpVar + 0.5) - 0.12);   // kameranın kendi gürültüsü çıkarılır
      this.hpVar += (e2 - this.hpVar) * (e2 > this.hpVar ? 0.15 : 0.05);
    }
  }

  /** [t0, t1] aralığında ivmeölçer ileri ivme ortalaması */
  fwdMean(t0, t1) {
    let s = 0, n = 0;
    for (const [t, a] of this.fh) if (t >= t0 && t <= t1) { s += a; n++; }
    return n ? s / n : null;
  }

  /**
   * Sonuç ivme: kameranın ölçtüğü ivme (Togg hızının eğimi + halka ileri tahmini) ve
   * ivmeölçerin o ölçümden bu yana DEĞİŞİMİ. Eğim/sapma/yön hataları yavaş değiştiği için
   * farkta birbirini götürür; yalnız son ~0,4 sn'lik hızlı değişim (frene basış) ivmeölçerden
   * gelir. Sarsıntı büyüdükçe bu katkı küçülür, çok sarsıntıda sıfır olur.
   */
  accel(t, bot, lag) {
    const aCam = bot ? bot.accel(t - lag) : null;
    if (aCam == null) return this.gpsAccel(t);
    if (!(this.fwd.confidence > 0.3) || t - (this.fh.length ? this.fh[this.fh.length - 1][0] : -1e9) > 0.3) return aCam;
    const now = this.fwdMean(t - 0.1, t), ref = this.fwdMean(bot.measT - bot.win, bot.measT);
    if (now == null || ref == null) return aCam;
    const w = this.deltaWeight;
    return aCam + w * Math.max(-5, Math.min(5, now - ref));
  }

  /**
   * Kamera yokken: son GPS aralığının ortalama ivmesi (Doppler hızlarının farkı; aynı
   * aralıktaki ivmeölçer ortalamasıyla birebir hizalı) + ivmeölçerin o aralıktan bu yana
   * değişimi. Sarsıntıya göre ağırlıklı; GPS yoksa ya da bayatsa GPS süzgecinin ivmesi.
   */
  gpsAccel(t) {
    const g = this.gRef;
    // ivmeölçer kullanılamıyorsa: GPS aralık eğimlerinin sınırlı üstel ortalaması
    const base = this.gEma != null && t - this.gEmaT < 3 ? this.gEma : null;
    if (!g || t - g.t1 > 2.6 || !(this.fwd.confidence > 0.3)) return base;
    const lastImu = this.fh.length ? this.fh[this.fh.length - 1][0] : -1e9;
    if (t - lastImu > 0.3) return base;
    // sarsıntı varken "şimdi" ortalaması uzar (gürültü azalır, yine GPS'ten çok daha hızlı)
    const win = this.nowWin;
    const now = this.fwdMean(t - win, t);
    if (now == null || g.imu == null) return base;
    const w = this.gpsWeight;
    const fused = g.a + w * Math.max(-6, Math.min(6, now - g.imu));
    // el sakinse ivmeölçerli tahmin; sarsıntı büyüdükçe (ağırlık 0,55 → 0,3) GPS ortalamasına geçilir
    const k = Math.max(0, Math.min(1, (w - this.wLo) / 0.25));
    return base == null ? fused : base + k * (fused - base);
  }

  get gpsWeight() {
    if (!(this.fwd.confidence > 0.3)) return 0;
    const v = Math.max(this.gVar ?? 1, this.hfK * this.hfVar * (0.1 / this.nowWin));
    return 1 / (1 + v / 0.25);
  }

  get nowWin() { return this.winMax > 0.1 ? 0.1 + (this.winMax - 0.1) * Math.min(1, this.hfVar / 0.5) : 0.1; }

  get deltaWeight() { return this.fwd.confidence > 0.3 ? 1 / (1 + this.hpVar / 0.2) : 0; }

  get v() { return this.kf.v; }
  get a() { return this.kf.a; }
  get shake() { return Math.sqrt(this.hpVar); }
  get imuWeight() { return this.deltaWeight; }
  get confidence() { return this.fwd.confidence; }

  advance(t) {
    if (this.lastT != null && t > this.lastT) this.kf.predict(Math.min(0.2, t - this.lastT));
    this.lastT = Math.max(this.lastT ?? t, t);
  }

  motion(t, gyro, acc, dt) {
    const fd = this.fwd.dir();
    const ok = fd && this.fwd.confidence > 0.3;
    // aracın bilinen ivmesi yalnız kamera varken anlık (GPS'ten gelen ~1 sn gecikmeli: eğime hata
    // katar); kamera yokken yön takibi ani-ivme kapısıyla korunur
    const camFresh = t - this.camT < 1;
    this.ahrs.update(gyro, acc, dt, ok && camFresh ? [fd[0] * this.kf.a, fd[1] * this.kf.a, 0] : null, camFresh ? this.kf.a : 0);
    const le = this.ahrs.toEarth(acc);
    this.fwd.push(t, le[0], le[1]);
    this.advance(t);
    this.blk[0] += ok ? this.fwd.forward(le[0], le[1]) : 0; this.blk[1]++;
    if (t - this.blkT >= 0.05) {
      if (ok && this.blk[1]) {
        this.imuFwd = this.blk[0] / this.blk[1];
        this.fh.push([(t + this.blkT) / 2, this.imuFwd]);    // blok ortası: zaman hizası
        while (this.fh.length && t - this.fh[0][0] > 4.5) this.fh.shift();
        // ivmeölçerin kendi içinden titreşim ölçüsü: 0,1 sn ortalama ile 1 sn ortalama farkı
        const m1 = this.fwdMean(t - 1, t), m01 = this.fwdMean(t - 0.1, t);
        if (m1 != null && m01 != null) {
          // gerçek fren/gaz anları da bu farkı büyütür ama seyrektir: son 6 sn'nin medyanı
          // yalnız sürekli titreşimi (el sarsıntısı) ölçer
          this.hq.push([t, (m01 - m1) ** 2]);
          while (this.hq.length && t - this.hq[0][0] > 6) this.hq.shift();
          if ((this.hqN = (this.hqN || 0) + 1) % 10 === 0) {
            const a = this.hq.map((x) => x[1]).sort((x, y) => x - y);
            this.hfVar = a[a.length >> 1];
          }
        }
      }
      this.blk = [0, 0]; this.blkT = t;
    }
  }

  /** Kamera hızı (m/s) ve ivme botu (aynı ölçümle güncellenmiş) */
  camSpeed(t, tMeas, v, bot) {
    this.advance(t);
    this.camT = t;
    this.kf.speed(v, 0.12 ** 2, tMeas, t);
    if (bot && bot.measT === tMeas) {
      const t0 = tMeas - bot.win;
      this.fwd.ref(t0, tMeas, bot.meas);
      this.kf.accel(bot.accel(tMeas) ?? bot.meas, 0.3 ** 2);
      if (this.fwd.confidence > 0.3) this.checkShake(bot);
    }
  }

  /**
   * Bozuk GPS ölçümü: ivmeölçer o aralıktaki hız değişimini bilir (son GPS ivmesi + o
   * zamandan beri ivmeölçer değişimi). Telefon sakinken GPS bundan 2,5 m/s'den fazla saparsa
   * ölçüm atılır; üst üste iki kez saparsa GPS haklı sayılır (ivmeölçer yanılıyor olabilir).
   */
  imuRejects(tMeas, v) {
    const p = this.gfix.length ? this.gfix[this.gfix.length - 1] : null, g = this.gRef;
    // yalnız sakin tutuşta (ivmeölçer güvenilir) ve referans son kabul edilen ölçümse yargılar:
    // sarsıntıda ya da bayat referansla doğru ölçümleri atıp kendini kilitlerdi
    if (!p || !g || g.imu == null || !(this.fwd.confidence > 0.5) || this.hfK * this.hfVar * (0.1 / this.nowWin) > 0.6 || Math.abs(p[0] - g.t1) > 0.05) { this.gRejN = 0; return false; }
    const dt = tMeas - p[0];
    if (dt <= 0.3 || dt > 2.5) return false;
    const m = this.fwdMean(p[0], tMeas);
    if (m == null) return false;
    const aPred = g.a + (m - g.imu);
    const err = Math.abs(v - (p[1] + aPred * dt));
    // aralık ortalaması el titremesini büyük ölçüde süzer; kalan belirsizlik eşiğe eklenir
    if (err > 2.5 + 0.8 * dt + 0.6 * Math.sqrt(this.hfVar) * dt && (this.gRejN || 0) < 2) { this.gRejN = (this.gRejN || 0) + 1; this.rejected = (this.rejected || 0) + 1; return true; }
    this.gRejN = 0;
    return false;
  }

  /**
   * GPS hızı (m/s), rota (derece, kuzeyden). doppler: hız alıcının Doppler ölçümü mü (konum
   * farkından türetilen hız çok gürültülü: ivme için kullanılmaz). tMeas: ölçüm zamanı.
   */
  gps(t, v, course, acc = 10, doppler = true, tMeas = t - 0.3) {
    this.advance(t);
    const sig = Math.max(0.15, Math.min(1.5, acc / 25));
    if (doppler && acc < 30 && !this.imuRejects(tMeas, v) && this.gacc.update(tMeas, v, sig)) {   // bozuk ölçüm ivmeye girmez
      const prev = this.gfix.length ? this.gfix[this.gfix.length - 1] : null;
      this.gfix.push([tMeas, v]);
      if (this.gfix.length > 5) this.gfix.shift();
      // iki aralık (≈2 sn) ortalaması: gürültü yarıya iner, ivmeölçer farkı yine birebir hizalı
      const old = this.gfix.length >= 3 ? this.gfix[this.gfix.length - 3] : prev;
      if (old && tMeas - old[0] > 0.6 && tMeas - old[0] < 4.5) {
        let a = (v - old[1]) / (tMeas - old[0]);
        // çok sarsıntıda ivmeölçer bozuk GPS'i ayıklayamaz: üç ölçümün ikili eğimlerinin medyanı
        // (Theil-Sen) kullanılır, ortadaki tek bozuk ölçüm etkisiz kalır
        if (this.gpsWeight < 0.5 && prev && prev !== old) {
          const s1 = (prev[1] - old[1]) / (prev[0] - old[0]), s2 = (v - prev[1]) / (tMeas - prev[0]);
          a = [a, s1, s2].sort((x, y) => x - y)[1];
        }
        if (Math.abs(a) < 12) {
          const camFresh = t - this.camT < 1;
          // ileri yön: ardışık tek aralıkların farkıyla (eğim hatasından bağımsız)
          if (!camFresh && prev && this.gl && tMeas - prev[0] > 0.6 && tMeas - prev[0] < 2.5) {
            const a1 = (v - prev[1]) / (tMeas - prev[0]);
            const L = this.gl;
            if (L.t1 === prev[0] && Math.abs(a1) < 12) this.fwd.refPair(L.t0, L.t1, prev[0], tMeas, L.a, a1);
          }
          if (prev && tMeas - prev[0] > 0.6 && tMeas - prev[0] < 3.5) {
            const a1 = Math.max(-8, Math.min(8, (v - prev[1]) / (tMeas - prev[0])));
            // tek adımda en çok ±3 m/s² oynar: tek bozuk ölçüm (git-gel sıçrama) sahte fren üretmez
            // aynı yönde ikinci büyük sapma gerçektir (gazdan frene geçiş): sınırsız izlenir
            const L = this.emaLim, d = this.gEma == null ? 0 : a1 - this.gEma;
            const big = Math.abs(d) > L ? Math.sign(d) : 0;
            const dl = big && big === this.gBig && Math.abs(a1 - this.gA1) < L ? d : Math.max(-L, Math.min(L, d));
            this.gBig = big; this.gA1 = a1;
            this.gEma = this.gEma == null ? a1 : this.gEma + dl * this.emaK; this.gEmaT = t;
          }
          if (prev && tMeas - prev[0] > 0.6 && tMeas - prev[0] < 2.5) this.gl = { t0: prev[0], t1: tMeas, a: (v - prev[1]) / (tMeas - prev[0]) };
          const imu = this.fwdMean(old[0], tMeas);
          this.gRef = { t0: old[0], t1: tMeas, a, imu };
          // kamera yoksa aracın ivmesi süzgece GPS'ten (yerçekimi yönü ivmeyle karışmasın diye)
          if (!camFresh && this.gacc.ok) this.kf.accel(this.gacc.a, 0.6 ** 2);
          // sarsıntı: ardışık GPS aralıklarında ivmeölçer değişimi ile GPS değişimi farkı
          if (imu != null && this.fwd.confidence > 0.3) {
            const o = this.gh.length ? this.gh[this.gh.length - 1] : null;
            if (o && tMeas - o[0] > 0.6) {
              const dd = (imu - o[2]) - (a - o[1]);
              const dtq = tMeas - old[0];
              const nf = (4 * sig * sig) / (dtq * dtq);       // GPS'in kendi gürültüsü
              const e2 = Math.max(0, Math.min(dd * dd, 6 * (this.gVar ?? 1) + 0.5) - nf);
              const gv = this.gVar ?? 1;
              this.gVar = gv + (e2 - gv) * (e2 > gv ? 0.4 : 0.25);
              this.dd = dd;
            }
            this.gh.push([tMeas, a, imu]);
            if (this.gh.length > 3) this.gh.shift();
          }
        }
      }
    }
    if (course != null && v > 3 && this.course != null) {
      let d = ((course - this.course) * Math.PI) / 180;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      // dünya ekseni doğu-kuzey değil, jiroskopla göreli: yalnız dönüş farkı kullanılır
      // (pusula açısı saat yönünde artar, matematik açısı ters)
      this.fwd.rotate(-d);
    }
    if (course != null && v > 3) this.course = course;
    // kamera yoksa hız GPS'ten
    if (t - this.camT > 1) this.kf.speed(v, Math.max(0.3, acc / 20) ** 2, t - 0.6, t);
    this.gpsT = t;
  }
}

export { D2R };
