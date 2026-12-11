// İsteğe bağlı kamera: telefon kamerası sürücü kadranına tutulur.
// - Mavi kutu: dijital hız rakamları -> Tesseract.js OCR (yalnız rakam)
// - Turuncu kutu: güç barı -> doluluk oranı (piksel parlaklık profili)

const TESS_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
const KEY = 'togg-v8-rois';

const DEFAULT_ROIS = {
  speed: { x: 0.4, y: 0.38, w: 0.2, h: 0.16 },
  bar: { x: 0.12, y: 0.72, w: 0.38, h: 0.07 },
  barFlip: false,
};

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
    this.base = null;     // boş bar profili
    this.hi = 0.5;
    this.work = document.createElement('canvas');
    this.wctx = this.work.getContext('2d', { willReadFrequently: true });
    this.barCv = document.createElement('canvas');
    this.bctx = this.barCv.getContext('2d', { willReadFrequently: true });
    this.lastSpeed = null;
    this.lastFill = 0;
    this.drag = null;
    this.bindPointer();
  }

  load() {
    try {
      const r = JSON.parse(localStorage.getItem(KEY));
      if (r && r.speed && r.bar) return r;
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

  /** Güç barı profili: ana eksen boyunca parlaklık */
  barProfile() {
    const p = this.px(this.rois.bar);
    if (p.w < 4 || p.h < 4) return null;
    const horiz = p.w >= p.h;
    const N = 96, M = 10;
    const cv = this.barCv;
    cv.width = horiz ? N : M;
    cv.height = horiz ? M : N;
    this.bctx.drawImage(this.video, p.x, p.y, p.w, p.h, 0, 0, cv.width, cv.height);
    const d = this.bctx.getImageData(0, 0, cv.width, cv.height).data;
    const prof = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      let s = 0;
      for (let j = 0; j < M; j++) {
        // yatay: soldan sağa; dikey: alttan üste
        const x = horiz ? i : j, y = horiz ? j : N - 1 - i;
        const k = (y * cv.width + x) * 4;
        s += Math.max(d[k], d[k + 1], d[k + 2]) / 255;
      }
      prof[i] = s / M;
    }
    if (this.rois.barFlip) prof.reverse();
    return prof;
  }

  /** Araç dururken (bar boşken) çağrılır */
  calibrateBar() {
    const p = this.barProfile();
    if (p) this.base = p;
  }

  barLoop() {
    if (!this.running) return;
    if (this.video.readyState >= 2) {
      const prof = this.barProfile();
      if (prof) {
        const N = prof.length;
        if (!this.base) this.base = prof.slice();
        let mx = 0;
        const diff = new Float32Array(N);
        for (let i = 0; i < N; i++) {
          diff[i] = prof[i] - this.base[i];
          if (diff[i] > mx) mx = diff[i];
        }
        this.hi = Math.max(mx, this.hi * 0.995, 0.15);
        const th = Math.max(0.08, 0.35 * this.hi);
        let last = -1, gap = 0;
        for (let i = 0; i < N; i++) {
          if (diff[i] > th) { last = i; gap = 0; }
          else if (last >= 0 && ++gap > N * 0.08) break;
          else if (last < 0 && i > N * 0.08) break; // baştan yanmıyorsa boş
        }
        const fill = last < 0 ? 0 : (last + 1) / N;
        this.lastFill = fill;
        this.onBar(fill, performance.now() / 1000);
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
      c.fillRect(x, y - 24, tw + 12, 22);
      c.fillStyle = '#0b0d10';
      c.fillText(txt, x + 6, y - 8);
    };
    box(this.rois.speed, '#5ec8e5', 'Hız', this.lastSpeed ?? '—');
    box(this.rois.bar, '#ff8a3d', 'Güç', Math.round(this.lastFill * 100) + '%');
  }

  bindPointer() {
    const el = this.overlay;
    const hit = (px, py) => {
      const v = this.viewRect();
      const nx = (px - v.x) / v.w, ny = (py - v.y) / v.h;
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
      if (d.mode === 'move') {
        r.x = clamp(r0.x + nx - d.nx, 0, 1 - r.w);
        r.y = clamp(r0.y + ny - d.ny, 0, 1 - r.h);
      } else {
        r.w = clamp(r0.w + nx - d.nx, 0.03, 1 - r.x);
        r.h = clamp(r0.h + ny - d.ny, 0.02, 1 - r.y);
      }
      if (d.k === 'bar') this.base = null;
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
    this.base = null;
    this.save();
  }
}
