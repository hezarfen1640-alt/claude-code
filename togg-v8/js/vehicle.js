// Togg T10X V2 RWD (Uzun Menzil) araç modeli + sanal V8 devir modeli.
// Kaynaklar: 160 kW / 350 Nm, 0-100 km/s 7,6-7,8 sn, azami hız 185 km/s,
// boş ağırlık ~2126 kg (DIN), Cd ~0,28, lastik 235/50 R19.
// Redüksiyon oranı yayınlanmadığı için 0-100 süresine göre ayarlandı (bkz. test/sim.mjs).

export const SPEC = {
  model: 'Togg T10X V2 RWD Uzun Menzil',
  massKg: 2126,
  occupantKg: 75,
  powerW: 160000,
  torqueNm: 350,
  topSpeedKmh: 185,
  gearRatio: 10.5,
  wheelRadiusM: 0.352,   // 235/50 R19 dinamik yarıçap
  cd: 0.28,
  frontalM2: 2.62,
  crr: 0.0105,
  rho: 1.2,
  rotInertia: 1.03,      // dönen kütle katsayısı
  driveEff: 0.97,
};

export const ENGINE = {
  idle: 850,
  redline: 7800,
  limiter: 8000,
  limiterKmh: 183.5,     // 185 km/s kesici, gösterge payıyla
};

const G = 9.81;
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

export function totalMass() {
  return SPEC.massKg + SPEC.occupantKg;
}

/** Tekerdeki azami çekiş kuvveti (N), v: m/s */
export function maxTractiveForce(v) {
  const s = SPEC;
  const fTorque = (s.torqueNm * s.gearRatio * s.driveEff) / s.wheelRadiusM;
  const fPower = (s.powerW * s.driveEff) / Math.max(v, 0.5);
  return Math.min(fTorque, fPower);
}

/** Yuvarlanma + aerodinamik + eğim direnci (N) */
export function resistForce(v, grade = 0) {
  const s = SPEC;
  const m = totalMass();
  const roll = v > 0.05 ? m * G * s.crr : 0;
  const aero = 0.5 * s.rho * s.cd * s.frontalM2 * v * v;
  return roll + aero + m * G * grade;
}

/**
 * İvmeden motor yükü (gaz pedalı) tahmini.
 * Pozitif: çekiş (0..1), negatif: rejenerasyon / gaz kesik.
 */
export function estimateLoad(aFwd, v, grade = 0) {
  const m = totalMass() * SPEC.rotInertia;
  const need = m * aFwd + resistForce(v, grade);
  return need / maxTractiveForce(v);
}

/** Garaj (demo) modu için: gaz 0..1 iken ivme. Gaz yoksa tek pedal rejen. */
export function simulateAccel(throttle, v, grade = 0) {
  const m = totalMass() * SPEC.rotInertia;
  let f = throttle * maxTractiveForce(v) - resistForce(v, grade);
  if (throttle < 0.02 && v > 0.3) f -= m * 1.3; // tek pedal rejen ~1,3 m/s²
  let a = f / m;
  if (v >= SPEC.topSpeedKmh / 3.6 && a > 0) a = 0; // elektronik sınır
  if (v <= 0 && a < 0) a = 0;
  return a;
}

/**
 * Vitessiz sanal V8: hız tek bir "uzun vitese" bağlı, gaz verildikçe devir
 * kalkar (launch flare), 185 km/s'de kesiciye dayanır.
 */
export class VirtualEngine {
  constructor() {
    this.rpm = 0;
    this.audioLoad = 0;
    this.limiter = false;
    this.crank = 0;          // marş sonrası kısa devir sıçraması (sn)
  }

  /** Marş: 0 rpm'den kısa bir gazlamayla rölantiye oturur */
  start() {
    this.crank = 0.7;
  }

  /** dt: sn, kmh: gösterge hızı, load: estimateLoad çıktısı (işaretli) */
  update(dt, kmh, load, on = true) {
    if (!on) {
      // motor kapalı: gaz yok, devir sıfıra iner
      this.rpm *= Math.exp(-dt / 0.35);
      if (this.rpm < 5) this.rpm = 0;
      this.audioLoad = 0;
      this.limiter = false;
      this.crank = 0;
      return { rpm: this.rpm, load: 0, limiter: false };
    }
    let l = clamp(load, 0, 1);
    if (this.crank > 0) {
      this.crank -= dt;
      l = Math.max(l, 0.38);
    }
    const x = clamp(kmh / SPEC.topSpeedKmh, 0, 1);
    const base = ENGINE.idle + (ENGINE.redline - ENGINE.idle) * Math.pow(x, 0.8);
    const flare = l * 1900 * (1 - 0.75 * x);
    let target = base + flare;

    this.limiter = (kmh >= ENGINE.limiterKmh && l > 0.15) || target >= ENGINE.limiter;
    if (this.limiter) target = ENGINE.limiter;

    // Gaz tepkisi: yukarı çok hızlı, aşağı biraz daha yumuşak (motor freni hissi)
    const tau = target > this.rpm ? (this.rpm < ENGINE.idle ? 0.12 : 0.085) : 0.26;
    this.rpm += (target - this.rpm) * (1 - Math.exp(-dt / tau));
    this.rpm = Math.min(this.rpm, ENGINE.limiter);

    // Ses için algısal yük: seyirde bile biraz "dolu", gaz kesikte 0 (patlamalar)
    const moving = kmh > 3;
    const target01 = l > 0.01 ? 0.12 + 0.88 * Math.pow(l, 0.7) : moving ? 0 : 0.06;
    const tl = target01 > this.audioLoad ? 0.05 : 0.12;
    this.audioLoad += (target01 - this.audioLoad) * (1 - Math.exp(-dt / tl));
    return { rpm: this.rpm, load: this.audioLoad, limiter: this.limiter };
  }
}
