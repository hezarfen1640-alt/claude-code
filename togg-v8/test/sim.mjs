// node test/sim.mjs  — araç modeli, sensör füzyonu ve ses motoru testleri
import { SPEC, simulateAccel, estimateLoad, VirtualEngine } from '../js/vehicle.js';
import { SpeedFusion, AxisLearner } from '../js/fusion.js';
import { EngineDSP } from '../js/engine-dsp.js';
import { CalibrationBot } from '../js/bot.js';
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
