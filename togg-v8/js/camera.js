// İsteğe bağlı kamera: telefon kamerası sürücü kadranına tutulur.
// - Mavi kutu: dijital hız rakamları -> Tesseract.js OCR (yalnız rakam)
// - Turuncu kutu: Togg kadranının sağındaki kavisli GÜÇ / ŞARJ barı.
//   Bar ortadaki sıfırdan yukarı (güç) ve aşağı (şarj/rejen) turuncu dolar.

const TESS_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
const KEY = 'togg-v8-rois-2';

// Varsayılanlar: kadran (orta bölüm) kameraya sığdırıldığında Togg yerleşimi.
// Hız rakamları ortada altta ("80"), GÜÇ/ŞARJ yayı sağda dikey.
const DEFAULT_ROIS = {
  speed: { x: 0.44, y: 0.68, w: 0.13, h: 0.18 },
  bar: { x: 0.69, y: 0.04, w: 0.13, h: 0.78 },
  barZero: 0.5,   // kutu içinde sıfır noktası (alttan oran)
  barFlip: false,
};

/** Turuncu (GÜÇ) skoru: gri iz, beyaz yazı ve mavi öğeler ~0 verir */
export function orangeScore(r, g, b) {
  if (r < 90) return 0;
  return Math.max(0, r - b) / 255;
}

/** Turkuaz (ŞARJ) skoru */
export function tealScore(r, g, b) {
  if (g < 90) return 0;
  return Math.max(0, Math.min(g, b) - r) / 255;
}

/** Sıfıra en yakın yanan bölge [başlangıç, bitiş] (N*12% içinde değilse null) */
function runNear(prof, z, minPeak) {
  const N = prof.length;
  let mx = 0;
  for (let i = 0; i < N; i++) if (prof[i] > mx) mx = prof[i];
  if (mx < minPeak) return null;
  const th = Math.max(minPeak * 0.9, 0.45 * mx);
  const maxGap = Math.max(2, Math.round(N * 0.03));
  const runs = [];
  let start = -1, last = -1;
  for (let i = 0; i < N; i++) {
    if (prof[i] > th) {
      if (start < 0 || i - last > maxGap + 1) {
        if (start >= 0) runs.push([start, last]);
        start = i;
      }
      last = i;
    }
  }
  if (start >= 0) runs.push([start, last]);
  let best = null, bestD = Infinity;
  for (const r of runs) {
    const d = z < r[0] ? r[0] - z : z > r[1] ? z - r[1] : 0;
    if (d < bestD) { bestD = d; best = r; }
  }
  return best && bestD <= N * 0.12 ? best : null;
}

/**
 * Çift yönlü GÜÇ / ŞARJ analizi. Profiller konum başına (0 = alt uç).
 * orange: turuncu güç dolgusu; tealDiff: duruştaki görüntüye göre artan turkuaz
 * (şarj). zero: sıfır noktası (0..1). Dönüş: +güç (0..1) veya -şarj (-1..0).
 */
export function analyzeArc(orange, tealDiff, zero) {
  const N = orange.length;
  const z = Math.round(zero * (N - 1));
  let up = 0, down = 0;
  const o = runNear(orange, z, 0.2);
  if (o) {
    if (o[1] > z) up = (o[1] - z) / Math.max(1, N - 1 - z);
    if (o[0] < z) down = (z - o[0]) / Math.max(1, z);
  }
  const t = tealDiff ? runNear(tealDiff, z, 0.15) : null;
  if (t && t[0] < z) down = Math.max(down, (z - t[0]) / Math.max(1, z));
  if (up < 0.04 && down < 0.04) return 0;
  return up >= down ? Math.min(1, up) : -Math.min(1, down);
}

function loadScript(src) {
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = res;
    s.onerror = () => rej(new Error('Script yüklenemedi: ' + src));
    document.head.appendChild(s);
  });
}

/** Otsu eşiği */
function otsu(hist, total) {
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = 0, th = 127;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) { best = between; th = t; }
  }
  return th;
}

export class ClusterCamera {
  constructor(video, overlay, { onSpeed, onBar, onStatus }) {
    this.video = video;
    this.overlay = overlay;
    this.onSpeed = onSpeed;
    this.onBar = onBar;
    this.onStatus = onStatus || (() => {});
    this.running = false;
    this.worker = null;
    this.stream = null;
    this.rois = this.load();
    this.work = document.createElement('canvas');
    this.wctx = this.work.getContext('2d', { willReadFrequently: true });
    this.barCv = document.createElement('canvas');
    this.bctx = this.barCv.getContext('2d', { willReadFrequently: true });
    this.lastSpeed = null;
    this.lastFill = 0;
    this.tealBase = null;
    this.drag = null;
    this.bindPointer();
  }

  load() {
    try {
      const r = JSON.parse(localStorage.getItem(KEY));
      if (r && r.speed && r.bar) return { ...structuredClone(DEFAULT_ROIS), ...r };
    } catch (_) {}
    return structuredClone(DEFAULT_ROIS);
  }

  save() {
    try { localStorage.setItem(KEY, JSON.stringify(this.rois)); } catch (_) {}
  }

  async start() {
    if (this.running) return;
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
    this.video.srcObject = this.stream;
    await this.video.play();
    this.running = true;
    this.barLoop();
    this.drawOverlay();
    this.ocrInit().then(() => this.ocrLoop()).catch((e) => this.onStatus('OCR yüklenemedi: ' + e.message));
  }

  stop() {
    this.running = false;
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
  }

  async ocrInit() {
    if (this.worker) return;
    this.onStatus('Rakam okuyucu yükleniyor…');
    if (!window.Tesseract) await loadScript(TESS_URL);
    const T = window.Tesseract;
    this.worker = await T.createWorker('eng', 1);
    await this.worker.setParameters({
      tessedit_char_whitelist: '0123456789',
      tessedit_pageseg_mode: T.PSM.SINGLE_LINE,
    });
    this.onStatus('Kamera hazır');
  }

  /** video piksel koordinatında kutu */
  px(r) {
    const vw = this.video.videoWidth, vh = this.video.videoHeight;
    return { x: r.x * vw, y: r.y * vh, w: r.w * vw, h: r.h * vh };
  }

  /** Hız kutusunu OCR için siyah yazı / beyaz zemin ikili görüntüye çevir */
  prepSpeed() {
    const p = this.px(this.rois.speed);
    if (p.w < 4 || p.h < 4) return null;
    const H = 72, W = Math.min(360, Math.round((p.w / p.h) * H));
    const pad = 16;
    const cv = this.work;
    cv.width = W + pad * 2;
    cv.height = H + pad * 2;
    const c = this.wctx;
    c.fillStyle = '#fff';
    c.fillRect(0, 0, cv.width, cv.height);
    c.drawImage(this.video, p.x, p.y, p.w, p.h, pad, pad, W, H);
    const img = c.getImageData(pad, pad, W, H);
    const d = img.data, n = W * H;
    const g = new Uint8Array(n), hist = new Uint32Array(256);
    for (let i = 0; i < n; i++) {
      const v = (d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11) | 0;
      g[i] = v;
      hist[v]++;
    }
    const th = otsu(hist, n);
    let bright = 0;
    for (let i = 0; i < n; i++) if (g[i] > th) bright++;
    const textBright = bright < n / 2; // azınlık olan yazıdır
    for (let i = 0; i < n; i++) {
      const isText = textBright ? g[i] > th : g[i] <= th;
      const o = isText ? 0 : 255;
      d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = o;
      d[i * 4 + 3] = 255;
    }
    c.putImageData(img, pad, pad);
    return cv;
  }

  async ocrLoop() {
    while (this.running && this.worker) {
      if (this.video.readyState >= 2) {
        const tCap = performance.now() / 1000;
        const cv = this.prepSpeed();
        if (cv) {
          try {
            const { data } = await this.worker.recognize(cv);
            const runs = (data.text || '').match(/\d+/g) || [];
            const best = runs.sort((a, b) => b.length - a.length)[0];
            if (best && best.length <= 3 && data.confidence >= 50) {
              const kmh = parseInt(best, 10);
              if (kmh >= 0 && kmh <= 220) {
                this.lastSpeed = kmh;
                this.onSpeed(kmh, tCap, data.confidence);
              }
            }
          } catch (e) {
            console.warn(e);
          }
        }
      }
      await new Promise((r) => setTimeout(r, 30));
    }
  }

  /** Güç barı profili: ana eksen boyunca (alttan üste / soldan sağa) turuncu skor.
   *  Kavisli yay kutunun içinde kaydığı için her satırda en yüksek değer alınır. */
  barProfile() {
    const p = this.px(this.rois.bar);
    if (p.w < 4 || p.h < 4) return null;
    const vert = p.h >= p.w;
    const N = 120, M = 24;
    const cv = this.barCv;
    cv.width = vert ? M : N;
    cv.height = vert ? N : M;
    this.bctx.drawImage(this.video, p.x, p.y, p.w, p.h, 0, 0, cv.width, cv.height);
    const d = this.bctx.getImageData(0, 0, cv.width, cv.height).data;
    const orange = new Float32Array(N), teal = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      let bo = 0, bt = 0;
      for (let j = 0; j < M; j++) {
        const x = vert ? j : i, y = vert ? N - 1 - i : j;
        const k = (y * cv.width + x) * 4;
        const so = orangeScore(d[k], d[k + 1], d[k + 2]);
        const st = tealScore(d[k], d[k + 1], d[k + 2]);
        if (so > bo) bo = so;
        if (st > bt) bt = st;
      }
      orange[i] = bo;
      teal[i] = bt;
    }
    if (this.rois.barFlip) { orange.reverse(); teal.reverse(); }
    return { orange, teal };
  }

  /** Araç dururken: yanan bir parça varsa sıfır noktasını onun ortasına al */
  calibrateBar() {
    const pr = this.barProfile();
    if (!pr) return;
    this.tealBase = pr.teal;
    const prof = pr.orange;
    let mx = 0;
    for (const v of prof) mx = Math.max(mx, v);
    if (mx < 0.2) return;
    let s = 0, w = 0;
    prof.forEach((v, i) => { if (v > 0.45 * mx) { s += i; w++; } });
    if (w && w < prof.length * 0.15) {
      this.rois.barZero = s / w / (prof.length - 1);
      this.save();
    }
  }

  barLoop() {
    if (!this.running) return;
    if (this.video.readyState >= 2) {
      const pr = this.barProfile();
      if (pr) {
        let td = null;
        if (this.tealBase && this.tealBase.length === pr.teal.length) {
          td = pr.teal.map((v, i) => Math.max(0, v - this.tealBase[i]));
        }
        this.lastFill = analyzeArc(pr.orange, td, this.rois.barZero);
        this.onBar(this.lastFill, performance.now() / 1000);
      }
    }
    this.drawOverlay();
    setTimeout(() => this.barLoop(), 66);
  }

  /** Ekrandaki video alanı (object-fit: contain) */
  viewRect() {
    const cw = this.overlay.clientWidth, ch = this.overlay.clientHeight;
    const vw = this.video.videoWidth || 16, vh = this.video.videoHeight || 9;
    const s = Math.min(cw / vw, ch / vh);
    return { x: (cw - vw * s) / 2, y: (ch - vh * s) / 2, w: vw * s, h: vh * s };
  }

  drawOverlay() {
    const cv = this.overlay;
    const dpr = window.devicePixelRatio || 1;
    const W = cv.clientWidth, H = cv.clientHeight;
    if (!W || !H) return;
    if (cv.width !== Math.round(W * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    const c = cv.getContext('2d');
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, W, H);
    const v = this.viewRect();
    const box = (r, col, label, val) => {
      const x = v.x + r.x * v.w, y = v.y + r.y * v.h, w = r.w * v.w, h = r.h * v.h;
      c.lineWidth = 2.5;
      c.strokeStyle = col;
      c.strokeRect(x, y, w, h);
      c.fillStyle = col;
      c.fillRect(x + w - 18, y + h - 18, 18, 18); // boyut tutamacı
      c.font = '600 14px system-ui, sans-serif';
      const txt = `${label}: ${val}`;
      const tw = c.measureText(txt).width;
      const ly = y - 24 >= 0 ? y - 24 : y + h + 2; // üstte yer yoksa altına yaz
      c.fillRect(x, ly, tw + 12, 22);
      c.fillStyle = '#0b0d10';
      c.fillText(txt, x + 6, ly + 16);
    };
    box(this.rois.speed, '#5ec8e5', 'Hız', this.lastSpeed ?? '—');
    const f = this.lastFill;
    box(this.rois.bar, '#ff8a3d', f < 0 ? 'Şarj' : 'Güç', Math.round(Math.abs(f) * 100) + '%');
    // sıfır çizgisi (sürüklenebilir)
    const zy = this.zeroY(v);
    const r = this.rois.bar;
    if (r.h >= r.w) {
      c.strokeStyle = '#fff';
      c.lineWidth = 2;
      c.setLineDash([5, 4]);
      c.beginPath();
      c.moveTo(v.x + r.x * v.w - 8, zy);
      c.lineTo(v.x + (r.x + r.w) * v.w + 8, zy);
      c.stroke();
      c.setLineDash([]);
      c.fillStyle = '#fff';
      c.fillText('0', v.x + (r.x + r.w) * v.w + 12, zy + 5);
    }
  }

  /** Sıfır çizgisinin ekran y koordinatı (dikey bar) */
  zeroY(v) {
    const r = this.rois.bar;
    const z = this.rois.barFlip ? 1 - this.rois.barZero : this.rois.barZero;
    return v.y + (r.y + r.h * (1 - z)) * v.h;
  }

  bindPointer() {
    const el = this.overlay;
    const hit = (px, py) => {
      const v = this.viewRect();
      const nx = (px - v.x) / v.w, ny = (py - v.y) / v.h;
      const rb = this.rois.bar;
      if (rb.h >= rb.w && Math.abs(py - this.zeroY(v)) < 14 && nx >= rb.x - 0.03 && nx <= rb.x + rb.w + 0.03)
        return { k: 'bar', mode: 'zero', nx, ny };
      for (const k of ['speed', 'bar']) {
        const r = this.rois[k];
        const hx = r.x + r.w, hy = r.y + r.h;
        const tol = 28 / v.w, toly = 28 / v.h;
        if (Math.abs(nx - hx) < tol && Math.abs(ny - hy) < toly) return { k, mode: 'size', nx, ny };
        if (nx >= r.x && nx <= hx && ny >= r.y && ny <= hy) return { k, mode: 'move', nx, ny };
      }
      return null;
    };
    el.addEventListener('pointerdown', (e) => {
      const b = el.getBoundingClientRect();
      const h = hit(e.clientX - b.left, e.clientY - b.top);
      if (!h) return;
      this.drag = { ...h, r0: { ...this.rois[h.k] } };
      el.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    el.addEventListener('pointermove', (e) => {
      if (!this.drag) return;
      const b = el.getBoundingClientRect();
      const v = this.viewRect();
      const nx = (e.clientX - b.left - v.x) / v.w, ny = (e.clientY - b.top - v.y) / v.h;
      const d = this.drag, r = this.rois[d.k], r0 = d.r0;
      const clamp = (x, a, z) => Math.max(a, Math.min(z, x));
      if (d.k === 'bar' && d.mode !== 'zero') this.tealBase = null;
      if (d.mode === 'zero') {
        const z = clamp(1 - (ny - r.y) / r.h, 0.05, 0.95);
        this.rois.barZero = this.rois.barFlip ? 1 - z : z;
      } else if (d.mode === 'move') {
        r.x = clamp(r0.x + nx - d.nx, 0, 1 - r.w);
        r.y = clamp(r0.y + ny - d.ny, 0, 1 - r.h);
      } else {
        r.w = clamp(r0.w + nx - d.nx, 0.03, 1 - r.x);
        r.h = clamp(r0.h + ny - d.ny, 0.02, 1 - r.y);
      }
      this.drawOverlay();
    });
    const end = () => {
      if (this.drag) this.save();
      this.drag = null;
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  }

  flipBar() {
    this.rois.barFlip = !this.rois.barFlip;
    this.tealBase = null;
    this.save();
  }
}
