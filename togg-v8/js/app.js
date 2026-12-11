import { SPEC, ENGINE, estimateLoad, simulateAccel, VirtualEngine, maxTractiveForce } from './vehicle.js';
import { SpeedFusion, AxisLearner, GradeEstimator, haversine } from './fusion.js';
import { EngineAudio } from './audio.js';
import { mixdown, slicePops, saveFile, loadFile } from './pops.js';

const $ = (id) => document.getElementById(id);
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const now = () => performance.now() / 1000;

// ---------- durum ----------
const audio = new EngineAudio();
const engine = new VirtualEngine();
const fusion = new SpeedFusion();
const axis = new AxisLearner();
const grade = new GradeEstimator();

const S = {
  running: false,
  mode: 'drive',          // 'drive' | 'garage'
  imuT: -1e9,             // son ivmeölçer olayı
  aF: 0,                  // süzülmüş ileri ivme
  gLP: null,              // acceleration yoksa yerçekimi alçak geçiren
  lastMotion: 0,
  still: [],              // durağanlık için |a| geçmişi
  gps: null,              // {t, v, acc}
  aGps: 0,
  lastPos: null,
  k: 1,                   // gösterge / gerçek hız oranı (ayardan)
  aPrev: 0,
  jerk: 0,                // ivme değişim hızı (gaz tepkisi için ileri tahmin)
  thr: 0,                 // garaj pedalı
  gv: 0,                  // garaj hızı m/s
  load: 0,
  rpm: ENGINE.idle,
  kmh: 0,
  limiter: false,
  wake: null,
  vol: 0.8,
  pops: 0.85,
  geoId: null,
};

try {
  const v = parseFloat(localStorage.getItem('togg-v8-vol'));
  if (v >= 0 && v <= 1) S.vol = v;
} catch (_) {}
try {
  const v = parseFloat(localStorage.getItem('togg-v8-pops'));
  if (v >= 0 && v <= 1) S.pops = v;
} catch (_) {}
try {
  const v = parseFloat(localStorage.getItem('togg-v8-k'));
  if (v >= 1 && v <= 1.1) S.k = v;
} catch (_) {}
$('vol').value = Math.round(S.vol * 100);
$('pops').value = Math.round(S.pops * 100);

// ---------- araç bilgisi ----------
$('spec').innerHTML = [
  ['Model', SPEC.model],
  ['Güç / tork', `${SPEC.powerW / 1000} kW / ${SPEC.torqueNm} Nm`],
  ['Kütle (sürücüyle)', `${SPEC.massKg + SPEC.occupantKg} kg`],
  ['0-100 km/s (model)', '7,7 sn'],
  ['Azami hız / kesici', `${SPEC.topSpeedKmh} km/s / ${ENGINE.limiter} rpm`],
  ['Cd · lastik', `${SPEC.cd} · 235/50 R19`],
  ['Sanal motor', 'Crossplane V8, ateşleme 1-8-7-2-6-5-4-3'],
].map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join('');

function msg(t, err = false) {
  const m = $('msg');
  m.textContent = t;
  m.classList.toggle('err', err);
}
const chipState = {};
function chip(id, text, cls = '') {
  const key = text + '|' + cls;
  if (chipState[id] === key) return; // her karede DOM'a dokunma
  chipState[id] = key;
  const c = $(id);
  c.textContent = text;
  c.className = 'chip ' + cls;
}

// ---------- ivmeölçer ----------
function onMotion(e) {
  const t = now();
  const dt = S.lastMotion ? t - S.lastMotion : 0;
  S.lastMotion = t;
  const g = e.accelerationIncludingGravity;
  const a = e.acceleration;
  if (!g || g.x == null) return;
  const aig = [g.x, g.y, g.z];
  let lin, grav;
  if (a && a.x != null) {
    lin = [a.x, a.y, a.z];
    grav = [aig[0] - lin[0], aig[1] - lin[1], aig[2] - lin[2]];
  } else {
    if (!S.gLP) S.gLP = aig.slice();
    const k = dt > 0 ? 1 - Math.exp(-dt / 1.5) : 0;
    for (let i = 0; i < 3; i++) S.gLP[i] += (aig[i] - S.gLP[i]) * k;
    grav = S.gLP;
    lin = [aig[0] - grav[0], aig[1] - grav[1], aig[2] - grav[2]];
  }
  S.imuT = t;
  axis.setGravity(grav, t);
  axis.addAccel(lin);
  const af = axis.forwardAccel(lin);
  if (S.mode === 'drive') fusion.predict(af, dt, t);
  // ~4 Hz alçak geçiren (titreşim/yol pürüzü)
  const kf = dt > 0 ? 1 - Math.exp(-dt / 0.04) : 1;
  S.aF += (af - S.aF) * kf;
  // ivme değişim hızı: gaza basma / bırakma anını süzgeç gecikmesinden önce yakalar
  if (dt > 0 && dt < 0.2) {
    const j = clamp((S.aF - S.aPrev) / dt, -40, 40);
    S.jerk += (j - S.jerk) * (1 - Math.exp(-dt / 0.06));
  }
  S.aPrev = S.aF;

  // durağanlık: 1 sn boyunca çok düşük titreşim + GPS yavaş
  const mag = Math.hypot(lin[0], lin[1], lin[2]);
  S.still.push([t, mag]);
  while (S.still.length && t - S.still[0][0] > 1) S.still.shift();
}

function isStationary(t) {
  if (S.still.length < 20) return false;
  let m = 0, m2 = 0;
  for (const [, x] of S.still) { m += x; m2 += x * x; }
  const n = S.still.length;
  const sd = Math.sqrt(Math.max(0, m2 / n - (m / n) ** 2));
  const gpsSlow = S.gps && t - S.gps.t < 3 ? S.gps.v < 0.6 : true;
  return sd < 0.06 && m / n < 0.18 && gpsSlow && fusion.v < 2;
}

// ---------- GPS ----------
function onPos(p) {
  const c = p.coords;
  const t = now() - Math.max(0, (Date.now() - p.timestamp) / 1000);
  if (c.accuracy > 50) {
    chip('cGps', `GPS zayıf ±${Math.round(c.accuracy)} m`, 'warn');
    return;
  }
  let v = c.speed;
  if (S.lastPos) {
    const d = haversine(S.lastPos.lat, S.lastPos.lon, c.latitude, c.longitude);
    const dtp = t - S.lastPos.t;
    if ((v == null || Number.isNaN(v)) && dtp > 0.3) v = d / dtp;
    grade.push(d, c.altitude, c.altitudeAccuracy);
  }
  S.lastPos = { lat: c.latitude, lon: c.longitude, t };
  if (v == null || Number.isNaN(v) || v < 0) return;
  const tMeas = t - 0.25; // alıcı hız gecikmesi
  if (S.gps && t - S.gps.t > 0.2) {
    const ad = (v - S.gps.v) / (t - S.gps.t);
    S.aGps += (clamp(ad, -8, 8) - S.aGps) * 0.5;
  }
  S.gps = { t, v, acc: c.accuracy };
  const sigma = clamp(0.25 + c.accuracy / 40, 0.3, 2);
  if (S.mode === 'drive') {
    fusion.update(v, sigma, tMeas);
    axis.addGps(tMeas, v);
  }
  chip('cGps', `GPS ±${Math.round(c.accuracy)} m`, 'ok');
}

function onGeoErr(err) {
  chip('cGps', 'GPS izni yok', 'warn');
  msg('Konum izni verilmedi: hız yalnızca ivmeölçerle tahmin edilir, zamanla kayabilir. ' + (err.message || ''), true);
}

// ---------- gösterge farkı ----------
// Araç göstergeleri gerçek hızdan biraz yüksek gösterir; telefondaki hız ve
// 185 km/s kesicisi göstergeyle aynı olsun diye kullanıcı ayarlar.
function showK() {
  $('kOut').textContent = `+${((S.k - 1) * 100).toFixed(1).replace('.', ',')} %`;
}
$('kAdj').value = Math.round((S.k - 1) * 1000);
showK();
$('kAdj').oninput = (e) => {
  S.k = 1 + e.target.value / 1000;
  showK();
  try { localStorage.setItem('togg-v8-k', String(S.k)); } catch (_) {}
};

// ---------- başlat / durdur ----------
async function requestSensors() {
  // iOS 13+: hareket izni kullanıcı dokunuşuyla istenmeli
  const DM = window.DeviceMotionEvent;
  if (DM && typeof DM.requestPermission === 'function') {
    try {
      const r = await DM.requestPermission();
      if (r !== 'granted') throw new Error('reddedildi');
      window.addEventListener('devicemotion', onMotion);
    } catch (e) {
      chip('cImu', 'Sensör izni yok', 'warn');
    }
  } else window.addEventListener('devicemotion', onMotion);
  if ('geolocation' in navigator && S.geoId == null) {
    S.geoId = navigator.geolocation.watchPosition(onPos, onGeoErr, {
      enableHighAccuracy: true,
      maximumAge: 0,
      timeout: 15000,
    });
    chip('cGps', 'GPS aranıyor…', 'warn');
  }
}

async function keepAwake() {
  try {
    if ('wakeLock' in navigator && !S.wake) {
      S.wake = await navigator.wakeLock.request('screen');
      S.wake.addEventListener('release', () => (S.wake = null));
    }
  } catch (_) {}
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && S.running) keepAwake();
});

$('start').onclick = async () => {
  if (!S.running) {
    try {
      await audio.start();
    } catch (e) {
      msg('Ses başlatılamadı: ' + e.message, true);
      return;
    }
    await requestSensors();
    if (!popsLoaded) restorePops();
    keepAwake();
    S.running = true;
    audio.send({ on: true, volume: S.vol, pops: S.pops });
    $('start').textContent = 'Motoru durdur';
    $('start').classList.add('on');
    msg(S.mode === 'garage' ? 'Garaj modu: pedala basılı tut.' : 'Motor çalışıyor. Sürüşe başla; yön öğrenme ilk hızlanmalarda tamamlanır.');
  } else {
    S.running = false;
    audio.send({ on: false });
    $('start').textContent = 'Motoru çalıştır';
    $('start').classList.remove('on');
    if (S.wake) S.wake.release().catch(() => {});
  }
};

$('vol').oninput = (e) => {
  S.vol = e.target.value / 100;
  audio.send({ volume: S.vol });
  try { localStorage.setItem('togg-v8-vol', String(S.vol)); } catch (_) {}
};

$('pops').oninput = (e) => {
  S.pops = e.target.value / 100;
  audio.send({ pops: S.pops });
  try { localStorage.setItem('togg-v8-pops', String(S.pops)); } catch (_) {}
};

// ---------- gerçek patlama kayıtları ----------
// Varsayılan: Freesound'dan CC0 ralli anti-lag / egzoz patlaması kayıtları
// (sounds/pops.wav + pops.json, tools/build_pops.py ile üretildi).
// Kullanıcı kendi kaydını yüklerse o kullanılır.
let popsLoaded = false;
const DEFAULT_MSG = 'Gerçek ralli anti-lag ve egzoz patlaması kayıtları kullanılıyor. İstersen kendi kaydını (ses ya da video) yükle.';

async function useDefaultPops() {
  await audio.start();
  const [ix, wav] = await Promise.all([
    fetch(new URL('../sounds/pops.json', import.meta.url)).then((r) => r.json()),
    fetch(new URL('../sounds/pops.wav', import.meta.url)).then((r) => r.arrayBuffer()),
  ]);
  const dec = await audio.ctx.decodeAudioData(wav);
  const data = dec.getChannelData(0), k = dec.sampleRate / ix.sr;
  const cut = (list) => list.map(([a, n]) => data.slice(Math.round(a * k), Math.round((a + n) * k)));
  audio.send({ samples: cut(ix.crack), booms: cut(ix.boom) });
  popsLoaded = true;
  $('popMsg').textContent = DEFAULT_MSG;
  $('popReset').hidden = true;
}

async function usePopRecording(buf, name) {
  await audio.start(); // çözümleme için ses bağlamı gerekir (motor kapalıysa sessiz kalır)
  const decoded = await audio.ctx.decodeAudioData(buf.slice(0));
  const ch = [];
  for (let i = 0; i < decoded.numberOfChannels; i++) ch.push(decoded.getChannelData(i));
  const slices = slicePops(mixdown(ch), decoded.sampleRate);
  if (!slices.length) throw new Error('kayıtta belirgin patlama bulunamadı');
  audio.send({ samples: slices, booms: [] });
  popsLoaded = true;
  $('popMsg').textContent = `${slices.length} patlama senin kaydından yüklendi (${name}). Gaz kesince bunlar çalınır.`;
  $('popReset').hidden = false;
  return slices.length;
}

async function restorePops() {
  const rec = await loadFile('pops');
  try {
    if (rec) await usePopRecording(rec.buf, rec.name);
    else await useDefaultPops();
  } catch (err) {
    if (rec) {
      try { await useDefaultPops(); } catch (_) {}
    } else $('popMsg').textContent = 'Patlama kayıtları yüklenemedi, sentetik patlamalar kullanılıyor.';
  }
}

loadFile('pops').then((rec) => {
  if (!rec || popsLoaded) return;
  $('popMsg').textContent = `Kendi kaydın (${rec.name}) motor çalışınca yüklenir.`;
  $('popReset').hidden = false;
});

$('popFile').onchange = async (e) => {
  const f = e.target.files && e.target.files[0];
  if (!f) return;
  $('popMsg').textContent = 'Kayıt işleniyor…';
  try {
    const buf = await f.arrayBuffer();
    await usePopRecording(buf, f.name);
    saveFile('pops', { name: f.name, buf });
  } catch (err) {
    $('popMsg').textContent = 'Kayıt kullanılamadı: ' + err.message;
  }
  e.target.value = '';
};

$('popReset').onclick = async () => {
  saveFile('pops', null);
  try {
    await useDefaultPops();
  } catch (_) {
    $('popMsg').textContent = 'Varsayılan kayıtlar yüklenemedi.';
  }
};

function setMode(m) {
  S.mode = m;
  $('mDrive').setAttribute('aria-pressed', m === 'drive');
  $('mGarage').setAttribute('aria-pressed', m === 'garage');
  $('pedal').classList.toggle('show', m === 'garage');
  S.gv = fusion.v;
  S.thr = 0;
}
$('mDrive').onclick = () => setMode('drive');
$('mGarage').onclick = () => setMode('garage');

// garaj pedalı: dikey konum = gaz miktarı
const pedal = $('pedal');
const pedalSet = (e) => {
  const r = pedal.getBoundingClientRect();
  S.thr = clamp(0.25 + 0.75 * ((r.bottom - e.clientY) / r.height) * 1.15, 0, 1);
};
pedal.addEventListener('pointerdown', (e) => {
  pedal.setPointerCapture(e.pointerId);
  pedalSet(e);
  e.preventDefault();
});
pedal.addEventListener('pointermove', (e) => {
  if (e.buttons || e.pointerType === 'touch') pedalSet(e);
});
const pedalUp = () => (S.thr = 0);
pedal.addEventListener('pointerup', pedalUp);
pedal.addEventListener('pointercancel', pedalUp);
pedal.addEventListener('lostpointercapture', pedalUp);

// ---------- ana döngü ----------
let lastT = now();
function tick() {
  const t = now();
  const dt = clamp(t - lastT, 0, 0.1);
  lastT = t;
  const imuLive = t - S.imuT < 0.5;

  let load, kmh;
  if (S.mode === 'garage') {
    const a = simulateAccel(S.thr, S.gv);
    S.gv = Math.max(0, S.gv + a * dt);
    kmh = S.gv * 3.6;
    load = S.thr > 0.02 ? S.thr : a < -0.3 ? -0.3 : 0;
  } else {
    if (!imuLive) fusion.predict(S.aGps, dt, t); // ivmeölçer yoksa GPS türevi
    if (imuLive && isStationary(t)) {
      fusion.zeroVelocity();
    }

    const v = fusion.v;
    // 70 ms ileri tahmin: süzgeç gecikmesini telafi eder, gaz tepkisi keskinleşir
    const aUse = imuLive ? S.aF - fusion.b + clamp(S.jerk, -15, 15) * 0.07 : S.aGps;
    load = estimateLoad(aUse, v, grade.grade);
    if (v < 0.5 && aUse < 0.4) load = 0;
    kmh = v * 3.6 * S.k;
  }

  // ani sıçramaları yumuşat (ama gaz tepkisini öldürmeden)
  const kl = 1 - Math.exp(-dt / (load > S.load ? 0.05 : 0.09));
  S.load += (load - S.load) * kl;
  S.kmh = kmh;

  const r = engine.update(dt, kmh, S.load);
  S.rpm = r.rpm;
  S.limiter = r.limiter;
  if (S.running) audio.send({ rpm: r.rpm, load: r.load, limiter: r.limiter });

  // durum çipleri
  if (S.mode === 'drive') {
    if (imuLive) {
      const conf = axis.confidence;
      chip('cImu', conf >= 1 ? 'Sensör kalibre' : `Sensör yön %${Math.round(conf * 100)}`, conf >= 1 ? 'ok' : 'warn');
    } else if (S.running) chip('cImu', 'Sensör yok (yalnız GPS)', 'warn');
  }
  draw();
  requestAnimationFrame(tick);
}

// ---------- göstergeler ----------
// Sabit kısım (zemin, çentikler, rakamlar) boyut değişince bir kez çizilir;
// her karede yalnız değer yayı, ibre ve dijital değer çizilir.
const DPR = Math.min(window.devicePixelRatio || 1, 2);
const dialCache = new WeakMap();

function dialBase(W, o) {
  const off = document.createElement('canvas');
  off.width = off.height = Math.round(W * DPR);
  const c = off.getContext('2d');
  c.setTransform(DPR, 0, 0, DPR, 0, 0);
  const cx = W / 2, cy = W / 2, R = W / 2 - 4;
  const a0 = Math.PI * 0.75, sweep = Math.PI * 1.5;
  const ang = (v) => a0 + sweep * clamp(v / o.max, 0, 1);
  const bg = c.createRadialGradient(cx, cy * 0.8, R * 0.1, cx, cy, R);
  bg.addColorStop(0, '#191e24');
  bg.addColorStop(1, '#0d1013');
  c.fillStyle = bg;
  c.beginPath(); c.arc(cx, cy, R, 0, Math.PI * 2); c.fill();
  c.strokeStyle = '#232a31'; c.lineWidth = 2; c.stroke();
  if (o.red != null) {
    c.strokeStyle = 'rgba(255,59,59,.85)';
    c.lineWidth = R * 0.06;
    c.beginPath(); c.arc(cx, cy, R * 0.9, ang(o.red), ang(o.max)); c.stroke();
  }
  c.font = `600 ${Math.round(R * 0.11)}px "Saira Semi Condensed", system-ui, sans-serif`;
  c.textAlign = 'center'; c.textBaseline = 'middle';
  for (let v = 0; v <= o.max + 1e-6; v += o.minor) {
    const major = Math.abs(v / o.major - Math.round(v / o.major)) < 1e-6;
    const a = ang(v), ca = Math.cos(a), sa = Math.sin(a);
    const r1 = R * 0.93, r0 = major ? R * 0.8 : R * 0.86;
    c.strokeStyle = o.red != null && v >= o.red ? '#ff6b6b' : major ? '#eef2f5' : '#5d6873';
    c.lineWidth = major ? Math.max(2, R * 0.018) : 1.2;
    c.beginPath(); c.moveTo(cx + ca * r0, cy + sa * r0); c.lineTo(cx + ca * r1, cy + sa * r1); c.stroke();
    if (major && (v / o.major) % (o.labelEvery || 1) === 0) {
      c.fillStyle = o.red != null && v >= o.red ? '#ff6b6b' : '#c9d1d9';
      c.fillText(o.label(v), cx + ca * R * 0.67, cy + sa * R * 0.67);
    }
  }
  return off;
}

function dial(cv, o) {
  const W = cv.clientWidth;
  if (!W) return;
  const px = Math.round(W * DPR);
  let cache = dialCache.get(cv);
  // web yazı tipi geç yüklenirse rakamlar doğru yazı tipiyle yeniden çizilsin
  const fontsReady = !document.fonts || document.fonts.status === 'loaded';
  if (!cache || cache.px !== px || cache.fonts !== fontsReady) {
    cv.width = cv.height = px;
    cache = { px, fonts: fontsReady, base: dialBase(W, o), last: '' };
    dialCache.set(cv, cache);
  }
  // değer değişmediyse hiç çizme
  const key = `${o.value.toFixed(o.max > 1000 ? 0 : 1)}|${o.digital}|${o.unit}|${o.flash}`;
  if (key === cache.last) return;
  cache.last = key;

  const c = cv.getContext('2d');
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.clearRect(0, 0, px, px);
  c.drawImage(cache.base, 0, 0);
  c.setTransform(DPR, 0, 0, DPR, 0, 0);
  const cx = W / 2, cy = W / 2, R = W / 2 - 4;
  const a0 = Math.PI * 0.75, sweep = Math.PI * 1.5;
  const a = a0 + sweep * clamp(o.value / o.max, 0, 1);

  c.strokeStyle = o.color;
  c.lineWidth = R * 0.025;
  c.beginPath(); c.arc(cx, cy, R * 0.97, a0, a); c.stroke();

  c.save();
  c.translate(cx, cy); c.rotate(a);
  c.fillStyle = '#ff3b3b';
  c.beginPath();
  c.moveTo(-R * 0.12, -R * 0.018); c.lineTo(R * 0.9, -R * 0.006); c.lineTo(R * 0.9, R * 0.006); c.lineTo(-R * 0.12, R * 0.018);
  c.closePath(); c.fill();
  c.restore();
  c.fillStyle = '#1b2026';
  c.beginPath(); c.arc(cx, cy, R * 0.09, 0, Math.PI * 2); c.fill();
  c.strokeStyle = '#39424c'; c.lineWidth = 2; c.stroke();

  c.textAlign = 'center'; c.textBaseline = 'alphabetic';
  c.fillStyle = o.flash ? '#ff3b3b' : '#eef2f5';
  c.font = `800 ${Math.round(R * 0.3)}px "Saira Semi Condensed", system-ui, sans-serif`;
  c.fillText(o.digital, cx, cy + R * 0.52);
  c.fillStyle = '#8b96a2';
  c.font = `400 ${Math.round(R * 0.1)}px "Saira Semi Condensed", system-ui, sans-serif`;
  c.fillText(o.unit, cx, cy + R * 0.68);
}

let lastBar = '';
function draw() {
  const flash = S.limiter && Math.floor(now() * 8) % 2 === 0;
  dial($('rpmDial'), {
    value: S.rpm, max: 9000, major: 1000, minor: 250, red: ENGINE.redline,
    label: (v) => String(v / 1000), color: '#ff8a3d',
    digital: String(Math.round(S.rpm / 10) * 10), unit: S.limiter ? 'KESİCİ' : 'dev/dk ×1000', flash,
  });
  dial($('spdDial'), {
    value: S.kmh, max: 220, major: 20, minor: 10, labelEvery: 2,
    label: (v) => String(v), color: '#5ec8e5',
    digital: String(Math.round(S.kmh)), unit: 'km/s',
  });
  const v = S.mode === 'garage' ? S.gv : fusion.v;
  // motor mili gücü (160 kW tepe); tekerdeki güç bunun ~%97'si
  const pk = Math.abs(S.load) * (maxTractiveForce(v) * Math.max(v, 0.5)) / SPEC.driveEff / 1000;
  const pw = clamp(S.load, 0, 1), rg = clamp(-S.load, 0, 1);
  const kw = Math.round(Math.min(pk, SPEC.powerW / 1000));
  const bar = `${(pw * 82).toFixed(1)}|${(rg * 18).toFixed(1)}|${kw}|${S.load >= 0}|${S.thr.toFixed(2)}`;
  if (bar === lastBar) return; // değişmediyse DOM'a dokunma
  lastBar = bar;
  $('powFill').style.width = pw * 82 + '%';
  $('regenFill').style.width = rg * 18 + '%';
  $('powTxt').textContent = S.load >= 0 ? `${kw} kW` : `şarj ${kw} kW`;
  $('pedalFill').style.height = S.thr * 100 + '%';
}

requestAnimationFrame(tick);
