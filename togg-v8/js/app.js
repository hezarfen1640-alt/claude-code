import { SPEC, estimateLoad, simulateAccel, VirtualEngine, maxTractiveForce, resistForce, totalMass } from './vehicle.js';
import { SpeedFusion, AxisLearner, GradeEstimator, haversine, speedSlope } from './fusion.js';
import { EngineAudio } from './audio.js';
import { CalibrationBot, ArcScale } from './bot.js';
import { HizKadrani, GucKadrani } from './gauges.js';
import { ScreenCam } from './screencam.js';
import { CalibrationUI } from './camui.js';

const $ = (id) => document.getElementById(id);
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const now = () => performance.now() / 1000;

// ---------- durum ----------
const audio = new EngineAudio();
const engine = new VirtualEngine();
const fusion = new SpeedFusion();
const axis = new AxisLearner();
const grade = new GradeEstimator();
const bot = new CalibrationBot();
// Togg ekranındaki GÜÇ/ŞARJ halkası: tam ölçeği bilinmiyor, sürüşte fizikten öğrenilir.
// Togg'da GÜÇ ve ŞARJ tepeden birer çeyrek tur (90°); ön kabul: GÜÇ 90° = 160 kW, ŞARJ 90° = 80 kW.
const PMAX = SPEC.powerW;
const REGEN_MAX = 0.5;                 // ŞARJ kadranı tam ölçeği (Pmax kesri)
const arcPow = new ArcScale(1 / 90, { lo: 0.6, hi: 1.1, key: 'togg-v8-arc-pow2' });
const arcReg = new ArcScale(REGEN_MAX / 90, { lo: 0.5, hi: 2, key: 'togg-v8-arc-reg2' });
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
  aLong: 0,               // son ileri ivme (m/s², güç ölçeği öğrenimi için)
  imuLP: 0,               // ivmeden yükün alçak geçireni (kamera gücüyle birleştirme)
  kmhShown: 0,
  powShown: 0,            // kadrandaki güç kesri (+ GÜÇ, − ŞARJ)
  // kamera (Togg ekranı)
  cam: { spdT: -1e9, spd: null, powT: -1e9, pow: 0, reg: 0, bat: null, load: 0, hist: [], acc: 0, accT: -1e9, kN: 0, kCam: null, learned: 0 },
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

const spdDial = new HizKadrani($('spdDial'), { max: SPEC.topSpeedKmh });
const powDial = new GucKadrani($('powDial'));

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
  // ileri ekseni öğrenilmemiş (ya da telefon elde, kamerayla) sensör hızı bozar: kullanma
  if (S.mode === 'drive' && axis.confidence >= 0.6) fusion.predict(af, dt, t);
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
      // Togg hızının değişiminden ivme: telefon elde sallansa da aracın kendi ivmesi
      C.hist.push([tMeas, vm]);
      while (C.hist.length && tMeas - C.hist[0][0] > 1.5) C.hist.shift();
      const a = speedSlope(C.hist, tMeas, 0.6);
      if (a != null) { C.acc = clamp(a, -10, 8); C.accT = now(); }
    }
  },
  onPower(powDeg, regDeg, tMeas, battery) {
    const C = S.cam;
    C.powT = now(); C.pow = powDeg; C.reg = regDeg;
    // batarya yüzdesi yavaş değişir: kısa okuma hatalarını süz
    if (battery != null) C.bat = C.bat == null || Math.abs(battery - C.bat) > 0.15 ? battery : C.bat + (battery - C.bat) * 0.2;
    const v = fusion.v;
    // fizikten güç kesri (eğim dahil): halkanın ölçeğini öğretir. İvme ancak kalibre
    // ivmeölçerden ya da taze GPS'ten geliyorsa (yoksa sabit hız sanıp yanlış öğrenir)
    const tn = now();
    const accelOk = (tn - S.imuT < 0.5 && axis.confidence > 0.6) || (S.gps && tn - S.gps.t < 1.5) || tn - C.accT < 0.5;
    if (S.mode === 'drive' && v > 5 && accelOk) {
      const y = ((totalMass() * SPEC.rotInertia * S.aLong + resistForce(v, grade.grade)) * v) / SPEC.driveEff / PMAX;
      if (powDeg > 3 && regDeg < 1) arcPow.add(powDeg, y);
      else if (regDeg > 3 && powDeg < 1) arcReg.add(regDeg, -y);
    }
    // halkadaki güç -> motor yükü (gaz): Togg'un kendi motor gücü, ivmeden hızlı ve eğimden bağımsız
    const frac = powDeg > 1 ? arcPow.frac(powDeg) : regDeg > 1 ? -arcReg.frac(regDeg) : 0;
    const vv = Math.max(v, 1);
    C.load = clamp((frac * PMAX * SPEC.driveEff) / (maxTractiveForce(vv) * vv), -1, 1.05);
  },
  onStatus(st, info) {
    thumb.classList.toggle('lock', !!(info && info.locked));
    if (st === 'off') { chip('cCam', 'CAM'); return; }
    // yeşil: hız ve güç halkası okunuyor; sarı: halka okunamıyor (gaz/fren yalnız hızdan)
    if (info && info.speed != null) chip('cCam', `CAM ${info.speed}`, info.power ? 'ok' : 'warn');
    else if (info && info.power) chip('cCam', 'CAM', 'ok');
    else chip('cCam', 'CAM ?', 'warn');
    S.cam.noRing = info && info.speed != null && !info.power ? (S.cam.noRing || 0) + 1 : 0;
    if (S.cam.noRing > 30 && !S.cam.ringWarned && cam.running) {
      S.cam.ringWarned = true;
      msg(cam.ref && cam.ref.g ? 'Kamera hızı okuyor ama GÜÇ/ŞARJ halkasını bulamıyor: iki kadran da kadrajda olsun ya da kamerayı yeniden ayarla.'
        : 'Kamera ayarında güç kadranı işaretlenmedi: gaz/fren yalnız hız değişiminden. Ayarlardan kamerayı yeniden ayarla.', true, 10);
    }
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
    if (saved) msg('Kamera ayarlandı. Telefonu istediğin gibi tut: rakamı görünce kilitlenir, sol üstteki vizör yeşil olur.');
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
  $('cPow').textContent = !cam.running || tn0 - C.powT > 1.5 ? '-'
    : `GÜÇ ${Math.round(C.pow)}° · ŞARJ ${Math.round(C.reg)}°${C.bat != null ? ` · batarya %${Math.round(C.bat * 100)}` : ''}`;
  $('cArc').textContent = `${arcPow.learned || arcReg.learned ? '' : 'varsayılan: '}90° = GÜÇ ${Math.round(90 * arcPow.k * PMAX / 1000)} kW · ŞARJ ${Math.round(90 * arcReg.k * PMAX / 1000)} kW`;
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

  let load = 0, kmh = 0;
  if (S.mode === 'garage') {
    const thr = S.running ? S.thr : 0;
    const a = simulateAccel(thr, S.gv);
    S.gv = Math.max(0, S.gv + a * dt);
    kmh = S.gv * 3.6;
    load = thr > 0.02 ? thr : a < -0.3 ? -0.3 : 0;
  } else {
    // ivmeölçer ancak ileri ekseni öğrenildiyse (telefon tutucuda, GPS'le) güvenilir. Telefon
    // elde ve kamera Togg'a tutuluyorsa el hareketi "gaz/fren" sanılır: o zaman Togg'un
    // kendi hızının değişimi (kamera), o da yoksa GPS türevi kullanılır.
    const imuOk = imuLive && axis.confidence >= 0.6;
    const camAcc = t - S.cam.accT < 0.5 ? S.cam.acc : null;
    if (!imuOk) fusion.predict(camAcc ?? S.aGps, dt, t);
    if (imuOk && isStationary(t)) fusion.zeroVelocity();
    const v = fusion.v;
    const aLong = imuOk ? S.aF - fusion.b : camAcc ?? S.aGps;
    S.aLong = aLong;
    // ileri tahmin: süzgeç gecikmesini telafi eder (titreşimde bot kısaltır)
    const aUse = imuOk ? aLong + clamp(S.jerk, -15, 15) * bot.tune.lead : aLong;
    let accLoad = estimateLoad(aUse, v, grade.grade);
    if (v < 0.5 && aUse < 0.4) accLoad = 0;
    S.imuLP += (accLoad - S.imuLP) * (1 - Math.exp(-dt / 0.25));
    if (t - S.cam.powT < 0.4) {
      // Togg'un GÜÇ/ŞARJ halkası: aracın kendi motor gücü. Sensör yalnız tutucudaysa ve
      // sınırlı olarak hızlı değişimi ekler.
      load = S.cam.load + (imuOk ? clamp(accLoad - S.imuLP, -0.3, 0.3) : 0);
      if (v < 0.5 && S.cam.pow < 2) load = Math.min(load, 0);
    } else load = accLoad;
    // açık fren (Togg hızı belirgin düşüyor): halka okunmasa ya da gecikse de asla gaz yok
    if (camAcc != null && camAcc < -1 && load > 0) load = Math.min(0, estimateLoad(camAcc, v, grade.grade));
    kmh = v * 3.6 * S.k;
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

  S.kmhShown += (kmh - S.kmhShown) * (1 - Math.exp(-dt / 0.12));
  // kadrandaki güç: motor gücü / 160 kW (− rejen)
  const vk = Math.max(S.mode === 'garage' ? S.gv : fusion.v, 1);
  const pf = (S.load * maxTractiveForce(vk) * vk) / SPEC.driveEff / PMAX;
  S.powShown += (clamp(pf, -90 * arcReg.k, 1) - S.powShown) * (1 - Math.exp(-dt / 0.08));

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
  requestAnimationFrame(tick);
}

// ---------- çizim ----------
let lastKey = '', lastPedal = '';
function draw(t) {
  const flash = S.limiter && Math.floor(t * 8) % 2 === 0;
  // Togg'unkiyle aynı ölçek: çeyrek tur = halkanın (öğrenilen) tam gücü
  const power = clamp(S.powShown / (90 * arcPow.k), 0, 1), regen = clamp(-S.powShown / (90 * arcReg.k), 0, 1);
  // değişen bir şey yoksa kadranları yeniden çizme (pil)
  const battery = S.cam.bat;   // Togg ekranından (kamera); yoksa batarya yarısı boş kalır
  const key = [Math.round(S.rpm / 10), Math.round(S.kmhShown * 4), flash, S.running, S.limiter,
    power.toFixed(3), regen.toFixed(3), battery == null ? '-' : battery.toFixed(2), spdDial.size, powDial.size, $('spdDial').clientWidth].join('|');
  if (key !== lastKey) {
    lastKey = key;
    spdDial.draw({ kmh: S.kmhShown, on: S.running });
    powDial.draw({ power, regen, battery, rpm: S.rpm, limiter: S.limiter, flash, on: S.running });
  }
  const ped = S.thr.toFixed(2);
  if (ped !== lastPedal) { lastPedal = ped; $('pedalFill').style.width = S.thr * 100 + '%'; }
}

// test/hata ayıklama: ?debug ile iç durum konsoldan okunabilir
if (/[?&]debug/.test(location.search)) window.__v8 = { S, cam, calUI, bot, arcPow, arcReg, fusion, axis, engine };

requestAnimationFrame(tick);
