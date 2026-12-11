import { SPEC, ENGINE, estimateLoad, simulateAccel, VirtualEngine, maxTractiveForce } from './vehicle.js';
import { SpeedFusion, AxisLearner, GradeEstimator, haversine } from './fusion.js';
import { EngineAudio } from './audio.js';
import { CalibrationBot } from './bot.js';
import { HizKadrani, IvmeKadrani } from './gauges.js';
import { ScreenCam } from './screencam.js';
import { CalibrationUI } from './camui.js';

const $ = (id) => document.getElementById(id);
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const now = () => performance.now() / 1000;
const G = 9.81;

// ---------- durum ----------
const audio = new EngineAudio();
const engine = new VirtualEngine();
const fusion = new SpeedFusion();
const axis = new AxisLearner();
const grade = new GradeEstimator();
const bot = new CalibrationBot();
// Togg ekranındaki ivme topu: ölçeği (dış halka kaç g) ve yönü bilinmiyor, GPS'le öğrenilir
const ballBot = new CalibrationBot({ minScale: 0.2, maxScale: 3, signed: true });
let botEpoch = axis.epoch;

const S = {
  running: false,
  mode: 'drive',          // 'drive' | 'garage'
  imuT: -1e9,             // son ivmeölçer olayı
  aF: 0,                  // süzülmüş, bot düzeltmeli ileri ivme
  aL: 0,                  // süzülmüş yanal ivme (sağ +)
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
  rpm: 0,
  kmh: 0,
  limiter: false,
  wake: null,
  vol: 0.8,
  pops: 0.85,
  geoId: null,
  // kadran animasyonu (yay)
  ball: { x: 0, y: 0, vx: 0, vy: 0 },
  kmhShown: 0,
  // kamera (Togg ekranı)
  cam: { spdT: -1e9, spd: null, ballT: -1e9, kSum: 0, kN: 0, kCam: null, learned: 0 },
};

const stored = (key, lo, hi) => {
  try {
    const v = parseFloat(localStorage.getItem(key));
    return v >= lo && v <= hi ? v : null;
  } catch (_) { return null; }
};
const save = (key, v) => { try { localStorage.setItem(key, String(v)); } catch (_) {} };
S.vol = stored('togg-v8-vol', 0, 1) ?? S.vol;
S.pops = stored('togg-v8-pops', 0, 1) ?? S.pops;
S.k = stored('togg-v8-k', 1, 1.1) ?? S.k;

const spdDial = new HizKadrani($('spdDial'), { max: 9000, red: ENGINE.redline });
const gDial = new IvmeKadrani($('gDial'));

let msgTimer = 0;
function msg(t, err = false, hold = 7) {
  const m = $('msg');
  m.textContent = t;
  m.classList.toggle('err', err);
  clearTimeout(msgTimer);
  if (t && hold) msgTimer = setTimeout(() => (m.textContent = ''), hold * 1000);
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

// ---------- kadran yerleşimi: ekrana sığdır, taşma yok ----------
const dialsEl = $('dials');
function layoutDials() {
  const w = dialsEl.clientWidth, h = dialsEl.clientHeight, gap = 14;
  const side = Math.min((w - gap) / 2, h);    // yan yana
  const stack = Math.min(w, (h - gap) / 2);   // üst üste
  const useStack = stack > side * 1.08;
  const d = Math.floor(clamp(useStack ? stack : side, 80, 460));
  dialsEl.classList.toggle('stack', useStack);
  dialsEl.style.setProperty('--d', d + 'px');
}
new ResizeObserver(layoutDials).observe(dialsEl);
layoutDials();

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
  if (axis.epoch !== botEpoch) { // telefon yeniden yerleştirildi: bot da baştan öğrenir
    botEpoch = axis.epoch;
    bot.reset();
  }
  const rawF = axis.forwardAccel(lin);
  const rawL = axis.lateralAccel(lin);
  bot.imu(t, rawF, rawL, dt);
  const af = bot.fwd(rawF);                 // bot düzeltmeli ileri ivme
  if (S.mode === 'drive') fusion.predict(af, dt, t);
  // titreşime göre ayarlanan alçak geçiren (bot.tune)
  const kf = dt > 0 ? 1 - Math.exp(-dt / bot.tune.tau) : 1;
  S.aF += (af - S.aF) * kf;
  S.aL += (bot.lat(rawL) - S.aL) * (dt > 0 ? 1 - Math.exp(-dt / 0.12) : 1);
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
    chip('cGps', `GPS ±${Math.round(c.accuracy)}`, 'warn');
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
    // bot ancak ileri eksen kabaca belliyken öğrenir
    if (axis.confidence > 0.4) bot.gps(tMeas, v, c.heading);
    if (now() - S.cam.ballT < 2) ballBot.gps(tMeas, v, c.heading);
  }
  chip('cGps', `GPS ±${Math.round(c.accuracy)}`, 'ok');
}

function onGeoErr(err) {
  chip('cGps', 'GPS ✕', 'warn');
  msg('Konum izni yok: hız yalnızca sensörle tahmin edilir. ' + (err.message || ''), true, 10);
}


// ---------- kamera: Togg ekranındaki kadran uygulamasını okuma ----------
const cam = new ScreenCam({
  onSpeed(D, tMeas, res) {
    const C = S.cam;
    C.spd = D; C.spdT = now();
    const g = S.gps && now() - S.gps.t < 1.5 && S.gps.acc < 20 ? S.gps : null;
    const steady = Math.abs(S.aGps) < 0.35;
    // gösterge farkı: Togg'un gösterdiği hız / GPS hızı (sabit hızda)
    if (g && steady && g.v > 8) {
      const ratio = D / (g.v * 3.6);
      if (ratio > 0.95 && ratio < 1.15) {
        C.kN++;
        C.kCam = C.kCam == null ? ratio : C.kCam + (ratio - C.kCam) * 0.05;
        if (C.kN >= 15) {
          S.k = clamp(C.kCam, 1, 1.1);
          if (C.kN % 20 === 0) { save('togg-v8-k', S.k); $('kAdj').value = Math.round((S.k - 1) * 1000); showK(); }
        }
      }
    }
    // bot Togg yazı tipini öğrenir: okuma GPS ile tutarlıysa rakam şekilleri saklanır
    const agree = g ? Math.abs(D - g.v * 3.6 * S.k) <= 2.5 && steady : false;
    if (agree && cam.learn(res)) C.learned++;
    // hız ölçümü: aracın kendi hızı, GPS'ten çok daha kesin ve sık
    if (S.mode === 'drive') {
      const vm = D / 3.6 / S.k;
      if (Math.abs(vm - fusion.v) < 6 || !g) fusion.update(vm, 0.2, tMeas);
    }
  },
  onBall(x, y, tMeas) {
    const C = S.cam;
    const dt = tMeas - (C.ballTm ?? tMeas);
    C.ballTm = tMeas; C.ballT = now();
    // ön kabul: dış halka 1 g, top hissedilen kuvvet yönünde (gazda aşağı, sağa dönüşte sola)
    const rawF = y * G, rawL = -x * G;
    ballBot.imu(tMeas, rawF, rawL, dt);
    C.aF = ballBot.fwd(rawF); C.aL = ballBot.lat(rawL);
    if (ballBot.learned && axis.confidence > 0.4) {
      // aracın kendi ivmesi telefon sensörünü yüksek hızda düzeltir
      bot.ref(tMeas, ballBot.fwd(rawF), ballBot.lat(rawL));
    }
  },
  onStatus(st, info) {
    thumb.classList.toggle('lock', !!(info && info.locked));
    if (st === 'off') { chip('cCam', 'CAM'); return; }
    if (info && info.speed != null) chip('cCam', `CAM ${info.speed}`, 'ok');
    else if (info && info.ball) chip('cCam', 'CAM', 'ok');
    else chip('cCam', 'CAM ?', 'warn');
  },
});
// vizör: kamera açıkken küçük canlı görüntü (yeşil çerçeve = Togg ekranına kilitli)
const thumb = $('camThumb');
function placeVideo() {
  if (cam.running && $('camCal').hidden) {
    thumb.appendChild(cam.video);
    thumb.hidden = false;
    cam.video.play().catch(() => {});
  } else if (!cam.running) thumb.hidden = true;
}
const calUI = new CalibrationUI(cam, {
  onClose(saved) {
    if (!cam.calibrated) stopCam();
    placeVideo();
    if (saved) msg('Kamera ayarlandı. Telefonu istediğin gibi tutabilirsin; rakamı gördüğünde kilitlenir.');
  },
  onMessage: (t) => msg(t, true),
});

async function startCam() {
  try {
    await cam.start();
    $('camBtn').setAttribute('aria-pressed', 'true');
    placeVideo();
    return true;
  } catch (e) {
    msg('Kamera açılamadı: ' + (e.message || e.name), true, 10);
    return false;
  }
}
function stopCam() {
  cam.stop();
  $('camBtn').setAttribute('aria-pressed', 'false');
  placeVideo();
}
async function openCal() {
  if (dlg.open) dlg.close();
  if (!cam.running && !(await startCam())) return;
  calUI.open();
}
$('camBtn').onclick = async () => {
  if (cam.running) stopCam();
  else if (!cam.calibrated) openCal();
  else if (await startCam()) msg('Kamera açık: Togg ekranındaki hız rakamını görünce kilitlenir.');
};
thumb.onclick = openCal;
$('calOpen').onclick = openCal;

// ---------- ayarlar ----------
const dlg = $('settings');
$('openSet').onclick = () => {
  updateBotPanel();
  if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
};
$('closeSet').onclick = () => (dlg.close ? dlg.close() : dlg.removeAttribute('open'));
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });

function showK() {
  $('kOut').textContent = `+${((S.k - 1) * 100).toFixed(1).replace('.', ',')} %`;
}
$('vol').value = $('volOut').textContent = Math.round(S.vol * 100);
$('pops').value = $('popsOut').textContent = Math.round(S.pops * 100);
$('kAdj').value = Math.round((S.k - 1) * 1000);
showK();
$('kAdj').oninput = (e) => {
  S.k = 1 + e.target.value / 1000;
  showK();
  save('togg-v8-k', S.k);
};
$('vol').oninput = (e) => {
  S.vol = e.target.value / 100;
  $('volOut').textContent = e.target.value;
  audio.send({ volume: S.vol });
  save('togg-v8-vol', S.vol);
};
$('pops').oninput = (e) => {
  S.pops = e.target.value / 100;
  $('popsOut').textContent = e.target.value;
  audio.send({ pops: S.pops });
  save('togg-v8-pops', S.pops);
};
$('relearn').onclick = () => {
  axis.reset();
  bot.reset();
  ballBot.reset();
  botEpoch = axis.epoch;
  updateBotPanel();
  msg('Yön ve kalibrasyon sıfırlandı; ilk hızlanmalarda yeniden öğrenilir.');
};

const fmt = (x, d = 2) => x.toFixed(d).replace('.', ',');
function updateBotPanel() {
  const C = S.cam, tn0 = now();
  $('cState').textContent = cam.running ? (cam.locked ? 'kilitli' : 'arıyor') : cam.calibrated ? 'kapalı' : 'ayarlanmadı';
  $('cSpd').textContent = cam.running && tn0 - C.spdT < 1.5 ? `${C.spd} km/s` : '-';
  $('cFont').textContent = `${cam.learnedCount}/10 rakam öğrenildi`;
  $('cK').textContent = C.kN >= 15 ? `kameradan +${fmt((S.k - 1) * 100, 1)} %` : 'sabit hızda öğrenilir';
  $('cBall').textContent = !cam.running || tn0 - C.ballT > 1.5 ? '-'
    : ballBot.learned ? `dış halka ${fmt(Math.abs(ballBot.scale), 2)} g, ${ballBot.scale < 0 ? 'ivme yönünde' : 'hissedilen yönde'}` : 'bulundu, ölçek öğreniliyor';
  $('cMs').textContent = cam.running ? `${fmt(cam.procMs, 1)} ms / kare` : '-';
  const p = bot.progress;
  $('bPct').textContent = `%${Math.round(p * 100)}`;
  $('bBar').style.width = p * 100 + '%';
  $('bAxis').textContent = axis.confidence >= 1 ? 'öğrenildi' : `%${Math.round(axis.confidence * 100)}`;
  $('bScale').textContent = bot.nL >= 6 ? `×${fmt(bot.scale)} / ${bot.bias >= 0 ? '+' : ''}${fmt(bot.bias)} m/s²` : 'hızlanınca öğrenilir';
  $('bLat').textContent = bot.latN >= 4 ? (bot.latSign > 0 ? 'normal' : 'ters (düzeltildi)') : 'virajda öğrenilir';
  const tn = bot.tune;
  $('bVib').textContent = `${fmt(bot.vibration)} m/s² → ${Math.round(tn.tau * 1000)} / ${Math.round(tn.lead * 1000)} ms`;
  $('bErr').textContent = bot.nL >= 6 ? `${Math.round(bot.errG * 1000)} mg` : '-';
}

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
      chip('cImu', 'IMU ✕', 'warn');
    }
  } else window.addEventListener('devicemotion', onMotion);
  if ('geolocation' in navigator && S.geoId == null) {
    S.geoId = navigator.geolocation.watchPosition(onPos, onGeoErr, {
      enableHighAccuracy: true,
      maximumAge: 0,
      timeout: 15000,
    });
    chip('cGps', 'GPS …', 'warn');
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

// Gaz kesince çalan gerçek patlama kayıtları (Freesound CC0; tools/build_pops.py)
let popsLoaded = false;
async function loadPops() {
  const [ix, wav] = await Promise.all([
    fetch(new URL('../sounds/pops.json', import.meta.url)).then((r) => r.json()),
    fetch(new URL('../sounds/pops.wav', import.meta.url)).then((r) => r.arrayBuffer()),
  ]);
  const dec = await audio.ctx.decodeAudioData(wav);
  const data = dec.getChannelData(0), k = dec.sampleRate / ix.sr;
  const cut = (list) => list.map(([a, n]) => data.slice(Math.round(a * k), Math.round((a + n) * k)));
  audio.send({ samples: cut(ix.crack), booms: cut(ix.boom) });
  popsLoaded = true;
}

function setRunning(on) {
  S.running = on;
  $('start').textContent = on ? 'MOTORU DURDUR' : 'MOTORU ÇALIŞTIR';
  $('start').classList.toggle('on', on);
  $('pedal').classList.toggle('off', !on);
  $('pedalTxt').textContent = on ? 'Basılı tut · sağa kaydır = daha çok gaz' : 'Önce motoru çalıştır';
  if (!on) S.thr = 0;
}

$('start').onclick = async () => {
  if (!S.running) {
    try {
      await audio.start();
    } catch (e) {
      msg('Ses başlatılamadı: ' + e.message, true, 10);
      return;
    }
    await requestSensors();
    if (!popsLoaded) loadPops().catch(() => msg('Patlama kayıtları yüklenemedi, sentetik patlama kullanılıyor.', true));
    keepAwake();
    engine.start();
    setRunning(true);
    audio.send({ on: true, volume: S.vol, pops: S.pops });
    msg(S.mode === 'garage' ? 'Garaj: pedala basılı tut.' : 'Telefonu tutucuya sabitle ve sür; bot ilk hızlanmalarda kalibre eder.');
  } else {
    setRunning(false);
    audio.send({ on: false });
    if (S.wake) S.wake.release().catch(() => {});
    msg('');
  }
};

function setMode(m) {
  S.mode = m;
  $('mDrive').setAttribute('aria-pressed', m === 'drive');
  $('mGarage').setAttribute('aria-pressed', m === 'garage');
  $('pedal').classList.toggle('show', m === 'garage');
  S.gv = 0;
  S.thr = 0;
}
$('mDrive').onclick = () => setMode('drive');
$('mGarage').onclick = () => setMode('garage');

// garaj pedalı: yatay konum = gaz miktarı; motor kapalıyken tepki yok
const pedal = $('pedal');
const pedalSet = (e) => {
  if (!S.running) { S.thr = 0; return; }
  const r = pedal.getBoundingClientRect();
  S.thr = clamp(0.25 + 0.75 * ((e.clientX - r.left) / r.width) * 1.15, 0, 1);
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
let panelT = 0;
function tick() {
  const t = now();
  const dt = clamp(t - lastT, 0, 0.1);
  lastT = t;
  const imuLive = t - S.imuT < 0.5;

  let load = 0, kmh = 0, gx = 0, gy = 0;
  if (S.mode === 'garage') {
    const thr = S.running ? S.thr : 0;
    const a = simulateAccel(thr, S.gv);
    S.gv = Math.max(0, S.gv + a * dt);
    kmh = S.gv * 3.6;
    load = thr > 0.02 ? thr : a < -0.3 ? -0.3 : 0;
    gy = a / G;
  } else {
    const camBall = t - S.cam.ballT < 0.4;
    // ivmeölçer yoksa Togg'un ivme topu, o da yoksa GPS türevi
    if (!imuLive) fusion.predict(camBall ? S.cam.aF : S.aGps, dt, t);
    if (imuLive && isStationary(t)) fusion.zeroVelocity();
    const v = fusion.v;
    // sensör yoksa Togg ekranındaki ivme topu, o da yoksa GPS türevi
    const aLong = imuLive ? S.aF - fusion.b : camBall ? S.cam.aF : S.aGps;
    // ileri tahmin: süzgeç gecikmesini telafi eder (titreşimde bot kısaltır)
    const aUse = imuLive ? aLong + clamp(S.jerk, -15, 15) * bot.tune.lead : aLong;
    load = estimateLoad(aUse, v, grade.grade);
    if (v < 0.5 && aUse < 0.4) load = 0;
    kmh = v * 3.6 * S.k;
    gy = aLong / G;
    gx = imuLive ? S.aL / G : camBall ? S.cam.aL / G : 0;
  }
  if (!S.running) load = 0; // motor kapalı: gaz yemez

  // ani sıçramaları yumuşat (ama gaz tepkisini öldürmeden)
  const kl = 1 - Math.exp(-dt / (load > S.load ? 0.05 : 0.09));
  S.load += (load - S.load) * kl;
  S.kmh = kmh;

  const r = engine.update(dt, kmh, S.load, S.running);
  S.rpm = r.rpm;
  S.limiter = r.limiter;
  if (S.running) audio.send({ rpm: r.rpm, load: r.load, limiter: r.limiter });

  // G topu: kritik sönümlü yay (akıcı, sarsıntısız)
  const b = S.ball, w = 11, steps = Math.max(1, Math.ceil(dt / 0.008)), h = dt / steps;
  for (let i = 0; i < steps; i++) {
    b.vx += (w * w * (gx - b.x) - 2 * w * b.vx) * h;
    b.vy += (w * w * (gy - b.y) - 2 * w * b.vy) * h;
    b.x += b.vx * h;
    b.y += b.vy * h;
  }
  S.kmhShown += (kmh - S.kmhShown) * (1 - Math.exp(-dt / 0.12));

  // durum çipleri
  if (S.mode === 'drive' && S.running) {
    if (imuLive) {
      const conf = axis.confidence;
      chip('cImu', conf >= 1 ? 'IMU' : `IMU %${Math.round(conf * 100)}`, conf >= 1 ? 'ok' : 'warn');
    } else chip('cImu', 'IMU ✕', 'warn');
    const p = bot.progress;
    chip('cBot', p >= 0.95 ? 'BOT' : `BOT %${Math.round(p * 100)}`, p >= 0.95 ? 'ok' : 'warn');
  }
  if (dlg.open && t - panelT > 0.5) { panelT = t; updateBotPanel(); }
  draw(t);
  // test/hata ayıklama: ?debug ile iç durum konsoldan okunabilir
if (/[?&]debug/.test(location.search)) window.__v8 = { S, cam, calUI, bot, ballBot, fusion, axis };

requestAnimationFrame(tick);
}

// ---------- çizim ----------
let lastKey = '', lastBar = '';
function draw(t) {
  const flash = S.limiter && Math.floor(t * 8) % 2 === 0;
  // değişen bir şey yoksa kadranları yeniden çizme (pil)
  const key = [Math.round(S.rpm / 20), Math.round(S.kmhShown), flash, S.running, S.limiter,
    S.ball.x.toFixed(3), S.ball.y.toFixed(3), $('spdDial').clientWidth, spdDial.size, gDial.size].join('|');
  if (key !== lastKey) {
    lastKey = key;
    spdDial.draw({ kmh: S.kmhShown, rpm: S.rpm, limiter: S.limiter, flash, on: S.running, tag: S.running ? 'D' : 'P' });
    gDial.draw({ gx: S.ball.x, gy: S.ball.y, g: Math.hypot(S.ball.x, S.ball.y) });
  }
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
  $('powTxt').textContent = S.load >= 0 ? `${kw} kW` : `−${kw} kW`;
  $('pedalFill').style.width = S.thr * 100 + '%';
}

// test/hata ayıklama: ?debug ile iç durum konsoldan okunabilir
if (/[?&]debug/.test(location.search)) window.__v8 = { S, cam, calUI, bot, ballBot, fusion, axis };

requestAnimationFrame(tick);
