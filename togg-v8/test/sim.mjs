// node test/sim.mjs  — araç modeli, sensör füzyonu ve ses motoru testleri
import { SPEC, simulateAccel, estimateLoad, VirtualEngine } from '../js/vehicle.js';
import { SpeedFusion, AxisLearner } from '../js/fusion.js';
import { EngineDSP } from '../js/engine-dsp.js';
import { CalibrationBot } from '../js/bot.js';
import { readNumber, glyphVector, glyphVariants, findBall, ballScore, localBinary, components, digitGroups, resample, anchorFrom, dialFromAnchor, plausibleRead, relativeDial, refineCircle, toGray } from '../js/screencam.js';
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';

let fails = 0;
const check = (name, ok, info) => {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}  ${info}`);
  if (!ok) fails++;
};

// 1) 0-100 km/s süresi ve son hız
{
  let v = 0, t = 0;
  const dt = 0.001;
  let t100 = null;
  while (t < 60) {
    v += simulateAccel(1, v) * dt;
    t += dt;
    if (t100 == null && v >= 100 / 3.6) t100 = t;
  }
  check('0-100 km/s', t100 > 7.5 && t100 < 7.9, `${t100.toFixed(2)} sn (resmi 7,6-7,8)`);
  check('son hız', Math.abs(v * 3.6 - 185) < 1, `${(v * 3.6).toFixed(1)} km/s`);
  // sabit 100 km/s seyir yükü
  const cruise = estimateLoad(0, 100 / 3.6);
  check('100 km/s seyir yükü', cruise > 0.05 && cruise < 0.2, cruise.toFixed(3));
  const full = estimateLoad(simulateAccel(1, 15), 15);
  check('tam gaz yükü ~1', Math.abs(full - 1) < 0.02, full.toFixed(3));
}

// 2) Sensör füzyonu: eğik takılı telefon, sapmalı/gürültülü IMU, 1 Hz gecikmeli GPS
{
  const rnd = (() => { let s = 7; return () => ((s = (s * 16807) % 2147483647) / 2147483647); })();
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  // cihaz koordinatları: ileri = R·[0,0,-1] gibi, rastgele bir yönelim
  const yaw = 0.6, pitch = -0.35;
  const fwdDev = [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
  const upDev = (() => { // fwd'ye dik bir yukarı vektörü
    const a = [0, 1, 0];
    const d = a[0] * fwdDev[0] + a[1] * fwdDev[1] + a[2] * fwdDev[2];
    const u = [a[0] - d * fwdDev[0], a[1] - d * fwdDev[1], a[2] - d * fwdDev[2]];
    const n = Math.hypot(...u);
    return u.map((x) => x / n);
  })();
  const fus = new SpeedFusion();
  const ax = new AxisLearner();
  const dt = 1 / 60;
  let v = 0, t = 0, nextGps = 0.5, err2 = 0, nErr = 0, maxErr = 0;
  const gpsQ = [];
  const prof = (t) => {
    if (t < 3) return 0;
    if (t < 15) return 2.6; // hızlanma
    if (t < 30) return 0;
    if (t < 38) return -2.0; // fren
    if (t < 50) return 1.2;
    if (t < 60) return -1.5;
    return 0.4 * Math.sin(t / 3);
  };
  while (t < 120) {
    let a = prof(t);
    if (v <= 0 && a < 0) a = 0;
    v = Math.max(0, v + a * dt);
    t += dt;
    const bias = 0.25;
    const lat = 0.8 * Math.sin(t / 2); // viraj yanal ivmesi
    const latDev = [fwdDev[1] * upDev[2] - fwdDev[2] * upDev[1], fwdDev[2] * upDev[0] - fwdDev[0] * upDev[2], fwdDev[0] * upDev[1] - fwdDev[1] * upDev[0]];
    const lin = [0, 1, 2].map((i) => (a + bias) * fwdDev[i] + lat * latDev[i] + 0.35 * gauss());
    ax.setGravity(upDev.map((x) => x * 9.81), t);
    ax.addAccel(lin);
    fus.predict(ax.forwardAccel(lin), dt, t);
    gpsQ.push([t, v]);
    if (t >= nextGps) {
      nextGps += 1;
      const lag = gpsQ.find((g) => g[0] >= t - 0.3) || gpsQ[0];
      const z = Math.max(0, lag[1] + 0.25 * gauss());
      ax.addGps(t, z);
      fus.update(z, 0.4, t - 0.3);
    }
    if (t > 40) {
      const e = (fus.v - v) * 3.6;
      err2 += e * e; nErr++; maxErr = Math.max(maxErr, Math.abs(e));
    }
  }
  const f = ax.forward();
  const ang = (Math.acos(Math.min(1, f[0] * fwdDev[0] + f[1] * fwdDev[1] + f[2] * fwdDev[2])) * 180) / Math.PI;
  check('ileri eksen öğrenme', ang < 8, `${ang.toFixed(1)}° hata, güven ${ax.confidence.toFixed(2)}`);
  const rms = Math.sqrt(err2 / nErr);
  check('füzyon hız hatası', rms < 1.5, `RMS ${rms.toFixed(2)} km/s, maks ${maxErr.toFixed(2)} km/s, sapma ${fus.b.toFixed(2)}`);
}

// 3) Sanal motor + ses sentezi
{
  const eng = new VirtualEngine();
  let r = { rpm: 0, limiter: false };
  for (let i = 0; i < 300; i++) r = eng.update(1 / 60, 185, 0.8);
  check('185 km/s kesici', r.limiter && r.rpm > 7950, `${r.rpm.toFixed(0)} rpm`);
  for (let i = 0; i < 300; i++) r = eng.update(1 / 60, 0, 0);
  check('rölanti', Math.abs(r.rpm - 850) < 20, `${r.rpm.toFixed(0)} rpm`);
  for (let i = 0; i < 180; i++) r = eng.update(1 / 60, 60, 1, false);
  check('motor kapalıyken gaz yemiyor', r.rpm === 0 && r.load === 0 && !r.limiter, `${r.rpm.toFixed(0)} rpm, yük ${r.load}`);
  const e2 = new VirtualEngine();
  e2.start();
  let peak = 0;
  for (let i = 0; i < 180; i++) { r = e2.update(1 / 60, 0, 0); peak = Math.max(peak, r.rpm); }
  check('marş: 0 rpm\'den kalkış ve rölanti', peak > 1300 && peak < 2600 && Math.abs(r.rpm - 850) < 60, `tepe ${peak.toFixed(0)} rpm, 3 sn sonra ${r.rpm.toFixed(0)} rpm`);

  const sr = 48000;
  const cases = [
    ['idle', 850, 0.06, false],
    ['cruise', 3000, 0.3, false],
    ['wot-mid', 5000, 1, false],
    ['wot-high', 7600, 1, false],
    ['limiter', 8000, 1, true],
    ['overrun', 5500, 0, false],
  ];
  mkdirSync(new URL('./out/', import.meta.url), { recursive: true });
  for (const [name, rpm, load, lim] of cases) {
    const d = new EngineDSP(sr);
    d.set({ on: true, volume: 1, rpm, load: name === 'overrun' ? 1 : load, limiter: lim });
    d.rpm = rpm; d.on = 1; d.load = d.loadT;
    const L = new Float32Array(sr * 2), R = new Float32Array(sr * 2);
    const blk = 128;
    for (let i = 0; i < L.length; i += blk) {
      if (name === 'overrun' && i <= sr / 2 && i + blk > sr / 2) d.set({ load: 0, rpm: 4200 });
      d.process(L.subarray(i, i + blk), R.subarray(i, i + blk));
    }
    let peak = 0, s2 = 0, nan = false;
    for (let i = sr / 2; i < L.length; i++) {
      if (!Number.isFinite(L[i])) nan = true;
      peak = Math.max(peak, Math.abs(L[i]));
      s2 += L[i] * L[i];
    }
    const rms = Math.sqrt(s2 / (L.length - sr / 2));
    // ateşleme frekansında enerji (rpm/60*4)
    const ff = (rpm / 60) * 4;
    const goertzel = (f) => {
      let re = 0, im = 0;
      for (let i = sr / 2; i < L.length; i++) {
        re += L[i] * Math.cos((2 * Math.PI * f * i) / sr);
        im += L[i] * Math.sin((2 * Math.PI * f * i) / sr);
      }
      return Math.hypot(re, im) / (L.length - sr / 2);
    };
    const gF = goertzel(ff), gOff = goertzel(ff * 1.37);
    if (name === 'overrun') check('patlama sıklığı', d.popCount >= 15 && d.popCount <= 60, `${d.popCount} patlama / 1,5 sn`);
    check(`ses ${name}`, !nan && peak < 1 && rms > 0.02, `rms ${rms.toFixed(3)} peak ${peak.toFixed(3)} ateşleme/komşu ${(gF / gOff).toFixed(1)}x`);
    // wav (16 bit stereo) dinlemek için
    const buf = Buffer.alloc(44 + L.length * 4);
    buf.write('RIFF', 0); buf.writeUInt32LE(36 + L.length * 4, 4); buf.write('WAVE', 8);
    buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22);
    buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34);
    buf.write('data', 36); buf.writeUInt32LE(L.length * 4, 40);
    for (let i = 0; i < L.length; i++) {
      buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, L[i])) * 32767), 44 + i * 4);
      buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, R[i])) * 32767), 46 + i * 4);
    }
    writeFileSync(new URL(`./out/${name}.wav`, import.meta.url), buf);
  }
}

// 4) Kalibrasyon botu: ölçek/sapmalı IMU, ters takılmış yanal eksen, gecikmeli gürültülü GPS
{
  const rnd = (() => { let s = 11; return () => ((s = (s * 16807) % 2147483647) / 2147483647); })();
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  const bot = new CalibrationBot();
  const dt = 1 / 60;
  let v = 0, h = 0, t = 0, nextGps = 1, e0 = 0, e1 = 0, l0 = 0, l1 = 0, n = 0;
  const hist = [];
  const prof = (t) => (t % 40 < 8 ? 2.4 : t % 40 < 20 ? 0.3 * Math.sin(t) : t % 40 < 26 ? -2.2 : 0.6 * Math.sin(t / 2));
  while (t < 300) {
    let a = prof(t);
    if (v < 1 && a < 0) a = 0;
    v = Math.max(0, v + a * dt);
    const lat = v > 5 ? 2.5 * Math.sin(t / 6) : 0;           // sağ +
    h += (v > 0.5 ? lat / v : 0) * dt * 180 / Math.PI;       // derece, saat yönü
    t += dt;
    const imuF = 0.9 * a + 0.3 + 0.3 * gauss();
    const imuL = -1.0 * lat + 0.3 * gauss();                 // ters yön
    bot.imu(t, imuF, imuL, dt);
    hist.push([t, v, h]);
    if (t >= nextGps) {
      nextGps += 1;
      const lag = hist.find((g) => g[0] >= t - 0.3) || hist[0];
      bot.gps(lag[0], Math.max(0, lag[1] + 0.2 * gauss()), (lag[2] % 360 + 360) % 360 + 1.5 * gauss());
      while (hist.length && hist[0][0] < t - 2) hist.shift();
    }
    if (t > 150) {
      const sysF = 0.9 * a + 0.3; // gürültüsüz kısım: sistematik hata
      e0 += (sysF - a) ** 2; e1 += (bot.fwd(sysF) - a) ** 2;
      l0 += (imuL - lat) ** 2; l1 += (bot.lat(imuL) - lat) ** 2; n++;
    }
  }
  const r0 = Math.sqrt(e0 / n), r1 = Math.sqrt(e1 / n);
  check('bot ileri ivme düzeltmesi', r1 < 0.3 * r0 && Math.abs(bot.scale - 1 / 0.9) < 0.08 && Math.abs(bot.bias + 0.33) < 0.12,
    `sistematik hata ${r0.toFixed(2)} -> ${r1.toFixed(2)} m/s², ölçek ${bot.scale.toFixed(3)}, sapma ${bot.bias.toFixed(2)}`);
  check('bot yanal yön öğrenme', bot.latSign === -1 && Math.sqrt(l1 / n) < 0.5 * Math.sqrt(l0 / n) && bot.progress > 0.95,
    `işaret ${bot.latSign}, ölçek ${bot.latScale.toFixed(2)}, hata ${Math.sqrt(l0 / n).toFixed(2)} -> ${Math.sqrt(l1 / n).toFixed(2)}, ilerleme ${bot.progress.toFixed(2)}, ${(bot.errG * 1000).toFixed(0)} mg`);
  const b2 = new CalibrationBot();
  for (let i = 0; i < 600; i++) b2.imu(i / 60, 1.2 * Math.sin(i * 2.1), 0, 1 / 60);
  check('bot titreşim ayarı', b2.tune.lead < 0.07 && b2.tune.tau > bot.tune.tau, `titreşim ${b2.vibration.toFixed(2)} -> tau ${b2.tune.tau.toFixed(3)} lead ${b2.tune.lead}; sakin: tau ${bot.tune.tau.toFixed(3)} lead ${bot.tune.lead}`);
}

// 4b) Kamera: Togg ekranından hız rakamı ve ivme topu okuma (sentetik ekran görüntüsü)
{
  // 7 parçalı benzeri basit rakam çizici (gerçek ekran yazı tipinin yerine)
  const SEG = { 0: 'abcdef', 1: 'bc', 2: 'abged', 3: 'abgcd', 4: 'fgbc', 5: 'afgcd', 6: 'afgedc', 7: 'abc', 8: 'abcdefg', 9: 'abcdfg' };
  const drawDigit = (img, W, d, x, y, w, h, th, val) => {
    const segs = { a: [0, 0, 1, 0], b: [1, 0, 1, 0.5], c: [1, 0.5, 1, 1], d: [0, 1, 1, 1], e: [0, 0.5, 0, 1], f: [0, 0, 0, 0.5], g: [0, 0.5, 1, 0.5] };
    for (const k of SEG[d]) {
      const [x0, y0, x1, y1] = segs[k];
      const X0 = x + x0 * w, Y0 = y + y0 * h, X1 = x + x1 * w, Y1 = y + y1 * h;
      for (let py = Math.floor(Math.min(Y0, Y1) - th); py <= Math.max(Y0, Y1) + th; py++)
        for (let px = Math.floor(Math.min(X0, X1) - th); px <= Math.max(X0, X1) + th; px++)
          if (px >= 0 && py >= 0 && px < W && py < img.length / W) img[py * W + px] = val;
    }
  };
  const render = (W, H, digits, dw, dh, th, bg, fg, noise, seed) => {
    let s = seed;
    const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    const img = new Uint8Array(W * H).fill(bg);
    const pitch = dw + 2 * th + 3;
    const x0 = (W - digits.length * pitch) / 2;
    digits.forEach((d, i) => drawDigit(img, W, d, x0 + i * pitch, (H - dh) / 2 - 4, dw, dh, th, fg));
    drawDigit(img, W, 1, W - 18, H - 14, 6, 9, 1, fg); // küçük "km/s" benzeri yazı
    for (let i = 0; i < img.length; i++) img[i] = Math.max(0, Math.min(255, img[i] + (rnd() - 0.5) * noise));
    return img;
  };
  // şablonlar: farklı boyut/kalınlıkta aynı yazı tipi
  const T = {};
  for (let d = 0; d < 10; d++) {
    T[d] = [];
    for (const [dw, dh, th] of [[18, 34, 2.5], [24, 44, 3.5]]) {
      const W = 64, H = 64, img = new Uint8Array(W * H);
      drawDigit(img, W, d, 20, 10, dw, dh, th, 1);
      let x0 = W, y0 = H, x1 = 0, y1 = 0;
      for (let i = 0; i < img.length; i++) if (img[i]) { const x = i % W, y = (i / W) | 0; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
      T[d].push(...glyphVariants(img, W, { x0, y0, x1, y1 }));
    }
  }
  let ok = 0, n = 0;
  const bad = [];
  for (let k = 0; k < 60; k++) {
    const val = (k * 37 + 3) % 200;
    const digits = String(val).split('').map(Number);
    const dark = k % 3 === 0;                // bazen koyu yazı / açık zemin
    const img = render(160, 70, digits, 16 + (k % 4) * 2, 34 + (k % 5) * 3, 2 + (k % 3), dark ? 210 : 18, dark ? 30 : 235, 50, k + 1);
    const r = readNumber(img, 160, 70, T);
    n++;
    if (r && r.value === val && r.conf > 0.35) ok++; else bad.push(`${val}->${r ? r.value + "@" + r.conf.toFixed(2) : "-"}`);
  }
  check('kamera: hız rakamı okuma', ok >= 58, `${ok}/${n} doğru ${bad.slice(0, 4).join(' ')}`);
  // boş / düşük kontrastlı görüntü okunmamalı
  const blank = new Uint8Array(160 * 70).fill(40);
  check('kamera: boş ekranda okuma yok', readNumber(blank, 160, 70, T) === null, '');

  // top: halkalar, artı işareti, büyük g yazısı ve iz arasında
  const W = 120, R = 50, rgba = new Uint8ClampedArray(W * W * 4);
  let err = 0, m = 0, miss = 0;
  for (let k = 0; k < 40; k++) {
    const bx = Math.cos(k * 0.7) * 0.8 * (k % 5) / 4, by = Math.sin(k * 1.3) * 0.7 * ((k + 2) % 5) / 4;
    for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
      const dx = x + 0.5 - W / 2, dy = y + 0.5 - W / 2, rr = Math.hypot(dx, dy);
      let r = 10, g = 14, b = 18;
      for (const q of [0.25, 0.5, 0.75, 1]) if (Math.abs(rr - q * R) < 0.8) { r = 60; g = 75; b = 90; }
      if (Math.abs(dx) < 0.5 || Math.abs(dy) < 0.5) { r = 40; g = 50; b = 60; }
      if (y > 80 && y < 92 && x > 45 && x < 75 && (x % 5 < 2 || y % 6 < 2)) { r = g = b = 240; } // g yazısı
      const tx = W / 2 + bx * R * 0.8, ty = W / 2 + by * R * 0.8;
      if (Math.hypot(x + 0.5 - tx, y + 0.5 - ty) < 2) { r = 30; g = 110; b = 100; } // iz
      if (Math.hypot(x + 0.5 - (W / 2 + bx * R), y + 0.5 - (W / 2 + by * R)) < R * 0.075) { r = 200; g = 255; b = 240; }
      const j = (y * W + x) * 4;
      rgba[j] = r; rgba[j + 1] = g; rgba[j + 2] = b; rgba[j + 3] = 255;
    }
    const f = findBall(ballScore(rgba, W * W), W, R);
    if (!f || f.q < 0.15) { miss++; continue; }
    err += Math.hypot(f.x - bx, f.y - by); m++;
  }
  check('kamera: ivme topu bulma', miss === 0 && err / m < 0.03, `ortalama konum hatası ${(err / Math.max(1, m)).toFixed(3)} (dış halka = 1), kaçan ${miss}`);

  // Telefon serbest: aynı ekran farklı uzaklık, konum ve hafif eğimle. Hız rakamı her karede
  // görüntünün tamamında aranır, ivme kadranı rakama göre bulunur.
  {
    const FW = 480, FH = 270;
    const frame = (val, h, ox, oy, ang, ball, seed) => {
      let sd = seed;
      const rnd = () => ((sd = (sd * 16807) % 2147483647) / 2147483647);
      const g = new Uint8Array(FW * FH).fill(14);
      // rakamlar (dönüksüz çiz, sonra tüm kareyi küçük açıyla döndürerek örnekle)
      const digits = String(val).split('').map(Number);
      const th = Math.max(0.6, h * 0.06), dw = 0.5 * h, pitch = dw + 2 * th + h * 0.16;
      const x0 = ox - (digits.length * pitch) / 2;
      const pic = new Uint8Array(FW * FH).fill(14);
      // gerçek yazı tiplerinde "1" hücresinin ortasındadır
      digits.forEach((d, i) => drawDigit(pic, FW, d, x0 + i * pitch + th - (d === 1 ? dw / 2 : 0), oy - h / 2 + th, dw, h - 2 * th, th, 230));
      // ivme kadranı: merkez rakamdan 4h sağda (ayrı kadran), dış halka 1,6h; 4 halka + top
      const cx = ox + 4 * h, cy = oy, R = 1.6 * h;
      for (let y = 0; y < FH; y++) for (let x = 0; x < FW; x++) {
        const rr = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        if (rr < R * 1.3) pic[y * FW + x] = 22;
        for (const q of [0.25, 0.5, 0.75, 1]) if (Math.abs(rr - q * R) < Math.max(0.7, h * 0.03)) pic[y * FW + x] = 85;
        if (Math.hypot(x + 0.5 - (cx + ball[0] * R), y + 0.5 - (cy + ball[1] * R)) < R * 0.08) pic[y * FW + x] = 250;
      }
      // eğim (ekran merkezli döndürme) + gürültü
      const c = Math.cos(ang), s = Math.sin(ang);
      for (let y = 0; y < FH; y++) for (let x = 0; x < FW; x++) {
        const u = c * (x - ox) + s * (y - oy) + ox, v = -s * (x - ox) + c * (y - oy) + oy;
        const ui = Math.round(u), vi = Math.round(v);
        const base = ui >= 0 && vi >= 0 && ui < FW && vi < FH ? pic[vi * FW + ui] : 14;
        g[y * FW + x] = Math.max(0, Math.min(255, base + (rnd() - 0.5) * 24));
      }
      return { g, truth: { cx: ox + c * 4 * h, cy: oy + s * 4 * h, R } };
    };
    // telefon için gri -> RGBA (findBall renkli girdi bekler)
    const rgbaOf = (g) => { const o = new Uint8ClampedArray(g.length * 4); for (let i = 0; i < g.length; i++) { o[4 * i] = o[4 * i + 1] = o[4 * i + 2] = g[i]; o[4 * i + 3] = 255; } return o; };
    const read = (g, ref) => {
      const groups = digitGroups(components(localBinary(g, FW, FH, 14, true), FW, FH), FW, FH);
      for (const c of groups.slice(0, 4)) {
        const bh = c.y1 - c.y0 + 1, x = c.x0 - 0.3 * bh, y = c.y0 - 0.18 * bh, w = c.x1 - c.x0 + 1 + 0.6 * bh, hh = bh * 1.36;
        const sh = 64, sw = Math.round((sh * w) / hh);
        const crop = resample(g, FW, FH, x, y, w, hh, sw, sh);
        const r = readNumber(crop, sw, sh, T);
        if (!plausibleRead(r, c.count)) continue;
        const a = anchorFrom(r.boxes, x, y, w / sw, hh / sh);
        if (!ref) return { a, r };
        const d = dialFromAnchor(a, ref);
        const gw = 120, side = d.r * 2.4;
        const crg = resample(rgbaOf(g), FW, FH, d.cx - side / 2, d.cy - side / 2, side, side, gw, gw, 4);
        const f = refineCircle(toGray(crg, gw * gw), gw, 60, 60, 50) || { cx: 60, cy: 60, r: 50 };
        const b = findBall(ballScore(crg, gw * gw), gw, 50);
        if (!b) return { a, r };
        const bx = (60 + b.x * 50 - f.cx) / f.r, by = (60 + b.y * 50 - f.cy) / f.r;
        const cc = Math.cos(-a.ang), ss = Math.sin(-a.ang);
        return { a, r, ball: [cc * bx - ss * by, ss * bx + cc * by] };
      }
      return null;
    };
    // kalibrasyon karesi: kullanıcı kadran merkezini/halkasını işaretler
    const cal = frame(88, 24, 140, 130, 0, [0, 0], 3);
    const c0 = read(cal.g, null);
    const ref = c0 && relativeDial(c0.a, cal.truth.cx, cal.truth.cy, cal.truth.R);
    let okV = 0, okB = 0, N = 0, bErr = 0;
    const bad = [];
    for (let k = 0; k < 24; k++) {
      const h = 10 + (k * 7) % 31;                                // uzaklık: rakam 10-40 px
      const val = (k * 23 + 5) % 190;
      const ox = 40 + 1.5 * h + ((k * 53) % Math.max(1, FW - 7.5 * h - 80));
      const oy = 2 * h + ((k * 37) % Math.max(1, FH - 4 * h));
      const ang = ((k % 5) - 2) * 0.04;                             // ±5° eğim
      const ball = [0.5 * Math.cos(k), 0.5 * Math.sin(k * 1.7)];
      const f = frame(val, h, ox, oy, ang, ball, k + 9);
      const r = ref && read(f.g, ref);
      N++;
      if (r && r.r.value === val) okV++; else bad.push(`${val}@${h}px->${r ? r.r.value : '-'}`);
      if (r && r.ball) { const e = Math.hypot(r.ball[0] - ball[0], r.ball[1] - ball[1]); bErr += e; if (e < 0.08) okB++; }
    }
    check('kamera serbest: rakam her yerde bulunuyor', !!ref && okV >= 22, `${okV}/${N} doğru (rakam 10-40 px, ±5° eğim) ${bad.slice(0, 3).join(' ')}`);
    check('kamera serbest: ivme kadranı rakamdan bulunuyor', okB >= 20, `${okB}/${N} top konumu <0,08 hata, ortalama ${(bErr / Math.max(1, okV)).toFixed(3)}`);
  }

  // top ölçeği/yönü bilinmiyor: dış halka 0,5 g ve top ivme yönünde gidiyor (işaret ters)
  const rnd = (() => { let s = 5; return () => ((s = (s * 16807) % 2147483647) / 2147483647); })();
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  const cb = new CalibrationBot({ minScale: 0.2, maxScale: 3, signed: true });
  let v = 0, t = 0, next = 1;
  const hist = [];
  while (t < 200) {
    const a = t % 30 < 6 ? 2.2 : t % 30 < 12 ? 0 : t % 30 < 17 ? -2.0 : 0.3 * Math.sin(t);
    v = Math.max(0, v + a * 0.0667);
    t += 0.0667;
    const yN = -a / (0.5 * 9.81) + 0.01 * gauss();     // ekrandaki topun konumu (aşağı +)
    cb.imu(t, yN * 9.81, 0, 0.0667);
    hist.push([t, v]);
    if (t >= next) { next += 1; cb.gps(t, Math.max(0, v + 0.2 * gauss()), null); }
  }
  check('kamera topu ölçek/yön öğrenme', Math.abs(cb.scale + 0.5) < 0.08, `ölçek ${cb.scale.toFixed(2)} (beklenen -0,50: dış halka 0,5 g, ters yön)`);
}

// 5) Varsayılan gerçek patlama kütüphanesi (sounds/pops.wav + pops.json)
{
  const ix = JSON.parse(readFileSync(new URL('../sounds/pops.json', import.meta.url)));
  const wav = readFileSync(new URL('../sounds/pops.wav', import.meta.url));
  const pcm = new Int16Array(wav.buffer.slice(wav.byteOffset + 44, wav.byteOffset + wav.length));
  const cut = (l) => l.map(([a, n]) => Float32Array.from(pcm.subarray(a, a + n), (v) => v / 32767));
  const cr = cut(ix.crack), bo = cut(ix.boom);
  const inRange = [...ix.crack, ...ix.boom].every(([a, n]) => a >= 0 && a + n <= pcm.length);
  const sharp = cr.every((b) => { // keskin başlangıç: tepe ilk 25 ms içinde
    let ip = 0; b.forEach((v, i) => { if (Math.abs(v) > Math.abs(b[ip])) ip = i; });
    return ip < ix.sr * 0.025;
  });
  check('patlama kütüphanesi', ix.sr === 48000 && cr.length >= 15 && bo.length >= 3 && inRange && sharp, `${cr.length} çat + ${bo.length} güm`);
  const d = new EngineDSP(48000);
  d.set({ on: true, volume: 1, rpm: 5000, load: 1, samples: cr, booms: bo, pops: 1 });
  d.rpm = 5000; d.on = 1; d.load = 1;
  const L = new Float32Array(48000 * 2), R = new Float32Array(48000 * 2);
  let maxVoices = 0;
  for (let i = 0; i < L.length; i += 128) {
    if (i <= 24000 && i + 128 > 24000) d.set({ load: 0, rpm: 4200 });
    d.process(L.subarray(i, i + 128), R.subarray(i, i + 128));
    maxVoices = Math.max(maxVoices, d.voices.length);
  }
  const peak = Math.max(...L.subarray(24000).map(Math.abs));
  check('gerçek patlamalar çalınıyor', d.popCount >= 8 && maxVoices >= 2 && peak < 1 && L.every(Number.isFinite), `${d.popCount} patlama / 1,5 sn, tepe ${peak.toFixed(2)}, eşzamanlı ses ${maxVoices}`);
  writeFileSync(new URL('./out/overrun-real.wav', import.meta.url), (() => {
    const n = L.length, b = Buffer.alloc(44 + n * 2);
    b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
    b.writeUInt32LE(48000, 24); b.writeUInt32LE(96000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
    for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, L[i])) * 32767), 44 + i * 2);
    return b;
  })());
}

console.log(fails ? `\n${fails} test başarısız` : '\nTüm testler geçti');
process.exit(fails ? 1 : 0);
