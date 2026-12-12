// Togg'un ön yolcu ekranındaki kadran uygulamasının görünümünde iki yuvarlak kadran:
//  - HizKadrani: ±130° açık, bölmeli hız yayı (dolu kısım açık gri), ortada büyük hız, "km/s"
//  - GucKadrani: 8 bölmeli tam halka. Üst yarı: GÜÇ turuncu tepeden saat yönünde, ŞARJ mavi
//    tepeden ters yönde, her biri çeyrek tur. Alt yarı batarya: soldan (9 yönü) aşağı doğru,
//    dolu batarya = yarım tur. Ortada V8 devri, altında (kameradan) batarya yüzdesi.
// Sabit katman boyut değişince bir kez çizilir; her karede yalnız değişen kısım çizilir.

const DPR = Math.min(window.devicePixelRatio || 1, 2);
const FONT = '"Saira Semi Condensed", system-ui, sans-serif';
const ORANGE = '#f9b10f', CYAN = '#2bb7e6', BATT = '#82d4ea';
const FILL_HI = '#eceeeb', FILL_LO = '#a9ada9', TRACK = 'rgba(120,112,106,.42)';
const SEP = 'rgba(10,8,8,.85)';
const ang = (deg) => ((deg - 90) * Math.PI) / 180; // 0° = tepe, saat yönü +

class Base {
  constructor(cv) {
    this.cv = cv;
    this.size = 0;
    this.base = null;
    if (document.fonts && document.fonts.status !== 'loaded') document.fonts.ready.then(() => { this.size = 0; });
  }
  /** Boyut değiştiyse tuvali ve sabit katmanı yeniden hazırla */
  prepare() {
    const W = this.cv.clientWidth;
    if (!W) return null;
    if (W !== this.size) {
      this.size = W;
      const px = Math.round(W * DPR);
      this.cv.width = this.cv.height = px;
      const off = document.createElement('canvas');
      off.width = off.height = px;
      const oc = off.getContext('2d');
      oc.setTransform(DPR, 0, 0, DPR, 0, 0);
      this.drawStatic(oc, W / 2, W / 2, W * 0.4);
      this.base = off;
    }
    const c = this.cv.getContext('2d');
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.cv.width, this.cv.height);
    c.drawImage(this.base, 0, 0);
    c.setTransform(DPR, 0, 0, DPR, 0, 0);
    const W2 = this.size / 2;
    return { c, cx: W2, cy: W2, R: this.size * 0.4 };
  }
}

/** Bölmeli bant: a0..a1 derece, ayırıcılar her `step` derecede */
function band(c, cx, cy, R, a0, a1, style, width) {
  c.strokeStyle = style;
  c.lineWidth = width;
  c.lineCap = 'butt';
  c.beginPath(); c.arc(cx, cy, R, ang(a0), ang(a1)); c.stroke();
}
function separators(c, cx, cy, r0, r1, a0, a1, step) {
  c.strokeStyle = SEP;
  c.lineWidth = Math.max(1.5, r1 * 0.012);
  c.beginPath();
  for (let a = a0 + step; a < a1 - 1e-6; a += step) {
    const t = ang(a), ca = Math.cos(t), sa = Math.sin(t);
    c.moveTo(cx + ca * r0, cy + sa * r0); c.lineTo(cx + ca * r1, cy + sa * r1);
  }
  c.stroke();
}

export class HizKadrani extends Base {
  constructor(cv, { max = 185 } = {}) {
    super(cv);
    this.max = max;
    this.a0 = -130; this.a1 = 130;
  }

  drawStatic(c, cx, cy, R) {
    const bw = R * 0.13;
    band(c, cx, cy, R - bw / 2, this.a0, this.a1, TRACK, bw);
  }

  /** s: {kmh, on} */
  draw(s) {
    const p = this.prepare();
    if (!p) return;
    const { c, cx, cy, R } = p;
    const bw = R * 0.13, rm = R - bw / 2;
    const f = Math.max(0, Math.min(1, s.kmh / this.max));
    if (f > 0.002) {
      const a = this.a0 + (this.a1 - this.a0) * f;
      const g = c.createLinearGradient(cx - R, cy + R, cx + R * 0.3, cy - R);
      g.addColorStop(0, FILL_LO); g.addColorStop(1, FILL_HI);
      band(c, cx, cy, rm, this.a0, a, g, bw);
    }
    separators(c, cx, cy, R - bw, R, this.a0, this.a1, 10);
    c.textAlign = 'center'; c.textBaseline = 'alphabetic';
    c.fillStyle = s.on ? '#ffffff' : '#9a948f';
    c.font = `700 ${Math.round(R * 0.5)}px ${FONT}`;
    c.fillText(String(Math.round(s.kmh)), cx, cy + R * 0.14);
    c.font = `500 ${Math.round(R * 0.15)}px ${FONT}`;
    c.fillStyle = '#e8e4e0';
    c.fillText('km/s', cx, cy + R * 0.36);
  }
}

export class GucKadrani extends Base {
  constructor(cv, { powerSpan = 90, regenSpan = 90 } = {}) {
    super(cv);
    this.powerSpan = powerSpan;   // tam güç = tepeden saat yönünde bu kadar derece
    this.regenSpan = regenSpan;   // tam şarj = tepeden ters yönde
  }

  drawStatic(c, cx, cy, R) {
    const bw = R * 0.13;
    band(c, cx, cy, R - bw / 2, 0, 360, TRACK, bw);
    // ince açık kenar çizgileri (Togg'daki gibi)
    c.strokeStyle = 'rgba(235,232,228,.55)';
    c.lineWidth = 1;
    c.beginPath(); c.arc(cx, cy, R, 0, Math.PI * 2); c.stroke();
    c.beginPath(); c.arc(cx, cy, R - bw, 0, Math.PI * 2); c.stroke();
    c.fillStyle = '#e8e4e0';
    c.font = `600 ${Math.round(R * 0.095)}px ${FONT}`;
    c.textAlign = 'center'; c.textBaseline = 'middle';
    const label = (txt, deg, rr) => {
      // harf aralıklı, yay üzerinde
      const chars = [...txt], spread = 4.2;
      chars.forEach((ch, i) => {
        const a = ang(deg + (i - (chars.length - 1) / 2) * spread * (deg > 90 && deg < 270 ? -1 : 1));
        c.save();
        c.translate(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
        c.rotate(a + (deg > 90 && deg < 270 ? -Math.PI / 2 : Math.PI / 2));
        c.fillText(ch, 0, 0);
        c.restore();
      });
    };
    label('ŞARJ', -22, R * 1.1);
    label('GÜÇ', 18, R * 1.1);
    label('BATARYA', 180, R * 1.1);
  }

  /** s: {power 0..1, regen 0..1, battery 0..1|null, rpm, limiter, flash, on} */
  draw(s) {
    const p = this.prepare();
    if (!p) return;
    const { c, cx, cy, R } = p;
    const bw = R * 0.13, rm = R - bw / 2;
    if (s.power > 0.005) band(c, cx, cy, rm, 0, this.powerSpan * Math.min(1, s.power), ORANGE, bw);
    if (s.regen > 0.005) band(c, cx, cy, rm, -this.regenSpan * Math.min(1, s.regen), 0, CYAN, bw);
    if (s.battery > 0.005) band(c, cx, cy, rm, 270 - 180 * Math.min(1, s.battery), 270, BATT, bw);
    separators(c, cx, cy, R - bw, R, 0, 360, 45);
    // tepe ayırıcısı
    separators(c, cx, cy, R - bw, R, -45, 45, 45);
    c.textAlign = 'center'; c.textBaseline = 'alphabetic';
    c.fillStyle = s.flash ? '#ff3b47' : s.on ? '#ffffff' : '#9a948f';
    c.font = `700 ${Math.round(R * 0.38)}px ${FONT}`;
    const jet = s.jet;
    c.fillText(!s.on ? '0' : jet ? `%${Math.round(s.n1 * 100)}` : String(Math.round(s.rpm / 10) * 10), cx, cy + R * 0.1);
    c.font = `500 ${Math.round(R * 0.15)}px ${FONT}`;
    c.fillStyle = s.limiter ? '#ff3b47' : s.ab ? ORANGE : '#e8e4e0';
    c.fillText(s.limiter ? 'KESİCİ' : !s.on ? 'KAPALI' : jet ? (s.ab ? 'ARD YAKICI' : 'N1') : 'dev/dk', cx, cy + R * 0.32);
    c.font = `800 ${Math.round(R * 0.13)}px ${FONT}`;
    c.fillStyle = s.on ? CYAN : '#5d5853';
    c.fillText(s.label || 'V8', cx, cy - R * 0.42);
    if (s.battery != null) {
      c.font = `600 ${Math.round(R * 0.15)}px ${FONT}`;
      c.fillStyle = BATT;
      c.fillText(`%${Math.round(s.battery * 100)}`, cx, cy + R * 0.62);
    }
  }
}

/**
 * Devir saati (Motor sayfası): 240° yay, her 1000 dev/dk çizgi, kırmızı bölge, ibre.
 * Jette 0-110 % N1, son %10 ard yakıcı bölgesi.
 */
export class Takometre extends Base {
  constructor(cv) { super(cv); this.prof = null; }
  setProfile(p) { this.prof = p; this.size = 0; }

  get scale() {
    const p = this.prof;
    if (!p) return { max: 9000, red: 7800, step: 1000, jet: false };
    if (p.type === 'jet') return { max: 1.1, red: 1.0, step: 0.1, jet: true };
    return { max: Math.ceil((p.limiter + 600) / 1000) * 1000, red: p.redline, step: 1000, jet: false };
  }

  drawStatic(c, cx, cy, R) {
    const { max, red, step, jet } = this.scale;
    const a0 = -120, a1 = 120, A = (v) => a0 + ((a1 - a0) * v) / max;
    band(c, cx, cy, R * 0.94, a0, a1, TRACK, R * 0.05);
    band(c, cx, cy, R * 0.94, A(red), a1, 'rgba(255,59,71,.75)', R * 0.05);
    c.strokeStyle = '#d9d4cf';
    c.fillStyle = '#e8e4e0';
    c.textAlign = 'center'; c.textBaseline = 'middle';
    c.font = `600 ${Math.round(R * 0.13)}px ${FONT}`;
    for (let v = 0; v <= max + 1e-9; v += step / 2) {
      const major = Math.abs((v / step) - Math.round(v / step)) < 1e-6;
      const t = ang(A(v)), ca = Math.cos(t), sa = Math.sin(t);
      c.lineWidth = major ? 2.5 : 1.2;
      c.beginPath(); c.moveTo(cx + ca * R * (major ? 0.78 : 0.84), cy + sa * R * (major ? 0.78 : 0.84)); c.lineTo(cx + ca * R * 0.9, cy + sa * R * 0.9); c.stroke();
      if (major) c.fillText(jet ? String(Math.round(v * 100)) : String(Math.round(v / 1000)), cx + ca * R * 0.64, cy + sa * R * 0.64);
    }
    c.font = `500 ${Math.round(R * 0.1)}px ${FONT}`;
    c.fillStyle = '#9a948f';
    c.fillText(jet ? 'N1 %' : '×1000 dev/dk', cx, cy + R * 0.38);
  }

  /** s: {rpm, load, on, limiter, ab, label} */
  draw(s) {
    const p = this.prepare();
    if (!p) return;
    const { c, cx, cy, R } = p;
    const { max, jet } = this.scale;
    const val = jet ? s.rpm / (this.prof ? this.prof.redline : 1) : s.rpm;
    const a = -120 + (240 * Math.max(0, Math.min(max, val))) / max;
    // yük yayı (iç)
    if (s.load > 0.01) band(c, cx, cy, R * 0.47, -120, -120 + 240 * Math.min(1, s.load), s.ab ? ORANGE : 'rgba(56,214,200,.8)', R * 0.04);
    const t = ang(a);
    c.strokeStyle = s.limiter || s.ab ? '#ff3b47' : '#ff6a3d';
    c.lineWidth = Math.max(2, R * 0.025); c.lineCap = 'round';
    c.beginPath(); c.moveTo(cx - Math.cos(t) * R * 0.12, cy - Math.sin(t) * R * 0.12); c.lineTo(cx + Math.cos(t) * R * 0.86, cy + Math.sin(t) * R * 0.86); c.stroke();
    c.fillStyle = '#1c1917'; c.beginPath(); c.arc(cx, cy, R * 0.08, 0, Math.PI * 2); c.fill();
    c.textAlign = 'center'; c.textBaseline = 'alphabetic';
    c.fillStyle = s.on ? '#fff' : '#9a948f';
    c.font = `700 ${Math.round(R * 0.22)}px ${FONT}`;
    c.fillText(!s.on ? '0' : jet ? `%${Math.round(val * 100)}` : String(Math.round(s.rpm / 10) * 10), cx, cy + R * 0.7);
    c.font = `800 ${Math.round(R * 0.12)}px ${FONT}`;
    c.fillStyle = s.ab ? ORANGE : s.limiter ? '#ff3b47' : CYAN;
    c.fillText(s.ab ? 'ARD YAKICI' : s.limiter ? 'KESİCİ' : s.label || '', cx, cy - R * 0.25);
  }
}

/** G-metre (Performans sayfası): 0,5 g halkalar, iz ve en büyük değerler */
export class GMetre extends Base {
  constructor(cv) { super(cv); this.trail = []; }

  drawStatic(c, cx, cy, R) {
    c.strokeStyle = 'rgba(120,112,106,.5)';
    c.lineWidth = 1;
    for (const k of [0.33, 0.66, 1]) { c.beginPath(); c.arc(cx, cy, R * k, 0, Math.PI * 2); c.stroke(); }
    c.beginPath(); c.moveTo(cx - R, cy); c.lineTo(cx + R, cy); c.moveTo(cx, cy - R); c.lineTo(cx, cy + R); c.stroke();
    c.fillStyle = '#9a948f';
    c.font = `500 ${Math.round(R * 0.1)}px ${FONT}`;
    c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText('0,5 g', cx + R * 0.33 + R * 0.09, cy - R * 0.06);
    c.fillText('1 g', cx + R * 0.66 + R * 0.07, cy - R * 0.06);
    c.fillText('GAZ', cx, cy - R * 1.1);
    c.fillText('FREN', cx, cy + R * 1.1);
  }

  /** s: {lon m/s² (+ ileri), lat m/s² (+ sağ), peak:{acc, brk, lat}} */
  draw(s) {
    const p = this.prepare();
    if (!p) return;
    const { c, cx, cy, R } = p;
    const G = 9.81, k = R / (1.5 * G);
    const x = cx + Math.max(-1.5 * G, Math.min(1.5 * G, s.lat)) * k, y = cy - Math.max(-1.5 * G, Math.min(1.5 * G, s.lon)) * k;
    this.trail.push([x, y]);
    if (this.trail.length > 40) this.trail.shift();
    c.lineCap = 'round';
    for (let i = 1; i < this.trail.length; i++) {
      c.strokeStyle = `rgba(56,214,200,${(i / this.trail.length) * 0.5})`;
      c.lineWidth = R * 0.03;
      c.beginPath(); c.moveTo(...this.trail[i - 1]); c.lineTo(...this.trail[i]); c.stroke();
    }
    c.fillStyle = s.lon < -2 ? '#ff3b47' : s.lon > 2 ? ORANGE : '#38d6c8';
    c.beginPath(); c.arc(x, y, R * 0.07, 0, Math.PI * 2); c.fill();
    c.fillStyle = '#fff';
    c.font = `700 ${Math.round(R * 0.16)}px ${FONT}`;
    c.textAlign = 'center'; c.textBaseline = 'alphabetic';
    const g = Math.hypot(s.lon, s.lat) / G;
    c.fillText(`${g.toFixed(2).replace('.', ',')} g`, cx, cy + R * 0.55);
  }
}
