// Togg kadran uygulaması tarzında iki yuvarlak dijital kadran:
//  - HizKadrani: ortada dijital hız, dış halkada segmentli devir göstergesi
//  - IvmeKadrani: 4 halka (0,25 / 0,5 / 0,75 / 1 g), ortada ivmeyle hareket eden top
// Sabit katman boyut değişince bir kez çizilir; her karede yalnız değişen kısım çizilir.

const DPR = Math.min(window.devicePixelRatio || 1, 2);
const FONT = '"Saira Semi Condensed", system-ui, sans-serif';
const TEAL = '#38d6c8';
const A0 = Math.PI * 0.75, SWEEP = Math.PI * 1.5;

function face(c, cx, cy, R) {
  const g = c.createRadialGradient(cx, cy - R * 0.25, R * 0.05, cx, cy, R);
  g.addColorStop(0, '#111a22');
  g.addColorStop(1, '#070b0f');
  c.fillStyle = g;
  c.beginPath(); c.arc(cx, cy, R, 0, Math.PI * 2); c.fill();
  c.strokeStyle = '#1c2732'; c.lineWidth = 1.5; c.stroke();
}

class Base {
  constructor(cv) {
    this.cv = cv;
    this.size = 0;
    this.base = null;
    this.fontsOk = !document.fonts || document.fonts.status === 'loaded';
    if (document.fonts && !this.fontsOk) document.fonts.ready.then(() => { this.size = 0; });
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
      this.drawStatic(oc, W / 2, W / 2, W / 2 - 2);
      this.base = off;
    }
    const c = this.cv.getContext('2d');
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.cv.width, this.cv.height);
    c.drawImage(this.base, 0, 0);
    c.setTransform(DPR, 0, 0, DPR, 0, 0);
    const W2 = this.size / 2;
    return { c, cx: W2, cy: W2, R: W2 - 2 };
  }
}

export class HizKadrani extends Base {
  constructor(cv, { max = 9000, red = 7800, seg = 54 } = {}) {
    super(cv);
    this.max = max; this.red = red; this.seg = seg;
  }

  segAngles(i) {
    const step = SWEEP / this.seg;
    const a = A0 + i * step;
    return [a + step * 0.12, a + step * 0.88];
  }

  drawStatic(c, cx, cy, R) {
    face(c, cx, cy, R);
    c.lineWidth = R * 0.075;
    for (let i = 0; i < this.seg; i++) {
      const [a, b] = this.segAngles(i);
      const red = ((i + 0.5) / this.seg) * this.max >= this.red;
      c.strokeStyle = red ? '#3b161a' : '#18222b';
      c.beginPath(); c.arc(cx, cy, R * 0.88, a, b); c.stroke();
    }
    c.fillStyle = '#5c6874';
    c.font = `600 ${Math.round(R * 0.075)}px ${FONT}`;
    c.textAlign = 'center'; c.textBaseline = 'middle';
    for (let k = 0; k <= this.max / 1000; k += 1) {
      const a = A0 + SWEEP * (k * 1000 / this.max);
      c.fillStyle = k * 1000 >= this.red ? '#a04a4f' : '#5c6874';
      c.fillText(String(k), cx + Math.cos(a) * R * 0.72, cy + Math.sin(a) * R * 0.72);
    }
    c.fillStyle = '#5c6874';
    c.font = `600 ${Math.round(R * 0.065)}px ${FONT}`;
    c.fillText('HIZ', cx, cy - R * 0.42);
  }

  /** s: {kmh, rpm, limiter, flash, tag, on} */
  draw(s) {
    const p = this.prepare();
    if (!p) return;
    const { c, cx, cy, R } = p;
    const lit = Math.round((Math.min(s.rpm, this.max) / this.max) * this.seg);
    c.lineWidth = R * 0.075;
    for (let i = 0; i < lit; i++) {
      const [a, b] = this.segAngles(i);
      const v = ((i + 0.5) / this.seg) * this.max;
      c.strokeStyle = s.flash || v >= this.red ? '#ff3b47' : v >= 6500 ? '#ff8a3d' : TEAL;
      c.beginPath(); c.arc(cx, cy, R * 0.88, a, b); c.stroke();
    }
    c.textAlign = 'center'; c.textBaseline = 'alphabetic';
    c.fillStyle = s.on ? '#f2f6f8' : '#5c6874';
    c.font = `800 ${Math.round(R * 0.46)}px ${FONT}`;
    c.fillText(String(Math.round(s.kmh)), cx, cy + R * 0.16);
    c.fillStyle = TEAL;
    c.font = `600 ${Math.round(R * 0.09)}px ${FONT}`;
    c.fillText('km/s', cx, cy + R * 0.32);
    c.fillStyle = s.limiter ? '#ff3b47' : '#8b96a2';
    c.font = `600 ${Math.round(R * 0.085)}px ${FONT}`;
    const rpmTxt = s.on ? `${Math.round(s.rpm / 10) * 10} dev/dk` : 'MOTOR KAPALI';
    c.fillText(s.limiter ? 'KESİCİ' : rpmTxt, cx, cy + R * 0.5);
    c.fillStyle = s.on ? '#f2f6f8' : '#3a4651';
    c.font = `800 ${Math.round(R * 0.1)}px ${FONT}`;
    c.fillText(s.tag, cx, cy + R * 0.78);
  }
}

export class IvmeKadrani extends Base {
  constructor(cv) {
    super(cv);
    this.trail = [];
    this.sprite = null;
  }

  drawStatic(c, cx, cy, R) {
    face(c, cx, cy, R);
    const rr = R * 0.8;
    c.setLineDash([3, 5]);
    c.strokeStyle = '#18222b'; c.lineWidth = 1;
    c.beginPath(); c.moveTo(cx - rr, cy); c.lineTo(cx + rr, cy); c.moveTo(cx, cy - rr); c.lineTo(cx, cy + rr); c.stroke();
    c.setLineDash([]);
    for (const g of [0.25, 0.5, 0.75, 1]) {
      c.strokeStyle = g === 1 ? '#2b3a47' : '#1c2732';
      c.lineWidth = g === 1 ? 2 : 1.2;
      c.beginPath(); c.arc(cx, cy, rr * g, 0, Math.PI * 2); c.stroke();
    }
    c.fillStyle = '#4d5a66';
    c.font = `600 ${Math.round(R * 0.06)}px ${FONT}`;
    c.textAlign = 'left'; c.textBaseline = 'middle';
    c.fillText('0,5', cx + rr * 0.5 + 3, cy - R * 0.05);
    c.fillText('1 g', cx + rr + 3, cy - R * 0.05);
    c.textAlign = 'center';
    c.fillText('FREN', cx, cy - rr - R * 0.08);
    c.fillText('GAZ', cx, cy + rr + R * 0.08);
    c.font = `600 ${Math.round(R * 0.065)}px ${FONT}`;
    c.fillStyle = '#5c6874';
    c.fillText('İVME', cx, cy - R * 0.3);
    // top görseli (gölge efekti yerine önceden çizilmiş degrade)
    const br = R * 0.075, sz = Math.ceil(br * 4 * DPR);
    const sp = document.createElement('canvas');
    sp.width = sp.height = sz;
    const s = sp.getContext('2d');
    const m = sz / 2;
    const glow = s.createRadialGradient(m, m, 0, m, m, m);
    glow.addColorStop(0, 'rgba(56,214,200,.55)');
    glow.addColorStop(0.45, 'rgba(56,214,200,.18)');
    glow.addColorStop(1, 'rgba(56,214,200,0)');
    s.fillStyle = glow; s.fillRect(0, 0, sz, sz);
    const ball = s.createRadialGradient(m - br * DPR * 0.3, m - br * DPR * 0.3, 0, m, m, br * DPR);
    ball.addColorStop(0, '#ffffff');
    ball.addColorStop(1, '#9ef3ea');
    s.fillStyle = ball;
    s.beginPath(); s.arc(m, m, br * DPR, 0, Math.PI * 2); s.fill();
    this.sprite = sp;
    this.trail = [];
  }

  /** s: {gx (sağ +), gy (ileri +), g} — top hissedilen kuvvet yönünde gider */
  draw(s) {
    const p = this.prepare();
    if (!p) return;
    const { c, cx, cy, R } = p;
    const rr = R * 0.8;
    // fren -> top ileri (yukarı), hızlanma -> geri, sağa dönüş -> sola
    let x = -s.gx, y = -s.gy;
    const m = Math.hypot(x, y);
    if (m > 1.05) { x *= 1.05 / m; y *= 1.05 / m; }
    const px = cx + x * rr, py = cy - y * rr;
    this.trail.push([px, py]);
    if (this.trail.length > 18) this.trail.shift();
    for (let i = 0; i < this.trail.length - 1; i++) {
      const [tx, ty] = this.trail[i];
      c.fillStyle = `rgba(56,214,200,${(0.04 + 0.22 * i / this.trail.length).toFixed(3)})`;
      c.beginPath(); c.arc(tx, ty, R * 0.03, 0, Math.PI * 2); c.fill();
    }
    const sz = this.sprite.width / DPR;
    c.drawImage(this.sprite, px - sz / 2, py - sz / 2, sz, sz);
    c.textAlign = 'center'; c.textBaseline = 'alphabetic';
    c.fillStyle = '#f2f6f8';
    c.font = `800 ${Math.round(R * 0.16)}px ${FONT}`;
    c.fillText(s.g.toFixed(2).replace('.', ','), cx - R * 0.05, cy + R * 0.66);
    c.fillStyle = TEAL;
    c.font = `600 ${Math.round(R * 0.09)}px ${FONT}`;
    c.textAlign = 'left';
    c.fillText('g', cx + R * 0.13, cy + R * 0.66);
  }
}
