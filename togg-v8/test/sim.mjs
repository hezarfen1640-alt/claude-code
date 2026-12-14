// node test/sim.mjs  — araç modeli, sensör füzyonu ve ses motoru testleri
import { SPEC, simulateAccel, estimateLoad, ringLoad, VirtualEngine, maxTractiveForce, resistForce, totalMass } from '../js/vehicle.js';
import { SpeedFusion, AxisLearner } from '../js/fusion.js';
import { EngineDSP, RealVoice } from '../js/engine-dsp.js';
import { CalibrationBot, ArcScale, AccelBot } from '../js/bot.js';
import { decideGlyph, clampG, DEFAULT_G, readNumber, glyphVector, glyphVariants, powerArc, pickSpeed, rankGroups, rotPoint, unrotPoint, localBinary, components, digitGroups, resample, anchorFrom, dialFromAnchor, plausibleRead, relativeDial, refineCircle, toGray, edgeSharpness, mainBackCamera } from '../js/screencam.js';
import { ENGINES, engineById, firingHz } from '../js/engines.js';
import { HandheldFusion, GpsAccel } from '../js/handheld.js';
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

// 4b) Kamera: Togg ekranından hız rakamı ve GÜÇ/ŞARJ halkası okuma (sentetik ekran görüntüsü)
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

  // "km/s" içindeki "s" tek başına rakam ("5") sanılmamalı; tek başına "5" ise bulunmalı
  {
    const W = 200, H = 80;
    const mk = (withLetters) => {
      const img = new Uint8Array(W * H).fill(15);
      drawDigit(img, W, 5, 120, 20, 14, 30, 2.5, 230);                 // "s" ≈ 5
      if (withLetters) {
        for (let y = 20; y <= 50; y++) for (let x = 70; x <= 104; x++) if (x % 12 < 3 || y < 23) img[y * W + x] = 230;   // "m" (geniş harf)
        for (let y = 20; y <= 50; y++) { const x = Math.round(112 - (y - 20) * 0.2); img[y * W + x] = img[y * W + x + 1] = 230; }   // "/"
      }
      return digitGroups(components(localBinary(img, W, H, 14, true), W, H), W, H).filter((g) => g.x0 >= 115);
    };
    check('kamera: "km/s" harfi rakam sanılmıyor', mk(false).length === 1 && mk(true).length === 0, `tek "5": ${mk(false).length} grup, kelime içinde: ${mk(true).length} grup`);
  }
  // telefon yan/ters tutulunca kare döndürülür: nokta dönüşümleri tutarlı
  {
    let ok = true;
    for (const rot of [0, 90, 180, 270]) {
      const [x, y] = rotPoint(100, 40, rot, 1280, 720), [u, v] = unrotPoint(x, y, rot, 1280, 720);
      if (Math.abs(u - 100) > 1e-9 || Math.abs(v - 40) > 1e-9) ok = false;
    }
    check('kamera: yatay/ters tutuş dönüşümü', ok, '0/90/180/270°');
  }
  // tutuş yönü ve tema araması. Video 4: kamera açılırken 4 boş kareden sonra ters yöne geçip duvar
  // kâğıdındaki desenden "1" okuyor ve orada kalıyordu (Togg 79 iken 1). Video 3: 4 sn okuma yokken
  // dört yön de denenip tema değişince düz yönde yanlış temayla çöp (4, 9, 7) okuyordu.
  // Kural: ana yön (düz/varsayılan tema ya da bir kez doğrulanmış) hiç bırakılmaz; okuma yokken
  // her 3 karede birinde diğer yön/temalar denenir, yalnız doğrulanırsa (batarya yerinde) geçilir.
  {
    const { orientPlan, orientResult } = await import('../js/screencam.js');
    // scene(t, rot, light) -> [okundu mu, doğrulandı mı]; dönüş: kullanılan okumalar ve ana yön geçmişi
    const run = (s, t0, t1, scene) => {
      const used = [], bases = new Set([s.rot + (s.light ? 'L' : 'D')]); let probeUsed = 0;
      for (let t = t0; t <= t1 + 1e-9; t += 1 / 30) {
        const pl = orientPlan(s, t), [read, conf] = scene(t, pl.rot, pl.light);
        const probe = pl.rot !== s.rot || pl.light !== s.light;
        const use = orientResult(s, t, pl, read, conf);
        if (use) used.push([t, pl.rot, pl.light]);
        if (use && probe && !conf) probeUsed++;
        bases.add(s.rot + (s.light ? 'L' : 'D'));
      }
      return { used, bases, probeUsed };
    };
    const S0 = () => ({ rot: 0, light: true });
    // a) açılışta 0,6 sn boş kare, sonra düzde okuma: ana yön değişmez, okumalar hemen kullanılır
    const a = run(S0(), 0, 3, (t, r, l) => [t > 0.6 && r === 0 && l, false]);
    // b) ters yönde desenden "1" (doğrulanmamış), düzde gerçek hız: hep düz, desen hiç kullanılmaz
    const b = run(S0(), 0, 5, (t, r, l) => [r === 180 || (r === 0 && l && t > 2), false]);
    const bBad = b.used.filter((u) => u[1] !== 0).length;
    // c) video 3: 4 sn hiçbir şey okunmuyor, sonra düzde okunuyor: 4 sn'den hemen sonra kullanılır
    const c = run(S0(), 0, 6, (t, r, l) => [r === 0 && (l ? t > 4 : true), false]);   // yanlış temada çöp
    const cFirst = c.used.length ? c.used[0][0] : 99, cWrongTheme = c.used.filter((u) => !u[2]).length;
    // d) telefon gerçekten ters: yalnız 180°'de okunur ve doğrulanır -> 3 sn içinde ters yöne geçilir
    const ds = S0(); const d = run(ds, 0, 4, (t, r, l) => [r === 180 && l, r === 180 && l]);
    // d2) telefon yan (90°): düz yönde desen okunuyor (doğrulanmamış "8"), 270° denemesinde doğrulanır -> 2 sn içinde geçilir
    const gs = S0(); const g2 = run(gs, 0, 4, (t, r, l) => [l && (r === 0 || r === 270), l && r === 270]);
    const g2t = g2.used.find((u) => u[1] === 270);
    // e) açık temalı ekran (koyu rakam): yalnız tema değişince doğrulanır -> geçilir
    const es = S0(); run(es, 0, 4, (t, r, l) => [r === 0 && !l, r === 0 && !l]);
    // f) doğrulanmış düz yön, sonra 6 sn okunamıyor: ana yön bırakılmaz
    const f = run(S0(), 0, 8, (t, r, l) => [r === 0 && l && (t < 1 || t > 7), r === 0 && l && t < 0.5]);
    // g) video 3, 51,6. sn: düz yön açılışta doğrulandı, sonra kilitle kesintisiz okunuyor (batarya
    // sayısı her karede görünmüyor). Koyu tema denemesinde yanlışlıkla "doğrulanan" çöp ("9", Togg 95)
    // ana yönü almamalı: doğrulanmış okumadan kopmadan süren okumalar ana yönü doğrulanmış tutar
    const gg = S0(); const g = run(gg, 0, 30, (t, r, l) => [r === 0, r === 0 && (l ? t < 0.5 : true)]);
    const gProbe = g.used.filter((u) => u[1] !== 0 || !u[2]).length;
    check('kamera: tutuş yönü/tema yalnız doğrulanınca değişir',
      a.bases.size === 1 && a.used.length > 40 && b.bases.size === 1 && bBad === 0 && cFirst < 4.1 && cWrongTheme === 0 &&
      ds.rot === 180 && d.used.length > 0 && d.used[0][0] < 3 && gs.rot === 270 && g2t && g2t[0] < 2 && es.light === false && es.rot === 0 && f.bases.size === 1 &&
      g.bases.size === 1 && gProbe === 0 &&
      a.probeUsed + b.probeUsed + c.probeUsed + f.probeUsed === 0,
      `açılış ${[...a.bases]}, desen kullanıldı ${bBad}, 4 sn sonra ilk okuma ${cFirst.toFixed(2)} sn (yanlış tema ${cWrongTheme}), ters telefon -> ${ds.rot}° (${d.used.length ? d.used[0][0].toFixed(1) : '-'} sn), yan telefon (düzde desen) -> ${gs.rot}° (${g2t ? g2t[0].toFixed(1) : '-'} sn), açık tema -> ${es.light ? 'koyu' : 'açık'}, 6 sn kesinti ${[...f.bases]}, 30 sn kilitli okuma ${[...g.bases]} (deneme kullanıldı ${gProbe})`);
  }

  // Togg'un sağ kadranı (fotoğraftan ölçülen oranlar): bant 0,87-0,96 R, ince açık kenar çizgileri,
  // 45°'de bölme çizgileri, GÜÇ turuncu (tepeden saat yönü), ŞARJ mavi (ters yön), her biri en çok
  // çeyrek tur; batarya açık mavi, 270°'den aşağı doğru (dolu = yarım tur), ortada batarya yüzdesi.
  const ringPx = (dx, dy, R, ang, pow, reg, bat = 0.26) => {
    const rr = Math.hypot(dx, dy);
    let th = (Math.atan2(dx, -dy) - ang) * 180 / Math.PI;
    th = ((th % 360) + 360) % 360;
    if (Math.abs(rr - R) < 0.9 || Math.abs(rr - 0.86 * R) < 0.7) return [236, 234, 232];
    if (rr > 0.87 * R && rr < 0.96 * R) {
      if (Math.min(th % 45, 45 - (th % 45)) * Math.PI / 180 * rr < 0.8) return [12, 10, 10];   // bölme
      if (th < pow) return [252, 188, 18];
      if (360 - th < reg) return [40, 170, 230];
      if (th < 270 && th > 270 - 180 * bat) return [130, 215, 235];
      return [112, 105, 98];
    }
    if (rr < 0.35 * R && Math.abs(dy) < 0.12 * R && Math.abs(dx) < 0.3 * R && (Math.round(dx) % 4 < 2)) return [240, 240, 240]; // "26 %"
    return [20, 16, 16];
  };
  {
    const W = 160, R0 = 66, rgba = new Uint8ClampedArray(W * W * 4);
    let err = 0, m = 0, worst = 0;
    const bad = [];
    for (let k = 0; k < 40; k++) {
      const pow = k % 4 === 3 ? 0 : (k * 37) % 91;
      const reg = k % 4 === 3 ? 4 + (k * 13) % 86 : 0;
      const bat = 0.05 + ((k * 0.17) % 0.95);
      const ang = ((k % 7) - 3) * 0.03;
      // dokunuş / çember uydurma biraz şaşmış olsun: yarıçap ±8 %, merkez ±3 px
      const R = R0 * (1 + ((k % 5) - 2) * 0.04), ox = (k % 3) - 1, oy = ((k + 1) % 3) - 1;
      let sd = k + 3;
      const rnd = () => ((sd = (sd * 16807) % 2147483647) / 2147483647);
      for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
        const c = ringPx(x + 0.5 - W / 2 - 3 * ox, y + 0.5 - W / 2 - 3 * oy, R, ang, pow, reg, bat);
        const j = (y * W + x) * 4;
        for (let q = 0; q < 3; q++) rgba[j + q] = Math.max(0, Math.min(255, c[q] + (rnd() - 0.5) * 30));
        rgba[j + 3] = 255;
      }
      // uygulamadaki gibi: önce halkaya çember uydurma, sonra yay okuma
      const fc = refineCircle(toGray(rgba, W * W), W, W / 2, W / 2, R0) || { cx: W / 2, cy: W / 2, r: R0 };
      const f = powerArc(rgba, W, fc.cx, fc.cy, fc.r, ang);
      const e = f ? Math.max(Math.abs(f.power - pow), Math.abs(f.regen - reg), Math.abs(f.battery - bat) * 100) : 999;   // batarya: % puan
      if (e > 5) bad.push(`${pow}/${reg}/${Math.round(bat * 100)}->${f ? Math.round(f.power) + '/' + Math.round(f.regen) + '/' + Math.round(f.battery * 100) : '-'}`);
      err += Math.min(e, 50); m++; worst = Math.max(worst, e);
    }
    check('kamera: GÜÇ/ŞARJ/batarya halkası okuma', bad.length <= 1 && err / m < 2.5, `ortalama hata ${(err / m).toFixed(1)} (açı ° / batarya % puan), en kötü ${worst.toFixed(1)} ${bad.slice(0, 3).join(' ')}`);
  }
  // uzaktan/bulanık kare (sürüş videosu): kalın parlak dış kenar en parlak şerit olur, renkli dolgu
  // biraz içeride ve soluk. Eskiden okuyucu yalnız dış kenarı örnekleyip GÜÇ'ü 0 okuyordu.
  {
    const W = 160, R = 60, img = new Float32Array(W * W * 3), rgba = new Uint8ClampedArray(W * W * 4);
    let bad = [];
    for (let k = 0; k < 16; k++) {
      const pow = k % 2 ? 0 : 20 + (k * 11) % 70, reg = k % 2 ? 10 + (k * 7) % 70 : 0, bat = 0.93;
      for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
        const dx = x + 0.5 - W / 2, dy = y + 0.5 - W / 2, rr = Math.hypot(dx, dy);
        let th = Math.atan2(dx, -dy) * 180 / Math.PI; th = ((th % 360) + 360) % 360;
        let c = [20, 14, 12];
        if (rr > R && rr < R + 5) c = [235, 232, 228];                               // kalın parlak kenar (dolgunun dışında)
        else if (rr > 0.85 * R && rr < 0.97 * R) {
          c = th < pow ? [215, 155, 85] : 360 - th < reg ? [70, 165, 215] : th < 270 && th > 270 - 180 * bat ? [95, 200, 230] : [95, 90, 86];
        }
        img.set(c, (y * W + x) * 3);
      }
      // 5×5 kutu bulanıklığı
      for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
        const s = [0, 0, 0]; let n = 0;
        for (let v = -2; v <= 2; v++) for (let u = -2; u <= 2; u++) {
          const xx = Math.min(W - 1, Math.max(0, x + u)), yy = Math.min(W - 1, Math.max(0, y + v));
          for (let q = 0; q < 3; q++) s[q] += img[(yy * W + xx) * 3 + q]; n++;
        }
        const j = (y * W + x) * 4; rgba[j] = s[0] / n; rgba[j + 1] = s[1] / n; rgba[j + 2] = s[2] / n; rgba[j + 3] = 255;
      }
      const fc = refineCircle(toGray(rgba, W * W), W, W / 2, W / 2, R) || { cx: W / 2, cy: W / 2, r: R };
      const f = powerArc(rgba, W, fc.cx, fc.cy, fc.r, 0);
      const e = f ? Math.max(Math.abs(f.power - pow), Math.abs(f.regen - reg)) : 999;
      if (e > 8) bad.push(`${pow}/${reg}->${f ? f.power + '/' + f.regen : '-'}`);
    }
    check('kamera: bulanık halka, parlak dış kenar', bad.length <= 1, `${16 - bad.length}/16 doğru ${bad.slice(0, 4).join(' ')}`);
  }
  // yavaş telefonda (5 kare/sn) hızla değişen sayı: tek okumayla kabul, geride kalmaz
  {
    const { ScreenCam } = await import('../js/screencam.js');
    const me = { pending: null, last: { speed: null }, lag: 0, onSpeed() {} };
    const acc = [];
    me.onSpeed = (v, t) => acc.push([t, v]);
    let worst = 0;
    for (let i = 0; i < 40; i++) {
      const t = i * 0.2, v = Math.round(90 - 4 * 3.6 * t * 0.3);   // ~4 km/s/sn frenleme
      // her 7 karede bir yanlış okuma (bir rakam şaşmış), düşük güvenle
      const res = i % 7 === 6 ? { value: v + 10, conf: 0.4 } : { value: v, conf: 0.85 };
      ScreenCam.prototype.acceptSpeed.call(me, res, t, false);
      const cur = me.last.speed ? me.last.speed.value : null;
      if (i > 2 && cur != null) worst = Math.max(worst, Math.abs(cur - v));
    }
    const tv = (t) => Math.round(90 - 4 * 3.6 * t * 0.3);
    const wrong = acc.filter(([t, v]) => Math.abs(v - tv(t)) > 2).length;
    check('kamera: hızlı değişimde okuma gecikmesiz', worst <= 1 && wrong === 0, `5 kare/sn, ~4 km/s/sn: kabul edilen hız en çok ${worst} km/s geride, yanlış okuma kabul ${wrong}`);
  }
  // titreşimde okuma 1,5 sn'den uzun kesildikten sonra sert gaz (~11 km/s/sn, 3 kare/sn):
  // sayı her karede değişir; iki ardışık tutarlı net okuma kabul edilir (eskiden 4 sn takılıyordu)
  {
    const { ScreenCam } = await import('../js/screencam.js');
    const me = { pending: null, last: { speed: { value: 72, t: 0, conf: 1 } }, lag: 0, onSpeed() {} };
    const acc = [];
    me.onSpeed = (v, t) => acc.push([t, v]);
    const tv = (t) => Math.round(72 + 11 * (t - 2));
    for (let i = 0; i < 8; i++) { const t = 2 + i * 0.33; ScreenCam.prototype.acceptSpeed.call(me, { value: tv(t), conf: 0.9 }, t, false); }
    const first = acc.length ? acc[0][0] - 2 : 99;
    // yanlış okumalar: tek bir saçma sayı, birbirini tutmayan iki sayı, düşük güvenli çift kabul edilmez
    const m2 = { pending: null, last: { speed: { value: 72, t: 0, conf: 1 } }, lag: 0, onSpeed() {} };
    const bad = [];
    m2.onSpeed = (v) => bad.push(v);
    const seq = [[2, 12, 0.9], [2.3, 31, 0.9], [2.6, 75, 0.5], [2.9, 77, 0.5], [3.2, 18, 0.9], [3.5, 72, 0.9]];
    for (const [t, v, c] of seq) ScreenCam.prototype.acceptSpeed.call(m2, { value: v, conf: c }, t, false);
    check('kamera: kesintiden sonra sert gazda takılmaz', first < 0.4 && acc.every(([t, v]) => Math.abs(v - tv(t)) <= 1) && bad.length === 0,
      `ilk kabul ${first.toFixed(2)} sn, ${acc.length}/8 kabul · yanlış okuma dizisinden kabul edilen: ${bad.join(',') || 'yok'}`);
  }
  // batarya yüzdesi hız sanılmaz: hız rakamı 2 sn okunamazken yalnız batarya (54) okunuyor.
  // Eski kod aynı sayıyı 4 kez görünce "imkânsız sıçramayı" (85 → 54) kabul ediyordu (video 3: 23 sn 54'te kaldı)
  {
    const { ScreenCam } = await import('../js/screencam.js');
    // hız rakamı x=300'de, batarya yüzdesi x=600'de (rakam boyu 30: ~10 rakam boyu sağda)
    const SPD = { confirmed: false, cx: 300, cy: 200, h: 30 }, BAT = { confirmed: false, cx: 600, cy: 205, h: 30 };
    const mk = (v0, at, gps) => { const m = { pending: null, last: { speed: { value: v0, t: 0, conf: 1, cx: at.cx, cy: at.cy, h: at.h } }, lag: 0, lock: { cx: at.cx, cy: at.cy, h: 30, t: 0 }, refSpeed: gps == null ? null : () => gps, got: [] }; m.onSpeed = (v, t) => m.got.push([t, v]); return m; };
    const feed = (m, v, t0, t1, a) => { for (let t = t0; t <= t1 + 1e-9; t += 0.1) { if (m.lock) { m.lock.t = t; m.lock.cx = a.cx; m.lock.cy = a.cy; } ScreenCam.prototype.acceptSpeed.call(m, { value: v, conf: 1 }, t, false, a); } };
    const g1 = mk(85, SPD, 85); feed(g1, 54, 1.8, 3.8, BAT);
    const g0 = mk(85, SPD, null); feed(g0, 54, 1.8, 2.9, BAT);
    // gerçek hıza dönüş: yanlış 54'ten sonra 85 okunuyor, GPS 85 diyor -> hemen kabul
    const r1 = mk(54, BAT, 85); feed(r1, 85, 0.1, 1.0, SPD);
    const back = r1.got.length ? r1.got[0][0] : 99;
    // yanlış kilit: 54 sürekli "devam" okunuyor, GPS 85 diyor -> 3 sn içinde kilit bırakılır
    const k = mk(54, BAT, 85); feed(k, 54, 0.1, 4.0, BAT);
    const dropped = k.lock == null && k.ban != null;
    // sert fren (180 → 10, ~8 m/s²): GPS 1,5 sn geriden geliyor, kamera doğru: kilit bırakılmamalı
    const fb = mk(180, SPD, 180); let dropB = false;
    for (let t = 0.1; t <= 7.0 + 1e-9; t += 0.1) {
      const v = Math.max(10, Math.round(180 - 29 * t)), gv = Math.max(10, 180 - 29 * Math.max(0, t - 1.5));
      fb.refSpeed = () => gv; if (fb.lock) fb.lock.t = t;
      ScreenCam.prototype.acceptSpeed.call(fb, { value: v, conf: 1 }, t, false, SPD);
      if (fb.lock == null) dropB = true;
    }
    // GPS yok, okuma 3 sn'den uzun kesildi (video 3: eski kural her sayıyı kabul ediyordu).
    // Yeni sayı, eski hız rakamına göre tam güç kadranının merkezindeyse batarya yüzdesidir;
    // tersine eski (yanlış) sayı yeni sayının kadran merkezindeyse yeni sayı hızdır.
    const SPD0 = { confirmed: false, cx: 300, cy: 200, h: 30, ang: 0 }, BATp = { confirmed: false, cx: 300 + 8.55 * 30, cy: 200 + 0.3 * 30, h: 30, ang: 0 };
    const L1 = mk(86, SPD0, null); feed(L1, 54, 3.2, 5.0, BATp);
    const L2 = mk(54, BATp, null); L2.last.speed.t = -3.5; feed(L2, 90, 0.1, 1.0, SPD0);
    const L2t = L2.got.length ? L2.got[0][0] : 99;
    // telefon başka yere çevrildi (kadran yerleşimine uymuyor): uzun kesintiden sonra kabul edilir
    const L3 = mk(86, SPD0, null); feed(L3, 60, 3.2, 4.0, { confirmed: false, cx: 120, cy: 90, h: 30, ang: 0 });
    // yanlış 54'ten sonra hız bir karede batarya yüzdesiyle doğrulandı (90), sonraki kareler kilit
    // yolundan doğrulamasız geliyor (91, 91, 92): doğrulama sürmeli (video 3: 2,6 sn reddediliyordu)
    const L4 = mk(54, BATp, null);
    [[0.1, 90, true], [0.2, 91, false], [0.3, 91, false], [0.4, 92, false]].forEach(([t, v, c], i) =>
      ScreenCam.prototype.acceptSpeed.call(L4, { value: v, conf: 1 }, t, false, { ...SPD0, cx: 300 + 8 * (i % 2), confirmed: c }));
    const L4t = L4.got.length ? L4.got[0][0] : 99;
    // soğuk başlangıç (önceki hız yok): yalnız batarya yüzdesi okunuyor, GPS 85 diyor -> kabul edilmez
    const cs = { pending: null, last: { speed: null }, lag: 0, lock: null, refSpeed: () => 85, got: [] }; cs.onSpeed = (v, t) => cs.got.push([t, v]);
    for (let t = 0; t <= 2; t += 0.1) ScreenCam.prototype.acceptSpeed.call(cs, { value: 54, conf: 1 }, t, false, BATp);
    const cs2 = { pending: null, last: { speed: null }, lag: 0, lock: null, refSpeed: () => 85, got: [] }; cs2.onSpeed = (v, t) => cs2.got.push([t, v]);
    for (let t = 0; t <= 0.5; t += 0.1) ScreenCam.prototype.acceptSpeed.call(cs2, { value: 84, conf: 1 }, t, false, SPD0);
    check('kamera: açılışta GPS\'le çelişen ilk okuma kabul edilmez', cs.got.length === 0 && cs2.got.length > 0, `54 (GPS 85) kabul ${cs.got.length}, 84 (GPS 85) kabul ${cs2.got.length}`);
    // video 3 (GPS'siz açılış): hız bölgesi ilk saniyelerde okunamıyor, kamera batarya yüzdesine
    // (doğrulanmamış) kilitleniyor; kilit yeri okunduğu sürece tüm kare hiç taranmıyor ve hız
    // okunabilir olunca da 54'te kalıyordu. Doğrulanmamış kilitte arada tüm kare taranır.
    {
      const rd = (cx, value, confirmed) => ({ cx, cy: 300, h: 30, bw: 20, ang: 0, confirmed, res: { value, conf: 0.9, boxes: [1, 2] } });
      const cand = (r) => ({ x0: r.cx - 30, x1: r.cx + 30, y0: 285, y1: 315, h: 30, count: 2, r });
      const SP = cand(rd(350, 94, true)), BT = cand(rd(700, 54, false));
      const fake = (ok) => ({ ref: { light: true, g: null }, ban: null, size: () => [1280, 720], scanFrame: ScreenCam.prototype.scanFrame,
        candidates: (src, rx, ry, rw) => [SP, BT].filter((c) => c.r.cx >= rx && c.r.cx <= rx + rw),
        readAt: (src, c) => ({ ...c.r }), readLocked: () => null,
        pickSpeed: (reads) => reads.find((r) => r.confirmed) || reads[0] || null });
      const seq = (ok) => { const f = fake(ok), out = [];
        for (let i = 0; i < 6; i++) { const t = 1 + i * 0.1; f.lock = { cx: 700, cy: 300, h: 30, ang: 0, n: 2, t: t - 0.1, ok }; const a = ScreenCam.prototype.detect.call(f, null, t); out.push(a ? a.res.value : '-'); }
        return out; };
      const un = seq(false), okd = seq(true);
      // video 4, 15,2. sn: kilit yerindeki "74" tüm kare taramasında "14" okunup doğrulandı: kilit
      // yerindeki sayıda tarama kilit okumasının önüne geçmez (tarama yalnız başka yerdeki hızı arar)
      const f2 = fake(false), N74 = cand(rd(700, 74, false)), N14 = cand(rd(705, 14, true)), near = [];
      f2.candidates = (src, rx, ry, rw) => (rw >= 1280 ? [N14] : [N74]);
      for (let i = 0; i < 6; i++) { const t = 1 + i * 0.1; f2.lock = { cx: 700, cy: 300, h: 30, ang: 0, n: 2, t: t - 0.1, ok: false }; const a = ScreenCam.prototype.detect.call(f2, null, t); near.push(a ? a.res.value : '-'); }
      check('kamera: doğrulanmamış kilitte (batarya yüzdesi) doğrulanmış hız bulunur', un.slice(0, 3).includes(94) && okd.every((v) => v === 54) && near.every((v) => v === 74),
        `doğrulanmamış kilit: ${un.join(' ')} · doğrulanmış kilit: ${okd.join(' ')} · kilit yerinde taramada başka okuma: ${near.join(' ')}`);
    }
    check('kamera: GPS\'siz de batarya yüzdesi yerinden tanınır', L1.got.length === 0 && L2t <= 0.3 && L3.got.length > 0 && L4t <= 0.2,
      `kesintiden sonra kadran merkezindeki 54 kabul ${L1.got.length}, yanlış 54'ten hıza dönüş ${L2t.toFixed(1)} sn, doğrulanmış hıza dönüş ${L4t.toFixed(1)} sn, başka yerdeki sayı kabul ${L3.got.length}`);
    check('kamera: sert frende GPS gecikmesi kilidi bırakmaz', !dropB && fb.got.length >= 65, `kabul ${fb.got.length}/70, kilit bırakıldı: ${dropB ? 'evet' : 'hayır'}`);
    check('kamera: batarya yüzdesi hız sanılmaz', g1.got.length === 0 && g0.got.length === 0 && back <= 0.4 && dropped,
      `GPS'le kabul ${g1.got.length}, GPS'siz kabul ${g0.got.length}, gerçek hıza dönüş ${back.toFixed(1)} sn, yanlış kilit bırakıldı: ${dropped ? 'evet' : 'hayır'}`);
  }
  // netlik: hareket bulanıklığı (yatay ya da dikey) netlik ölçüsünü belirgin düşürür, ışık düşürmez
  {
    const W = 96, H = 38, img = new Float32Array(W * H);
    // iki rakam benzeri şekil: dikey ve yatay çubuklar
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const inA = x >= 20 && x < 44 && y >= 7 && y < 31 && !(x >= 26 && x < 38 && y >= 12 && y < 26);
      const inB = (x >= 56 && x < 62 && y >= 7 && y < 31) || (x >= 56 && x < 78 && y >= 16 && y < 21);
      img[y * W + x] = inA || inB ? 230 : 25;
    }
    const blur = (src, dx, dy, L) => {
      const o = new Float32Array(W * H);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        let s = 0, n = 0;
        for (let k = -L; k <= L; k++) { const X = Math.min(W - 1, Math.max(0, x + k * dx)), Y = Math.min(H - 1, Math.max(0, y + k * dy)); s += src[Y * W + X]; n++; }
        o[y * W + x] = s / n;
      }
      return o;
    };
    const s0 = edgeSharpness(img, W, H), sh = edgeSharpness(blur(img, 1, 0, 3), W, H), sv = edgeSharpness(blur(img, 0, 1, 3), W, H);
    const dim = edgeSharpness(img.map((v) => v * 0.5), W, H), flat = edgeSharpness(new Float32Array(W * H).fill(120), W, H);
    check('kamera: bulanık kare ayırt edilir', sh < 0.75 * s0 && sv < 0.75 * s0 && Math.abs(dim / s0 - 1) < 0.15 && flat === null,
      `net ${s0.toFixed(2)}, yatay bulanık ${sh.toFixed(2)}, dikey bulanık ${sv.toFixed(2)}, yarı ışık ${dim.toFixed(2)}`);
  }
  // ana arka kamera (optik sabitleme): geniş açı/tele değil
  {
    const dv = (id, label) => ({ kind: 'videoinput', deviceId: id, label });
    const a = mainBackCamera([dv('f', 'camera2 1, facing front'), dv('u', 'camera2 2, facing back'), dv('m', 'camera2 0, facing back')], 'u');
    const i = mainBackCamera([dv('uw', 'Back Ultra Wide Camera'), dv('t', 'Back Telephoto Camera'), dv('b', 'Back Camera'), dv('d', 'Back Dual Wide Camera')], 'd');
    const one = mainBackCamera([dv('x', 'camera2 0, facing back'), dv('f', 'camera2 1, facing front')], 'x');
    const none = mainBackCamera([dv('a', ''), dv('b', '')], 'a');
    check('kamera: ana arka kamera seçilir', a === 'm' && i === 'b' && one === null && none === null, `Android ${a}, iOS ${i}, tek ${one}, etiketsiz ${none}`);
  }

  // Telefon serbest: aynı ekran (solda hız yayı + rakam, sağda güç halkası + batarya yüzdesi)
  // farklı uzaklık, konum ve eğimle. Hız her karede tüm görüntüde aranır; aynı boydaki
  // batarya yüzdesiyle karıştırılmamalı. Güç kadranı rakama göre bulunur.
  {
    const FW = 640, FH = 360;
    const frame = (val, bat, h, ox, oy, ang, pow, seed) => {
      let sd = seed;
      const rnd = () => ((sd = (sd * 16807) % 2147483647) / 2147483647);
      const pic = new Uint8Array(FW * FH).fill(18);
      const th = Math.max(0.6, h * 0.06), dw = 0.5 * h, pitch = dw + 2 * th + h * 0.22;  // Togg yazı tipinde rakam arası ~0,2 h
      const number = (v, cx) => {
        const ds = String(v).split('').map(Number), x0 = cx - (ds.length * pitch) / 2;
        ds.forEach((d, i) => drawDigit(pic, FW, d, x0 + i * pitch + th - (d === 1 ? dw / 2 : 0), oy - h / 2 + th, dw, h - 2 * th, th, 235));
      };
      number(val, ox);
      const cx = ox + 8.6 * h, cy = oy, R = 2.76 * h, Rs = 2.3 * h;
      number(bat, cx);
      const rgb = new Uint8ClampedArray(FW * FH * 3);
      for (let y = 0; y < FH; y++) for (let x = 0; x < FW; x++) {
        const i = y * FW + x;
        let c = [pic[i], pic[i] * 0.9, pic[i] * 0.88];
        // sol: hız yayı (±130°, açık gri dolgu hıza kadar, 10°'de bölme)
        const dx = x + 0.5 - ox, dy = y + 0.5 - oy, rs = Math.hypot(dx, dy);
        const ts = Math.atan2(dx, -dy) * 180 / Math.PI;
        if (rs > 0.87 * Rs && rs < Rs && Math.abs(ts) < 130 && Math.min((ts + 130) % 10, 10 - ((ts + 130) % 10)) * Math.PI / 180 * rs > 0.8)
          c = ts + 130 < 260 * val / 185 ? [215, 216, 212] : [70, 64, 60];
        const rr = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        if (rr > 0.4 * R && rr < 1.05 * R) c = ringPx(x + 0.5 - cx, y + 0.5 - cy, R, 0, pow, 0);
        rgb[3 * i] = c[0]; rgb[3 * i + 1] = c[1]; rgb[3 * i + 2] = c[2];
      }
      // eğim (rakam merkezli döndürme) + gürültü -> RGBA ve gri
      const co = Math.cos(ang), si = Math.sin(ang);
      const rgba = new Uint8ClampedArray(FW * FH * 4), g = new Uint8Array(FW * FH);
      for (let y = 0; y < FH; y++) for (let x = 0; x < FW; x++) {
        const u = Math.round(co * (x - ox) + si * (y - oy) + ox), v = Math.round(-si * (x - ox) + co * (y - oy) + oy);
        const j = (y * FW + x) * 4, n = (rnd() - 0.5) * 24;
        for (let q = 0; q < 3; q++) rgba[j + q] = (u >= 0 && v >= 0 && u < FW && v < FH ? rgb[(v * FW + u) * 3 + q] : 18) + n;
        rgba[j + 3] = 255;
      }
      return { rgba, g: toGray(rgba, FW * FH), truth: { cx: ox + co * 8.6 * h, cy: oy + si * 8.6 * h, R } };
    };
    const readAll = (g, max = 10) => {
      const groups = rankGroups(digitGroups(components(localBinary(g, FW, FH, 14, true), FW, FH), FW, FH));
      const out = [];
      for (const c of groups.slice(0, max)) {
        const bh = c.y1 - c.y0 + 1, x = c.x0 - 0.3 * bh, y = c.y0 - 0.18 * bh, w = c.x1 - c.x0 + 1 + 0.6 * bh, hh = bh * 1.36;
        const sh = 64, sw = Math.round((sh * w) / hh);
        const r = readNumber(resample(g, FW, FH, x, y, w, hh, sw, sh), sw, sh, T);
        if (plausibleRead(r, c.count)) out.push({ res: r, ...anchorFrom(r.boxes, x, y, w / sw, hh / sh) });
        if (out.length >= 3) break;
      }
      return out;
    };
    const power = (f, a, ref) => {
      const d = dialFromAnchor(a, ref);
      const gw = 160, side = (d.r * gw) / 66;
      const crg = resample(f.rgba, FW, FH, d.cx - side / 2, d.cy - side / 2, side, side, gw, gw, 4);
      const fc = refineCircle(toGray(crg, gw * gw), gw, gw / 2, gw / 2, 66) || { cx: gw / 2, cy: gw / 2, r: 66 };
      return powerArc(crg, gw, fc.cx, fc.cy, fc.r, a.ang);
    };
    // kalibrasyon karesi: kullanıcı hız kutusunu çizer, kadran merkezini/halkasını işaretler
    const cal = frame(78, 26, 24, 110, 160, 0, 38, 3);
    const c0 = pickSpeed(readAll(cal.g), { dx: 1, dy: 0, r: 1 });
    const ref = c0 && c0.res.value === 78 && relativeDial(c0, cal.truth.cx, cal.truth.cy, cal.truth.R);
    let okV = 0, okP = 0, N = 0, pErr = 0, wrong = 0;
    const bad = [];
    for (let k = 0; k < 24; k++) {
      const h = 12 + (k * 7) % 25;                                  // uzaklık: rakam 12-36 px
      const val = (k * 23 + 5) % 186, bat = 10 + (k * 17) % 90;
      const ox = 2.5 * h + ((k * 53) % Math.max(1, FW - 14 * h));
      const oy = 3 * h + ((k * 37) % Math.max(1, FH - 6 * h));
      const ang = ((k % 5) - 2) * 0.04;                             // ±5° eğim
      const pw = (k * 41) % 91;
      const f = frame(val, bat, h, ox, oy, ang, pw, k + 9);
      let a = ref && pickSpeed(readAll(f.g), ref);
      // doğrulanmamış okuma (batarya yüzdesi olabilir): güç halkası tahmin edilen yerde olmalı
      const p = a ? power(f, a, ref) : null;
      if (a && !a.confirmed && !p) a = null;
      N++;
      if (a && a.res.value === val) okV++; else if (a) wrong++; else bad.push(`${val}@${h}px->-`);
      if (a && p) { const e = Math.abs(p.power - pw); pErr += Math.min(e, 50); if (e < 6) okP++; }
    }
    check('kamera serbest: hız rakamı bulunuyor, batarya % ile karışmıyor', !!ref && okV >= 19 && wrong === 0, `${okV}/${N} doğru, ${wrong} yanlış sayı (rakam 12-36 px, ±5° eğim; kaçanlar: ${bad.slice(0, 3).join(' ')})`);
    check('kamera serbest: güç halkası rakamdan bulunuyor', okP >= okV - 1, `${okP}/${okV} GÜÇ açısı <6° hata, ortalama ${(pErr / Math.max(1, okV)).toFixed(1)}°`);
  }

  // halka ölçeği bilinmiyor: gerçekte tam güç 240° olsun; fizik (gürültülü ivme) ile öğrenilir
  {
    const rnd = (() => { let s = 5; return () => ((s = (s * 16807) % 2147483647) / 2147483647); })();
    const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
    const ap = new ArcScale(1 / 180), ar = new ArcScale(0.5 / 90);
    for (let i = 0; i < 1500; i++) {
      const y = 0.05 + 0.6 * rnd();                    // gerçek güç kesri
      ap.add(y * 240 + 2 * gauss(), y + 0.06 * gauss());
      const yr = 0.04 + 0.4 * rnd();                   // rejen: tam ölçek 0,5 Pmax = 70°
      ar.add((yr / 0.5) * 70 + 2 * gauss(), yr + 0.05 * gauss());
    }
    check('güç halkası ölçek öğrenme', Math.abs(ap.fullDeg / 240 - 1) < 0.06 && Math.abs((ar.fullDeg * 0.5) / 70 - 1) < 0.08,
      `GÜÇ tam ölçek ${ap.fullDeg.toFixed(0)}° (beklenen 240), ŞARJ ${(ar.fullDeg * 0.5).toFixed(0)}° (beklenen 70)`);
  }
}

// 4c) İvme botu: Togg hızının zamanla değişiminden ivme (1 km/s adımlı ekran, 15 kare/sn,
//     kamera gecikmesi). GÜÇ/ŞARJ halkası yalnız ileri tahmin olarak kullanılır.
{
  const m = totalMass() * SPEC.rotInertia;
  const DEG = 90 / SPEC.powerW;                          // halka: 90° = 160 kW (elektrik)
  const ringOf = (a, v) => {
    const P = (m * a + resistForce(v, 0)) * v;
    return P >= 0 ? (P / SPEC.driveEff) * DEG : Math.max(-89, P * SPEC.driveEff * DEG * 2);
  };
  const rnd = (() => { let s = 11; return () => ((s = (s * 16807) % 2147483647) / 2147483647); })();
  // accFn: gerçek ivme; useRing: halka okunuyor mu
  const run = (accFn, T, v0, useRing = true, bot = new AccelBot()) => {
    let v = v0;
    const out = [];
    const fps = 15;
    for (let i = 0; i * (1 / fps) < T; i++) {
      const t = i / fps;
      const a = accFn(t);
      v = Math.max(0, v + a / fps);
      bot.speed(t, Math.round(v * 3.6) / 3.6);         // ekrandaki tam sayı km/s
      if (useRing) bot.ring(t, ringOf(a, v) + (rnd() - 0.5) * 3);
      const est = bot.accel(t);
      out.push({ t, a, v, est, load: est == null ? null : estimateLoad(est, v, 0) });
    }
    return { out, bot };
  };
  // a) çok yavaş: 5 km/s'de hafif hızlanma (0,8 m/s²) -> az gaz (eski hesap: halka gücü / hız -> tam gaz)
  const slow = run((t) => (t < 1 ? 0 : 0.8), 3, 5 / 3.6).out.filter((o) => o.t > 2 && o.load != null);
  const slowLoad = slow.reduce((s, o) => s + o.load, 0) / slow.length;
  const vv = Math.max(5 / 3.6, 1);
  // eski hesap: halka gücü / hız; halka okumasında yalnız 4° hata (eğim, kenar) olsa bile
  const oldLoad = Math.min(1.05, (((ringOf(0.8, 5 / 3.6) + 4) / 90) * SPEC.powerW * SPEC.driveEff) / (maxTractiveForce(vv) * vv));
  check('ivme botu: çok yavaşken fazla gaz yok', slowLoad > 0.1 && slowLoad < 0.45,
    `5 km/s, 0,8 m/s²: gaz %${Math.round(slowLoad * 100)} (eski hesap, halkada 4° okuma hatasıyla %${Math.round(oldLoad * 100)})`);

  // b) seyirde yanlış gaz/fren yok, frene basınca hızlı tepki; halka gecikmeyi kısaltır
  const brakeAt = (useRing) => {
    const r = run((t) => (t < 4 ? 0.3 * Math.sin(t * 3) : -3), 5.5, 80 / 3.6, useRing).out;
    const first = r.find((o) => o.t >= 4 && o.est != null && o.est < -1);
    const falseB = r.filter((o) => o.t < 4 && o.est != null && o.est < -1).length;
    return { ms: first ? Math.round((first.t - 4) * 1000) : null, falseB };
  };
  const bR = brakeAt(true), bN = brakeAt(false);
  const soft = run((t) => 0.6 * Math.sin(t * 1.5), 8, 60 / 3.6).out.filter((o) => o.est != null && o.est < -1.2).length;
  check('ivme botu: fren algılama', bR.ms != null && bR.ms <= 200 && bN.ms != null && bN.ms <= 450 && bR.falseB + bN.falseB + soft === 0,
    `fren: halkayla ${bR.ms} ms, yalnız hızdan ${bN.ms} ms; seyirde yanlış fren ${bR.falseB + bN.falseB + soft}`);

  // c) gaz: 50 km/s'de 2,5 m/s² -> ivme doğru izleniyor
  const g = run((t) => (t < 2 ? 0 : 2.5), 4, 50 / 3.6).out.filter((o) => o.t > 2.6 && o.est != null);
  const gErr = g.reduce((s, o) => s + Math.abs(o.est - o.a), 0) / g.length;
  check('ivme botu: gaz ivmesini izleme', gErr < 0.5, `2,5 m/s² hızlanmada ortalama hata ${gErr.toFixed(2)} m/s²`);
  // yavaş telefon: kamera hızı 0,3 sn'de bir; ivme yine çıkmalı (eskiden 0,5 sn pencerede 3 nokta yoktu)
  {
    const sb = new AccelBot();
    const got = [];
    for (let i = 0; i < 12; i++) {
      const t = i * 0.3, v = 20 + 3 * Math.max(0, t - 0.6);
      sb.speed(t, Math.round(v * 3.6) / 3.6);
      if (t >= 1.8) got.push(sb.accel(t + 0.1));
    }
    const ok = got.every((a) => a != null && Math.abs(a - 3) < 0.8);
    // daha da seyrek (titreşimde kare atlama, yavaş telefon): ivme yine çıkmalı. Çıkmazsa gaz
    // GPS ivmesine düşüyordu, o da ~1,7 sn geriden gelir (video 3: gaz geç ve birden geliyordu)
    const sparse = [0.6, 0.8].map((iv) => {
      const b2 = new AccelBot(), out = [];
      for (let i = 0; i < Math.round(8 / iv); i++) {
        const t = i * iv, v = 20 + 3 * Math.max(0, t - 1);
        b2.speed(t, Math.round(v * 3.6) / 3.6);
        if (t >= 4) for (let s = 0; s < iv - 1e-6; s += 0.1) out.push(b2.accel(t + s));
      }
      return out;
    });
    const okS = sparse.every((o) => o.every((a) => a != null && Math.abs(a - 3) < 0.8));
    check('ivme botu: seyrek kamera okumasında da ivme', ok && okS, `0,3 sn aralık, 3 m/s²: ${got.map((a) => (a == null ? '-' : a.toFixed(1))).join(' ')} · 0,6 / 0,8 sn aralıkta ivmesiz an ${sparse.map((o) => o.filter((a) => a == null).length + '/' + o.length).join(', ')}`);
  }

  // d) halka -> kütle başına güç bağını yolda öğrenme
  const bot = new AccelBot();
  bot.th[0] = 30 / 90;                                  // yanlış başlangıç
  let t0 = 0;
  for (let k = 0; k < 12; k++) {
    const A = 0.5 + 2 * rnd(), sg = k % 3 === 2 ? -1 : 1;
    run((t) => (t < 1.5 ? sg * A : 0), 3, (30 + 60 * rnd()) / 3.6, true, bot);
    bot.v = []; bot.r = []; t0 += 3;
  }
  const kTrue = (SPEC.powerW * SPEC.driveEff) / 90 / m, krTrue = SPEC.powerW / (2 * SPEC.driveEff) / 90 / m;
  check('ivme botu: halka bağını öğrenme', bot.learned && Math.abs(bot.k / kTrue - 1) < 0.25 && Math.abs(bot.kr / krTrue - 1) < 0.35,
    `1° GÜÇ = ${bot.k.toFixed(2)} W/kg (gerçek ${kTrue.toFixed(2)}), 1° ŞARJ = ${bot.kr.toFixed(2)} (gerçek ${krTrue.toFixed(2)}), ${bot.n} örnek`);
}

// patlamalar: yalnız gaz kesik + rejen frenlemede; hemen değil, aralıklı seriler
// (bazen tek büyük, bazen 2-4 küçük), tek seferde değil birkaç kez
{
  const sr = 48000;
  /** senaryo: 1. sn'de gaz kesilir; rejen (0..1) verilir; isteğe bağlı gaz geri / kesici */
  const run = ({ regen = 0.6, back = null, limiter = false, regenEnd = null, dur = 6 } = {}) => {
    const d = new EngineDSP(sr), ev = [];
    d.set({ on: true, volume: 1, rpm: 5000, load: 1, pops: 0.85 });
    d.rpm = 5000; d.on = 1; d.load = 1;
    const tp = d.triggerPop.bind(d); let n = 0;
    d.triggerPop = (a, b) => { ev.push({ t: n / sr, big: b }); tp(a, b); };
    const L = new Float32Array(128), R = new Float32Array(128);
    const at = (s) => n === Math.round((sr * s) / 128) * 128;
    for (n = 0; n < sr * dur; n += 128) {
      if (limiter && n === 0) d.set({ limiter: true, rpm: 7900 });
      if (at(1)) d.set({ load: 0, rpm: 3500, limiter: false, regen });
      if (back != null && at(back)) d.set({ load: 0.6 });
      if (regenEnd != null && at(regenEnd)) d.set({ regen: 0 });
      d.process(L, R);
    }
    return ev;
  };
  const med = (a) => a.slice().sort((x, y) => x - y)[a.length >> 1];
  const first = [], intra = [], inter = [], bursts = [];
  for (let k = 0; k < 30; k++) {
    const ev = run();
    if (!ev.length) { bursts.push(0); continue; }
    first.push(ev[0].t - 1);
    // seri: aralarında < 0,25 sn olan patlamalar
    let nb = 1;
    for (let i = 1; i < ev.length; i++) {
      const g = ev[i].t - ev[i - 1].t;
      if (g < 0.25) intra.push(g); else { inter.push(g); nb++; }
    }
    bursts.push(nb);
  }
  const bigSingles = (() => { let n = 0; for (let k = 0; k < 10; k++) { const ev = run(); for (let i = 0; i < ev.length; i++) {
    const p = i ? ev[i].t - ev[i - 1].t : 9, q = i < ev.length - 1 ? ev[i + 1].t - ev[i].t : 9;
    if (ev[i].big && p > 0.25 && q > 0.25) n++; } } return n; })();
  const multiSmall = intra.length;
  const coast = [0, 1, 2].reduce((s) => s + run({ regen: 0 }).length, 0);           // gaz kesik ama rejen yok
  const lim = [0, 1, 2].reduce((s) => s + run({ regen: 0, limiter: true, dur: 1 }).length, 0);   // kesicide
  const back = [0, 1, 2, 3].reduce((s) => s + run({ back: 2.4 }).filter((e) => e.t > 2.5).length, 0);
  const stop = [0, 1, 2, 3].reduce((s) => s + run({ regenEnd: 2.4 }).filter((e) => e.t > 2.9).length, 0);
  const fMin = Math.min(...first);
  check('patlama: yalnız rejen frende, aralıklı seriler (tek büyük / birkaç küçük)',
    fMin >= 0.29 && med(first) < 0.7 && med(bursts) >= 3 && med(bursts) <= 7 && Math.max(...intra) < 0.2 && Math.min(...inter) >= 0.4 &&
    bigSingles >= 5 && multiSmall >= 10 && coast === 0 && lim === 0 && back === 0 && stop === 0,
    `ilk ${fMin.toFixed(2)}-${Math.max(...first).toFixed(2)} sn sonra, ${med(bursts)} seri (medyan), seri içi ≤${Math.max(...intra).toFixed(2)} sn, seriler arası ${Math.min(...inter).toFixed(2)}-${Math.max(...inter).toFixed(2)} sn; ` +
    `tek büyük ${bigSingles}, küçük seri aralığı ${multiSmall}; rejensiz ${coast}, kesicide ${lim}, gaz geri ${back}, rejen bitince ${stop}`);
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
  const L = new Float32Array(48000 * 4), R = new Float32Array(48000 * 4);
  let maxVoices = 0;
  for (let i = 0; i < L.length; i += 128) {
    if (i <= 24000 && i + 128 > 24000) d.set({ load: 0, rpm: 4200, regen: 0.8 });
    d.process(L.subarray(i, i + 128), R.subarray(i, i + 128));
    maxVoices = Math.max(maxVoices, d.voices.length);
  }
  const peak = L.subarray(24000).reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  check('gerçek patlamalar çalınıyor', d.popCount >= 2 && maxVoices >= 1 && peak < 1 && L.every(Number.isFinite), `${d.popCount} patlama / 3,5 sn, tepe ${peak.toFixed(2)}, eşzamanlı ses ${maxVoices}`);
  writeFileSync(new URL('./out/overrun-real.wav', import.meta.url), (() => {
    const n = L.length, b = Buffer.alloc(44 + n * 2);
    b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
    b.writeUInt32LE(48000, 24); b.writeUInt32LE(96000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
    for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, L[i])) * 32767), 44 + i * 2);
    return b;
  })());
}


// ---------- motor seçenekleri: her motorun sesi, ateşleme frekansı, jet ----------
{
  const sr = 48000;
  for (const p of ENGINES.filter((e) => e.type !== 'jet')) {
    const d = new EngineDSP(sr);
    const rpm = 3000;
    d.set({ on: true, volume: 1, rpm, load: 0.5, engine: p.id });
    d.rpm = rpm; d.on = 1; d.load = d.loadT;
    const L = new Float32Array(sr * 1.5), R = new Float32Array(sr * 1.5);
    for (let i = 0; i < L.length; i += 128) d.process(L.subarray(i, i + 128), R.subarray(i, i + 128));
    const a = sr / 2;
    let peak = 0, s2 = 0, fin = true;
    for (let i = a; i < L.length; i++) { if (!Number.isFinite(L[i])) fin = false; peak = Math.max(peak, Math.abs(L[i])); s2 += L[i] * L[i]; }
    const rms = Math.sqrt(s2 / (L.length - a));
    const g = (f) => { let re = 0, im = 0; for (let i = a; i < L.length; i++) { re += L[i] * Math.cos((2 * Math.PI * f * i) / sr); im += L[i] * Math.sin((2 * Math.PI * f * i) / sr); } return Math.hypot(re, im); };
    const ff = firingHz(p, rpm), gF = g(ff), gOff = (g(ff * 1.37) + g(ff * 0.73)) / 2;
    check(`motor ${p.short}: ses ve ateşleme frekansı`, fin && peak < 1 && rms > 0.02 && gF > 1.5 * gOff && d.prof.id === p.id,
      `${ff.toFixed(0)} Hz ateşleme/komşu ${(gF / gOff).toFixed(1)}x, rms ${rms.toFixed(3)} tepe ${peak.toFixed(2)}`);
  }
  // jet: türbin gecikmesi, ard yakıcı, ses duvarı
  const ve = new VirtualEngine(engineById('jet'));
  ve.start();
  let r, t1 = null, tAb = null;
  for (let t = 0; t < 8; t += 0.01) {
    r = ve.update(0.01, 50, t < 0.5 ? 0 : 1, true);
    if (t1 == null && r.rpm > 0.9 * ve.E.redline) t1 = t - 0.5;
    if (tAb == null && r.afterburner) tAb = t - 0.5;
  }
  check('jet: türbin gecikmesi ve ard yakıcı', t1 > 1.2 && t1 < 6 && tAb != null && r.limiter === false && ve.update(0.01, 50, 0.3, true).afterburner === false,
    `%90 N1'e ${t1 && t1.toFixed(1)} sn, ard yakıcı ${tAb && tAb.toFixed(1)} sn`);
  const d = new EngineDSP(sr);
  d.set({ on: true, volume: 1, rpm: 8393, load: 1, engine: 'jet' });
  d.rpm = 8393; d.on = 1; d.load = 1;
  const L = new Float32Array(sr * 3.5), R = new Float32Array(sr * 3.5);
  for (let i = 0; i < L.length; i += 128) d.process(L.subarray(i, i + 128), R.subarray(i, i + 128));
  let peak = 0, fin = true;
  for (const x of L) { if (!Number.isFinite(x)) fin = false; peak = Math.max(peak, Math.abs(x)); }
  check('jet: ard yakıcı ve ses duvarı sesi', fin && peak <= 1 && d.jet.boomed, `tepe ${peak.toFixed(2)}, ses duvarı ${d.jet.boomed}`);
}

// ---------- ses tınısı: "arı vızıltısı" ve kulak tırmalayan tiz olmasın ----------
{
  const sr = 48000;
  const spec = (x) => {
    const N = 8192, half = N / 2, P = new Float64Array(half);
    for (let s0 = 0; s0 + N <= x.length; s0 += N / 2) {
      const re = new Float64Array(N), im = new Float64Array(N);
      for (let i = 0; i < N; i++) re[i] = x[s0 + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
      for (let i = 1, j = 0; i < N; i++) { let b = N >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; } }
      for (let len = 2; len <= N; len <<= 1) {
        const a = (-2 * Math.PI) / len;
        for (let i = 0; i < N; i += len) for (let k = 0; k < len / 2; k++) {
          const c = Math.cos(a * k), sn = Math.sin(a * k), u = i + k, v = u + len / 2;
          const xr = re[v] * c - im[v] * sn, xi = re[v] * sn + im[v] * c;
          re[v] = re[u] - xr; im[v] = im[u] - xi; re[u] += xr; im[u] += xi;
        }
      }
      for (let k = 0; k < half; k++) P[k] += re[k] ** 2 + im[k] ** 2;
    }
    return P;
  };
  const df = sr / 8192;
  const Aw = (f) => { const f2 = f * f; const r = (12194 ** 2 * f2 * f2) / ((f2 + 20.6 ** 2) * Math.sqrt((f2 + 107.7 ** 2) * (f2 + 737.9 ** 2)) * (f2 + 12194 ** 2)); return r * r; };
  const measure = (id, rpm, load, sec, skip, fireN) => {
    const d = new EngineDSP(sr);
    d.set({ on: true, volume: 0.8, rpm, load, engine: id, pops: 0 });
    d.rpm = rpm; d.on = 1; d.load = load;
    const L = new Float32Array(sr * sec), R = new Float32Array(sr * sec);
    for (let i = 0; i < L.length; i += 128) d.process(L.subarray(i, i + 128), R.subarray(i, i + 128));
    const P = spec(L.subarray(sr * skip));
    let tot = 0, cen = 0, totA = 0, hiA = 0;
    for (let k = 1; k < P.length; k++) { const f = k * df, a = P[k] * Aw(f); tot += P[k]; cen += P[k] * f; totA += a; if (f > 2500) hiA += a; }
    let sub = 0, fh = 0;
    if (fireN) {
      const cyc = rpm / 120;
      for (let k = 1; k * cyc < 3000; k++) { const b = Math.round((k * cyc) / df); const e = P[b - 1] + P[b] + P[b + 1]; if (k % fireN === 0) fh += e; else sub += e; }
    }
    return { cen: cen / tot, hi: hiA / totA, sub: fireN ? sub / fh : 0 };
  };
  const rows = [], bad = [];
  for (const p of ENGINES.filter((e) => e.type !== 'jet')) {
    for (const rpm of [3500, 6000]) {
      const m = measure(p.id, rpm, 0.8, 1.5, 0.5, p.fire.length);
      rows.push(`${p.short}@${rpm}: ${Math.round(m.cen)} Hz, alt düzen ${m.sub.toFixed(2)}`);
      if (m.cen > 800 || m.sub < 0.1 || m.hi > 0.25) bad.push(`${p.short}@${rpm}`);
    }
  }
  check('ses tınısı: pistonlu motorlar vızıltı değil (alt düzen var, tiz değil)', bad.length === 0, `${rows.join(' · ')} ${bad.join(' ')}`);
  const j = measure('jet', 8393, 1, 3.5, 1, 0), j2 = measure('jet', 6000, 0.6, 1.5, 0.5, 0);
  check('ses tınısı: jet kulak tırmalamıyor', j.cen < 700 && j2.cen < 700 && j.hi < 0.3 && j2.hi < 0.3,
    `ard yakıcıda ağırlık merkezi ${Math.round(j.cen)} Hz, 2,5 kHz üstü %${Math.round(j.hi * 100)}; %70 N1'de ${Math.round(j2.cen)} Hz, %${Math.round(j2.hi * 100)}`);
}

// ---------- elde tutulan telefon: kamera + GPS + ivmeölçer füzyonu, sarsıntı ----------
{
  const run = (SHAKE, seed0) => {
    let seed = seed0;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
    const qmul = (a, b) => [a[0]*b[0]-a[1]*b[1]-a[2]*b[2]-a[3]*b[3], a[0]*b[1]+a[1]*b[0]+a[2]*b[3]-a[3]*b[2], a[0]*b[2]-a[1]*b[3]+a[2]*b[0]+a[3]*b[1], a[0]*b[3]+a[1]*b[2]-a[2]*b[1]+a[3]*b[0]];
    const qaxis = (ax, ang) => { const s = Math.sin(ang / 2); return [Math.cos(ang / 2), ax[0] * s, ax[1] * s, ax[2] * s]; };
    const qconj = (q) => [q[0], -q[1], -q[2], -q[3]];
    const qrot = (q, v) => qmul(qmul(q, [0, ...v]), qconj(q)).slice(1);
    const ROTAMP = (15 * Math.PI) / 180;
    // hızlanma, sabit, sert fren (10-12 sn), dalgalı gaz, virajda gaz, fren
    const prof = (t) => t < 2 ? 0 : t < 6 ? 2.5 : t < 10 ? 0.3 * Math.sin(t) : t < 12 ? -4 : t < 15 ? 0 : t < 20 ? 0.6 * (Math.sin(t * 1.3) > 0 ? 1 : 0) : t < 24 ? 1.8 : t < 26 ? -2.5 : 0.2 * Math.sin(t * 2);
    const yawRate = (t) => (t > 15 && t < 22 ? 0.25 : 0);
    const hand = [0, 1, 2].map(() => Array.from({ length: 8 }, () => ({ f: 0.4 + rnd() * 7, ph: rnd() * 6.28, a: 0 })));
    for (const ax of hand) { let s = 0; for (const c of ax) { c.a = gauss(); s += c.a * c.a; } for (const c of ax) c.a *= SHAKE / Math.sqrt(s / 2); }
    const handAcc = (t) => hand.map((ax) => ax.reduce((s, c) => s + c.a * Math.sin(2 * Math.PI * c.f * t + c.ph), 0));
    const rots = [0, 1, 2].map(() => Array.from({ length: 5 }, () => ({ f: 0.2 + rnd() * 2.5, ph: rnd() * 6.28, a: (gauss() * ROTAMP) / 2 })));
    const rotAng = (t) => rots.map((ax) => ax.reduce((s, c) => s + c.a * Math.sin(2 * Math.PI * c.f * t + c.ph), 0));
    const dt = 0.01, hf = new HandheldFusion(), bot = new AccelBot();
    let v = 3, psi = 0.4;
    const gb = [0.01, -0.008, 0.012], ab = [0.08, -0.05, 0.1];
    const base = qmul(qaxis([0, 0, 1], -0.6), qaxis([1, 0, 0], (70 * Math.PI) / 180));
    const phoneQ = (t, ps) => { const r = rotAng(t); return qmul(qaxis([0, 0, 1], ps), qmul(base, qmul(qaxis([1, 0, 0], r[0]), qmul(qaxis([0, 1, 0], r[1]), qaxis([0, 0, 1], r[2]))))); };
    let nextCam = 0, nextGps = 1, prevQ = phoneQ(0, psi);
    const hist = [], out = [];
    for (let i = 0; i * dt < 30; i++) {
      const t = i * dt, a = prof(t);
      v = Math.max(0, v + a * dt); psi += yawRate(t) * dt; hist.push([t, v]);
      const q = phoneQ(t + dt, psi + yawRate(t) * dt);
      const w = qmul(qconj(prevQ), q.map((x, k) => (x - prevQ[k]) / dt)).slice(1).map((x) => 2 * x);
      const qq = prevQ; prevQ = q;
      const fwdE = [Math.cos(psi), Math.sin(psi), 0], latE = [-Math.sin(psi), Math.cos(psi), 0], h = handAcc(t);
      const aE = [0, 1, 2].map((k) => fwdE[k] * a + latE[k] * v * yawRate(t) + h[k] + (k === 2 ? 9.81 : 0));
      hf.motion(t, w.map((x, k) => x + gb[k] + gauss() * 0.01), qrot(qconj(qq), aE).map((x, k) => x + ab[k] + gauss() * 0.05), dt);
      if (t >= nextGps) { nextGps += 1; const vg = hist.find((x) => x[0] >= t - 0.5)[1]; hf.gps(t, vg + gauss() * 0.2, 90 - (psi * 180) / Math.PI); }
      if (t >= nextCam) {
        nextCam += 0.05;
        const tMeas = t - 0.12, vm = Math.round(hist.find((x) => x[0] >= tMeas)[1] * 3.6) / 3.6;   // Togg ekranı tam sayı km/s
        bot.speed(tMeas, vm); hf.camSpeed(t, tMeas, vm, bot);
      }
      hf.advance(t);
      out.push({ t, a, fus: hf.accel(t, bot, 0.12), cam: bot.accel(t - 0.12) });
    }
    const ev = (key) => {
      let e = 0, n = 0, first = null, falseB = 0;
      for (const o of out) {
        if (o.t < 3 || o[key] == null) continue;
        e += (o[key] - o.a) ** 2; n++;
        if (o.t >= 10 && o.t < 12 && first == null && o[key] < -1.5) first = o.t - 10;
        if ((o.t < 10 || (o.t > 13 && o.t < 24)) && o[key] < -1.5) falseB++;
      }
      return { rms: Math.sqrt(e / n), ms: first == null ? null : Math.round(first * 1000), falseB };
    };
    return { fus: ev('fus'), cam: ev('cam'), conf: hf.confidence, w: hf.imuWeight };
  };
  const rows = [], bad = [];
  for (const sh of [0, 1, 3, 6]) for (const sd of [3, 9]) {
    const r = run(sh, sd);
    rows.push(`${sh}:${r.fus.rms.toFixed(2)}/${r.cam.rms.toFixed(2)}`);
    if (r.fus.rms > r.cam.rms + 0.02 || r.fus.falseB > 0 || r.fus.ms == null || r.fus.ms > r.cam.ms + 20) bad.push(`sarsıntı ${sh} tohum ${sd}`);
  }
  const calm = run(0.3, 3), hard = run(6, 3);
  check('elde füzyon: hiçbir sarsıntıda kameradan kötü değil, yanlış fren yok', bad.length === 0, `RMS füzyon/kamera (m/s², sarsıntı m/s²) ${rows.join(' ')} ${bad.join(', ')}`);
  check('elde füzyon: sakin tutuşta ivmeölçer yardımı', calm.fus.rms < 0.9 * calm.cam.rms && calm.w > 0.3,
    `RMS ${calm.fus.rms.toFixed(2)} / ${calm.cam.rms.toFixed(2)}, fren ${calm.fus.ms}/${calm.cam.ms} ms, ileri yön güveni ${calm.conf.toFixed(2)}`);
  check('elde füzyon: çok sarsıntıda ivmeölçer devreden çıkar', hard.w < 0.15 && Math.abs(hard.fus.rms - hard.cam.rms) < 0.05, `ağırlık ${hard.w.toFixed(2)}`);
}

// ---------- otomatik kamera: yerleşim sınırları, yapay zekâ ağı rakam olmayanı reddeder ----------
{
  const g = clampG({ dx: -30, dy: 9, r: 0.1 });
  check('kamera: öğrenilen yerleşim sınırlı', g.dx === -11.5 && g.dy === 1.6 && g.r === 1.9 && clampG(DEFAULT_G).dx === DEFAULT_G.dx, JSON.stringify(g));
  // rastgele leke / dolu kare / yatay çizgi rakam sayılmamalı
  let seed = 11;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const vecs = [new Float32Array(240).fill(1), Float32Array.from({ length: 240 }, () => (rnd() > 0.5 ? 1 : 0)), Float32Array.from({ length: 240 }, (_, i) => ((i / 12 | 0) % 20 === 10 ? 1 : 0))];
  const acc = vecs.map((v) => decideGlyph(v, {})).filter((r) => r.conf > 0.5).length;
  check('kamera: yapay zekâ rakam olmayanı reddediyor', acc === 0, `${acc}/${vecs.length} kabul`);
}

// ---------- düşük hız: devir ve ses seviyesi gerçekçi ----------
{
  const sr = 48000;
  const lvl = (rpm, load) => {
    const d = new EngineDSP(sr);
    d.set({ engine: 'v8', on: true, volume: 1, rpm, load, limiter: false, pops: 0 });
    d.rpm = rpm; d.on = 1; d.load = load; d.vol = 1;
    const L = new Float32Array(sr), R = new Float32Array(sr);
    for (let i = 0; i < L.length; i += 128) d.process(L.subarray(i, i + 128), R.subarray(i, i + 128));
    let e = 0, hp = 0, prev = 0; const k = Math.exp(-2 * Math.PI * 300 / sr);
    for (let i = sr / 2; i < L.length; i++) { hp = k * (hp + L[i] - prev); prev = L[i]; e += hp * hp; }
    return 10 * Math.log10(e / (sr / 2) + 1e-12);
  };
  const at = (kmh, a) => { const e = new VirtualEngine(engineById('v8')); let r; const l = estimateLoad(a, kmh / 3.6); for (let i = 0; i < 400; i++) r = e.update(1 / 60, kmh, l); return r; };
  const c30 = at(30, 0), c50 = at(50, 0), c100 = at(100, 0), g20 = at(20, 1), w30 = at(30, 4), w100 = at(100, 2.2);
  const ref = lvl(w100.rpm, w100.load), dB = (r) => lvl(r.rpm, r.load) - ref;
  const q30 = dB(c30), q20 = dB(g20), q100 = dB(c100);
  const idle = at(0, 0), q0 = dB(idle);
  check('düşük hız: seyirde düşük devir; rölanti ve seyir duyulur, tam gaz bağırmaz', c30.rpm < 1700 && c50.rpm < 2000 && c100.rpm < 3200 && w30.rpm > 4000 && q0 > -15 && q0 < -8 && q30 > -14 && q30 < -6 && q20 < -3 && q100 < -4 && dB(w30) > -3,
    `rölanti ${q0.toFixed(0)} dB · seyir 30/50/100 km/s: ${Math.round(c30.rpm)}/${Math.round(c50.rpm)}/${Math.round(c100.rpm)} dev/dk, ses ${q30.toFixed(0)}/${dB(c50).toFixed(0)}/${q100.toFixed(0)} dB · 20 km/s 1 m/s²: ${Math.round(g20.rpm)} dev/dk ${q20.toFixed(0)} dB · 30 km/s tam gaz ${Math.round(w30.rpm)} dev/dk ${dB(w30).toFixed(0)} dB (tam gaza göre)`);
}

// ---------- kamera yok, telefon elde: GPS + ivmeölçer ----------
// 40 sn sürüş (gaz, üç fren, viraj), 1 Hz Doppler GPS (0,3 sn gecikmeli, σ 0,15/0,3 m/s; "bozuk"
// senaryoda ölçümlerin %4'ü 3-7 m/s sapar). Eski yöntem: GPS hız farkının üstel ortalaması.
function gpsHandRun({ SHAKE = 1, seed = 3, sigG = 0.15, outl = true, T = 40, imu = true } = {}) {
  let s0 = seed;
  const rnd = () => ((s0 = (s0 * 16807) % 2147483647) / 2147483647);
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  const qmul = (a, b) => [a[0]*b[0]-a[1]*b[1]-a[2]*b[2]-a[3]*b[3], a[0]*b[1]+a[1]*b[0]+a[2]*b[3]-a[3]*b[2], a[0]*b[2]-a[1]*b[3]+a[2]*b[0]+a[3]*b[1], a[0]*b[3]+a[1]*b[2]-a[2]*b[1]+a[3]*b[0]];
  const qaxis = (ax, ang) => { const s = Math.sin(ang / 2); return [Math.cos(ang / 2), ax[0] * s, ax[1] * s, ax[2] * s]; };
  const qconj = (q) => [q[0], -q[1], -q[2], -q[3]];
  const qrot = (q, v) => qmul(qmul(q, [0, ...v]), qconj(q)).slice(1);
  const ROTAMP = (15 * Math.PI) / 180;
  const prof = (t) => t < 2 ? 0 : t < 6 ? 2.5 : t < 10 ? 0.3 * Math.sin(t) : t < 12 ? -4 : t < 15 ? 0 : t < 20 ? 0.6 * (Math.sin(t * 1.3) > 0 ? 1 : 0) : t < 24 ? 1.8 : t < 26 ? -2.5 : t < 30 ? 0.2 * Math.sin(t * 2) : t < 33 ? 3 : t < 34.5 ? -5 : 0;
  const yawRate = (t) => (t > 15 && t < 22 ? 0.25 : 0);
  const hand = [0, 1, 2].map(() => Array.from({ length: 8 }, () => ({ f: 0.4 + rnd() * 7, ph: rnd() * 6.28, a: 0 })));
  for (const ax of hand) { let s = 0; for (const c of ax) { c.a = gauss(); s += c.a * c.a; } for (const c of ax) c.a *= SHAKE / Math.sqrt(s / 2); }
  const handAcc = (t) => hand.map((ax) => ax.reduce((s, c) => s + c.a * Math.sin(2 * Math.PI * c.f * t + c.ph), 0));
  const rots = [0, 1, 2].map(() => Array.from({ length: 5 }, () => ({ f: 0.2 + rnd() * 2.5, ph: rnd() * 6.28, a: (gauss() * ROTAMP) / 2 })));
  const rotAng = (t) => rots.map((ax) => ax.reduce((s, c) => s + c.a * Math.sin(2 * Math.PI * c.f * t + c.ph), 0));
  const dt = 0.01, hf = new HandheldFusion();
  
  let v = 3, psi = 0.4;
  const gb = [0.01, -0.008, 0.012], ab = [0.08, -0.05, 0.1];
  const base = qmul(qaxis([0, 0, 1], -0.6), qaxis([1, 0, 0], (70 * Math.PI) / 180));
  const phoneQ = (t, ps) => { const r = rotAng(t); return qmul(qaxis([0, 0, 1], ps), qmul(base, qmul(qaxis([1, 0, 0], r[0]), qmul(qaxis([0, 1, 0], r[1]), qaxis([0, 0, 1], r[2]))))); };
  let nextGps = 1, prevQ = phoneQ(0, psi);
  const hist = [], out = [];
  let aOld = 0, gPrev = null;
  const LAT = 0.3;
  for (let i = 0; i * dt < T; i++) {
    const t = i * dt, a = prof(t);
    v = Math.max(0, v + a * dt); psi += yawRate(t) * dt; hist.push([t, v]);
    const q = phoneQ(t + dt, psi + yawRate(t) * dt);
    const w = qmul(qconj(prevQ), q.map((x, k) => (x - prevQ[k]) / dt)).slice(1).map((x) => 2 * x);
    const qq = prevQ; prevQ = q;
    const fwdE = [Math.cos(psi), Math.sin(psi), 0], latE = [-Math.sin(psi), Math.cos(psi), 0], h = handAcc(t);
    const aE = [0, 1, 2].map((k) => fwdE[k] * a + latE[k] * v * yawRate(t) + h[k] + (k === 2 ? 9.81 : 0));
    if (imu) hf.motion(t, w.map((x, k) => x + gb[k] + gauss() * 0.01), qrot(qconj(qq), aE).map((x, k) => x + ab[k] + gauss() * 0.05), dt);
    if (t >= nextGps) {
      nextGps += 1;
      const tm = t - LAT;
      let vg = hist.find((x) => x[0] >= tm)[1] + gauss() * sigG;
      if (outl && rnd() < 0.04) { const o = (rnd() > 0.5 ? 1 : -1) * (3 + 4 * rnd()); vg += o; }   // bozuk ölçüm
      hf.gps(t, Math.max(0, vg), 90 - (psi * 180) / Math.PI, 8, true, tm);
      // eski yöntem (uygulamadaki S.aGps)
      if (gPrev) aOld += (Math.max(-8, Math.min(8, (vg - gPrev[1]) / (t - gPrev[0]))) - aOld) * 0.5;
      gPrev = [t, vg];
    }
    hf.advance(t);
    out.push({ t, a, old: aOld, fus: hf.accel(t, null, 0) ?? 0 });
  }
  const ev = (key) => {
    let e = 0, n = 0, falseB = 0; const br = {};
    for (const o of out) {
      if (o.t < 8) continue;
      e += (o[key] - o.a) ** 2; n++;
      for (const [t0, t1] of [[10, 12], [24, 26], [33, 34.5]]) if (o.t >= t0 && o.t < t1 + 1 && br[t0] == null && o[key] < -1.5) br[t0] = Math.round((o.t - t0) * 1000);
      if (((o.t > 14 && o.t < 24) || (o.t > 28 && o.t < 33)) && o[key] < -1.5) falseB++;
    }
    return { rms: +Math.sqrt(e / n).toFixed(3), brake: Object.values(br), falseB };
  };
  return { old: ev('old'), fus: ev('fus'), w: hf.gpsWeight, conf: hf.confidence };
}
{
  const T = {};
  for (const outl of [false, true]) for (const SHAKE of [0, 1, 3, 6]) {
    let f = 0, o = 0, fb = 0, ob = 0, det = 0, lat = 0, n = 0;
    for (const seed of [3, 9, 17, 23]) for (const sigG of [0.15, 0.3]) {
      const r = gpsHandRun({ SHAKE, seed, sigG, outl });
      f += r.fus.rms; o += r.old.rms; fb += r.fus.falseB; ob += r.old.falseB; n++;
      det += r.fus.brake.length; lat += r.fus.brake.reduce((s, x) => s + x, 0);
    }
    T[`${outl ? 'b' : 't'}${SHAKE}`] = { f: f / n, o: o / n, fb, ob, det: det / (3 * n), lat: det ? lat / det : null };
  }
  const row = (k) => `${T[k].f.toFixed(2)}/${T[k].o.toFixed(2)}`;
  check('elde GPS+ivmeölçer: sakin tutuşta GPS\'ten çok daha iyi', T.t0.f < 0.7 * T.t0.o && T.b0.f < 0.7 * T.b0.o && T.t0.lat < 800,
    `RMS füzyon/eski m/s²: temiz ${row('t0')}, bozuk GPS ${row('b0')}; fren algılama ${Math.round(T.t0.lat)} ms`);
  const worse = Object.keys(T).filter((k) => T[k].f > T[k].o + 0.15);   // çok sarsıntıda ikisi de yalnız GPS: eşit sayılır
  check('elde GPS+ivmeölçer: hiçbir sarsıntıda eski yöntemden kötü değil', worse.length === 0,
    Object.keys(T).map((k) => `${k}:${row(k)}`).join(' ') + (worse.length ? ' KÖTÜ ' + worse.join(',') : ''));
  const fbBad = Object.keys(T).filter((k) => T[k].fb > T[k].ob * 1.5 + 50);
  check('elde GPS+ivmeölçer: sahte fren eski yöntemden fazla değil (temiz GPS\'te hiç yok)', fbBad.length === 0 && T.t0.fb + T.t1.fb + T.t3.fb + T.t6.fb + T.b0.fb === 0,
    Object.keys(T).map((k) => `${k}:${T[k].fb}/${T[k].ob}`).join(' '));
}

// ---------- GPS ivmesi (kamerasız, ivmeölçersiz): tek bozuk ölçüm ve gerçek fren ----------
{
  const run = (vf) => {
    const hf = new HandheldFusion(), out = [];
    for (let i = 0; i < 30; i++) { hf.gps(i + 0.3, vf(i), null, 8, true, i); out.push(hf.gpsAccel(i + 0.3) ?? 0); }
    return out;
  };
  const spike = run((i) => 20 + (i === 15 ? -6 : 0));
  const after = Math.max(...spike.slice(17).map(Math.abs)), worst = Math.min(...spike);
  const brake = run((i) => (i < 15 ? 20 : Math.max(0, 20 - 5 * (i - 14))));
  const kf = new GpsAccel();
  for (let i = 0; i < 15; i++) kf.update(i, i < 12 ? 15 : 15 - 4 * (i - 11), 0.3);
  check('GPS ivmesi: tek bozuk ölçüm bir ölçümde söner, gerçek fren hemen görünür', after < 0.2 && worst > -2.2 && brake[15] < -1.5 && brake[16] < -3.5 && brake[17] < -4.2 && kf.a < -3,
    `6 m/s sıçrama: en çok ${worst.toFixed(1)} m/s², 2 ölçüm sonra ${after.toFixed(2)}; 5 m/s² fren: ${brake[15].toFixed(1)}, ${brake[16].toFixed(1)}, ${brake[17].toFixed(1)} m/s²; Kalman ${kf.a.toFixed(1)}`);
}

// Gerçek egzoz kayıtları (sounds/engines.json): banka tutarlı, darbe hızı devri izliyor, ses temiz
{
  const SR = 48000;
  const ix = JSON.parse(readFileSync(new URL('../sounds/engines.json', import.meta.url)));
  const loadBank = (id) => {
    const j = ix[id], b = readFileSync(new URL('../sounds/' + j.file, import.meta.url));
    const n = (b.length - 44) / 2, src = new Float32Array(n);
    for (let i = 0; i < n; i++) src[i] = b.readInt16LE(44 + 2 * i) / 32768;
    const k = SR / j.sr, out = new Float32Array(Math.floor(n * k));
    for (let i = 0; i < out.length; i++) {
      const x = i / k, i0 = x | 0, f = x - i0;
      out[i] = src[i0] * (1 - f) + src[Math.min(n - 1, i0 + 1)] * f;
    }
    return { id, data: out, marks: j.marks.map((m) => Math.round(m * k)), rpm: j.rpm };
  };
  const rms = (x) => Math.sqrt(x.reduce((a, v) => a + v * v, 0) / x.length);
  for (const p of ENGINES.filter((e) => e.type !== 'jet')) {
    const j = ix[p.id];
    if (!j) { check(`gerçek kayıt ${p.id}`, false, 'bankada yok'); continue; }
    const per = j.marks.slice(1).map((m, i) => m - j.marks[i]);
    const mean = per.reduce((a, v) => a + v, 0) / per.length;
    const spread = Math.max(...per.map((v) => Math.abs(v / mean - 1)));
    check(`gerçek kayıt ${p.id}: periyot işaretleri`, j.marks.length > 100 && spread < 0.12 && j.credit && j.credit.license === 'CC BY 3.0',
      `${j.marks.length} darbe, sapma ±%${(spread * 100).toFixed(1)}, ${j.credit.author}`);
    const b = loadBank(p.id), srcRpm = b.rpm || p.idle;
    // darbe hızı: saniyedeki darbe sayısı = devir / kayıt devri × kayıttaki darbe hızı
    // (rölanti civarında kayıttaki doğal düzensizlik korunur: ±%5; yüksek devirde ±%1)
    const errs = [];
    for (const f of [0.7, 1, 2.5, 4, 6]) {
      const v = new RealVoice(b.data, b.marks, srcRpm, SR, p.idle);
      for (let i = 0; i < SR * 2; i++) v.sample(srcRpm * f);
      errs.push(Math.abs(v.n / 2 / ((j.sr / mean) * f) - 1));
    }
    check(`gerçek kayıt ${p.id}: darbe hızı devri izliyor`, Math.max(...errs.slice(0, 2)) < 0.05 && Math.max(...errs.slice(2)) < 0.01, errs.map((e) => '%' + (e * 100).toFixed(1)).join(' '));
    // motor yolunda: NaN yok, tepe < 1, rölanti < seyir < tam gaz
    const d = new EngineDSP(SR);
    d.set({ realBank: b }); d.set({ engine: p.id, on: true, volume: 0.8, pops: 0 });
    const run = (rpm, load, sec) => {
      d.set({ rpm, load }); const L = new Float32Array(SR * sec), R = new Float32Array(SR * sec);
      for (let i = 0; i < L.length; i += 128) d.process(L.subarray(i, i + 128), R.subarray(i, i + 128));
      return L.subarray(SR);
    };
    const a = run(p.idle, 0.05, 2), c = run(2500, 0.2, 2), w = run(6000, 1, 2);
    const all = [a, c, w].flatMap((x) => Array.from(x));
    let bad = false, pk = 0;
    for (const v of all) { if (!Number.isFinite(v)) bad = true; else if (Math.abs(v) > pk) pk = Math.abs(v); }
    const dB = (x) => 20 * Math.log10(rms(x));
    check(`gerçek kayıt ${p.id}: temiz ve dinamik`, !bad && pk < 0.98 && dB(a) < dB(c) - 2 && dB(c) < dB(w) - 4 && d.real != null,
      `rölanti ${dB(a).toFixed(1)} / seyir ${dB(c).toFixed(1)} / tam gaz ${dB(w).toFixed(1)} dB, tepe ${pk.toFixed(2)}`);
  }
}

// ---------- gaz: halkadan (yokuş aşağı gaz yok) ve yumuşak geçiş ----------
{
  // %6 yokuş aşağı, gazsız: araç hızlanır; ivmeden tahmin "gaz" sanar, halka ŞARJ/boş der
  const v = 50 / 3.6, aDown = 9.81 * 0.06 - resistForce(v, 0) / (totalMass() * SPEC.rotInertia);
  const accelGuess = estimateLoad(aDown, v, 0);
  const coast = ringLoad(0, 0, v), regen = ringLoad(0, 0.08, v), cruise = ringLoad(0.08, 0, v);
  const full = ringLoad(1, 0, 100 / 3.6);
  check('gaz: halkadan, yokuş aşağı gaz yok', accelGuess > 0.05 && coast === 0 && regen < 0 && cruise > 0.05 && cruise < 0.4 && full > 0.85,
    `ivme tahmini ${accelGuess.toFixed(2)} → halka boş ${coast}, ŞARJ %8 ${regen.toFixed(2)}, GÜÇ %8 ${cruise.toFixed(2)}, tam ${full.toFixed(2)}`);
  // hafif gaz (hız 5-10 km/s artışı): devir ve ses birden fırlamaz
  const e = new VirtualEngine(engineById('v8'));
  for (let i = 0; i < 300; i++) e.update(1 / 60, 40, 0.03);
  const r0 = e.rpm;
  let maxRate = 0, t90 = null, prev = e.rpm;
  const tgt = (() => { const q = new VirtualEngine(engineById('v8')); let r; for (let i = 0; i < 600; i++) r = q.update(1 / 60, 40, 0.35); return r; })();
  for (let i = 1; i <= 180; i++) {
    const r = e.update(1 / 60, 40, 0.35);
    maxRate = Math.max(maxRate, (r.rpm - prev) * 60); prev = r.rpm;
    if (t90 == null && r.rpm - r0 > 0.9 * (tgt.rpm - r0)) t90 = i / 60;
  }
  // ayak kalkınca (frene geçiş): ses hemen kesilir, devir hemen düşmeye başlar
  const rA = e.rpm, lA = e.audioLoad, lo = (() => { const q = new VirtualEngine(engineById('v8')); let r; for (let i = 0; i < 600; i++) r = q.update(1 / 60, 40, 0); return r.rpm; })();
  let s90 = null, r50 = null;
  for (let i = 1; i <= 120; i++) {
    const r = e.update(1 / 60, 40, -0.2);
    if (s90 == null && r.load < 0.1 * lA) s90 = i / 60;
    if (r50 == null && rA - r.rpm > 0.5 * (rA - lo)) r50 = i / 60;
  }
  check('gaz: sürücüyle eş zamanlı, ani sıçrama yok', maxRate <= 8100 && t90 > 0.15 && t90 < 0.45 && s90 < 0.15 && r50 < 0.3,
    `bas: ${Math.round(r0)} → ${Math.round(tgt.rpm)} dev/dk, %90'a ${t90 && t90.toFixed(2)} sn, en hızlı ${Math.round(maxRate)} dev/dk/sn · bırak: ses %90 ${s90 && s90.toFixed(2)} sn, devir yarıya ${r50 && r50.toFixed(2)} sn`);
}

// sürüm: koddaki sürüm sunucudaki version.json ile aynı olmalı (telefon güncel mi, bununla anlaşılır)
{
  const fs = await import('fs');
  let vj = null, vc = null;
  try { vj = JSON.parse(fs.readFileSync(new URL('../version.json', import.meta.url))).v; } catch (_) {}
  try { vc = (await import('../js/version.js')).VERSION; } catch (_) {}
  check('sürüm: kod ile version.json aynı', vj != null && vj === vc, `kod ${vc}, version.json ${vj}`);
}

console.log(fails ? `\n${fails} test başarısız` : '\nTüm testler geçti');
process.exit(fails ? 1 : 0);
