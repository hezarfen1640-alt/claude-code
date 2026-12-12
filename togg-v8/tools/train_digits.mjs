// Rakam ağı için eğitim verisi üretir (Chromium + Playwright gerekir), sonra
// tools/train_digits.py ağı eğitir ve js/digitnet.js'i yazar.
//
//   node tools/train_digits.mjs [çıktı-klasörü]
//   REAL_DIR=klasör  (isteğe bağlı) gerçek Togg ekranı görüntüleri (*.png/*.jpg): uygulamanın
//                    okuyucusu net okuduğu sayıların kutularını bulur, bunlar bozulmalarla çoğaltılır.
//   REAL_VALUES=0,26,71,78  yalnız bu değerlerdeki net okumalar etiket olarak kabul edilir.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
const { chromium } = createRequire(import.meta.url)('playwright');

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const out = path.resolve(process.argv[2] || '/tmp/digit-data');
fs.mkdirSync(out, { recursive: true });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json' };
const realDir = process.env.REAL_DIR;
const okVals = new Set((process.env.REAL_VALUES || '0,26,71,78').split(',').map(Number));

const b = await chromium.launch();
const p = await b.newPage();
await p.route('https://app.local/**', (route) => {
  let u = decodeURIComponent(new URL(route.request().url()).pathname);
  if (u.endsWith('/')) u += 'index.html';
  const f = u.startsWith('/real/') && realDir ? path.join(realDir, u.slice(6)) : path.join(root, u);
  if (!fs.existsSync(f)) return route.fulfill({ status: 404, body: '' });
  route.fulfill({ status: 200, contentType: types[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) });
});
p.on('pageerror', (e) => console.log('pageerror', e.message));

// 1) gerçek görüntülerde net okunan sayıların kutuları (uygulamanın kendi aramasıyla)
const real = [];
if (realDir) {
  await p.goto('https://app.local/?debug');
  const files = fs.readdirSync(realDir).filter((f) => /\.(png|jpg)$/i.test(f));
  for (const f of files) {
    const boxes = await p.evaluate(async ({ f, okVals }) => {
      const cam = window.__v8.cam; cam.T = cam.templates();
      const img = new Image(); img.src = '/real/' + encodeURIComponent(f); await img.decode();
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; c.getContext('2d').drawImage(img, 0, 0);
      const W = c.width, H = c.height, sc0 = 480 / Math.max(W, H), res = [];
      for (const sc of [sc0, 2 * sc0]) {
        for (const k of cam.candidates(c, 0, 0, W, H, sc, 14, true).slice(0, 60)) {
          const a = cam.readAt(c, k);
          if (!a || a.res.conf < 0.6 || !okVals.includes(a.res.value) || a.res.boxes.length !== String(a.res.value).length) continue;
          const { x, y, w, h, sw, sh } = a.crop, B = a.res.boxes;
          const box = { x0: x + (B[0].x0 * w) / sw, x1: x + ((B[B.length - 1].x1 + 1) * w) / sw, y0: y + (Math.min(...B.map((q) => q.y0)) * h) / sh, y1: y + ((Math.max(...B.map((q) => q.y1)) + 1) * h) / sh };
          if (res.some(([q]) => Math.abs(q.x0 - box.x0) < 0.5 * (box.y1 - box.y0) && Math.abs(q.y0 - box.y0) < 0.5 * (box.y1 - box.y0))) continue;
          res.push([box, String(a.res.value)]);
        }
      }
      return res;
    }, { f, okVals: [...okVals] });
    if (boxes.length) real.push({ url: '/real/' + encodeURIComponent(f), boxes, reps: Math.max(4, Math.round(120 / files.length)) });
    console.log('gerçek', f, boxes.map((x) => x[1]).join(','));
  }
}

// 2) sentetik + gerçek örnekler, iki parça: eğitim ve sınama (farklı tohum)
await p.goto('https://app.local/tools/digit-data.html');
await p.waitForFunction(() => window.ready);
for (const [name, nPos, nNeg, seed] of [['train', 30000, 9000, 777], ['test', 4000, 1200, 4242]]) {
  const r = await p.evaluate((a) => window.run(a), { nPos, nNeg, real: name === 'train' ? real : real.map((x) => ({ ...x, reps: Math.max(2, x.reps >> 2) })), seed });
  fs.writeFileSync(path.join(out, name + '.f32'), Buffer.from(r.b64, 'base64'));
  fs.writeFileSync(path.join(out, name + '.json'), JSON.stringify({ n: r.n, labels: r.labels, groups: r.groups }));
  console.log(name, r.n, 'glif');
}
await b.close();
