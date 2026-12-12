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
  constructor() { this.q = [1, 0, 0, 0]; this.init = false; this.kp = 0.5; this.gyroBias = [0, 0, 0]; }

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
      const trust = Math.max(0, 1 - Math.abs(n - 9.81) / 4) * Math.exp(-Math.abs(carAcc) / 0.6);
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
    const x = m, P = this.P, lam = 0.996;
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
    this.imuLat = 0;
    this.fh = [];               // [t, ileri ivme] 20 Hz blok ortalamaları
    this.hpVar = 1;             // ivmeölçerin kameraya göre hızlı değişim hatası (varyans)
    this.mh = [];               // [measT, kamera ivmesi, ivmeölçer pencere ortalaması]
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
    const aCam = bot.accel(t - lag);
    if (aCam == null) return null;
    if (!(this.fwd.confidence > 0.3) || t - (this.fh.length ? this.fh[this.fh.length - 1][0] : -1e9) > 0.3) return aCam;
    const now = this.fwdMean(t - 0.1, t), ref = this.fwdMean(bot.measT - bot.win, bot.measT);
    if (now == null || ref == null) return aCam;
    const w = this.deltaWeight;
    return aCam + w * Math.max(-5, Math.min(5, now - ref));
  }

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
    this.ahrs.update(gyro, acc, dt, ok ? [fd[0] * this.kf.a, fd[1] * this.kf.a, 0] : null, this.kf.a);
    const le = this.ahrs.toEarth(acc);
    this.fwd.push(t, le[0], le[1]);
    this.advance(t);
    this.blk[0] += ok ? this.fwd.forward(le[0], le[1]) : 0; this.blk[1]++;
    // yanal ivme (sağ +, G-metre için): ileri yöne dik yatay bileşen, alçak geçiren
    if (ok && dt > 0) {
      const lat = le[0] * fd[1] - le[1] * fd[0];
      this.imuLat += (lat - this.imuLat) * (1 - Math.exp(-dt / 0.25));
    }
    if (t - this.blkT >= 0.05) {
      if (ok && this.blk[1]) {
        this.imuFwd = this.blk[0] / this.blk[1];
        this.fh.push([t, this.imuFwd]);
        while (this.fh.length && t - this.fh[0][0] > 3) this.fh.shift();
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

  /** GPS hızı (m/s), rota (derece, kuzeyden) */
  gps(t, v, course, acc = 10) {
    this.advance(t);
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
