// Gerçek zamanlı crossplane V8 egzoz sentezi.
// - 720° krank çevrimi, 90° eşit ateşleme, ateşleme sırası 1-8-7-2-6-5-4-3
//   (sol/sağ bank dizisi L R L R R L R L) -> bank başına düzensiz 180/270/180/90°
//   aralıklar = klasik V8 "homurtusu".
// - Her bank kendi manifold/boru rezonansından geçer, X-pipe'ta karışır.
// - Rölantide kam "lope" düzensizliği, yükle açılan susturucu, rasp gürültüsü,
//   gaz kesince patlamalar, 185 km/s'de kesiciye dayanma.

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

const BANK = [0, 1, 0, 1, 1, 0, 1, 0]; // 1-8-7-2-6-5-4-3: tek no sol bank
const CYL = [1.0, 0.94, 1.05, 0.97, 1.03, 0.95, 1.04, 0.98]; // silindir farkları
const PULSE_DEG = 170; // egzoz darbesi uzunluğu (krank derecesi)

export class EngineDSP {
  constructor(sr) {
    this.sr = sr;
    this.rpm = 850; this.rpmT = 850;
    this.load = 0; this.loadT = 0;
    this.limiterT = false; this.limPh = 0; this.cut = false;
    this.vol = 0.8; this.volT = 0.8;
    this.on = 0; this.onT = 0; // çalıştır/durdur yumuşak geçiş

    this.deg = 0; this.next = 0; this.cyl = 0;
    // her bank için en fazla 4 eşzamanlı darbe
    this.pPh = [new Float32Array(4).fill(2), new Float32Array(4).fill(2)];
    this.pAmp = [new Float32Array(4), new Float32Array(4)];

    this.dc = [new Biquad().highpass(sr, 22, 0.7), new Biquad().highpass(sr, 22, 0.7)];
    this.pipe = [new Pipe(sr, 0.0098, -0.5, 0.55), new Pipe(sr, 0.0113, -0.5, 0.5)];
    this.head = [new Pipe(sr, 0.0021, -0.35, 0.7), new Pipe(sr, 0.0026, -0.35, 0.7)];
    this.body1 = new Biquad().peak(sr, 115, 1.1, 7);
    this.body2 = new Biquad().peak(sr, 380, 1.4, 4);
    this.body3 = new Biquad().peak(sr, 1250, 1.2, 2.5);
    this.muff = new SVF();
    this.muffR = new SVF();
    this.rasp = new Biquad().bandpass(sr, 2100, 0.8);
    // patlama yolu: egzozda yanan yakıt -> tek basınç darbesi + kısa boru çınlaması
    this.popPipe = new Pipe(sr, 0.0064, -0.55, 0.55);
    this.popLp = new SVF();
    this.popLp.set(sr, 1700, 0.7);
    this.popBody = new Biquad().peak(sr, 170, 1.0, 6);
    this.popHp = new Biquad().highpass(sr, 55, 0.7);
    this.crackBp = new Biquad().bandpass(sr, 3400, 0.6);
    this.crackHp = new Biquad().highpass(sr, 900, 0.7);
    this.outHp = new Biquad().highpass(sr, 28, 0.7);
    this.outHpR = new Biquad().highpass(sr, 28, 0.7);

    this.popTimer = 0; this.popEnv = 0; this.popAmp = 0; this.loadPeak = 0;
    this.popK = 0; this.crackEnv = 0; this.popGap = 1e9; this.popCount = 0;
    this.popLevel = 0.85; // 0 = sessiz, 1 = tam ralli anti-lag
    this.popDur = 3.7;
    this.samples = [];    // gerçek kayıttan ayıklanmış patlamalar (keskin "çat")
    this.booms = [];      // derin, bas patlamalar ("güm"); büyük patlamalarda katmanlanır
    this.lastBoom = -1;
    this.voices = [];     // çalan kayıt sesleri {buf, pos, rate, gain}
    this.lastSmp = -1;
    this.burst = 0;       // seri patlamada kalan adet
    this.burstGap = 0;
    this.kCrack = Math.exp(-1 / (sr * 0.0018));
    this.ctr = 0;
    this.kSmooth = 1 - Math.exp(-1 / (sr * 0.018));
    this.kLoad = 1 - Math.exp(-1 / (sr * 0.025));
    this.kVol = 1 - Math.exp(-1 / (sr * 0.08));
    this.kOn = 1 - Math.exp(-1 / (sr * 0.35));
    this.kPeak = Math.exp(-1 / (sr * 0.6));
    this.env = 0;
  }

  set(p) {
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
      this.popDur = 2 + 2 * this.popLevel;
    }
  }

  fire() {
    const c = this.cyl;
    this.cyl = (c + 1) & 7;
    const b = BANK[c];
    // kam lope: rölantide belirgin düzensizlik
    const lopeAmt = 0.22 * Math.max(0, 1 - (this.rpm - 800) / 2600);
    let amp = CYL[c] * (1 + lopeAmt * (Math.random() * 2 - 1)) * (0.3 + 0.7 * this.load);
    amp *= 1 + 0.04 * (Math.random() * 2 - 1);

    const gapS = this.popGap / this.sr;
    const L = this.popLevel;
    if (this.cut) {
      // kesicide ateşleme kesik; ralli gibi kesici patlamaları
      amp *= 0.06;
      if (L > 0 && gapS > 0.045 && Math.random() < 0.22 * L) this.popShot(L);
    } else if (L > 0 && this.load < 0.08 && this.popTimer > 0 && this.rpm > 1600) {
      // gaz kesik: düzensiz burble + anti-lag patlama serileri
      const frac = this.popTimer / this.popDur;
      amp *= 0.22 + 0.45 * Math.random();
      if (this.burst > 0 && gapS > this.burstGap) {
        this.burst--;
        this.popShot(L);
      } else {
        // patlama/sn (gerçek kayıtların kendi kuyruğu olduğu için biraz daha seyrek)
        const rate = L * (6 + 18 * frac) * Math.min(1, (this.rpm - 1500) / 1500) * (this.samples.length ? 0.6 : 1);
        const firingHz = (this.rpm / 60) * 4;
        if (gapS > (this.samples.length ? 0.05 : 0.03) && Math.random() < rate / firingHz) {
          this.popShot(L);
          // seri: 2-4 patlama art arda (ra-ta-ta)
          if (Math.random() < 0.45 * L) this.burst = 1 + Math.floor(Math.random() * 3);
        }
      }
    }

    const ph = this.pPh[b], pa = this.pAmp[b];
    let slot = 0, oldest = -1;
    for (let i = 0; i < 4; i++) if (ph[i] > oldest) { oldest = ph[i]; slot = i; }
    ph[slot] = 0;
    pa[slot] = amp;
  }

  /** Tek patlama: büyük "BAM" ya da orta "pat" */
  popShot(L) {
    const big = Math.random() < 0.15 + 0.35 * L;
    const a = big ? 1.2 + 0.4 * Math.random() : 0.5 + 0.4 * Math.random();
    // gerçek anti-lag serilerinde patlamalar ~60-130 ms arayla gelir
    this.burstGap = this.samples.length ? 0.06 + 0.07 * Math.random() : 0.03 + 0.035 * Math.random();
    this.triggerPop(a * (0.4 + 0.6 * L), big);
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
    let s = 0;
    for (let i = 0; i < 4; i++) {
      const x = ph[i];
      if (x < 1) {
        // keskin açılış (blowdown) + üstel sönüm
        const v = x < 0.09 ? Math.sin((x / 0.09) * (Math.PI / 2)) : Math.exp(-(x - 0.09) * 4.2) * (1 - x * x);
        s += v * pa[i];
        ph[i] = x + dPh;
      }
    }
    return s;
  }

  process(outL, outR) {
    const n = outL.length, sr = this.sr;
    for (let i = 0; i < n; i++) {
      this.rpm += (this.rpmT - this.rpm) * this.kSmooth;
      this.load += (this.loadT - this.load) * this.kLoad;
      this.vol += (this.volT - this.vol) * this.kVol;
      this.on += (this.onT - this.on) * this.kOn;

      // kesici: ~13 Hz ateşleme kesme + devir testere dişi
      let rpm = this.rpm;
      if (this.limiterT) {
        this.limPh += 13 / sr;
        if (this.limPh >= 1) this.limPh -= 1;
        this.cut = this.limPh < 0.42;
        rpm -= 220 * this.limPh;
      } else this.cut = false;

      // gaz kesildiğinde patlama penceresi
      this.loadPeak = Math.max(this.loadPeak * this.kPeak, this.load);
      if (this.load < 0.08 && this.loadPeak > 0.2 && this.rpm > 2000) {
        this.popTimer = this.popDur;
        this.loadPeak = 0;
      }
      if (this.popTimer > 0) this.popTimer -= 1 / sr;

      const dDeg = (rpm * 6) / sr;
      this.deg += dDeg;
      while (this.deg >= this.next) {
        this.fire();
        this.next += 90;
      }
      if (this.deg > 7200) { this.deg -= 7200; this.next -= 7200; }

      // modülasyonlar (her 32 örnekte)
      if ((this.ctr++ & 31) === 0) {
        const fc = 650 + 4200 * Math.pow(this.load, 0.8) + 0.45 * this.rpm;
        this.muff.set(sr, fc, 0.85);
        this.muffR.set(sr, fc * 0.92, 0.85);
      }

      const dPh = dDeg / PULSE_DEG;
      const rpmN = Math.max(0, (this.rpm - 800) / 7200);
      const y0 = this.pipe[0].run(this.head[0].run(this.dc[0].run(this.bankSample(0, dPh))));
      const y1 = this.pipe[1].run(this.head[1].run(this.dc[1].run(this.bankSample(1, dPh))));
      const e = Math.abs(y0) + Math.abs(y1);
      this.env += (e - this.env) * 0.02;

      // X-pipe karışımı + gövde rezonansları
      let mid = y0 * 0.55 + y1 * 0.45;
      mid = this.body1.run(mid);
      mid = this.body2.run(mid);
      mid = this.body3.run(mid);

      // rasp: darbe zarfıyla modüle edilmiş gürültü
      const nz = (Math.random() * 2 - 1) * this.env;
      mid += this.rasp.run(nz) * (0.12 + 0.55 * this.load) * (0.25 + rpmN);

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
      const drive = 1.2 + 2.6 * this.load + 0.6 * rpmN;
      const sat = Math.tanh(mid * drive * 0.9) / Math.tanh(drive * 0.9);

      const side = (y0 - y1) * 0.12;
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
      let l = this.muff.lp(sat + side) + crack;
      let r = this.muffR.lp(sat - side) + crack * 0.9;
      l = this.outHp.run(l);
      r = this.outHpR.run(r);

      const g = 0.62 * this.vol * this.on;
      outL[i] = Math.tanh(l * g * 1.1);
      if (outR) outR[i] = Math.tanh(r * g * 1.1);
    }
  }
}
