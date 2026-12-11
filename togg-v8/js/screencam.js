// Togg ekranındaki kadran uygulamasını telefon kamerasıyla okur:
//  - Hız kadranındaki dijital rakamlar: yerel şablon eşleştirme (OCR kütüphanesi yok,
//    kare başına ~1-2 ms). Togg'un yazı tipi sürüş sırasında öğrenilir.
//  - İvme kadranındaki top: halkaların içinde topun konumu (merkeze göre, dış halka = 1).
// Yalnız seçilen iki küçük bölge işlenir (tam kare değil), saniyede ~15 kez:
// görüntü akıcı kalır, telefon ısınmaz.

const GW = 12, GH = 20;          // normalize glif boyutu
const LEARN_KEY = 'togg-v8-glyphs';
const CAL_KEY = 'togg-v8-screencal';

// ---------------------------------------------------------------- saf fonksiyonlar

/** Otsu eşiği; gray: Uint8Array */
export function otsu(gray) {
  const hist = new Float64Array(256);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = -1, th = 127;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = gray.length - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) { best = between; th = t; }
  }
  return th;
}

/** RGBA -> parlaklık */
export function toGray(rgba, n) {
  const g = new Uint8Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) g[i] = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8;
  return g;
}

/**
 * Rakam glif kutularını bulur. Dönüş: {bin, boxes:[{x0,y0,x1,y1}]} soldan sağa.
 * Rakamlar arka plandan açık ya da koyu olabilir (azınlık olan taraf yazıdır).
 */
export function segmentDigits(gray, w, h) {
  const th = otsu(gray);
  let hi = 0;
  for (let i = 0; i < gray.length; i++) if (gray[i] > th) hi++;
  const lightText = hi < gray.length / 2;
  // kontrast çok düşükse (boş ekran) hiçbir şey yok
  let mn = 255, mx = 0;
  for (let i = 0; i < gray.length; i++) { if (gray[i] < mn) mn = gray[i]; if (gray[i] > mx) mx = gray[i]; }
  if (mx - mn < 40) return { bin: null, boxes: [] };
  const bin = new Uint8Array(w * h);
  for (let i = 0; i < bin.length; i++) bin[i] = (gray[i] > th) === lightText ? 1 : 0;

  // bağlı bileşenler (4 komşu)
  const lab = new Int32Array(w * h);
  const comps = [];
  const stack = [];
  let id = 0;
  for (let s = 0; s < bin.length; s++) {
    if (!bin[s] || lab[s]) continue;
    id++;
    let x0 = w, y0 = h, x1 = -1, y1 = -1, n = 0;
    stack.push(s); lab[s] = id;
    while (stack.length) {
      const p = stack.pop();
      const x = p % w, y = (p - x) / w;
      n++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x > 0 && bin[p - 1] && !lab[p - 1]) { lab[p - 1] = id; stack.push(p - 1); }
      if (x < w - 1 && bin[p + 1] && !lab[p + 1]) { lab[p + 1] = id; stack.push(p + 1); }
      if (y > 0 && bin[p - w] && !lab[p - w]) { lab[p - w] = id; stack.push(p - w); }
      if (y < h - 1 && bin[p + w] && !lab[p + w]) { lab[p + w] = id; stack.push(p + w); }
    }
    // kenara değen büyük lekeler (kadran çerçevesi vb.) rakam değildir
    const edge = x0 === 0 || y0 === 0 || x1 === w - 1 || y1 === h - 1;
    comps.push({ x0, y0, x1, y1, n, edge });
  }
  if (!comps.length) return { bin, boxes: [] };
  // yatayda üst üste binen parçaları birleştir (kırık rakamlar)
  comps.sort((a, b) => a.x0 - b.x0);
  const merged = [];
  for (const c of comps) {
    if (c.n < 4) continue;
    const m = merged[merged.length - 1];
    const ov = m ? Math.min(m.x1, c.x1) - Math.max(m.x0, c.x0) : -1;
    if (m && ov >= 0.5 * Math.min(m.x1 - m.x0 + 1, c.x1 - c.x0 + 1)) {
      m.x0 = Math.min(m.x0, c.x0); m.x1 = Math.max(m.x1, c.x1);
      m.y0 = Math.min(m.y0, c.y0); m.y1 = Math.max(m.y1, c.y1);
      m.n += c.n; m.edge = m.edge || c.edge;
    } else merged.push({ ...c });
  }
  const cand0 = merged.filter((c) => !c.edge && c.y1 - c.y0 + 1 >= h * 0.25);
  if (!cand0.length) return { bin, boxes: [] };
  const maxH = Math.max(...cand0.map((c) => c.y1 - c.y0 + 1));
  // bulanıklıkla birbirine değmiş rakamları en az mürekkepli sütunlardan ayır
  const cand = [];
  for (const c of cand0) {
    const gw = c.x1 - c.x0 + 1, gh = c.y1 - c.y0 + 1;
    const k = Math.min(3, Math.round(gw / (0.62 * gh)));
    if (gh < 0.72 * maxH || gw <= 0.9 * gh || k < 2) { cand.push(c); continue; }
    const col = new Float64Array(gw);
    for (let x = 0; x < gw; x++) for (let y = c.y0; y <= c.y1; y++) col[x] += bin[y * w + c.x0 + x];
    const cuts = [];
    for (let j = 1; j < k; j++) {
      const e = (gw * j) / k, span = gw / (2 * k);
      let bi = Math.round(e), bv = Infinity;
      for (let x = Math.max(1, Math.round(e - span)); x <= Math.min(gw - 2, Math.round(e + span)); x++) {
        if (col[x] < bv) { bv = col[x]; bi = x; }
      }
      cuts.push(bi);
    }
    let start = 0;
    for (const cut of [...cuts, gw]) {
      // parçanın gerçek dikey sınırları
      let y0 = c.y1, y1 = c.y0, x0 = c.x0 + start, x1 = c.x0 + cut - 1;
      for (let y = c.y0; y <= c.y1; y++) for (let x = x0; x <= x1; x++) if (bin[y * w + x]) { if (y < y0) y0 = y; if (y > y1) y1 = y; }
      if (y1 >= y0) cand.push({ x0, y0, x1, y1, n: 0, edge: false });
      start = cut;
    }
  }
  // hız rakamları: en uzun glifler ("km/s" gibi küçük yazılar elenir), benzer taban çizgisi
  let boxes = cand.filter((c) => {
    const gh = c.y1 - c.y0 + 1, gw = c.x1 - c.x0 + 1;
    return gh >= 0.72 * maxH && gw <= 1.1 * gh;
  });
  const ref = boxes.reduce((a, b) => (b.y1 - b.y0 > a.y1 - a.y0 ? b : a), boxes[0]);
  boxes = boxes.filter((c) => Math.abs(c.y1 - ref.y1) < 0.2 * maxH && Math.abs(c.y0 - ref.y0) < 0.25 * maxH);
  // komşu rakamlar arası boşluk makul olmalı: en uzun ardışık grubu al
  const groups = [];
  for (const b of boxes) {
    const g = groups[groups.length - 1];
    if (g && b.x0 - g[g.length - 1].x1 < 0.6 * maxH) g.push(b);
    else groups.push([b]);
  }
  const best = groups.sort((a, b) => b.length - a.length)[0] || [];
  return { bin, boxes: best.slice(0, 3) };
}

/**
 * Glifi GW×GH ızgaraya örnekler. Normal rakamlar kutuyu doldurur (dar/geniş yazı tipi
 * farkı kalkar); "1" gibi dar glifler oranını korur. Hafif bulanıklık çizgi kalınlığı
 * farkını tolere eder. Dönüş: sıfır ortalamalı birim vektör.
 */
export function glyphVector(bin, w, box) {
  const bw = box.x1 - box.x0 + 1, bh = box.y1 - box.y0 + 1;
  const narrow = bw / bh < 0.4;
  const sx = narrow ? GH / bh : GW / bw, sy = GH / bh;
  const tw = bw * sx, ox = (GW - tw) / 2;
  const raw = new Float32Array(GW * GH);
  const sub = 3;
  for (let gy = 0; gy < GH; gy++) {
    for (let gx = 0; gx < GW; gx++) {
      let acc = 0;
      for (let ky = 0; ky < sub; ky++) {
        for (let kx = 0; kx < sub; kx++) {
          const u = (gx + (kx + 0.5) / sub - ox) / sx, t = (gy + (ky + 0.5) / sub) / sy;
          if (u < 0 || t < 0 || u >= bw || t >= bh) continue;
          acc += bin[(box.y0 + (t | 0)) * w + box.x0 + (u | 0)];
        }
      }
      raw[gy * GW + gx] = acc / (sub * sub);
    }
  }
  // 3×3 yumuşatma
  const v = new Float32Array(GW * GH);
  for (let y = 0; y < GH; y++) {
    for (let x = 0; x < GW; x++) {
      let a = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const X = x + dx, Y = y + dy;
        if (X < 0 || Y < 0 || X >= GW || Y >= GH) continue;
        const k = dx === 0 && dy === 0 ? 4 : dx === 0 || dy === 0 ? 2 : 1;
        a += raw[Y * GW + X] * k; n += k;
      }
      v[y * GW + x] = a / n;
    }
  }
  let m = 0;
  for (let i = 0; i < v.length; i++) m += v[i];
  m /= v.length;
  let n = 0;
  for (let i = 0; i < v.length; i++) { v[i] -= m; n += v[i] * v[i]; }
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= n;
  return v;
}

/** templates: {digit: [Float32Array...]}. Dönüş {d, score, margin} */
export function classify(vec, templates) {
  const best = new Array(10).fill(-1);
  for (let d = 0; d < 10; d++) {
    for (const t of templates[d] || []) {
      let s = 0;
      for (let i = 0; i < vec.length; i++) s += vec[i] * t[i];
      if (s > best[d]) best[d] = s;
    }
  }
  let d1 = 0;
  for (let d = 1; d < 10; d++) if (best[d] > best[d1]) d1 = d;
  let s2 = -1;
  for (let d = 0; d < 10; d++) if (d !== d1 && best[d] > s2) s2 = best[d];
  return { d: d1, score: best[d1], margin: best[d1] - s2 };
}

/** Görüntüdeki hız sayısını okur. Dönüş {value, conf, glyphs:[{vec,d}]} ya da null */
export function readNumber(gray, w, h, templates) {
  const { bin, boxes } = segmentDigits(gray, w, h);
  if (!boxes.length) return null;
  const glyphs = [];
  let conf = 1, value = 0;
  for (const b of boxes) {
    const vec = glyphVector(bin, w, b);
    const c = classify(vec, templates);
    glyphs.push({ vec, d: c.d });
    conf = Math.min(conf, Math.min(1, Math.max(0, (c.score - 0.55) / 0.3)) * Math.min(1, c.margin / 0.08));
    value = value * 10 + c.d;
  }
  if (boxes.length > 1 && glyphs[0].d === 0) conf = 0; // başta sıfır olmaz
  return { value, conf, glyphs, boxes };
}

/**
 * İvme kadranında topu bulur. score: Float32Array (parlaklık + renk doygunluğu),
 * kare bölge w×w, kadran merkezi ortada, dış halka yarıçapı r (piksel).
 * İnce halkalar disk süzgeciyle bastırılır; dolu top öne çıkar.
 * Dönüş {x, y (dış halka = 1, y aşağı +), q (0..1 güven)} ya da null.
 */
export function findBall(score, w, r) {
  const br = Math.max(2, Math.round(r * 0.075));      // tahmini top yarıçapı
  const I = new Float64Array((w + 1) * (w + 1));      // integral görüntü
  for (let y = 0; y < w; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += score[y * w + x];
      I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row;
    }
  }
  const box = (x0, y0, x1, y1) => {
    x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(w, x1); y1 = Math.min(w, y1);
    const a = (x1 - x0) * (y1 - y0);
    if (a <= 0) return 0;
    return (I[y1 * (w + 1) + x1] - I[y0 * (w + 1) + x1] - I[y1 * (w + 1) + x0] + I[y0 * (w + 1) + x0]) / a;
  };
  const c = w / 2, lim = (r * 1.15) ** 2;
  let bx = -1, by = -1, bs = -1e9;
  const vals = [];
  for (let y = br; y < w - br; y++) {
    for (let x = br; x < w - br; x++) {
      if ((x - c) ** 2 + (y - c) ** 2 > lim) continue;
      // iç disk ortalaması − çevre halka ortalaması: ince çizgiler ve düz zemin ~0
      const inner = box(x - br, y - br, x + br + 1, y + br + 1);
      const outer = box(x - 2 * br, y - 2 * br, x + 2 * br + 1, y + 2 * br + 1);
      const s = inner - outer;
      vals.push(s);
      if (s > bs) { bs = s; bx = x; by = y; }
    }
  }
  if (bx < 0) return null;
  // güven: tepe, tipik değerlerden ne kadar ayrışıyor
  vals.sort((a, b) => a - b);
  const p90 = vals[Math.floor(vals.length * 0.9)];
  const q = Math.max(0, Math.min(1, (bs - p90) / (Math.abs(bs) + 1e-6)));
  // alt piksel: tepe çevresinde ağırlıklı merkez
  let sx = 0, sy = 0, sw = 0;
  for (let y = by - br; y <= by + br; y++) {
    for (let x = bx - br; x <= bx + br; x++) {
      if (x < 0 || y < 0 || x >= w || y >= w) continue;
      const v = Math.max(0, score[y * w + x] - p90);
      sx += v * x; sy += v * y; sw += v;
    }
  }
  const px = sw > 0 ? sx / sw : bx, py = sw > 0 ? sy / sw : by;
  return { x: (px + 0.5 - c) / r, y: (py + 0.5 - c) / r, q };
}

/** RGBA -> top skoru: parlaklık + renk doygunluğu (renkli ya da beyaz top) */
export function ballScore(rgba, n) {
  const s = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const r = rgba[j], g = rgba[j + 1], b = rgba[j + 2];
    const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
    const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
    s[i] = (mx + (mx - mn)) / 510;
  }
  return s;
}

// ---------------------------------------------------------------- tarayıcı tarafı

/** Yaygın yazı tiplerinden rakam şablonları üretir (Togg'unki sürüşte öğrenilir) */
function fontTemplates() {
  const fonts = ['"Saira Semi Condensed"', 'Inter', 'Roboto', 'Arial', 'Helvetica', 'system-ui', 'sans-serif', '"DIN Alternate"', '"SF Pro Display"'];
  const weights = [400, 600, 800];
  const cv = document.createElement('canvas');
  cv.width = 64; cv.height = 80;
  const c = cv.getContext('2d', { willReadFrequently: true });
  const T = {};
  for (let d = 0; d < 10; d++) T[d] = [];
  const seen = new Set();
  for (const f of fonts) {
    for (const wgt of weights) {
      for (let d = 0; d < 10; d++) {
        c.fillStyle = '#000'; c.fillRect(0, 0, 64, 80);
        c.fillStyle = '#fff';
        c.font = `${wgt} 60px ${f}, sans-serif`;
        c.textAlign = 'center'; c.textBaseline = 'middle';
        c.fillText(String(d), 32, 42);
        const im = c.getImageData(0, 0, 64, 80);
        const g = toGray(im.data, 64 * 80);
        const bin = new Uint8Array(64 * 80);
        let x0 = 64, y0 = 80, x1 = -1, y1 = -1;
        for (let i = 0; i < bin.length; i++) {
          if (g[i] > 127) {
            bin[i] = 1;
            const x = i % 64, y = (i / 64) | 0;
            if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
          }
        }
        if (x1 < 0) continue;
        const v = glyphVector(bin, 64, { x0, y0, x1, y1 });
        const key = d + ':' + Array.from(v.subarray(0, 40), (x) => Math.round(x * 20)).join(',');
        if (seen.has(key)) continue; // yüklenmemiş yazı tipi = yedek yazı tipinin kopyası
        seen.add(key);
        T[d].push(v);
      }
    }
  }
  return T;
}

export class ScreenCam {
  constructor({ onSpeed, onBall, onStatus } = {}) {
    this.onSpeed = onSpeed || (() => {});
    this.onBall = onBall || (() => {});
    this.onStatus = onStatus || (() => {});
    this.video = document.createElement('video');
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.setAttribute('playsinline', '');
    this.video.className = 'camvid';
    this.stream = null;
    this.running = false;
    this.cal = this.loadCal();
    this.sCv = document.createElement('canvas');
    this.sCtx = this.sCv.getContext('2d', { willReadFrequently: true });
    this.gCv = document.createElement('canvas');
    this.gCtx = this.gCv.getContext('2d', { willReadFrequently: true });
    this.fontT = null;
    this.learned = this.loadLearned();
    this.last = { speed: null, ball: null };
    this.pending = null;          // ardışık iki aynı okuma
    this.stableN = 0;
    this.lastProc = 0;
    this.procMs = 0;
    this.lag = 0.12;              // kamera + ekran gecikmesi (sn)
  }

  get calibrated() { return !!(this.cal.speed || this.cal.g); }

  loadCal() {
    try {
      const c = JSON.parse(localStorage.getItem(CAL_KEY));
      if (c && typeof c === 'object') return c;
    } catch (_) {}
    return { speed: null, g: null };
  }
  saveCal() { try { localStorage.setItem(CAL_KEY, JSON.stringify(this.cal)); } catch (_) {} }

  loadLearned() {
    const T = {};
    for (let d = 0; d < 10; d++) T[d] = [];
    try {
      const raw = JSON.parse(localStorage.getItem(LEARN_KEY));
      if (raw) for (let d = 0; d < 10; d++) T[d] = (raw[d] || []).map((a) => Float32Array.from(a));
    } catch (_) {}
    return T;
  }
  saveLearned() {
    const o = {};
    for (let d = 0; d < 10; d++) o[d] = this.learned[d].map((v) => Array.from(v, (x) => Math.round(x * 1000) / 1000));
    try { localStorage.setItem(LEARN_KEY, JSON.stringify(o)); } catch (_) {}
  }
  get learnedCount() {
    let n = 0;
    for (let d = 0; d < 10; d++) if (this.learned[d].length) n++;
    return n;
  }
  templates() {
    if (!this.fontT) this.fontT = fontTemplates();
    const T = {};
    // öğrenilmiş (Togg yazı tipi) şablonlar önce, yazı tipi şablonları yedek
    for (let d = 0; d < 10; d++) T[d] = this.learned[d].concat(this.fontT[d]);
    return T;
  }

  async start() {
    if (this.running) return;
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 },
      },
      audio: false,
    });
    const tr = this.stream.getVideoTracks()[0];
    try { await tr.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }); } catch (_) {}
    this.video.srcObject = this.stream;
    if (!this.video.isConnected) document.body.appendChild(this.video);
    await this.video.play();
    this.T = this.templates();
    this.running = true;
    this.loop();
  }

  stop() {
    this.running = false;
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
    this.onStatus('off');
  }

  loop() {
    if (!this.running) return;
    const v = this.video;
    const next = () => {
      if (!this.running) return;
      if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(() => this.loop());
      else setTimeout(() => this.loop(), 33);
    };
    const t = performance.now() / 1000;
    if (t - this.lastProc >= 1 / 15 && v.videoWidth) {
      this.lastProc = t;
      const t0 = performance.now();
      try { this.process(t); } catch (e) { console.warn(e); }
      this.procMs += (performance.now() - t0 - this.procMs) * 0.1;
    }
    next();
  }

  /** Kalibrasyon kutusunu video piksellerine çevir (kenarlarda kırp) */
  rect(n) {
    const W = this.video.videoWidth, H = this.video.videoHeight;
    const x = Math.max(0, n.x * W), y = Math.max(0, n.y * H);
    return { x, y, w: Math.min(W - x, n.w * W), h: Math.min(H - y, n.h * H) };
  }

  process(t) {
    const v = this.video;
    const W = v.videoWidth, H = v.videoHeight;
    const tMeas = t - this.lag;
    if (this.cal.speed && this.cal.speed.w > 0.01 && this.cal.speed.h > 0.01) {
      const r = this.rect(this.cal.speed);
      const sw = 160, sh = Math.max(16, Math.min(96, Math.round((sw * r.h) / Math.max(1, r.w))));
      if (this.sCv.width !== sw || this.sCv.height !== sh) { this.sCv.width = sw; this.sCv.height = sh; }
      this.sCtx.drawImage(v, r.x, r.y, r.w, r.h, 0, 0, sw, sh);
      const im = this.sCtx.getImageData(0, 0, sw, sh);
      const res = readNumber(toGray(im.data, sw * sh), sw, sh, this.T);
      this.last.speedRaw = res;
      this.acceptSpeed(res, tMeas);
    }
    if (this.cal.g && this.cal.g.r > 0.005) {
      const { cx, cy, r } = this.cal.g;            // cx, cy: 0..1, r: video genişliğine oran
      const R = r * W, side = R * 2.4;
      const gw = 120;
      if (this.gCv.width !== gw) { this.gCv.width = this.gCv.height = gw; }
      this.gCtx.fillStyle = '#000';
      this.gCtx.fillRect(0, 0, gw, gw);
      const sx = cx * W - side / 2, sy = cy * H - side / 2;
      this.gCtx.drawImage(v, sx, sy, side, side, 0, 0, gw, gw);
      const im = this.gCtx.getImageData(0, 0, gw, gw);
      const b = findBall(ballScore(im.data, gw * gw), gw, (gw / 2.4));
      this.last.ball = b && b.q > 0.15 ? { ...b, t } : null;
      if (this.last.ball) this.onBall(b.x, b.y, tMeas, b.q);
    }
    const sOk = this.last.speed && t - this.last.speed.t < 1;
    const bOk = this.last.ball && t - this.last.ball.t < 1;
    this.onStatus(sOk || bOk ? 'ok' : 'search', { speed: sOk ? this.last.speed.value : null, ball: bOk });
  }

  acceptSpeed(res, tMeas) {
    if (!res || res.conf < 0.35 || res.value > 260) { this.pending = null; return; }
    // aynı sayı iki karede üst üste okunmalı (yanlış okumayı eler)
    if (!this.pending || this.pending.value !== res.value) {
      this.pending = { value: res.value, n: 1 };
      return;
    }
    this.pending.n++;
    const prev = this.last.speed;
    const dt = prev ? tMeas + this.lag - prev.t : 1;
    // fiziksel olarak imkansız sıçramaları ele (en fazla ~1,1 g)
    if (prev && dt < 2 && Math.abs(res.value - prev.value) > 3 + 40 * dt && this.pending.n < 4) return;
    this.last.speed = { value: res.value, t: tMeas + this.lag, conf: res.conf };
    this.onSpeed(res.value, tMeas, res);
  }

  /**
   * Bot: kesin okuma (GPS'le tutarlı ve kararlı) Togg yazı tipini öğretir.
   * app.js okumanın GPS'e uyduğunu doğrulayınca çağırır.
   */
  learn(res) {
    if (!res || res.conf < 0.5) return false;
    let changed = false;
    for (const g of res.glyphs) {
      const L = this.learned[g.d];
      // zaten çok benzeri varsa ekleme
      let dup = false;
      for (const t of L) {
        let s = 0;
        for (let i = 0; i < t.length; i++) s += t[i] * g.vec[i];
        if (s > 0.97) { dup = true; break; }
      }
      if (dup) continue;
      L.push(g.vec);
      if (L.length > 5) L.shift();
      changed = true;
    }
    if (changed) {
      this.T = this.templates();
      this.saveLearned();
    }
    return changed;
  }

  forgetFont() {
    for (let d = 0; d < 10; d++) this.learned[d] = [];
    this.saveLearned();
    this.T = this.templates();
  }
}
