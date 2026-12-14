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

/**
 * Togg'un GÜÇ/ŞARJ halkasından gaz: pf = çekilen güç / azami güç (0..1), rf = rejen gücü kesri.
 * Tekerdeki güç = gaz · en yüksek çekiş kuvveti · hız -> gaz 0..1; rejende negatif.
 */
export function ringLoad(pf, rf, v) {
  // çok yavaşken küçük bir okuma hatası tam gaz olmasın: hız en az 4 m/s sayılır
  const vv = Math.max(v, 4), cap = maxTractiveForce(vv) * vv;
  if (pf > 0) return clamp((pf * SPEC.powerW * SPEC.driveEff) / cap, 0, 1);
  if (rf > 0) return -clamp((rf * SPEC.powerW * SPEC.driveEff) / cap, 0, 1);
  return 0;
}

/**
 * Egzoz patlamaları için rejen frenleme şiddeti 0..1. Negatif gaz (halkada ŞARJ ya da serbest
 * yuvarlanmadan fazla yavaşlama) frenleme ivmesine çevrilir: ~0,5 m/s² altı yok sayılır
 * (ölçüm gürültüsü, hafif rüzgâr), ~2 m/s²'de tam.
 */
export function regenLevel(load, v) {
  if (!(load < 0)) return 0;
  const vv = Math.max(v, 4);
  const decel = (-load * maxTractiveForce(vv)) / (totalMass() * SPEC.rotInertia);
  return clamp((decel - 0.5) / 1.5, 0, 1);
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
 * Sanal motor: kademesiz otomatik şanzıman gibi devir hıza ve gaza bağlı; seyirde
 * düşük devir, gazda yüksek devir, 185 km/s'de kesiciye dayanır.
 */
export class VirtualEngine {
  constructor(prof = null) {
    this.setProfile(prof);
    this.rpm = 0;
    this.afterburner = false;
    this.audioLoad = 0;
    this.limiter = false;
    this.crank = 0;          // marş sonrası kısa devir sıçraması (sn)
  }

  /** Seçili motor (engines.js): rölanti, kırmızı çizgi, kesici; jet ise türbin modeli */
  setProfile(prof) {
    this.prof = prof;
    this.E = prof ? { idle: prof.idle, redline: prof.redline, limiter: prof.limiter, limiterKmh: ENGINE.limiterKmh } : ENGINE;
    this.jet = !!(prof && prof.type === 'jet');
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
    const E = this.E;
    if (this.jet) return this.updateJet(dt, l);
    if (this.crank > 0) {
      this.crank -= dt;
      l = Math.max(l, 0.38);
    }
    // Sanal otomatik şanzıman (kademesiz): hafif gazda araç gibi düşük devirde gezer
    // (50 km/s ≈ 1500, 100 km/s ≈ 2300 dev/dk), gaz arttıkça devir kalkar (tam gazda
    // 30 km/s ≈ 4500, 100 km/s ≈ 6200). Eski tek uzun vites düşük hızda seyirde bile 2500-3300
    // dev/dk çeviriyordu.
    const x = clamp(kmh / SPEC.topSpeedKmh, 0, 1), span = E.redline - E.idle;
    const lo = E.idle + span * (0.03 * Math.min(1, x / 0.04) + 0.2 * x + 0.45 * x ** 3);
    const hi = E.idle + span * (0.35 + 0.65 * Math.pow(x, 0.7));
    let target = lo + (hi - lo) * Math.pow(l, 0.85);

    this.limiter = (kmh >= E.limiterKmh && l > 0.15) || target >= E.limiter;
    if (this.limiter) target = E.limiter;

    // Gaz tepkisi: devir gerçek bir motor gibi toplar (ani sıçrama yok, en çok ~8000 dev/dk/sn),
    // bırakınca gerçek motor gibi hemen düşmeye başlar (~0,2 sn'de yarısı).
    const tau = target > this.rpm ? (this.rpm < E.idle ? 0.1 : 0.11) : 0.28;
    let dr = (target - this.rpm) * (1 - Math.exp(-dt / tau));
    if (this.crank <= 0) dr = Math.min(dr, 8000 * dt);
    this.rpm += dr;
    this.rpm = Math.min(this.rpm, E.limiter);

    // Ses için yük: gaza orantılı (hafif gazda kısık, tam gazda dolu), gaz kesikte 0 (patlamalar)
    const moving = kmh > 3;
    const target01 = l > 0.01 ? 0.06 + 0.94 * Math.pow(l, 0.9) : moving ? 0 : 0.06;
    // ses yükü: gaz gelince hemen dolar, ayak kalkınca hemen kesilir (gerçek egzoz gibi)
    const tl = 0.05;
    this.audioLoad += (target01 - this.audioLoad) * (1 - Math.exp(-dt / tl));
    return { rpm: this.rpm, load: this.audioLoad, limiter: this.limiter };
  }

  /** Jet: devir hızdan bağımsız, gaza türbin gecikmesiyle (spool) gelir; son %15 ard yakıcı */
  updateJet(dt, l) {
    const p = this.prof, E = this.E;
    if (this.crank > 0) { this.crank -= dt; l = Math.max(l, 0.2); }
    const target = E.idle + (E.redline - E.idle) * Math.min(1, l / 0.85);
    // türbin ataleti: düşük devirde daha yavaş toplar
    const tau = target > this.rpm ? p.spoolUp * (1.3 - 0.6 * this.rpm / E.redline) : p.spoolDown;
    this.rpm += (target - this.rpm) * (1 - Math.exp(-dt / Math.max(0.2, tau)));
    this.afterburner = l > 0.85 && this.rpm > 0.9 * E.redline;
    this.limiter = false;
    const tl = l > this.audioLoad ? 0.05 : 0.15;
    this.audioLoad += (l - this.audioLoad) * (1 - Math.exp(-dt / tl));
    return { rpm: this.rpm, load: this.audioLoad, limiter: false, afterburner: this.afterburner };
  }
}
