// Togg ekranındaki kadran uygulamasını telefon kamerasıyla okur. Telefonun sabit
// durması gerekmez: her karede hız rakamı görüntünün herhangi bir yerinde aranır ve
// "işaret noktası" olur. Rakamın boyu ölçeği, yeri konumu, eğimi açıyı verir; güç
// kadranı (batarya %) ekrandaki sabit yerleşime göre rakamdan bulunur, halkasından düzeltilir.
//  - Rakam okuma: yerel şablon eşleştirme (OCR kütüphanesi yok); Togg yazı tipi öğrenilir.
//  - Güç: sağ kadrandaki GÜÇ (turuncu, saat yönü) / ŞARJ (ters yön) yayının açısı.

import { DIGITNET } from './digitnet.js';

const GW = 12, GH = 20;          // normalize glif boyutu
const LEARN_KEY = 'togg-v8-glyphs';
const REF_KEY = 'togg-v8-screenref3';   // otomatik öğrenilen ekran yerleşimi
/**
 * Togg kadran uygulamasının yerleşimi (hız rakamı boyuna göre): sağdaki güç kadranının
 * merkezi rakam merkezinden 8,55 rakam boyu sağda, 0,3 aşağıda; dış çemberi 2,57 boy.
 * Gerçek ekran görüntülerinden ölçüldü; bot sürüşte bunu kendi ekranına göre inceltir.
 * Fotoğraf çekip işaretlemeye gerek yok: telefon ekrana tutulunca kendiliğinden bulunur.
 */
export const DEFAULT_G = { dx: 8.55, dy: 0.3, r: 2.57 };
const G_RANGE = { dx: [5.5, 11.5], dy: [-1.6, 1.6], r: [1.9, 3.3] };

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
  if (mx - mn < 40) return { bin: null, boxes: [], light: lightText };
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
  if (!comps.length) return { bin, boxes: [], light: lightText };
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
  if (!cand0.length) return { bin, boxes: [], light: lightText };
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
  return { bin, boxes: best.slice(0, 3), light: lightText };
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

/**
 * Şablon çeşitleri: el ile tutulan telefon hafif eğik görür; her glif ±6° eğilerek de saklanır.
 * bin: ikili görüntü, box: glif kutusu. Dönüş: Float32Array listesi.
 */
export function glyphVariants(bin, w, box, shears = [-0.1, 0, 0.1]) {
  const bw = box.x1 - box.x0 + 1, bh = box.y1 - box.y0 + 1;
  const out = [];
  for (const k of shears) {
    if (!k) { out.push(glyphVector(bin, w, box)); continue; }
    const pad = Math.ceil(Math.abs(k) * bh) + 1, W2 = bw + 2 * pad;
    const b2 = new Uint8Array(W2 * bh);
    let x0 = W2, x1 = -1;
    for (let y = 0; y < bh; y++) {
      const off = Math.round(k * (y - bh / 2));
      for (let x = 0; x < bw; x++) {
        if (!bin[(box.y0 + y) * w + box.x0 + x]) continue;
        const X = x + pad + off;
        b2[y * W2 + X] = 1;
        if (X < x0) x0 = X; if (X > x1) x1 = X;
      }
    }
    if (x1 >= x0) out.push(glyphVector(b2, W2, { x0, y0: 0, x1, y1: bh - 1 }));
  }
  return out;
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

// ---------------------------------------------------------------- yapay zekâ: rakam ağı
// Küçük sinir ağı (240 -> 96 -> 11): binlerce yazı tipiyle çizilmiş ve gerçek Togg ekranı
// kırpımlarından, bulanıklık, el sarsıntısı, eğim, düşük çözünürlük ve gürültüyle bozulmuş
// glifler üzerinde eğitildi (tools/train_digits.*). 11. sınıf "rakam değil": "km/s", "%",
// harfler, yay parçaları reddedilir. Telefonda yerel çalışır (glif başına ~0,02 ms).
let NET = null;
function net() {
  if (NET) return NET;
  const bin = atob(DIGITNET.w);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  const f = new Float32Array(u8.buffer), H = DIGITNET.h;
  let o = 0;
  const W1 = f.subarray(o, (o += 240 * H)), b1 = f.subarray(o, (o += H)), W2 = f.subarray(o, (o += H * 11)), b2 = f.subarray(o, (o += 11));
  NET = { H, W1, b1, W2, b2, h: new Float32Array(H), z: new Float64Array(11) };
  return NET;
}

/** Glif vektörü -> 11 olasılık (0-9, 10 = rakam değil) */
export function netProbs(vec) {
  const N = net(), H = N.H, h = N.h, z = N.z;
  for (let j = 0; j < H; j++) h[j] = N.b1[j];
  for (let i = 0; i < 240; i++) {
    const x = vec[i];
    if (x === 0) continue;
    const row = i * H;
    for (let j = 0; j < H; j++) h[j] += x * N.W1[row + j];
  }
  let mx = -Infinity;
  for (let k = 0; k < 11; k++) {
    let a = N.b2[k];
    for (let j = 0; j < H; j++) if (h[j] > 0) a += h[j] * N.W2[j * 11 + k];
    z[k] = a;
    if (a > mx) mx = a;
  }
  let s = 0;
  for (let k = 0; k < 11; k++) { z[k] = Math.exp(z[k] - mx); s += z[k]; }
  const p = new Float32Array(11);
  for (let k = 0; k < 11; k++) p[k] = z[k] / s;
  return p;
}

/**
 * Şablon + ağ birlikte karar verir. İkisi aynı rakamı derse güven yüksek; ağ "rakam değil"
 * derse glif reddedilir; anlaşamazlarsa yalnız biri çok eminse o, yoksa okuma yok
 * (yanlış hız yerine bir kare atlanır).
 */
export function decideGlyph(vec, templates, useNet = true) {
  const c = classify(vec, templates);
  const tc = Math.min(1, Math.max(0, (c.score - 0.55) / 0.3)) * Math.min(1, c.margin / 0.08);
  if (!useNet) return { d: c.d, conf: tc };
  const p = netProbs(vec);
  if (p[10] > 0.5) return { d: c.d, conf: 0, reject: true };
  let dn = 0;
  for (let k = 1; k < 10; k++) if (p[k] > p[dn]) dn = k;
  const pn = p[dn];
  if (dn === c.d) return { d: dn, conf: Math.max(tc, pn) };
  if (pn > 0.9 && tc < 0.6) return { d: dn, conf: pn * 0.85 };
  if (tc > 0.8 && pn < 0.5) return { d: c.d, conf: tc * 0.7 };
  return { d: dn, conf: 0 };
}

/** Görüntüdeki hız sayısını okur. Dönüş {value, conf, glyphs:[{vec,d}]} ya da null */
export function readNumber(gray, w, h, templates, useNet = true) {
  const { bin, boxes, light } = segmentDigits(gray, w, h);
  if (!boxes.length) return null;
  const glyphs = [];
  let conf = 1, value = 0;
  for (const b of boxes) {
    const vec = glyphVector(bin, w, b);
    const c = decideGlyph(vec, templates, useNet);
    glyphs.push({ vec, d: c.d });
    conf = Math.min(conf, c.conf);
    value = value * 10 + c.d;
  }
  if (boxes.length > 1 && glyphs[0].d === 0) conf = 0; // başta sıfır olmaz
  return { value, conf, glyphs, boxes, light };
}

/** Renk sınıfı: 1 turuncu (GÜÇ), 2 mavi/camgöbeği/yeşil (ŞARJ, batarya), 3 gri bant, 0 koyu/diğer */
export function hueClass(r, g, b) {
  const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
  const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
  if (mx < 70) return 0;
  const sat = (mx - mn) / mx;
  if (sat < 0.22) return 3;
  const d = mx - mn;
  let h = mx === r ? ((g - b) / d) * 60 : mx === g ? ((b - r) / d + 2) * 60 : ((r - g) / d + 4) * 60;
  if (h < 0) h += 360;
  if (h >= 8 && h <= 58 && sat > 0.4 && mx > 110) return 1;
  if (h >= 95 && h <= 255 && sat > 0.28) return 2;
  return 0;
}

/**
 * Togg güç halkası (sağ kadran): GÜÇ turuncu, tepeden saat yönünde; ŞARJ tepeden ters
 * yönde dolar (her biri en çok çeyrek tur); alt yarı batarya (9 yönünden aşağı doğru). rgba: w×w kırpım, (cx, cy, r): halkanın dış çemberi (kırpım pikseli),
 * ang: telefon eğimi (rad, rakamlardan). Bant yarıçapı görüntüden bulunur (dokunuş ya da
 * çember uydurma biraz şaşsa da olur). Dönüş {power, regen (derece), battery (0..1), q} ya da null.
 */
export function powerArc(rgba, w, cx, cy, r, ang = 0) {
  const STEP = 2, N = 360 / STEP;
  const at = (th, rr) => {
    const x = Math.round(cx + Math.sin(th) * rr), y = Math.round(cy - Math.cos(th) * rr);
    return x < 0 || y < 0 || x >= w || y >= w ? -1 : (y * w + x) * 4;
  };
  // 1) bant yarıçapı: halka çevresinde ortalama parlaklığın en yüksek olduğu ~0,08 r'lik şerit
  const F0 = 0.7, F1 = 1.08, FS = 0.01, NF = Math.round((F1 - F0) / FS) + 1;
  const prof = new Float32Array(NF);
  for (let i = 0; i < NF; i++) {
    let s = 0, n = 0;
    for (let k = 0; k < 90; k++) {
      const j = at((k * 4 * Math.PI) / 180, (F0 + i * FS) * r);
      if (j < 0) continue;
      const R = rgba[j], G = rgba[j + 1], B = rgba[j + 2];
      s += R > G ? (R > B ? R : B) : G > B ? G : B; n++;
    }
    prof[i] = n ? s / n : 0;
  }
  let bi = -1, bv = -1;
  for (let i = 0; i + 7 < NF; i++) {
    let s = 0;
    for (let k = 0; k < 8; k++) s += prof[i + k];
    if (s > bv) { bv = s; bi = i; }
  }
  if (bi < 0) return null;
  // bant, içinden belirgin parlak olmalı (yoksa burada halka yok: yanlış sayıdan tahmin)
  const inner = Math.min(prof[0], prof[1], prof[2]);
  if (bv / 8 < inner * 1.25 + 12) return null;
  // şeridin biraz dışına da taşan 8 yarıçap: merkez birkaç piksel şaşsa da bant içinde kalır
  const fr = [];
  for (let k = -3; k <= 11; k += 2) fr.push((F0 + (bi + k) * FS) * r);
  // en parlak şerit çoğu kez halkanın beyaz dış kenarıdır; renkli dolgu biraz içeride (0,84-0,98 r):
  // bulanık/uzak karede şerit dolguyu ıskalamasın diye halka genişliği boyunca da örnekle
  for (let f = 0.82; f <= 1.0; f += 0.045) if (!fr.some((q) => Math.abs(q - f * r) < 0.015 * r)) fr.push(f * r);
  // 2) her açıda renk sınıfı: dolgu rengi varsa o, yoksa gri bant
  const cls = new Uint8Array(N);
  let band = 0;
  for (let k = 0; k < N; k++) {
    const th = (k * STEP * Math.PI) / 180 + ang;
    const cnt = [0, 0, 0, 0];
    for (const rr of fr) {
      const j = at(th, rr);
      if (j >= 0) cnt[hueClass(rgba[j], rgba[j + 1], rgba[j + 2])]++;
    }
    cls[k] = cnt[1] >= 2 ? 1 : cnt[2] >= 2 ? 2 : cnt[3] >= 2 ? 3 : 0;
    if (cls[k]) band++;
  }
  // tepe çevresi görünmüyorsa (kadraj dışı, parlama) okuma yok: yanlışlıkla 0 güç sanılmasın
  let top = 0;
  for (let i = -10; i <= 10; i++) if (cls[(i + N) % N]) top++;
  if (top < 12) return null;
  // 3) kesintisiz dolu kısım (bölme çizgileri ve parlama için ≤ 6° boşluk). Togg'da GÜÇ ve
  // ŞARJ tepeden birer çeyrek tur, batarya 9 yönünden aşağı doğru yarım tur. Rakamdan
  // ölçülen eğim birkaç derece şaşabilir: başlangıcın ±12° çevresindeki dolgu da sayılır.
  const at2 = (k) => cls[((k % N) + N) % N];
  const grow = (want, k, dir, maxN) => {   // k'dan dir yönünde kesintisiz uç; [uç, bitiş belirsiz mi]
    let end = k, miss = 0, i = k;
    while (Math.abs(i - k) < maxN) {
      i += dir;
      if (at2(i) === want) { end = i; miss = 0; } else if (++miss > 3) break;
    }
    // dolgu gri bantta bitmeli; ardından görünmeyen (koyu/kadraj dışı) kısım geliyorsa belirsiz
    let dark = 0, grey = 0;
    for (let j = 1; j <= 4; j++) { const c = at2(end + dir * j); if (c === 0) dark++; else if (c === 3) grey++; }
    return [end, dark >= 3 && grey === 0];
  };
  const W6 = Math.round(12 / STEP), MAXN = Math.round(100 / STEP);
  let unsure = false;
  const fromTop = (want) => {
    let k0 = null;
    for (let d = 0; d <= W6 && k0 == null; d++) { if (at2(d) === want) k0 = d; else if (at2(-d) === want) k0 = -d; }
    if (k0 == null) return 0;
    let [hi, u1] = grow(want, k0, 1, MAXN), [lo, u2] = grow(want, k0, -1, MAXN);
    if ((want === 1 && u1) || (want === 2 && u2)) unsure = true;
    // dolgu her zaman tepeden başlar (aradaki bölme çizgisi boşluk sayılmaz)
    if (want === 1) lo = Math.min(lo, 0); else hi = Math.max(hi, 0);
    return Math.min(100, (hi - lo + 1) * STEP);
  };
  const power = fromTop(1), regen = power > 0 ? 0 : fromTop(2);
  // batarya: 270°'nin hemen yanından aşağı doğru (yukarısı ŞARJ olabilir)
  const k270 = 270 / STEP;
  let kb = null;
  for (let d = -W6; d <= W6 / 2; d++) if (at2(k270 + d) === 2) kb = k270 + d;
  const battery = kb == null ? 0 : Math.min(180, (Math.min(kb, k270) - grow(2, kb, -1, 180 / STEP)[0] + 1) * STEP) / 180;
  if (unsure) return null;
  return { power, regen, battery, q: band / N, cls };
}

// ---------------------------------------------------------------- işaret noktası (hız rakamı) arama

/** Yerel eşik: çevresinden belirgin açık (light) ya da koyu pikseller; ışık değişimine dayanıklı */
export function localBinary(gray, w, h, rad, light, c = 18) {
  const W1 = w + 1;
  const I = new Float64Array(W1 * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += gray[y * w + x];
      I[(y + 1) * W1 + x + 1] = I[y * W1 + x + 1] + row;
    }
  }
  const bin = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - rad), y1 = Math.min(h, y + rad + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - rad), x1 = Math.min(w, x + rad + 1);
      const m = (I[y1 * W1 + x1] - I[y0 * W1 + x1] - I[y1 * W1 + x0] + I[y0 * W1 + x0]) / ((x1 - x0) * (y1 - y0));
      const v = gray[y * w + x];
      bin[y * w + x] = light ? (v > m + c ? 1 : 0) : (v < m - c ? 1 : 0);
    }
  }
  return bin;
}

/** Bağlı bileşen kutuları (4 komşu) */
export function components(bin, w, h, minN = 6) {
  const lab = new Uint8Array(w * h);
  const out = [];
  const stack = [];
  for (let s = 0; s < bin.length; s++) {
    if (!bin[s] || lab[s]) continue;
    let x0 = w, y0 = h, x1 = -1, y1 = -1, n = 0;
    stack.push(s); lab[s] = 1;
    while (stack.length) {
      const p = stack.pop();
      const x = p % w, y = (p - x) / w;
      n++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x > 0 && bin[p - 1] && !lab[p - 1]) { lab[p - 1] = 1; stack.push(p - 1); }
      if (x < w - 1 && bin[p + 1] && !lab[p + 1]) { lab[p + 1] = 1; stack.push(p + 1); }
      if (y > 0 && bin[p - w] && !lab[p - w]) { lab[p - w] = 1; stack.push(p - w); }
      if (y < h - 1 && bin[p + w] && !lab[p + w]) { lab[p + w] = 1; stack.push(p + w); }
    }
    if (n >= minN) out.push({ x0, y0, x1, y1, n });
  }
  return out;
}

/**
 * Rakam dizisi adayları: rakam biçimli (oran, doluluk) ve benzer boy/taban çizgisinde
 * yan yana 1-3 glif. En uzundan kısaya sıralı (hız, ekrandaki en büyük sayıdır).
 */
export function digitGroups(comps, w, h, minH = 7) {
  const c = comps.filter((b) => {
    const bw = b.x1 - b.x0 + 1, bh = b.y1 - b.y0 + 1;
    const fill = b.n / (bw * bh);
    // dar "1" düz bir çubuk olabilir (doluluk ~1)
    // rakamlar daireden dardır: kadran halkaları "0" sanılmasın (en/boy ≤ 0,85)
    return bh >= minH && bh <= 0.75 * h && bw <= 0.85 * bh && bw >= 0.08 * bh && fill > 0.12 && (fill < 0.93 || bw < 0.3 * bh);
  }).sort((a, b) => a.x0 - b.x0);
  const used = new Uint8Array(c.length);
  const groups = [];
  for (let i = 0; i < c.length; i++) {
    if (used[i]) continue;
    const g = [c[i]];
    used[i] = 1;
    for (let j = i + 1; j < c.length && g.length < 3; j++) {
      if (used[j]) continue;
      const a = g[g.length - 1], b = c[j];
      const ah = a.y1 - a.y0 + 1, bh = b.y1 - b.y0 + 1, mh = Math.max(ah, bh);
      const gap = b.x0 - a.x1;
      if (gap > 1.0 * mh) break;
      if (gap < -0.15 * mh || Math.abs(ah - bh) > 0.22 * mh || Math.abs(a.y1 - b.y1) > 0.2 * mh) continue;
      g.push(b); used[j] = 1;
    }
    const box = { x0: Math.min(...g.map((b) => b.x0)), y0: Math.min(...g.map((b) => b.y0)), x1: Math.max(...g.map((b) => b.x1)), y1: Math.max(...g.map((b) => b.y1)) };
    const gh = box.y1 - box.y0 + 1;
    // bir kelimenin parçası mı ("km/s" içindeki "s" = 5 sanılmasın): aynı taban çizgisinde,
    // benzer boyda bitişik başka bir şekil (harf) varsa rakam dizisi değildir
    const inG = new Set(g);
    const word = comps.some((b) => {
      if (inG.has(b)) return false;
      const bh = b.y1 - b.y0 + 1;
      if (bh < 0.5 * gh || bh > 1.4 * gh || Math.abs(b.y1 - box.y1) > 0.25 * gh) return false;
      const gap = b.x0 > box.x1 ? b.x0 - box.x1 : box.x0 - b.x1;
      return gap > -0.1 * gh && gap < 0.6 * gh;
    });
    if (!word) groups.push({ ...box, h: gh, count: g.length });
  }
  // bulanık/titrek karede yan yana rakamlar tek lekeye kaynaşır ("78" tek şekil): genişliğinden
  // 2-3 rakamlık aday olarak eklenir; okuma (segmentDigits) en az mürekkepli sütunlardan böler
  for (const b of comps) {
    const bw = b.x1 - b.x0 + 1, bh = b.y1 - b.y0 + 1, fill = b.n / (bw * bh);
    if (bh < minH + 2 || bh > 0.75 * h || bw <= 1.0 * bh || bw > 2.3 * bh || fill < 0.3 || fill > 0.85) continue;
    const k = Math.round(bw / (0.62 * bh));
    if (k < 2 || k > 3) continue;
    if (groups.some((g) => b.x0 < g.x1 && b.x1 > g.x0 && b.y0 < g.y1 && b.y1 > g.y0)) continue;
    groups.push({ x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1, h: bh, count: k, fused: true });
  }
  return groups.sort((a, b) => b.h - a.h);
}

/** Tam kare aramasında okuma sırası: çok rakamlı gruplar önce, sonra boy sırası */
export function rankGroups(groups) {
  return groups.map((c, i) => ({ c, i })).sort((p, q) => (q.c.count > 1) - (p.c.count > 1) || p.i - q.i).map((o) => o.c);
}

/** Çember uydurma (Kasa yöntemi). pts: [[x,y]...] -> {cx, cy, r} */
export function fitCircle(pts) {
  let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, sz = 0, sxz = 0, syz = 0;
  const n = pts.length;
  for (const [x, y] of pts) {
    const z = x * x + y * y;
    sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; sz += z; sxz += x * z; syz += y * z;
  }
  // [sxx sxy sx; sxy syy sy; sx sy n] [D E F]' = -[sxz syz sz]'
  const A = [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, n]], b = [-sxz, -syz, -sz];
  const det = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const d = det(A);
  if (Math.abs(d) < 1e-9) return null;
  const col = (k) => A.map((row, i) => row.map((v, j) => (j === k ? b[i] : v)));
  const D = det(col(0)) / d, E = det(col(1)) / d, F = det(col(2)) / d;
  const cx = -D / 2, cy = -E / 2, r2 = cx * cx + cy * cy - F;
  return r2 > 0 ? { cx, cy, r: Math.sqrt(r2) } : null;
}

/**
 * Eş merkezli halkaların ortak merkezi: her kenar pikseli kendi normali boyunca oy verir,
 * tüm halkaların normalleri merkezde kesişir. Yarıçap ve eğim bilgisi gerekmez.
 */
export function ringCenter(gray, w, cx, cy, R, span = 0.42) {
  const A = Math.ceil(span * R), S = 2 * A + 1;
  const acc = new Float32Array(S * S);
  for (let y = 1; y < w - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = gray[i - w + 1] + 2 * gray[i + 1] + gray[i + w + 1] - gray[i - w - 1] - 2 * gray[i - 1] - gray[i + w - 1];
      const gy = gray[i + w - 1] + 2 * gray[i + w] + gray[i + w + 1] - gray[i - w - 1] - 2 * gray[i - w] - gray[i - w + 1];
      const m = Math.hypot(gx, gy);
      if (m < 60) continue;
      const ux = gx / m, uy = gy / m;
      // yalnız tahmini merkez çevresindeki pencereye düşen kısım
      const t0 = (cx - x) * ux + (cy - y) * uy;
      const px = x + t0 * ux - cx, py = y + t0 * uy - cy;
      if (px * px + py * py > 2 * A * A) continue;
      const wgt = Math.min(m, 400);
      for (let t = t0 - A; t <= t0 + A; t += 0.7) {
        const X = Math.round(x + t * ux - cx) + A, Y = Math.round(y + t * uy - cy) + A;
        if (X >= 0 && Y >= 0 && X < S && Y < S) acc[Y * S + X] += wgt;
      }
    }
  }
  let bi = -1, bv = 0;
  for (let Y = 1; Y < S - 1; Y++) for (let X = 1; X < S - 1; X++) {
    let v = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) v += acc[(Y + dy) * S + X + dx];
    if (v > bv) { bv = v; bi = Y * S + X; }
  }
  if (bi < 0) return null;
  return { cx: cx + (bi % S) - A, cy: cy + Math.floor(bi / S) - A };
}

/**
 * Kadranın dış halkasını tahmini merkez/yarıçap çevresinde ışınlarla arar ve
 * çember uydurur: telefon açılı ya da titrek tutulsa da merkez ve ölçek düzelir.
 */
export function refineCircle(gray, w, cx, cy, R) {
  // önce halkaların ortak merkezi, sonra dış halkaya çember uydurma (iki geçiş)
  const c0 = ringCenter(gray, w, cx, cy, R);
  if (c0) { cx = c0.cx; cy = c0.cy; }
  const f1 = refineOnce(gray, w, cx, cy, R);
  if (!f1) return null;
  const f2 = refineOnce(gray, w, f1.cx, f1.cy, f1.r);
  const f = f2 || f1;
  if (Math.abs(f.r / R - 1) > 0.25 || Math.hypot(f.cx - cx, f.cy - cy) > 0.2 * R) return null;
  return f;
}

function refineOnce(gray, w, cx, cy, R) {
  const at = (x, y) => {
    const x0 = Math.floor(x), y0 = Math.floor(y);
    if (x0 < 0 || y0 < 0 || x0 >= w - 1 || y0 >= w - 1) return -1;
    const fx = x - x0, fy = y - y0, i = y0 * w + x0;
    return (gray[i] * (1 - fx) + gray[i + 1] * fx) * (1 - fy) + (gray[i + w] * (1 - fx) + gray[i + w + 1] * fx) * fy;
  };
  let pts = [];
  const N = 48;
  for (let k = 0; k < N; k++) {
    const a = (k / N) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
    // ışın boyunca parlaklık; 1,5 px aralıklı fark (bulanık ince halkada da belirgin)
    const vals = [];
    for (let r = 0.78 * R; r <= 1.22 * R; r += 0.5) vals.push([r, at(cx + ca * r, cy + sa * r)]);
    let best = 0, br = 0;
    for (let i = 1; i + 2 < vals.length; i++) {
      if (vals[i - 1][1] < 0 || vals[i + 2][1] < 0) continue;
      const d = Math.abs(vals[i + 2][1] - vals[i - 1][1]);
      if (d > best) { best = d; br = (vals[i - 1][0] + vals[i + 2][0]) / 2; }
    }
    if (best > 12) pts.push([cx + ca * br, cy + sa * br]);
  }
  if (pts.length < 16) return null;
  let f = fitCircle(pts);
  if (!f) return null;
  pts = pts.filter(([x, y]) => Math.abs(Math.hypot(x - f.cx, y - f.cy) - f.r) < 0.05 * R);
  if (pts.length < 16) return null;
  f = fitCircle(pts);
  if (!f || Math.abs(f.r / R - 1) > 0.2 || Math.hypot(f.cx - cx, f.cy - cy) > 0.25 * R) return null;
  return { ...f, n: pts.length };
}

/** Test yardımcısı: gri görüntüden çift doğrusal kırpma/ölçekleme */
export function resample(src, w, h, x, y, cw, ch, ow, oh, ch4 = 1) {
  const out = new Uint8ClampedArray(ow * oh * ch4);
  for (let j = 0; j < oh; j++) {
    for (let i = 0; i < ow; i++) {
      const sx = x + ((i + 0.5) * cw) / ow - 0.5, sy = y + ((j + 0.5) * ch) / oh - 0.5;
      const x0 = Math.floor(sx), y0 = Math.floor(sy), fx = sx - x0, fy = sy - y0;
      for (let k = 0; k < ch4; k++) {
        const g = (xx, yy) => (xx < 0 || yy < 0 || xx >= w || yy >= h ? 0 : src[(yy * w + xx) * ch4 + k]);
        out[(j * ow + i) * ch4 + k] = (g(x0, y0) * (1 - fx) + g(x0 + 1, y0) * fx) * (1 - fy) + (g(x0, y0 + 1) * (1 - fx) + g(x0 + 1, y0 + 1) * fx) * fy;
      }
    }
  }
  return out;
}

/** Okunan rakam kutularından işaret noktası: merkez, rakam boyu, eğim (kaynak pikseli) */
export function anchorFrom(boxes, rx, ry, kx, ky) {
  const b = boxes.map((q) => ({ x0: rx + q.x0 * kx, y0: ry + q.y0 * ky, x1: rx + (q.x1 + 1) * kx, y1: ry + (q.y1 + 1) * ky }));
  const x0 = Math.min(...b.map((q) => q.x0)), x1 = Math.max(...b.map((q) => q.x1));
  const y0 = Math.min(...b.map((q) => q.y0)), y1 = Math.max(...b.map((q) => q.y1));
  const hs = b.map((q) => q.y1 - q.y0).sort((p, q) => p - q);
  const h = hs[hs.length >> 1];
  let ang = 0;
  if (b.length >= 2) {
    // glif merkezleri: yuvarlak rakamların taşması alt ve üstte simetrik, eğimi bozmaz
    const f = b[0], l = b[b.length - 1];
    ang = Math.atan2((l.y0 + l.y1) / 2 - (f.y0 + f.y1) / 2, (l.x0 + l.x1) / 2 - (f.x0 + f.x1) / 2);
    if (Math.abs(ang) > 0.5) ang = 0;
  }
  return { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, h, ang, box: { x0, y0, x1, y1 } };
}

/**
 * Okuma gerçekten hız rakamı mı: glif sayısı adayla aynı olmalı; tek başına "1"
 * (halka yayı, çizgi) kolayca karışır, ona daha yüksek güven gerekir.
 */
export function plausibleRead(res, count) {
  if (!res || res.value > 260 || res.boxes.length !== count) return false;
  if (count === 1 && res.value === 1) return res.conf >= 0.8;
  return res.conf >= (count === 1 ? 0.5 : 0.4);
}

/** Referans yerleşimden güç kadranının bu karedeki yeri */
export function dialFromAnchor(a, g) {
  const c = Math.cos(a.ang), s = Math.sin(a.ang);
  const dx = g.dx * a.h, dy = g.dy * a.h;
  return { cx: a.cx + c * dx - s * dy, cy: a.cy + s * dx + c * dy, r: g.r * a.h };
}

/**
 * Halkanın alt kısmı (150-210°) dolu mu: Togg'da güç kadranı tam halkadır, hız yayı ise
 * altta açıktır. powerArc sonucunun cls dizisinden 0..1 doluluk.
 */
export function bottomFill(cls) {
  const N = cls.length, k0 = Math.round((150 / 360) * N), k1 = Math.round((210 / 360) * N);
  let n = 0;
  for (let k = k0; k <= k1; k++) if (cls[k]) n++;
  return n / (k1 - k0 + 1);
}

/**
 * Ekranda iki sayı var: hız ve batarya yüzdesi (aynı boyda). Hız, kalibrasyondaki
 * yerleşime (g) göre güç kadranının merkezinde başka bir sayı (batarya %) gören sayıdır;
 * bu yoksa kadranın karşı tarafındaki (Togg'da soldaki) sayı. reads: readAt sonuçları.
 * Batarya yüzdesi doğrulanmışsa sonuçta confirmed: true olur; olmayan tek okuma, güç
 * halkası tahmin edilen yerde bulunursa kabul edilmeli (bkz. ScreenCam.process).
 */
export function pickSpeed(reads, g) {
  if (reads.length <= 1) return reads[0] || null;
  if (g) {
    for (const a of reads) {
      const d = dialFromAnchor(a, g);
      const bat = reads.find((b) => b !== a && b.h > 0.6 * a.h && b.h < 1.7 * a.h && Math.hypot(b.cx - d.cx, b.cy - d.cy) < 0.5 * d.r);
      if (bat) return { ...a, confirmed: true, battery: bat.res.value <= 100 ? bat.res.value : null };
    }
  }
  const h0 = Math.max(...reads.map((a) => a.h));
  const dir = g && g.dx < 0 ? -1 : 1;
  return reads.filter((a) => a.h > 0.75 * h0).sort((p, q) => dir * (p.cx - q.cx))[0];
}

/** Yerleşimi akla yatkın aralıkta tut */
export function clampG(g) {
  const c = (v, [a, b]) => Math.max(a, Math.min(b, v));
  // kadran rakamın sağında (Togg) ya da ekran yansıtılmışsa solunda olabilir
  return { dx: Math.sign(g.dx || 1) * c(Math.abs(g.dx), G_RANGE.dx), dy: c(g.dy, G_RANGE.dy), r: c(g.r, G_RANGE.r) };
}

/** Kadran merkez/halkasını rakama göre göreli yerleşime çevir */
export function relativeDial(a, cx, cy, r) {
  const c = Math.cos(a.ang), s = Math.sin(a.ang);
  const dx = cx - a.cx, dy = cy - a.cy;
  return { dx: (c * dx + s * dy) / a.h, dy: (-s * dx + c * dy) / a.h, r: r / a.h };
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
        const g = toGray(c.getImageData(0, 0, 64, 80).data, 64 * 80);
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
        const vs = glyphVariants(bin, 64, { x0, y0, x1, y1 });
        const key = d + ':' + Array.from(vs[1].subarray(0, 40), (x) => Math.round(x * 20)).join(',');
        if (seen.has(key)) continue; // yüklenmemiş yazı tipi = yedek yazı tipinin kopyası
        seen.add(key);
        T[d].push(...vs);
      }
    }
  }
  return T;
}

const ctx2d = (cv) => cv.getContext('2d', { willReadFrequently: true });

/**
 * Telefon yan (yatay) ya da ters tutulunca kamera görüntüsündeki ekran döner. İşleme
 * öncesi kare rot derece (0/90/180/270, saat yönü) döndürülür; noktalar iki yönde çevrilir.
 * W, H: kameranın kendi görüntü boyu.
 */
export function rotPoint(x, y, rot, W, H) {
  return rot === 90 ? [H - y, x] : rot === 270 ? [y, W - x] : rot === 180 ? [W - x, H - y] : [x, y];
}
export function unrotPoint(x, y, rot, W, H) {
  return rot === 90 ? [y, H - x] : rot === 270 ? [W - y, x] : rot === 180 ? [W - x, H - y] : [x, y];
}
function drawRotated(src, rot, cv, cx) {
  const W = src.videoWidth || src.width, H = src.videoHeight || src.height;
  const w = rot === 90 || rot === 270 ? H : W, h = rot === 90 || rot === 270 ? W : H;
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  if (rot === 90) cx.setTransform(0, 1, -1, 0, H, 0);
  else if (rot === 270) cx.setTransform(0, -1, 1, 0, 0, W);
  else if (rot === 180) cx.setTransform(-1, 0, 0, -1, W, H);
  else cx.setTransform(1, 0, 0, 1, 0, 0);
  cx.drawImage(src, 0, 0);
  cx.setTransform(1, 0, 0, 1, 0, 0);
  return cv;
}
/**
 * Netlik: en dik %3 kenar eğimi / parlaklık aralığı; yatay ve dikey ayrı ölçülür, zayıf olanı
 * döner (tek yönlü sarsıntı yalnız o yöndeki kenarları yayar). Kontrast yoksa null.
 */
export function edgeSharpness(g, w, h) {
  const hx = new Uint32Array(256), hy = new Uint32Array(256), hv = new Uint32Array(256);
  for (let i = 0; i < g.length; i++) hv[Math.max(0, Math.min(255, g[i] | 0))]++;
  for (let y = 0; y < h - 1; y++) {
    for (let x = 0; x < w - 1; x++) {
      const i = y * w + x;
      hx[Math.min(255, Math.abs(g[i + 1] - g[i]) | 0)]++;
      hy[Math.min(255, Math.abs(g[i + w] - g[i]) | 0)]++;
    }
  }
  const pct = (hist, n, q) => { let c = 0; for (let k = 0; k < 256; k++) { c += hist[k]; if (c >= q * n) return k; } return 255; };
  const range = pct(hv, g.length, 0.98) - pct(hv, g.length, 0.05);
  if (range < 30) return null;
  const n = (w - 1) * (h - 1);
  return Math.min(pct(hx, n, 0.97), pct(hy, n, 0.97)) / range;
}

const ROTS = [0, 90, 270, 180];

/**
 * Telefonun tutuş yönü (0/90/270/180°) ve ekran teması (açık rakam = koyu tema) araması.
 * s: {rot, light} ana yön/tema (varsayılan ya da bir kez doğrulanmış) + iç durum; değiştirilir.
 * Ana yön hiç bırakılmaz: 1 sn okuma olmazsa ya da ana yön son 10 sn'de doğrulanmadıysa (düz yönde
 * desen okunuyor olabilir: telefon aslında yan) her 3 karede birinde sıradaki diğer yön/tema
 * denenir (deneme karesi); deneme yalnız doğrulanırsa (batarya yüzdesi yerleşimdeki yerinde) ana olur.
 * Döndürülmüş ya da yanlış temalı karede okunan doğrulanmamış "sayı" desen olabilir (video 4: duvar
 * kâğıdından "1"; video 3: yanlış temada 4, 9, 7): kullanılmaz. Kamera açılırken boş gelen kareler
 * ya da hızın bir süre okunamaması doğru yönü kaybettirmez.
 */
const ORIENTS = [false, true].flatMap((flip) => ROTS.map((rot) => ({ rot, flip })));
export function orientPlan(s, t) {
  if (s.since == null) s.since = t;
  s.n = (s.n || 0) + 1;
  // ana yön son 10 sn'de doğrulanmadıysa (düz yönde desen okunuyor olabilir) denemeler sürer
  const idle = t - (s.okT ?? -1e9) > 10 || t - Math.max(s.goodT ?? -1e9, s.since) >= 1;
  if (!idle || s.n % 3) return { rot: s.rot, light: s.light };
  s.k = ((s.k || 0) % (ORIENTS.length - 1)) + 1;     // 1..7: ana dışındaki yedi yön/tema
  const o = ORIENTS[s.k];
  return { rot: ROTS[(ROTS.indexOf(s.rot) + ROTS.indexOf(o.rot)) % ROTS.length], light: o.flip ? !s.light : s.light };
}
/** Bu karenin sonucu: okuma kullanılsın mı. Doğrulanmış deneme karesi ana yön/tema olur. */
export function orientResult(s, t, plan, read, confirmed) {
  const probe = plan.rot !== s.rot || plan.light !== s.light;
  if (probe && !confirmed) return false;
  if (probe) { s.rot = plan.rot; s.light = plan.light; s.since = t; }
  // doğrulanmış okumadan kopmadan (0,6 sn'den kısa aralıklarla) süren okumalar da ana yönü
  // doğrulanmış tutar: kilitli takipte batarya sayısı her karede görünmez
  if (confirmed || (read && s.okT != null && s.okT === s.goodT && t - s.goodT < 0.6)) s.okT = t;
  if (read) s.goodT = t;
  return read;
}

/**
 * Ana arka kamera (optik sabitleme genelde yalnız bundadır). Android: "camera2 0, facing back"
 * (en küçük numaralı arka kamera); iOS: "Back Camera" (geniş açı/tele/çift değil).
 * Etiket yoksa ya da tek arka kamera varsa null (tarayıcının seçtiği kalır).
 */
export function mainBackCamera(devices, curId) {
  const back = devices.filter((d) => d.kind === 'videoinput' && /back|rear|environment|arka/i.test(d.label || ''));
  if (back.length < 2) return null;
  const score = (d) => {
    const l = d.label;
    if (/ultra|tele|depth|macro|dual|triple|wide angle|geniş/i.test(l)) return 100;
    if (/^back camera$/i.test(l.trim())) return 0;
    const m = /camera2?\s*(\d+)/i.exec(l);
    return m ? 1 + +m[1] : 50;
  };
  const best = back.slice().sort((a, b) => score(a) - score(b))[0];
  return score(best) < 100 ? best.deviceId : curId || null;
}

export class ScreenCam {
  constructor({ onSpeed, onPower, onStatus } = {}) {
    this.onSpeed = onSpeed || (() => {});
    this.onPower = onPower || (() => {});
    this.onStatus = onStatus || (() => {});
    this.video = document.createElement('video');
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.setAttribute('playsinline', '');
    this.stream = null;
    this.running = false;
    // {light, g:{dx,dy,r}, rot, n} — ekran yerleşimi (telefon konumundan bağımsız); ayar
    // gerekmez: varsayılan Togg yerleşimiyle başlar, bot doğrulanmış karelerden öğrenir
    this.ref = this.loadRef() || { light: true, g: { ...DEFAULT_G }, rot: 0, n: 0 };
    this.miss = 0;                  // rakam okunuyor ama güç halkası bulunamayan kare sayısı
    this.lastFind = 0;
    this.dCv = document.createElement('canvas'); this.dCtx = ctx2d(this.dCv);   // arama
    this.sCv = document.createElement('canvas'); this.sCtx = ctx2d(this.sCv);   // rakam okuma
    this.gCv = document.createElement('canvas'); this.gCtx = ctx2d(this.gCv);   // güç halkası
    this.rCv = document.createElement('canvas'); this.rCtx = ctx2d(this.rCv);   // döndürülmüş kare
    this.rot = this.ref && this.ref.rot ? this.ref.rot : 0;   // telefon tutuş yönü (kendiliğinden bulunur)
    this.fontT = null;
    this.T = null;
    this.learned = this.loadLearned();
    this.lock = null;               // son bulunan işaret noktası
    this.last = { speed: null, power: null, speedRaw: null, anchor: null, dial: null };
    this.pending = null;
    this.lastProc = 0;
    this.procMs = 0;
    this.minInterval = 1 / 30;      // en sık işleme aralığı (sn)
    this.sharpRef = 0;              // net karelerin kenar keskinliği (kayan tepe)
    this.skipped = 0;               // bulanık diye atlanan kare sayısı (tanı)
    this.lag = 0.12;                // kamera + ekran gecikmesi (sn)
    this.nCv = document.createElement('canvas'); this.nCtx = ctx2d(this.nCv);   // netlik ölçümü
  }

  get calibrated() { return true; }
  /** Bot yerleşimi kaç doğrulanmış kareden öğrendi */
  get refLearned() { return this.ref.n || 0; }
  resetRef() {
    this.ref = { light: true, g: { ...DEFAULT_G }, rot: 0, n: 0 };
    this.rot = 0; this.lock = null; this.orient = null;
    try { localStorage.removeItem(REF_KEY); localStorage.removeItem('togg-v8-camid'); } catch (_) {}
  }
  // kilit göstergesi: tek tük okunamayan kare (titreme, parlama) çerçeveyi turuncuya çevirmesin
  get locked() { return !!(this.lock && performance.now() / 1000 - this.lock.t < 1.5); }

  loadRef() {
    try {
      const r = JSON.parse(localStorage.getItem(REF_KEY));
      if (r && typeof r.light === 'boolean' && r.g) { r.g = clampG(r.g); return r; }
    } catch (_) {}
    return null;
  }
  saveRef() { try { localStorage.setItem(REF_KEY, JSON.stringify(this.ref)); } catch (_) {} }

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
    // ön kamera değil arka; 60 kare/sn istenir: poz süresi en çok 1/60 sn olur (titreşimde daha az
    // bulanıklık) ve netlik seçimi için daha çok kare gelir. Pozlamaya dokunulmaz: eksi pozlama
    // (denendi) görüntüyü karartıp güç halkasını okunmaz yapıyordu.
    const want = (id) => ({
      video: {
        ...(id ? { deviceId: { exact: id } } : { facingMode: { ideal: 'environment' } }),
        width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 },
      },
      audio: false,
    });
    let saved = null;
    try { saved = localStorage.getItem('togg-v8-camid'); } catch (_) {}
    try { this.stream = await navigator.mediaDevices.getUserMedia(want(saved)); }
    catch (e) { if (!saved) throw e; this.stream = await navigator.mediaDevices.getUserMedia(want(null)); }
    // optik sabitleme (OIS) donanımda ana kamerada çalışır; tarayıcı bazen geniş açı/tele
    // kamerayı verir: ana arka kamerayı seç
    if (!saved) {
      try {
        const cur = this.stream.getVideoTracks()[0];
        const id = mainBackCamera(await navigator.mediaDevices.enumerateDevices(), cur.getSettings().deviceId);
        if (id && id !== cur.getSettings().deviceId) {
          this.stream.getTracks().forEach((t) => t.stop());
          this.stream = await navigator.mediaDevices.getUserMedia(want(id));
        }
        localStorage.setItem('togg-v8-camid', this.stream.getVideoTracks()[0].getSettings().deviceId || '');
      } catch (_) {}
    }
    const tr = this.stream.getVideoTracks()[0];
    try { await tr.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }); } catch (_) {}
    this.video.srcObject = this.stream;
    await this.video.play();
    if (!this.T) this.T = this.templates();
    this.running = true;
    this.loop();
  }

  stop() {
    this.running = false;
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
    this.lock = null;
    this.onStatus('off');
  }

  loop() {
    if (!this.running) return;
    if (this.video.videoWidth) this.tick(performance.now() / 1000);
    const v = this.video;
    if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(() => this.loop());
    else setTimeout(() => this.loop(), 16);
  }

  /** Her yeni kamera karesinde: sırası geldiyse işle. Bulanık kare (telefon titredi) en çok
   *  0,12 sn atlanır, bir sonraki net kare işlenir: titreşimde okuma takılmaz. */
  tick(t) {
    // olabildiğince sık: gaz ve fren gecikmesi buna bağlı; yavaş telefonda seyrekleşir
    // (işleme süresinin 1,3 katı aralık: ana iş parçacığına çizim için pay kalır)
    const iv = Math.max(this.minInterval, (this.procMs * 1.3) / 1000), since = t - this.lastProc;
    if (since < iv - 1e-3) return false;
    const t0 = performance.now();
    let done = true;
    try { done = this.process(t, since < iv + 0.12) !== false; } catch (e) { console.warn(e); }
    if (!done) { this.skipped++; return false; }
    this.lastProc = t;
    this.procMs += (performance.now() - t0 - this.procMs) * 0.1;
    return true;
  }

  /** Kilitli rakam bölgesinin netliği: kenar dikliği (en dik %3 eğim / parlaklık aralığı).
   *  Hareket bulanıklığı kenarı yayar, eğimi düşürür; ışıktan ve gürültüden az etkilenir. */
  sharpness(src) {
    const L = this.lock;
    if (!L) return null;
    const [W, H] = this.size(src);
    const rw = Math.min(W, L.h * 4), rh = Math.min(H, L.h * 1.6);
    const rx = Math.max(0, Math.min(W - rw, L.cx - rw / 2)), ry = Math.max(0, Math.min(H - rh, L.cy - rh / 2));
    // rakam boyu ~24 piksel olacak ölçek: kenar eğimi kamera çözünürlüğünden bağımsız
    const sc = 24 / L.h, w = Math.max(16, Math.min(160, Math.round(rw * sc))), h = Math.max(8, Math.min(64, Math.round(rh * sc)));
    if (this.nCv.width !== w || this.nCv.height !== h) { this.nCv.width = w; this.nCv.height = h; }
    this.nCtx.drawImage(src, rx, ry, rw, rh, 0, 0, w, h);
    return edgeSharpness(toGray(this.nCtx.getImageData(0, 0, w, h).data, w * h), w, h);
  }

  size(src) { return src.videoWidth ? [src.videoWidth, src.videoHeight] : [src.width, src.height]; }

  /** Bölgede rakam dizisi adayları (kaynak pikseli). sc: arama ölçeği, rad: yerel eşik yarıçapı */
  candidates(src, rx, ry, rw, rh, sc, rad, light) {
    const dw = Math.max(8, Math.round(rw * sc)), dh = Math.max(8, Math.round(rh * sc));
    if (this.dCv.width !== dw || this.dCv.height !== dh) { this.dCv.width = dw; this.dCv.height = dh; }
    this.dCtx.drawImage(src, rx, ry, rw, rh, 0, 0, dw, dh);
    const gray = toGray(this.dCtx.getImageData(0, 0, dw, dh).data, dw * dh);
    const groups = digitGroups(components(localBinary(gray, dw, dh, rad, light), dw, dh), dw, dh);
    return groups.map((g) => ({ x0: rx + g.x0 / sc, y0: ry + g.y0 / sc, x1: rx + (g.x1 + 1) / sc, y1: ry + (g.y1 + 1) / sc, h: g.h / sc, count: g.count }));
  }

  /** Aday kutuyu yüksek çözünürlükte okur; işaret noktasını döndürür */
  readAt(src, box, pad = true) {
    const [W, H] = this.size(src);
    const bh = box.y1 - box.y0;
    let x = box.x0, y = box.y0, w = box.x1 - box.x0, h = bh;
    if (pad) { x -= 0.3 * bh; w += 0.6 * bh; y -= 0.18 * bh; h += 0.36 * bh; }
    x = Math.max(0, x); y = Math.max(0, y); w = Math.min(W - x, w); h = Math.min(H - y, h);
    if (w < 4 || h < 4) return null;
    const sh = pad ? 64 : Math.max(24, Math.min(96, Math.round((160 * h) / w)));
    const sw = Math.max(16, Math.min(200, Math.round((sh * w) / h)));
    if (this.sCv.width !== sw || this.sCv.height !== sh) { this.sCv.width = sw; this.sCv.height = sh; }
    this.sCtx.drawImage(src, x, y, w, h, 0, 0, sw, sh);
    const res = readNumber(toGray(this.sCtx.getImageData(0, 0, sw, sh).data, sw * sh), sw, sh, this.T);
    if (!res) return null;
    const bw = (Math.max(...res.boxes.map((q) => q.x1)) + 1 - Math.min(...res.boxes.map((q) => q.x0))) * (w / sw);
    return { res, crop: { x, y, w, h, sw, sh }, bw, ...anchorFrom(res.boxes, x, y, w / sw, h / sh) };
  }

  /**
   * Kilitli yeri doğrudan oku (aday aramadan): bulanık/titrek karede yerel eşik rakamları
   * kaybedebilir, kırpıntının kendi eşiği (Otsu) bulur. rotA: eğim düzeltmesi (radyan).
   */
  readLocked(src, L, rotA) {
    const sh = 64, k = sh / (1.9 * L.h), cw = (L.bw || L.h * 1.4) + 1.0 * L.h;
    const sw = Math.max(16, Math.min(220, Math.round(cw * k)));
    if (this.sCv.width !== sw || this.sCv.height !== sh) { this.sCv.width = sw; this.sCv.height = sh; }
    const c = this.sCtx;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.fillStyle = '#000'; c.fillRect(0, 0, sw, sh);
    c.setTransform(k, 0, 0, k, sw / 2, sh / 2);
    c.rotate(-rotA);
    c.drawImage(src, -L.cx, -L.cy);
    c.setTransform(1, 0, 0, 1, 0, 0);
    const gray = toGray(c.getImageData(0, 0, sw, sh).data, sw * sh);
    // rakam bandının dışını (altındaki "km/s", yandaki kadran yayı) arka planla ört: bulanıkta
    // rakamlara kaynaşıp okumayı bozmasınlar
    const bandY = Math.round(0.62 * L.h * k), bandX = Math.round(((L.bw || L.h * 1.4) / 2 + 0.3 * L.h) * k);
    const row0 = Math.max(0, Math.round(sh / 2 - bandY)), row1 = Math.min(sh, Math.round(sh / 2 + bandY));
    const col0 = Math.max(0, Math.round(sw / 2 - bandX)), col1 = Math.min(sw, Math.round(sw / 2 + bandX));
    const bg = [];
    for (let x = 0; x < sw; x++) bg.push(gray[x], gray[(sh - 1) * sw + x]);
    bg.sort((p, q) => p - q);
    const b0 = bg[bg.length >> 1];
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) if (y < row0 || y >= row1 || x < col0 || x >= col1) gray[y * sw + x] = b0;
    const res = readNumber(gray, sw, sh, this.T);
    if (!res) return null;
    const bx = res.boxes, x0 = Math.min(...bx.map((q) => q.x0)), x1 = Math.max(...bx.map((q) => q.x1)) + 1;
    const y0 = Math.min(...bx.map((q) => q.y0)), y1 = Math.max(...bx.map((q) => q.y1)) + 1;
    const hs = bx.map((q) => q.y1 - q.y0 + 1).sort((p, q) => p - q);
    const ox = ((x0 + x1) / 2 - sw / 2) / k, oy = ((y0 + y1) / 2 - sh / 2) / k;
    const cs = Math.cos(rotA), sn = Math.sin(rotA);
    return { res, bw: (x1 - x0) / k, h: hs[hs.length >> 1] / k, cx: L.cx + cs * ox - sn * oy, cy: L.cy + sn * ox + cs * oy, ang: rotA, locked: true };
  }

  /** Hız rakamını görüntünün herhangi bir yerinde bulur (telefon serbestçe tutulabilir) */
  detect(src, t) {
    const [W, H] = this.size(src);
    const light = this.ref ? this.ref.light : true;
    const L = this.lock && t - this.lock.t < 1.5 ? this.lock : null;
    // kilit hiç doğrulanmadıysa (açılışta hız okunamazken batarya yüzdesine kilitlenmiş olabilir)
    // 3 karede bir tüm kare de taranır: başka yerde doğrulanmış bir hız bulunursa oraya geçilir
    // (kilit yerindeki sayıyı kilit okuması okur; taramadaki farklı okuması onun önüne geçmez)
    if (L && !L.ok && (this.scanN = (this.scanN || 0) + 1) % 3 === 1) {
      const b = this.scanFrame(src, t, W, H, light).best;
      if (b && b.confirmed && Math.hypot(b.cx - L.cx, b.cy - L.cy) > 2.5 * L.h) return b;
    }
    if (L) {
      // son yerin çevresi: daha hızlı ve daha keskin (batarya yüzdesi bu bölgeye girmez)
      const rw = Math.min(W, L.h * 10), rh = Math.min(H, L.h * 4.5);
      const rx = Math.max(0, Math.min(W - rw, L.cx - rw / 2)), ry = Math.max(0, Math.min(H - rh, L.cy - rh / 2));
      const k = this.candidates(src, rx, ry, rw, rh, 26 / L.h, 16, light).filter((g) => g.h > 0.6 * L.h && g.h < 1.6 * L.h);
      for (const c of k.slice(0, 4)) {
        const a = this.readAt(src, c);
        if (a && plausibleRead(a.res, c.count) && a.h > 0.5 * c.h) return a;
      }
      // aday çıkmadı (bulanıklık, eğim): son yeri doğrudan, birkaç eğimle oku
      const t0 = performance.now();
      for (const da of [0, 0.1, -0.1, 0.2, -0.2]) {
        if (performance.now() - t0 > 8) break;
        const a = this.readLocked(src, L, (L.ang || 0) + da);
        if (a && plausibleRead(a.res, a.res.boxes.length) && (!L.n || a.res.boxes.length >= L.n - 1) && a.h > 0.6 * L.h && a.h < 1.5 * L.h) return a;
      }
    }
    const { best, reads } = this.scanFrame(src, t, W, H, light);
    // kilit tazeyken uzaktaki doğrulanmamış bir sayıya (batarya yüzdesi) atlama
    if (L && best && !best.confirmed && Math.hypot(best.cx - L.cx, best.cy - L.cy) > 2.5 * L.h) {
      const near = reads.find((r) => Math.hypot(r.cx - L.cx, r.cy - L.cy) < 2.5 * L.h);
      return near || null;
    }
    return best;
  }

  /** Tüm kare: pencere, havalandırma gibi büyük şekiller de aday çıkar; çok sayılı olanlar önce.
   * Telefon uzaktaysa küçük rakamlar düşük çözünürlükte birbirine yapışır: hız
   * doğrulanamazsa ikinci geçiş iki kat keskin. */
  scanFrame(src, t, W, H, light) {
    const reads = [];
    const sc0 = 480 / Math.max(W, H);
    let best = null;
    for (const sc of sc0 < 0.75 ? [sc0, Math.min(1, 2 * sc0)] : [sc0]) {
      const cands = rankGroups(this.candidates(src, 0, 0, W, H, sc, Math.round(14 * Math.sqrt(sc / sc0)), light));
      let n = 0;
      // arkadaki bina, ağaç gibi büyük şekiller rakamdan önce sıralanabilir: süre bütçesiyle çok aday
      const t0 = performance.now();
      for (const c of cands.slice(0, 30)) {
        if (performance.now() - t0 > 12) break;
        if (reads.some((r) => Math.abs(r.cx - (c.x0 + c.x1) / 2) < r.h && Math.abs(r.cy - (c.y0 + c.y1) / 2) < r.h)) continue;
        const a = this.readAt(src, c);
        if (a && plausibleRead(a.res, c.count) && a.h > 0.5 * c.h) { reads.push(a); n++; }
        if (n >= 3) break;
      }
      // GPS'le çeliştiği için bırakılan yer (batarya yüzdesi) 5 sn aday olmaz
      const B = this.ban && t < this.ban.until && this.ban.cx != null ? this.ban : null;
      best = this.pickSpeed(B ? reads.filter((r) => Math.hypot(r.cx - B.cx, r.cy - B.cy) > 2.5 * B.h) : reads);
      if (best && (best.confirmed || !(this.ref && this.ref.g))) break;
    }
    return { best, reads };
  }

  /** Hız mı batarya yüzdesi mi: bkz. pickSpeed */
  pickSpeed(reads) { return pickSpeed(reads, this.ref && this.ref.g); }

  /** Güç kadranı: rakamdan tahmin, dış halkadan düzeltme, GÜÇ/ŞARJ yayı */
  readPower(src, a) {
    const d = dialFromAnchor(a, this.ref.g);
    const gw = 160, R = 66, side = (d.r * gw) / R;
    if (this.gCv.width !== gw) { this.gCv.width = this.gCv.height = gw; }
    this.gCtx.fillStyle = '#000';
    this.gCtx.fillRect(0, 0, gw, gw);
    this.gCtx.drawImage(src, d.cx - side / 2, d.cy - side / 2, side, side, 0, 0, gw, gw);
    const rgba = this.gCtx.getImageData(0, 0, gw, gw).data;
    const f = refineCircle(toGray(rgba, gw * gw), gw, gw / 2, gw / 2, R);
    const fc = f || { cx: gw / 2, cy: gw / 2, r: R };
    this.last.dial = { cx: d.cx + ((fc.cx - gw / 2) * side) / gw, cy: d.cy + ((fc.cy - gw / 2) * side) / gw, r: (fc.r * side) / gw, fit: !!f };
    const p = powerArc(rgba, gw, fc.cx, fc.cy, fc.r, a.ang);
    if (!p || p.q < 0.5) return null;
    return { power: p.power, regen: p.regen, battery: p.battery, q: p.q * (f ? 1 : 0.7) };
  }

  /** Bu sayının çevresi alttan kapalı bir halka mı (batarya yüzdesi = güç kadranının ortası) */
  isBattery(src, a) {
    // ayar yoksa Togg'daki oran: güç halkası ≈ 2,6 rakam boyu
    const gr = this.ref && this.ref.g ? this.ref.g.r : 2.6;
    const gw = 160, R = 66, side = (gr * a.h * gw) / R;
    if (this.gCv.width !== gw) { this.gCv.width = this.gCv.height = gw; }
    this.gCtx.fillStyle = '#000';
    this.gCtx.fillRect(0, 0, gw, gw);
    this.gCtx.drawImage(src, a.cx - side / 2, a.cy - side / 2, side, side, 0, 0, gw, gw);
    const rgba = this.gCtx.getImageData(0, 0, gw, gw).data;
    const fc = refineCircle(toGray(rgba, gw * gw), gw, gw / 2, gw / 2, R) || { cx: gw / 2, cy: gw / 2, r: R };
    const pa = powerArc(rgba, gw, fc.cx, fc.cy, fc.r, a.ang);
    return !!pa && bottomFill(pa.cls) > 0.6;
  }

  /** canSkip: bu kare bulanıksa işlemeden dön (false), sonraki kare denensin */
  process(t, canSkip = false) {
    const tMeas = t - this.lag;
    // tutuş yönü/tema: ana yönde ya da (okuma yokken her 3 karede bir) başka bir yönde dene (bkz. orientPlan)
    const os = this.orient || (this.orient = { rot: this.rot, light: this.ref.light });
    const plan = orientPlan(os, t);
    const probe = plan.rot !== os.rot || plan.light !== os.light;
    const keep = probe ? { lock: this.lock, pending: this.pending } : null;
    if (probe) { this.rot = plan.rot; this.ref.light = plan.light; this.lock = null; }
    const locked = !!(this.lock && t - this.lock.t < 0.6);
    const V = this.video;
    this.vw = V.videoWidth; this.vh = V.videoHeight;
    const src = this.rot ? drawRotated(V, this.rot, this.rCv, this.rCtx) : V;
    // titreşim: hareket bulanıklığı kareden kareye değişir. Kilit tazeyken net karelerin
    // keskinliği izlenir; belirgin bulanık kare atlanır (rakam okunamaz, okuma takılırdı)
    const sh = locked ? this.sharpness(src) : null;
    if (sh != null) {
      // kayan tepe: net karelere hızla, bulanıklara yavaşça yaklaşır
      const blurry = this.sharpRef > 0 && sh < 0.75 * this.sharpRef;
      this.sharpRef += (sh - this.sharpRef) * (sh > this.sharpRef ? 0.3 : 0.02);
      if (blurry && canSkip) return false;
    }
    let a = this.detect(src, t);
    if (a) {
      // eğim: 2+ rakamdan ölçülür ve kareler boyunca yumuşatılır; tek rakamda önceki korunur
      const prevAng = this.lock && t - this.lock.t < 2 ? this.lock.ang : 0;
      a.ang = a.res.boxes.length >= 2 ? prevAng + (a.ang - prevAng) * 0.35 : prevAng;
    }
    let p = null;
    if (a) {
      p = this.readPower(src, a);
      // batarya yüzdesiyle doğrulanmamış okuma: çevresi tam halkaysa bu sayı hız değil,
      // batarya yüzdesidir. Halka bulunamasa da (yerleşim henüz öğrenilmedi) hız kabul edilir.
      if (!a.confirmed && (!p || !locked) && this.isBattery(src, a)) { a = null; p = null; this.lock = null; }
      // ne batarya sayısıyla ne halkayla doğrulandı: daha çok ardışık kare istenir
      else if (!a.confirmed && !p && !locked) a.weak = true;
    }
    if (!orientResult(os, t, plan, !!a, !!(a && a.confirmed))) {
      // doğrulanmamış deneme karesi: ana yön/tema ve kilit olduğu gibi kalır, kare yok sayılır
      if (probe) { this.rot = os.rot; this.ref.light = os.light; this.lock = keep.lock; this.pending = keep.pending; return true; }
    } else if (probe) { this.lock = null; this.pending = null; }   // doğrulandı: yeni ana yön
    this.last.speedRaw = a ? a.res : null;
    // bot: güç kadranının yerini doğrulanmış karelerden öğrenir (fotoğraf/işaretleme yok)
    if (a && p && a.confirmed && this.last.dial && this.last.dial.fit) this.learnRef(a, this.last.dial);
    // rakam okunuyor ama halka uzun süredir yok: yerleşimi çevrede ara
    if (a && !p) this.miss++; else if (p) this.miss = 0;
    if (a && this.miss > 40 && t - this.lastFind > 1.5) { this.lastFind = t; this.findDial(src, a); }
    if (a) {
      // ok: kilit doğrulanmış bir okumadan kopmadan geliyor (yerinde kalan kilit)
      const chain = locked && this.lock.ok && Math.hypot(a.cx - this.lock.cx, a.cy - this.lock.cy) < 2.5 * this.lock.h;
      this.lock = { cx: a.cx, cy: a.cy, h: a.h, ang: a.ang, bw: a.bw, n: a.res.boxes.length, t, ok: !!(a.confirmed || chain) };
      this.last.anchor = { ...a, t, rot: this.rot };
      this.acceptSpeed(a.res, tMeas, a.weak, a);
      // batarya: sayı okunduysa o (kesin), yoksa halkanın alt yarısındaki dolgu
      if (p && a.battery != null) p.battery = a.battery / 100;
      if (this.last.dial) this.last.dial.rot = this.rot;
      this.last.power = p ? { ...p, t } : null;
      if (p) this.onPower(p.power, p.regen, tMeas, p.battery);
    } else {
      this.pending = null;
      // rakam bu karede okunamadı (bulanık, parlama) ama kilit taze: halkayı son yerden oku,
      // gaz/fren takibi kesilmesin
      if (this.lock && t - this.lock.t < 1.0) {
        const p = this.readPower(src, this.lock);
        this.last.power = p ? { ...p, t } : this.last.power;
        if (p) this.onPower(p.power, p.regen, tMeas, null);
      }
    }
    const sOk = this.last.speed && t - this.last.speed.t < 1;
    const pOk = this.last.power && t - this.last.power.t < 1;
    this.onStatus(sOk || pOk ? 'ok' : 'search', { speed: sOk ? this.last.speed.value : null, power: pOk, locked: this.locked });
  }

  /** Doğrulanmış karede ölçülen kadran yerinden yerleşimi yavaşça incelt */
  learnRef(a, dial) {
    const m = relativeDial(a, dial.cx, dial.cy, dial.r);
    const g = this.ref.g, k = this.ref.n < 30 ? 0.15 : 0.03;
    if (Math.abs(m.dx - g.dx) > 1.5 || Math.abs(m.dy - g.dy) > 1 || Math.abs(m.r / g.r - 1) > 0.25) return;
    this.ref.g = clampG({ dx: g.dx + (m.dx - g.dx) * k, dy: g.dy + (m.dy - g.dy) * k, r: g.r + (m.r - g.r) * k });
    this.ref.n = (this.ref.n || 0) + 1;
    this.ref.rot = this.rot;
    if (this.ref.n % 25 === 1) this.saveRef();
  }

  /** Güç kadranını rakamın çevresinde ara (ekran yerleşimi farklıysa): en iyi halka yerleşim olur */
  findDial(src, a) {
    let best = null;
    const g0 = this.ref.g;
    const t0 = performance.now();
    for (let dx = 6; dx <= 11 && performance.now() - t0 < 25; dx += 0.5) {
      for (const sgn of [1, -1]) {
        for (let dy = -1; dy <= 1; dy += 0.5) {
          this.ref.g = { dx: sgn * dx, dy, r: g0.r };
          const p = this.readPower(src, a);
          if (p && this.last.dial && this.last.dial.fit && (!best || p.q > best.q)) best = { q: p.q, dial: { ...this.last.dial } };
        }
      }
    }
    this.ref.g = g0;
    if (best && best.q > 0.6) {
      this.ref.g = clampG(relativeDial(a, best.dial.cx, best.dial.cy, best.dial.r));
      this.miss = 0;
      this.saveRef();
    }
  }

  /** a: okunan sayının işaret noktası ({cx, cy, h, confirmed}); yoksa yer denetimi yapılmaz */
  acceptSpeed(res, tMeas, weak = false, a = null) {
    if (!res || res.conf < 0.35 || res.value > 260) { this.pending = null; return; }
    const prev = this.last.speed;
    const dt = prev ? tMeas + this.lag - prev.t : 1;
    // GPS hızı (km/s, göstergeye ölçekli) ya da null: kameradan bağımsız denetim
    const gps = this.refSpeed ? this.refSpeed() : null;
    // GPS ~1-1,5 sn geriden gelir: kamera hızı hızla değişiyorsa (sert fren) fark o kadar doğal.
    // Batarya yüzdesi neredeyse sabittir, onun farkı bu payla örtülmez.
    const h = (this.vHist || []).filter((p) => tMeas - p[0] < 1.5);
    const rate = h.length >= 2 && h[h.length - 1][0] - h[0][0] > 0.4 ? Math.abs(h[h.length - 1][1] - h[0][1]) / (h[h.length - 1][0] - h[0][0]) : 0;
    const gpsFar = gps != null && Math.abs(res.value - gps) > Math.max(20, 0.3 * gps) + 1.6 * rate;
    // Yanlış sayıya kilitlenme (batarya yüzdesi): GPS 3 sn boyunca çok farklı diyorsa kilit ve
    // kabul edilen hız bırakılır, o yer 5 sn yasaklanır; kamera hızı yeniden arar
    if (gpsFar && prev) {
      if (this.gpsOffT == null) this.gpsOffT = tMeas;
      else if (tMeas - this.gpsOffT > 3) {
        const L = this.lock || (prev.cx != null ? prev : null);
        this.ban = L ? { cx: L.cx, cy: L.cy, h: L.h || 30, until: tMeas + this.lag + 5 } : { until: tMeas + this.lag + 5 };
        this.lock = null; this.last.speed = null; this.pending = null; this.gpsOffT = null; this.vHist = [];
        return;
      }
    } else this.gpsOffT = null;
    // önceki hız yok (açılış, kilit bırakıldı): GPS'le çok çelişen sayı ilk hız olarak alınmaz (batarya yüzdesi)
    if (gpsFar && !prev) { this.pending = null; return; }
    // önceki kabul edilen hızın akla yatkın devamı (en çok ~0,45 g): tek okumayla hemen kabul.
    // Hızlanıp yavaşlarken sayı her 0,2-0,3 sn'de değişir; yavaş telefonda aynı sayıyı iki kez
    // yakalamak beklenirse okuma 1-1,5 sn geride kalıyordu.
    const dv = prev ? Math.abs(res.value - prev.value) : 99;
    const cont = prev && !weak && dt < 1.5 && res.conf >= (dv === 0 ? 0.5 : 0.65) && dv <= 1.5 + 16 * dt;
    // değilse aynı sayı iki karede üst üste okunmalı (yanlış okumayı eler); doğrulanmamışsa üç.
    // Okuma bir süre kesildikten sonra sert gazda/frende sayı her karede değişir: iki ardışık net
    // okuma birbirinin akla yatkın devamıysa (72 → 75, 0,3 sn) o da kabul (yoksa okuma takılırdı)
    const q = this.pending, pt = q ? tMeas - q.t : 9;
    const pair = !cont && q && !weak && !q.weak && q.value !== res.value && res.conf >= 0.65 && q.conf >= 0.65 &&
      pt > 0 && pt < 1 && Math.abs(res.value - q.value) <= 1.5 + 16 * pt;
    // ok: bu sayı batarya yüzdesiyle doğrulandı. Sonraki kareler kilit yolundan doğrulamasız gelir:
    // aynı sayının ya da akla yatkın devamının okunduğu sürece doğrulama sürer
    const okNow = !!(a && a.confirmed);
    if (!cont && !pair && (!q || q.value !== res.value)) {
      this.pending = { value: res.value, n: 1, t: tMeas, conf: res.conf, weak, ok: okNow };
      return;
    }
    const ok = okNow || !!(q && q.ok && (pair || q.value === res.value));
    if (cont || pair) this.pending = { value: res.value, n: 2, t: tMeas, conf: res.conf, weak, ok };
    else { q.n++; q.t = tMeas; q.conf = res.conf; q.ok = ok; }
    if (weak && this.pending.n < 3) return;
    // Büyük sıçrama (akla yatkın devamı değil) hem değer hem yer değiştiriyorsa başka bir sayıdır
    // (batarya yüzdesi hız rakamından ~8 rakam boyu uzakta): yalnız tekrar görmek yetmez; halkayla
    // doğrulanmalı ya da GPS'le uyuşmalı. GPS yoksa uzun kesintiden (3 sn) sonra eski kural.
    // Ekran yerleşimi: yeni sayı son hız rakamına göre tam güç kadranının merkezindeyse batarya
    // yüzdesidir (kesinti ne kadar sürerse sürsün, telefon tam o kadar kaymış olamaz). Tersine
    // eski sayı yeni sayının kadran merkezindeyse yanlış kabul edilmişti, yeni sayı hızdır.
    const G = (this.ref && this.ref.g) || DEFAULT_G;
    const atDial = (s, b) => { const d = dialFromAnchor({ cx: s.cx, cy: s.cy, h: s.h || b.h, ang: s.ang || 0 }, G); return Math.hypot(b.cx - d.cx, b.cy - d.cy) < 0.5 * d.r; };
    const near = prev && a && prev.cx != null && !cont && dv > 6 && dt < 10;
    if (near && !ok && gps == null && atDial(prev, a)) return;
    const layoutOk = near && atDial(a, prev);
    if (prev && !cont && dv > 6 && !layoutOk && (dt < 3 || gps != null)) {
      const gpsOk = gps != null && Math.abs(res.value - gps) <= Math.max(8, 0.15 * gps);
      const moved = a && prev.cx != null && Math.hypot(a.cx - prev.cx, a.cy - prev.cy) > 2.5 * (a.h || prev.h || 30);
      if (!ok && !gpsOk && (moved || gps != null)) return;
    }
    // fiziksel olarak imkansız sıçramaları ele (en fazla ~1,1 g). Batarya yüzdesiyle doğrulanan
    // sayı için değil: o zaman önceki kabul (batarya yüzdesi) yanlıştı
    if (prev && !ok && dt < 2 && Math.abs(res.value - prev.value) > 3 + 40 * dt && this.pending.n < 4) return;
    this.last.speed = { value: res.value, t: tMeas + this.lag, conf: res.conf, cx: a ? a.cx : undefined, cy: a ? a.cy : undefined, h: a ? a.h : undefined, ang: a ? a.ang : undefined };
    this.vHist = (this.vHist || []).filter((p) => tMeas - p[0] < 1.5).concat([[tMeas, res.value]]);
    this.onSpeed(res.value, tMeas, res);
  }

  /**
   * Kalibrasyon (bir kez, dondurulmuş karede): kullanıcının çizdiği rakam kutusu ve
   * işaretlediği güç (batarya %) kadranı -> rakama göre göreli ekran yerleşimi.
   * box: {x,y,w,h}, dial: {cx,cy,r}|null — hepsi kaynak pikseli.
   */
  buildRef(src, box, dial) {
    if (!this.T) this.T = this.templates();
    const W = src.width, H = src.height;
    let best = null;
    // telefon yan ya da ters tutulduysa rakamlar dönüktür: dört yönü de dene
    for (const rot of ROTS) {
      const fr = rot ? drawRotated(src, rot, this.rCv, this.rCtx) : src;
      const p0 = rotPoint(box.x, box.y, rot, W, H), p1 = rotPoint(box.x + box.w, box.y + box.h, rot, W, H);
      const bb = { x0: Math.min(p0[0], p1[0]), y0: Math.min(p0[1], p1[1]), x1: Math.max(p0[0], p1[0]), y1: Math.max(p0[1], p1[1]) };
      const a = this.readAt(fr, bb, false);
      if (a && a.res.conf >= 0.3 && (!best || a.res.conf > best.a.res.conf + 0.05)) best = { a, rot };
    }
    if (!best) return null;
    const { a, rot } = best;
    let g = null;
    if (dial) {
      const [cx, cy] = rotPoint(dial.cx, dial.cy, rot, W, H);
      g = relativeDial(a, cx, cy, dial.r);
    }
    this.rot = rot;
    this.lock = null; this.orient = null;
    return { ref: { light: a.res.light, g, rot }, anchor: a };
  }

  /** İşlenen (döndürülmüş) karedeki noktayı kameranın kendi görüntüsüne çevir (çizim için) */
  toVideo(x, y, rot = this.rot) { return unrotPoint(x, y, rot, this.vw || 0, this.vh || 0); }

  /**
   * Bot: kesin okuma (GPS'le tutarlı ve kararlı) Togg yazı tipini öğretir.
   * app.js okumanın GPS'e uyduğunu doğrulayınca çağırır.
   */
  learn(res) {
    if (!res || res.conf < 0.5) return false;
    let changed = false;
    for (const g of res.glyphs) {
      const L = this.learned[g.d];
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
}
