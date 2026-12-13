// Sensör füzyonu: telefon ivmeölçeri (yüksek frekans) + GPS / kamera hızı
// (düşük frekans, gecikmeli) -> 2 durumlu Kalman filtresi [hız, ivme sapması].
// Telefonun araca göre yönü bilinmediği için "ileri" ekseni GPS hız
// değişimiyle ivmeölçerin korelasyonundan öğrenilir.

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const norm = (a) => Math.hypot(a[0], a[1], a[2]);
const unit = (a) => {
  const n = norm(a);
  return n > 1e-9 ? scale(a, 1 / n) : [0, 0, 0];
};

/** Yatay düzleme izdüşüm (up: birim yerçekimi ekseni) */
function horizontal(v, up) {
  return sub(v, scale(up, dot(v, up)));
}

export class AxisLearner {
  constructor() {
    this.reset();
  }

  reset() {
    this.epoch = (this.epoch || 0) + 1; // her sıfırlamada artar (bot da sıfırlanır)
    this.up = null;          // birim yerçekimi ekseni (cihaz koordinatı)
    this.refUp = null;       // öğrenme başladığındaki yerçekimi ekseni
    this.M = [0, 0, 0];      // Σ h̄ · dv/dt
    this.W = 0;              // Σ (dv/dt)²
    this.n = 0;
    this.win = [0, 0, 0];
    this.winN = 0;
    this.lastGps = null;
    this.tiltSince = 0;
  }

  /** Öğrenilmiş ileri eksen güveni 0..1 */
  get confidence() {
    return Math.min(1, this.W / 12);
  }

  /** gravity: cihaz koordinatında yerçekimi vektörü (yönü önemsiz) */
  setGravity(gravity, t) {
    const u = unit(gravity);
    if (!this.up) this.up = u;
    else this.up = unit(add(scale(this.up, 0.98), scale(u, 0.02)));
    if (!this.refUp) this.refUp = this.up;
    // Telefon tutucuda döndürülürse yeniden öğren
    const cos = Math.abs(dot(this.up, this.refUp));
    if (cos < Math.cos((25 * Math.PI) / 180)) {
      if (!this.tiltSince) this.tiltSince = t;
      if (t - this.tiltSince > 2) {
        const up = this.up;
        this.reset();
        this.up = up;
        this.refUp = up;
      }
    } else this.tiltSince = 0;
  }

  /** Varsayılan tahmin: tutucuda dik, ekran sürücüye bakıyor -> ileri = -z */
  defaultForward() {
    const up = this.up || [0, 1, 0];
    let f = horizontal([0, 0, -1], up);
    if (norm(f) < 0.5) f = horizontal([0, 1, 0], up); // telefon yatay duruyorsa
    return unit(f);
  }

  forward() {
    if (this.W < 1.5) return this.defaultForward();
    const up = this.up || [0, 1, 0];
    return unit(horizontal(this.M, up));
  }

  /** lin: yerçekimsiz doğrusal ivme (m/s², cihaz koordinatı) */
  addAccel(lin) {
    if (!this.up) return;
    const h = horizontal(lin, this.up);
    this.win = add(this.win, h);
    this.winN++;
  }

  /** Her GPS ölçümünde çağrılır; t: sn, v: m/s */
  addGps(t, v) {
    const prev = this.lastGps;
    this.lastGps = { t, v };
    const win = this.win;
    const n = this.winN;
    this.win = [0, 0, 0];
    this.winN = 0;
    if (!prev || n < 5) return;
    const dt = t - prev.t;
    if (dt < 0.4 || dt > 3) return;
    const dvdt = (v - prev.v) / dt;
    if (Math.abs(dvdt) < 0.35 || Math.max(v, prev.v) < 1.5) return;
    const hbar = scale(win, 1 / n);
    this.M = add(this.M, scale(hbar, dvdt));
    this.W += dvdt * dvdt;
    this.n++;
  }

  /** İleri yöndeki ivme (m/s²) */
  forwardAccel(lin) {
    return dot(lin, this.forward());
  }

  /** Yanal ivme (m/s²); işareti cihaza göre değişebilir, kalibrasyon botu öğrenir */
  lateralAccel(lin) {
    const up = this.up || [0, 1, 0];
    const f = this.forward();
    const l = [up[1] * f[2] - up[2] * f[1], up[2] * f[0] - up[0] * f[2], up[0] * f[1] - up[1] * f[0]];
    return dot(lin, unit(l));
  }
}

/** 2 durumlu Kalman: x = [v, b], v' = v + (a_ölçülen - b)·dt */
export class SpeedFusion {
  constructor() {
    this.v = 0;
    this.b = 0;
    this.P = [
      [4, 0],
      [0, 0.25],
    ];
    this.hist = []; // gecikme telafisi için [t, v]
    this.t = 0;
    this.lastMeas = -1e9;
  }

  /** sa: ivme kaynağının belirsizliği (m/s²); GPS'ten türetilen ivme gecikmeli olduğu için büyük */
  predict(aMeas, dt, t, sa = 0.6) {
    if (dt <= 0 || dt > 0.5) {
      this.t = t;
      return;
    }
    this.t = t;
    this.v += (aMeas - this.b) * dt;
    if (this.v < 0) this.v = 0;
    const [[p00, p01], [, p11]] = this.P;
    const qa = sa * sa * dt; // ivme gürültüsü
    const qb = 0.03 * 0.03 * dt; // sapma kayması
    // F = [[1, -dt],[0,1]]
    const n00 = p00 - 2 * dt * p01 + dt * dt * p11 + qa;
    const n01 = p01 - dt * p11;
    const n11 = p11 + qb;
    this.P = [
      [n00, n01],
      [n01, n11],
    ];
    this.hist.push([t, this.v]);
    while (this.hist.length && t - this.hist[0][0] > 3) this.hist.shift();
  }

  /** Ölçüm anındaki (gecikmeli) tahmini hız */
  vAt(t) {
    const h = this.hist;
    for (let i = h.length - 1; i >= 0; i--) if (h[i][0] <= t) return h[i][1];
    return h.length ? h[0][1] : this.v;
  }

  /** z: ölçülen hız m/s, sigma: m/s, tMeas: ölçümün gerçek zamanı */
  update(z, sigma, tMeas = this.t) {
    const vPast = this.vAt(tMeas);
    const y = z - vPast;
    const R = sigma * sigma;
    const [[p00, p01], [, p11]] = this.P;
    const S = p00 + R;
    // Aykırı değer kapısı (kamera yanlış okuması vb.). Kısa süreli: 1,2 sn'den uzun süren
    // "aykırılık" gerçektir (sert fren), tahmin yanılıyordur
    if (y * y > 25 * S && this.t - this.lastMeas < 1.2) return false;
    const k0 = p00 / S;
    const k1 = p01 / S;
    this.v += k0 * y;
    this.b += k1 * y;
    this.b = Math.max(-1.5, Math.min(1.5, this.b));
    if (this.v < 0) this.v = 0;
    this.P = [
      [(1 - k0) * p00, (1 - k0) * p01],
      [(1 - k0) * p01, p11 - k1 * p01],
    ];
    // geçmişi de kaydır ki sonraki gecikmeli ölçümler tutarlı olsun
    for (const h of this.hist) h[1] += k0 * y;
    this.lastMeas = this.t;
    return true;
  }

  /** Kesin ölçümle (kamera Togg'un kendi hızını okuyor) tahmini doğrudan eşitle */
  reset(v, t = this.t) {
    const d = v - this.vAt(t);
    this.v = Math.max(0, this.v + d);
    for (const h of this.hist) h[1] += d;
    this.P[0][0] = Math.min(this.P[0][0], 0.04);
    this.lastMeas = this.t;
  }

  /** Durağan algılandı */
  zeroVelocity() {
    this.update(0, 0.08, this.t);
  }
}

/** GPS irtifasından yol eğimi (son ~200 m üzerinde doğrusal regresyon) */
export class GradeEstimator {
  constructor() {
    this.pts = [];
    this.dist = 0;
    this.grade = 0;
  }

  push(ds, alt, altAcc) {
    this.dist += ds;
    if (alt == null || !(altAcc > 0) || altAcc > 12) return this.grade;
    this.pts.push([this.dist, alt]);
    while (this.pts.length && this.dist - this.pts[0][0] > 200) this.pts.shift();
    if (this.pts.length < 6 || this.dist - this.pts[0][0] < 60) return this.grade;
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    const n = this.pts.length;
    for (const [x, y] of this.pts) {
      sx += x; sy += y; sxx += x * x; sxy += x * y;
    }
    const den = n * sxx - sx * sx;
    if (Math.abs(den) < 1e-6) return this.grade;
    const g = (n * sxy - sx * sy) / den;
    this.grade += (Math.max(-0.12, Math.min(0.12, g)) - this.grade) * 0.2;
    return this.grade;
  }
}

/** İki konum arası mesafe (m) */
export function haversine(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r;
  const dLon = (lon2 - lon1) * r;
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/**
 * Hız geçmişinden ivme (m/s²): son `win` saniyedeki noktalara doğru uydurma.
 * hist: [[t, v]...]. Togg ekranı 1 km/s adımlı olduğu için kısa pencere gürültülü,
 * uzun pencere gecikmeli; ~0,6 sn fren ve gazı ~0,3 sn'de yakalar.
 */
export function speedSlope(hist, t, win = 0.6) {
  let n = 0, st = 0, sv = 0, stt = 0, stv = 0, t0 = Infinity;
  for (const [ti, v] of hist) {
    if (ti < t - win || ti > t) continue;
    const x = ti - t;
    n++; st += x; sv += v; stt += x * x; stv += x * v;
    if (ti < t0) t0 = ti;
  }
  if (n < 3 || t - t0 < 0.3) return null;
  const d = n * stt - st * st;
  return d > 1e-9 ? (n * stv - st * sv) / d : null;
}
