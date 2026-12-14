// Gerçek zamanlı motor/egzoz sentezi (seçilebilir motorlar, bkz. engines.js).
// Pistonlu motorlar için aşağıdaki V8 açıklaması genel yapıyı anlatır; her motor kendi
// ateşleme aralıkları, bank dizisi, boru ve gövde rezonanslarıyla aynı yoldan geçer.
// Jet motoru ayrı bir sentezdir (türbin tonları, jet gürültüsü, ard yakıcı, ses duvarı).
//
// Gerçek zamanlı crossplane V8 egzoz sentezi.
// - 720° krank çevrimi, 90° eşit ateşleme, ateşleme sırası 1-8-7-2-6-5-4-3
//   (sol/sağ bank dizisi L R L R R L R L) -> bank başına düzensiz 180/270/180/90°
//   aralıklar = klasik V8 "homurtusu".
// - Her bank kendi manifold/boru rezonansından geçer, X-pipe'ta karışır.
// - Rölantide kam "lope" düzensizliği, yükle açılan susturucu, rasp gürültüsü,
//   gaz kesince patlamalar, 185 km/s'de kesiciye dayanma.

import { ENGINES, engineById } from './engines.js';

const TAU = Math.PI * 2;

class Biquad {
  constructor() {
    this.b0 = 1; this.b1 = 0; this.b2 = 0; this.a1 = 0; this.a2 = 0;
    this.x1 = 0; this.x2 = 0; this.y1 = 0; this.y2 = 0;
  }
  bandpass(sr, f, q) {
    const w = (TAU * f) / sr, al = Math.sin(w) / (2 * q), c = Math.cos(w), a0 = 1 + al;
    this.b0 = al / a0; this.b1 = 0; this.b2 = -al / a0;
    this.a1 = (-2 * c) / a0; this.a2 = (1 - al) / a0;
    return this;
  }
  peak(sr, f, q, db) {
    const A = Math.pow(10, db / 40), w = (TAU * f) / sr, al = Math.sin(w) / (2 * q), c = Math.cos(w);
    const a0 = 1 + al / A;
    this.b0 = (1 + al * A) / a0; this.b1 = (-2 * c) / a0; this.b2 = (1 - al * A) / a0;
    this.a1 = (-2 * c) / a0; this.a2 = (1 - al / A) / a0;
    return this;
  }
  highpass(sr, f, q) {
    const w = (TAU * f) / sr, al = Math.sin(w) / (2 * q), c = Math.cos(w), a0 = 1 + al;
    this.b0 = (1 + c) / 2 / a0; this.b1 = -(1 + c) / a0; this.b2 = (1 + c) / 2 / a0;
    this.a1 = (-2 * c) / a0; this.a2 = (1 - al) / a0;
    return this;
  }
  run(x) {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y;
    return y;
  }
}

/** Ayarlanabilir alçak geçiren (TPT state-variable), örnek başına kesim değişebilir */
class SVF {
  constructor() { this.s1 = 0; this.s2 = 0; this.g = 0.1; this.k = 1.2; }
  set(sr, f, q) {
    this.g = Math.tan((Math.PI * Math.min(f, sr * 0.45)) / sr);
    this.k = 1 / q;
  }
  lp(x) {
    const g = this.g, k = this.k;
    const hp = (x - (k + g) * this.s1 - this.s2) / (1 + g * (g + k));
    const bp = g * hp + this.s1;
    this.s1 = g * hp + bp;
    const lp = g * bp + this.s2;
    this.s2 = g * bp + lp;
    return lp;
  }
}

/** Egzoz borusu: açık uçtan negatif yansımalı, kayıplı geri beslemeli gecikme */
class Pipe {
  constructor(sr, sec, fb, damp) {
    this.n = Math.max(2, Math.round(sr * sec));
    this.buf = new Float32Array(this.n);
    this.i = 0; this.fb = fb; this.damp = damp; this.z = 0;
  }
  run(x) {
    const d = this.buf[this.i];
    this.z += (d - this.z) * this.damp;
    const y = x + this.fb * this.z;
    this.buf[this.i] = y;
    if (++this.i >= this.n) this.i = 0;
    return y;
  }
}


/**
 * Gerçek kayıttan motor sesi (TD-PSOLA): rölanti kaydındaki her periyot işaretinde 2 periyotluk
 * Hann tanesi (tek egzoz darbesi ve borudaki çınlaması) alınır ve sanal devrin ateşleme
 * aralığıyla, kayıttaki sırasıyla üst üste eklenir. Darbe biçimi (boru/susturucu rezonansları)
 * korunur, yalnızca ateşleme hızı değişir; gerçek motordaki gibi. Kayıt sonunda ilk yarıdan
 * rastgele bir darbeye atlanır (döngü duyulmasın). Seviye: darbe enerjisi sabit, darbe sayısı
 * devirle artar (güç ~ devir); otomatik kazanç bunu tutturur.
 */
const HANN = new Float32Array(1025).map((_, i) => 0.5 + 0.5 * Math.cos((Math.PI * i) / 1024));
export class RealVoice {
  /**
   * Tek devirli banka (rpms yok): rölanti darbeleri her devre gerilir (eski yöntem).
   * Çok devirli banka (rpms: işaret başına devir, phases: çevrim başına ateşleme): her an hedef
   * devre en yakın bölgedeki gerçek ateşlemeler kayıttaki sırasıyla çalınır, en çok ±%6 ölçeklenir;
   * bölge değişirken aynı ateşleme fazına atlanır (V8 homurtusu bozulmaz).
   */
  constructor(data, marks, srcRpm, sr = 48000, lvlRpm = srcRpm, rpms = null, phases = 1) {
    this.d = data; this.m = marks; this.srcRpm = srcRpm;
    this.lvlK = srcRpm / lvlRpm;   // kaynağın kendi seviyesi bu devirde (rölanti)
    this.rpms = rpms && rpms.length === marks.length ? rpms : null;
    this.P = Math.max(1, phases | 0);
    this.j = 1; this.next = 0;
    this.g = [];         // etkin taneler {c, f, L, R, t, a, b}
    this.maxOv = 12;     // en fazla üst üste tane (yüksek devirde tane kısalır)
    this.gainJ = 1;      // sonraki tanelere uygulanacak şiddet (burble/kesici)
    this.jit = 0.08;     // yanmadan yanmaya rastgele fark
    // seviye referansı: tek devirlide tüm kayıt, çok devirlide en düşük devir bölgesi (rölanti tarafı)
    let a0 = marks[0], a1 = marks[marks.length - 1];
    if (this.rpms) {
      const N = marks.length;
      this.ord = Array.from({ length: N - 2 }, (_, i) => i + 1).sort((p, q) => this.rpms[p] - this.rpms[q]);
      this.rMin = this.rpms[this.ord[0]]; this.rMax = this.rpms[this.ord[this.ord.length - 1]];
      const low = this.ord.filter((k) => this.rpms[k] < this.rMin * 1.1);
      a0 = Math.min(...low.map((k) => marks[k])); a1 = Math.max(...low.map((k) => marks[k + 1]));
    }
    let e = 0;
    for (let i = Math.floor(a0); i < a1; i++) e += data[i] * data[i];
    this.ref = e / Math.max(1, a1 - a0);
    this.pw = this.ref; this.agc = 1;
    this.kPw = 1 - Math.exp(-1 / (sr * 0.12));
    this.kAgc = 1 - Math.exp(-1 / (sr * 0.05));
    this.r = 1; this.n = 0;   // n: üretilen darbe sayısı
    this.kDc = Math.exp((-2 * Math.PI * 25) / sr); this.x1 = this.y1 = this.x2 = this.y2 = 0;
    this.Tm = (marks[marks.length - 1] - marks[0]) / (marks.length - 1);
  }
  /** Hedef devre yakın, aynı ateşleme fazında rastgele bir işaret (çok devirli banka) */
  pick(rpm, ph) {
    const o = this.ord, R = this.rpms;
    let lo = 0, hi = o.length - 1;
    while (lo < hi) { const md = (lo + hi) >> 1; if (R[o[md]] < rpm) lo = md + 1; else hi = md; }
    const c = [];
    for (let k = Math.max(0, lo - 40); k < Math.min(o.length, lo + 40); k++) {
      const q = o[k];
      if (q % this.P === ph && Math.abs(R[q] - rpm) <= 0.03 * rpm + 15) c.push(q);
    }
    if (c.length) return c[Math.floor(Math.random() * c.length)];
    let best = o[Math.min(lo, o.length - 1)];
    for (let k = Math.max(0, lo - 40); k < Math.min(o.length, lo + 40); k++) {
      const q = o[k];
      if (q % this.P === ph && Math.abs(R[q] - rpm) < Math.abs(R[best] - rpm)) best = q;
    }
    return best;
  }

  sample(rpm) {
    const m = this.m, N = m.length;
    if (--this.next <= 0) {
      let To;
      const r = (this.r = Math.max(0.15, rpm / this.srcRpm));
      if (this.rpms) {
        // çok devirli: sıradaki ateşleme hedefe yakınsa onu çal, değilse aynı fazda yakın bölgeye atla
        const tgt = Math.min(this.rMax, Math.max(this.rMin, rpm));
        let j = this.j + 1;
        if (j >= N - 1 || Math.abs(this.rpms[j] - tgt) > 0.06 * tgt) j = this.pick(tgt, j % this.P);
        this.j = j;
        To = (m[j + 1] - m[j]) * (this.rpms[j] / Math.max(50, rpm));
      } else {
        if (++this.j >= N - 1) this.j = 1 + Math.floor(Math.random() * (N / 2));
        const T = m[this.j + 1] - m[this.j];
        // rölantideki doğal düzensizlik (lope) düşük devirde korunur; devir arttıkça krank hızı
        // düzgünleşir, ateşleme aralıkları eşitlenir (aksi halde yüksek devirde uğultu olur)
        To = (this.Tm + (T - this.Tm) * Math.max(0, 1 - (r - 1) / 1.5)) / r;
      }
      const j = this.j, T = m[j + 1] - m[j], Tp = m[j] - m[j - 1];
      const cap = 0.5 * this.maxOv * To;
      // tane başlangıcı kesirli: ateşleme anı örnek ızgarasına yuvarlanmasın
      if (this.g.length < this.maxOv + 4) {
        this.g.push({ c: m[j], f: -this.next, L: Math.min(Tp, cap), R: Math.min(T, cap), t: -Math.min(Tp, cap),
          a: 1 + this.jit * (Math.random() * 2 - 1), b: this.gainJ });
      }
      this.next += To;
      this.n++;
    }
    let s = 0, s2 = 0;
    const d = this.d, gs = this.g;
    for (let k = gs.length - 1; k >= 0; k--) {
      const o = gs[k], t = o.t + o.f, x = o.c + t, i0 = x | 0, fr = x - i0;
      const w = t < 0 ? HANN[Math.min(1024, ((-t / o.L) * 1024) | 0)] : HANN[Math.min(1024, ((t / o.R) * 1024) | 0)];
      const v = (d[i0] + (d[i0 + 1] - d[i0]) * fr) * w * o.a;
      s += v; s2 += v * o.b;
      if (++o.t >= o.R) gs.splice(k, 1);
    }
    // DC/çok alçak frekans engeli (yüksek devirde üst üste binen uzun darbeler kayma yapar)
    const hp = s - this.x1 + this.kDc * this.y1; this.x1 = s; this.y1 = hp;
    const hp2 = s2 - this.x2 + this.kDc * this.y2; this.x2 = s2; this.y2 = hp2;
    this.pw += (hp * hp - this.pw) * this.kPw;
    const want = Math.min(4, Math.max(0.3, Math.sqrt((this.ref * this.r * this.lvlK) / (this.pw + 1e-9))));
    this.agc += (want - this.agc) * this.kAgc;
    return hp2 * this.agc;
  }
}

export class EngineDSP {
  constructor(sr) {
    this.sr = sr;
    this.rpm = 850; this.rpmT = 850;
    this.load = 0; this.loadT = 0;
    this.limiterT = false; this.limPh = 0; this.cut = false;
    this.vol = 0.8; this.volT = 0.8;
    this.on = 0; this.onT = 0; // çalıştır/durdur yumuşak geçiş

    this.deg = 0; this.next = 0; this.cyl = 0;
    // her bank için en fazla 6 eşzamanlı darbe
    this.pPh = [new Float32Array(6).fill(2), new Float32Array(6).fill(2)];
    this.pAmp = [new Float32Array(6), new Float32Array(6)];
    this.dc = [new Biquad().highpass(sr, 22, 0.7), new Biquad().highpass(sr, 22, 0.7)];
    this.muff = new SVF();
    this.muffR = new SVF();
    this.jet = null;
    this.banks = {};      // gerçek kayıt bankaları {motor: {data, marks, rpm}}
    this.real = null;
    this.realLp = new SVF();
    this.setEngine(ENGINES[0]);
    // patlama yolu: egzozda yanan yakıt -> tek basınç darbesi + kısa boru çınlaması
    this.popPipe = new Pipe(sr, 0.0064, -0.55, 0.55);
    this.popLp = new SVF();
    this.popLp.set(sr, 1700, 0.7);
    this.popBody = new Biquad().peak(sr, 170, 1.0, 6);
    this.popHp = new Biquad().highpass(sr, 55, 0.7);
    this.crackBp = new Biquad().bandpass(sr, 3400, 0.6);
    this.crackHp = new Biquad().highpass(sr, 900, 0.7);
    this.outHp = new Biquad().highpass(sr, 28, 0.7);
    // rölanti gürlemesinin 4.-7. harmonikleri (250-450 Hz) telefon hoparlöründe taşınsın
    this.presL = new Biquad().peak(sr, 330, 0.8, 5);
    this.presR = new Biquad().peak(sr, 330, 0.8, 5);
    this.outHpR = new Biquad().highpass(sr, 28, 0.7);

    this.popTimer = 0; this.popEnv = 0; this.popAmp = 0;
    this.popK = 0; this.crackEnv = 0; this.popGap = 1e9; this.popCount = 0;
    this.popLevel = 0.85; // 0 = sessiz, 1 = tam ralli anti-lag
    this.popDur = 5.1;
    this.regen = 0;       // rejen (ŞARJ) şiddeti 0..1: patlamalar yalnız bu varken
    this.regenOff = 1;    // rejenin kesik olduğu süre (sn)
    this.popArm = true;   // yeni bir patlama penceresi açılabilir mi
    this.burstN = 0;      // içinde bulunulan küçük patlama serisinde kalan patlama
    this.samples = [];    // gerçek kayıttan ayıklanmış patlamalar (keskin "çat")
    this.booms = [];      // derin, bas patlamalar ("güm"); büyük patlamalarda katmanlanır
    this.lastBoom = -1;
    this.voices = [];     // çalan kayıt sesleri {buf, pos, rate, gain}
    this.lastSmp = -1;
    this.popWait = 0;     // gaz bırakıldıktan sonra ilk patlamaya kalan süre
    this.popNext = 0;     // sonraki patlamaya kalan süre
    this.kCrack = Math.exp(-1 / (sr * 0.0018));
    this.ctr = 0;
    this.kSmooth = 1 - Math.exp(-1 / (sr * 0.018));
    this.kLoad = 1 - Math.exp(-1 / (sr * 0.025));
    this.kVol = 1 - Math.exp(-1 / (sr * 0.08));
    this.kOn = 1 - Math.exp(-1 / (sr * 0.35));
    this.env = 0;
  }

  /** Motor profilini kur (boru, gövde, ateşleme dizisi) */
  setEngine(prof) {
    const sr = this.sr;
    this.prof = prof;
    this.cyl = 0; this.next = this.deg;
    for (const a of this.pPh) a.fill(2);
    if (prof.type === 'jet') { this.jet = new JetVoice(sr, prof); return; }
    this.jet = null;
    const bk = this.banks[prof.id];
    this.real = bk ? new RealVoice(bk.data, bk.marks, bk.rpm || prof.idle, sr, prof.idle, bk.rpms, bk.phases) : null;
    this.head = prof.heads.map(([d, fb, dm]) => new Pipe(sr, d, fb, dm));
    this.pipe = prof.pipes.map(([d, fb, dm]) => new Pipe(sr, d, fb, dm));
    this.body = prof.body.map(([f, q, db]) => new Biquad().peak(sr, f, q, db));
    this.rasp = new Biquad().bandpass(sr, prof.raspHz, 0.8);
    this.pulseDeg = prof.pulse;
    this.attack = prof.attack;
  }

  set(p) {
    if (p.engine != null && p.engine !== this.prof.id) this.setEngine(engineById(p.engine));
    if (p.rpm != null) this.rpmT = p.rpm;
    if (p.load != null) this.loadT = Math.max(0, Math.min(1, p.load));
    if (p.limiter != null) this.limiterT = !!p.limiter;
    if (p.volume != null) this.volT = p.volume;
    if (p.on != null) this.onT = p.on ? 1 : 0;
    if (p.samples) {
      this.samples = p.samples.filter((b) => b && b.length > 8);
      this.booms = (p.booms || []).filter((b) => b && b.length > 8);
      this.voices = [];
    }
    if (p.pops != null) {
      this.popLevel = Math.max(0, Math.min(1, p.pops));
      this.popDur = 3 + 2.5 * this.popLevel;
    }
    if (p.regen != null) this.regen = Math.max(0, Math.min(1, p.regen));
    if (p.realBank) {
      const b = p.realBank;
      this.banks[b.id] = b;
      if (b.id === this.prof.id) this.setEngine(this.prof);
    }
    if (p.boom && this.jet) this.jet.sonicBoom();
  }

  fire() {
    const P = this.prof;
    const c = this.cyl;
    this.cyl = (c + 1) % P.fire.length;
    const b = P.bank[c];
    // kam lope: rölantide belirgin düzensizlik
    const lopeAmt = P.lope * Math.max(0, 1 - (this.rpm - P.idle) / 2600);
    let amp = P.amp[c] * (1 + lopeAmt * (Math.random() * 2 - 1)) * (0.65 + 0.35 * this.load);
    amp *= 1 + (P.cov || 0.04) * (Math.random() * 2 - 1);   // yanmadan yanmaya fark

    const L = Math.min(1, this.popLevel * P.pops);
    if (this.cut) {
      // kesicide ateşleme kesik (patlama yok: patlamalar yalnız rejen frenlemede)
      amp *= 0.06;
    } else if (L > 0 && this.load < 0.08 && this.popTimer > 0 && this.rpm > 1600) {
      // gaz kesik: düzensiz burble (patlamaların kendisi process() içinde zamanlanır)
      amp *= 0.35 + 0.45 * Math.random();
    }

    const ph = this.pPh[b], pa = this.pAmp[b];
    let slot = 0, oldest = -1e9;
    for (let i = 0; i < 6; i++) if (ph[i] > oldest) { oldest = ph[i]; slot = i; }
    // silindire göre farklı manifold yolu (eşit olmayan uzunluk) + yanmadan yanmaya titreşim:
    // gerçek motorda darbeler birbirinin kopyası değildir; bu, sesi vızıltıdan homurtuya çevirir
    const dly = (P.runner ? P.runner[c] : 0) + (P.jit || 0) * Math.random();
    ph[slot] = -dly / this.pulseDeg;
    pa[slot] = amp * (P.pw ? P.pw[c] : 1);
  }

  /** Seriler arası boşluk (sn): 0,55-1,3 sn; sert frende biraz sık, pencere sonunda seyrek */
  burstGap(L, frac) {
    return ((0.55 + 0.75 * Math.random()) * (1.15 - 0.2 * L) * (1.1 - 0.25 * this.regen)) / (0.6 + 0.4 * frac);
  }

  /**
   * Patlamalar YALNIZ gaz kesik ve rejen frenleme (ŞARJ) varken. Rejen başlayınca hemen değil
   * 0,3-0,65 sn sonra başlar; tek seferde değil, aralarında 0,55-1,3 sn boşluk olan birkaç seri:
   * bazen tek büyük "BAM", bazen 2-4 küçük "pat-pat-pat". Zamanla seyrekleşip söner.
   * Gaz geri gelince ya da rejen bitince durur; yeni pencere için rejen kesilip yeniden başlamalı.
   */
  overrunPops(L) {
    const dt = 1 / this.sr;
    if (this.load > 0.15) { this.popTimer = 0; this.popArm = true; this.burstN = 0; return; }
    if (this.regen < 0.05) {
      this.regenOff += dt;
      if (this.regenOff > 0.4) { this.popTimer = 0; this.popArm = true; this.burstN = 0; }
    } else this.regenOff = 0;
    if (this.popTimer <= 0) {
      if (this.popArm && L > 0 && this.regen > 0.12 && this.load < 0.08 && this.rpm > 1500) {
        this.popArm = false;
        this.popTimer = this.popDur;
        this.popWait = 0.3 + 0.35 * Math.random();
        this.popNext = 0;
        this.burstN = 0;
      }
      return;
    }
    this.popTimer -= dt;
    if (this.popWait > 0) { this.popWait -= dt; return; }
    // rejen anlık zayıfladıysa ya da devir düştüyse bekle (pencere sürer)
    if (!(L > 0) || this.load >= 0.08 || this.rpm < 1500 || this.regen < 0.05) return;
    this.popNext -= dt;
    if (this.popNext > 0) return;
    const frac = Math.max(0, this.popTimer / this.popDur);
    const g = (0.4 + 0.6 * L) * (0.5 + 0.5 * frac) * (0.8 + 0.3 * this.regen);
    if (this.burstN > 0) {
      // küçük seri devam ediyor
      this.triggerPop((0.4 + 0.3 * Math.random()) * g, false);
      this.burstN--;
      this.popNext = this.burstN > 0 ? 0.07 + 0.08 * Math.random() : this.burstGap(L, frac);
    } else if (Math.random() < 0.3 + 0.1 * L + 0.15 * this.regen) {
      // tek büyük patlama
      this.triggerPop((1.2 + 0.4 * Math.random()) * g, true);
      this.popNext = this.burstGap(L, frac);
    } else {
      // 2-4 küçük patlama arka arkaya
      this.burstN = 1 + Math.floor(Math.random() * 3);
      this.triggerPop((0.45 + 0.3 * Math.random()) * g, false);
      this.popNext = 0.07 + 0.08 * Math.random();
    }
  }

  /** Kayıttan bir patlama çal (aynısını art arda seçme), hafif perde/şiddet farkıyla */
  playSample(list, last, gain) {
    let k = Math.floor(Math.random() * list.length);
    if (k === last && list.length > 1) k = (k + 1) % list.length;
    if (this.voices.length >= 6) this.voices.shift();
    this.voices.push({ buf: list[k], pos: 0, rate: 0.94 + 0.12 * Math.random(), gain });
    return k;
  }

  triggerPop(a, big = false) {
    if (this.samples.length) {
      const g = Math.min(1.3, a) * 0.75;
      this.lastSmp = this.playSample(this.samples, this.lastSmp, big && this.booms.length ? g * 0.7 : g);
      // büyük patlama: altına derin "güm" katmanı -> dolgun "BAM"
      if (big && this.booms.length) this.lastBoom = this.playSample(this.booms, this.lastBoom, g * 0.85);
      this.popGap = 0;
      this.popCount++;
      return;
    }
    this.popEnv = 1;
    this.crackEnv = 1;
    this.popAmp = a;
    this.popK = Math.exp(-1 / (this.sr * (0.006 + 0.008 * Math.random())));
    this.popGap = 0;
    this.popCount++;
  }

  bankSample(b, dPh) {
    const ph = this.pPh[b], pa = this.pAmp[b];
    const at = this.attack;
    let s = 0;
    for (let i = 0; i < 6; i++) {
      const x = ph[i];
      if (x < 0) { ph[i] = x + dPh; continue; }
      if (x < 1) {
        // keskin açılış (blowdown) + üstel sönüm
        const v = x < at ? Math.sin((x / at) * (Math.PI / 2)) : Math.exp(-(x - at) * 4.2) * (1 - x * x);
        s += v * pa[i];
        ph[i] = x + dPh;
      }
    }
    return s;
  }

  process(outL, outR) {
    if (this.jet) return this.processJet(outL, outR);
    const n = outL.length, sr = this.sr, P = this.prof;
    for (let i = 0; i < n; i++) {
      this.rpm += (this.rpmT - this.rpm) * this.kSmooth;
      this.load += (this.loadT - this.load) * this.kLoad;
      this.vol += (this.volT - this.vol) * this.kVol;
      this.on += (this.onT - this.on) * this.kOn;

      // kesici: ~13 Hz ateşleme kesme + devir testere dişi
      let rpm = this.rpm;
      if (this.limiterT) {
        this.limPh += P.limHz / sr;
        if (this.limPh >= 1) this.limPh -= 1;
        this.cut = this.limPh < 0.42;
        rpm -= 220 * this.limPh;
      } else this.cut = false;

      // gaz kesik + rejen frenleme: patlama penceresi
      this.overrunPops(Math.min(1, this.popLevel * P.pops));

      const dDeg = (rpm * 6) / sr;
      this.deg += dDeg;
      while (this.deg >= this.next) {
        const c = this.cyl;
        this.fire();
        this.next += P.fire[c];
      }
      if (this.deg > 7200) { this.deg -= 7200; this.next -= 7200; }

      // modülasyonlar (her 32 örnekte)
      if ((this.ctr++ & 31) === 0) {
        // susturucu rölantide de ~1,4 kHz'e açık: telefon hoparlörü 200 Hz altını veremez, rölanti duyulsun
        const fc = P.muff * 1.6 + 0.75 * P.muffLoad * Math.pow(this.load, 0.8) + 0.45 * this.rpm;
        this.muff.set(sr, fc, 0.85);
        this.muffR.set(sr, fc * 0.92, 0.85);
        this.realLp.set(sr, 1500 + 1300 * this.load, 0.6);
      }

      const dPh = dDeg / this.pulseDeg;
      const rpmN = Math.max(0, (this.rpm - P.idle) / (P.redline - P.idle));
      const y0 = this.pipe[0].run(this.head[0].run(this.dc[0].run(this.bankSample(0, dPh))));
      const y1 = this.pipe[1].run(this.head[1].run(this.dc[1].run(this.bankSample(1, dPh))));
      const e = Math.abs(y0) + Math.abs(y1);
      this.env += (e - this.env) * 0.02;

      // X-pipe karışımı + gövde rezonansları
      let mid = y0 * P.xmix + y1 * (1 - P.xmix);
      for (const bq of this.body) mid = bq.run(mid);

      // rasp: darbe zarfıyla modüle edilmiş gürültü
      const nz = (Math.random() * 2 - 1) * this.env;
      mid += this.rasp.run(nz) * (0.12 + 0.55 * this.load) * (0.25 + rpmN) * P.rasp;

      // patlama: darbe boru rezonansından geçip egzoz sesine karışır
      this.popGap++;
      const pn = Math.random() * 2 - 1;
      const exc = this.popEnv > 1e-4 ? this.popEnv * (0.7 + 0.3 * pn) * this.popAmp : 0;
      this.popEnv *= this.popK;
      const thump = this.popHp.run(this.popBody.run(this.popLp.lp(this.popPipe.run(exc))));
      mid += thump * 1.2;
      // susturucuyu baypas eden doğrudan darbe + keskin çatırtı
      let crack = thump * 0.55;
      if (this.crackEnv > 1e-4) {
        crack += this.crackHp.run(this.crackBp.run(pn)) * this.crackEnv * this.popAmp * 0.9;
        this.crackEnv *= this.kCrack;
      }

      // doygunluk (yükle artar)
      const drive = (1.2 + 1.8 * this.load + 0.6 * rpmN) * P.drive;
      const sat = Math.tanh(mid * drive * 0.9) / Math.tanh(drive * 0.9);

      // gerçek kayıt: ana motor sesi; sentez yalnızca yükle gelen sertlik için hafifçe eklenir
      let side = (y0 - y1) * 0.12;
      let eng = sat;
      if (this.real) {
        const rv = this.real;
        const burble = this.popTimer > 0 && this.load < 0.08 && this.rpm > 1600;
        rv.gainJ = this.cut ? 0.08 : burble ? 0.45 : 0.75 + 0.25 * Math.min(1, this.load * 2);
        rv.jit = burble ? 0.55 : 0.08;
        const x = rv.sample(rpm) * 1.25 * (P.realGain || 1) * (1 + 1.5 * this.load);
        const rd = 1 + 0.8 * this.load;
        // gerçek kayıttaki yüksek frekans (rüzgâr, mekanik cızırtı) yumuşatılır: tiz değil dolgun
        const rs = this.realLp.lp(Math.tanh(x * rd) / Math.sqrt(rd));
        const ks = 0.06 + 0.14 * this.load * rpmN;
        eng = rs + sat * ks;
        side *= ks;
      }
      // kayıttan patlamalar susturucuyu baypas eder
      let smp = 0;
      for (let v = this.voices.length - 1; v >= 0; v--) {
        const o = this.voices[v], i0 = o.pos | 0;
        if (i0 + 1 >= o.buf.length) { this.voices.splice(v, 1); continue; }
        const f = o.pos - i0;
        smp += (o.buf[i0] * (1 - f) + o.buf[i0 + 1] * f) * o.gain;
        o.pos += o.rate;
      }
      crack += smp;
      // egzoz seviyesi gaza bağlı ama ölçülü: rölanti/seyir duyulur, tam gaz bağırmaz (patlamalar hariç);
      // düşük devirde darbe seyrek olduğundan seviye telafisi (rölantide +6-7 dB)
      const lvl = (0.85 + 0.15 * this.load) * Math.min(2.4, Math.max(1, Math.pow(4000 / Math.max(this.rpm, 300), 0.5)));
      let l = this.muff.lp(eng + side) * lvl + crack;
      let r = this.muffR.lp(eng - side) * lvl + crack * 0.9;
      l = this.presL.run(this.outHp.run(l));
      r = this.presR.run(this.outHpR.run(r));

      const g = 0.62 * this.vol * this.on * P.gain;
      outL[i] = Math.tanh(l * g * 1.1);
      if (outR) outR[i] = Math.tanh(r * g * 1.1);
    }
  }

  processJet(outL, outR) {
    const n = outL.length, J = this.jet;
    for (let i = 0; i < n; i++) {
      this.rpm += (this.rpmT - this.rpm) * this.kSmooth;
      this.load += (this.loadT - this.load) * this.kLoad;
      this.vol += (this.volT - this.vol) * this.kVol;
      this.on += (this.onT - this.on) * this.kOn;
      const [l, r] = J.sample(this.rpm, this.load, this.on);
      const g = 1.25 * this.vol * this.on;
      outL[i] = Math.tanh(l * g);
      if (outR) outR[i] = Math.tanh(r * g);
    }
  }
}

/**
 * Ard yakıcılı turbofan. N1 (alçak basınç mili) devri ses motorunun "rpm"idir.
 * - fan kanat geçiş tonu (N1/60 × kanat) ve uç hızı sesüstüne çıkınca mil katlarında
 *   "buzz-saw" tonları; yüksek basınç kompresör ıslığı
 * - jet gürültüsü: hızla (N1) hem şiddeti hem parlaklığı artan geniş bant
 * - ard yakıcı: derin, titreşen gürleme + seyrek "çıtırtı" darbeleri; yanınca "vuump"
 * - ses duvarı: çift N dalgası (pruva ve kuyruk şoku)
 */
class JetVoice {
  constructor(sr, prof) {
    this.sr = sr; this.p = prof;
    this.ph = new Float64Array(8);
    this.roarL = new SVF(); this.roarR = new SVF();
    this.rumble = new SVF(); this.rumble.set(sr, 140, 0.8);
    this.rumbleR = new SVF(); this.rumbleR.set(sr, 120, 0.8);
    this.crackBp = new Biquad().bandpass(sr, 700, 0.7);
    this.hiss = new Biquad().highpass(sr, 4500, 0.7);
    // kulağı yoran tizleri yumuşat: tonlar, testere dişi ve çıkış alçak geçirenden geçer
    this.toneLp = new SVF(); this.toneLp.set(sr, 1500, 0.6);
    this.buzzLp = new SVF(); this.buzzLp.set(sr, 900, 0.7);
    this.lowL = new SVF(); this.lowR = new SVF();
    this.outL = new SVF(); this.outL.set(sr, 3000, 0.6);
    this.outR = new SVF(); this.outR.set(sr, 3000, 0.6);
    this.boomLp = new SVF(); this.boomLp.set(sr, 900, 0.7);
    this.whoompLp = new SVF(); this.whoompLp.set(sr, 260, 0.9);
    this.ab = 0; this.abOn = false; this.abT = 0; this.boomed = false;
    this.flutter = 0; this.flT = 0;
    this.crackEnv = 0; this.whoomp = 0;
    this.boomT = -1;  // sn: N dalgası zamanı
    this.ctr = 0;
    this.kAb = 1 - Math.exp(-1 / (sr * 0.25));
  }

  sonicBoom() { this.boomT = 0; }

  sample(rpm, load, on) {
    const sr = this.sr, p = this.p;
    const n1 = Math.max(0, rpm / p.redline);
    // ard yakıcı: gaz son %15'te
    const want = load > 0.85 && n1 > 0.9 && on > 0.5;
    if (want && !this.abOn) { this.abOn = true; this.whoomp = 1; this.abT = 0; }
    if (!want && this.abOn && load < 0.75) { this.abOn = false; this.boomed = false; }
    this.ab += ((this.abOn ? 1 : 0) - this.ab) * this.kAb;
    if (this.abOn) {
      this.abT += 1 / sr;
      // tam ard yakıcıda ~1,8 sn sonra ses duvarı
      if (!this.boomed && this.abT > 1.8) { this.boomed = true; this.boomT = 0; }
    }
    if ((this.ctr++ & 31) === 0) {
      // jet gürültüsü uzaktan dinlenince alçak-orta frekanslıdır (büyük jette tepe birkaç yüz Hz)
      const fc = 160 + 1300 * n1 * n1 + 700 * this.ab;
      this.roarL.set(sr, fc, 0.6); this.roarR.set(sr, fc * 0.93, 0.6);
      const fl = 70 + 220 * n1;
      this.lowL.set(sr, fl, 0.7); this.lowR.set(sr, fl * 0.9, 0.7);
    }
    // tonlar
    const shaftHz = (n1 * p.redline) / 60;
    const bpf = shaftHz * p.blades;
    const hpHz = ((0.62 + 0.38 * n1) * p.hpMax) / 60 * 31;
    const ph = this.ph;
    ph[0] = (ph[0] + bpf / sr) % 1;
    ph[1] = (ph[1] + (2 * bpf) / sr) % 1;
    ph[2] = (ph[2] + hpHz / sr) % 1;
    let tone = Math.sin(TAU * ph[0]) * 0.035 + Math.sin(TAU * ph[1]) * 0.008 + Math.sin(TAU * ph[2]) * 0.012 * (0.4 + 0.6 * n1);
    // buzz-saw: uç hızı sesüstü (N1 > %80): mil frekansının katları, testere dişi
    const bz = Math.max(0, (n1 - 0.8) / 0.2);
    if (bz > 0) {
      ph[3] = (ph[3] + shaftHz / sr) % 1;
      const saw = 2 * ph[3] - 1;
      tone += this.buzzLp.lp(saw - Math.sin(TAU * ph[3]) * 0.6) * 0.14 * bz;
    }
    tone = this.toneLp.lp(tone);
    // jet gürültüsü (gürültü gücü ~ hızın yüksek kuvveti)
    const nl = Math.random() * 2 - 1, nr = Math.random() * 2 - 1;
    const roarAmp = 0.3 + 0.8 * n1 * n1 + 0.25 * this.ab;
    const lowAmp = 0.8 + 1.4 * n1 * n1 + 0.4 * this.ab;
    let l = this.roarL.lp(nl) * roarAmp + this.lowL.lp(nl) * lowAmp + this.hiss.run(nl) * 0.006 * n1;
    let r = this.roarR.lp(nr) * roarAmp + this.lowR.lp(nr) * lowAmp;
    // ard yakıcı: titreşen derin gürleme + çıtırtı
    if (this.ab > 0.01) {
      this.flT -= 1 / sr;
      if (this.flT <= 0) { this.flT = 0.05 + Math.random() * 0.1; this.flutterT = 0.6 + Math.random() * 0.4; }
      this.flutter += ((this.flutterT || 1) - this.flutter) * 0.002;
      const rb = this.rumble.lp(nl * 3) * this.ab * this.flutter * 1.3;
      const rbR = this.rumbleR.lp(nr * 3) * this.ab * this.flutter * 1.3;
      l += rb; r += rbR;
      if (Math.random() < (90 * this.ab) / sr) this.crackEnv = 0.6 + 0.6 * Math.random();
      const cr = this.crackBp.run(nl) * this.crackEnv;
      this.crackEnv *= 0.9965;
      l += cr * 0.8; r += cr * 0.65;
    }
    // ard yakıcı tutuşması: "vuump"
    if (this.whoomp > 1e-3) {
      const w = this.whoompLp.lp(nl * 4 + Math.sin(TAU * 48 * (1 - this.whoomp)) * 2) * this.whoomp * 1.8;
      l += w; r += w;
      this.whoomp *= 1 - 1 / (sr * 0.35);
    }
    // ses duvarı: iki N dalgası (0,12 sn ara), her biri ~90 ms
    if (this.boomT >= 0) {
      const t = this.boomT;
      const N = (u) => (u >= 0 && u < 0.09 ? 1 - (2 * u) / 0.09 : 0);
      const b = this.boomLp.lp(N(t) + N(t - 0.12) * 0.9) * 1.8;
      l += b; r += b;
      this.boomT += 1 / sr;
      if (this.boomT > 0.5) this.boomT = -1;
    }
    const idleMix = 0.35 + 0.65 * Math.min(1, n1 / 0.4);
    return [this.outL.lp(l + tone) * idleMix, this.outR.lp(r + tone * 0.95) * idleMix];
  }
}
