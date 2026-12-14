import { SPEC, estimateLoad, ringLoad, regenLevel, simulateAccel, VirtualEngine, maxTractiveForce, resistForce, totalMass } from './vehicle.js';
import { SpeedFusion, AxisLearner, GradeEstimator, haversine } from './fusion.js';
import { EngineAudio } from './audio.js';
import { CalibrationBot, ArcScale, AccelBot } from './bot.js';
import { HizKadrani, GucKadrani } from './gauges.js';
import { ScreenCam } from './screencam.js';
import { LiveView } from './camui.js';
import { ENGINES, engineById } from './engines.js';
import { Engine3D } from './engine3d.js';
import { HandheldFusion } from './handheld.js';
import { VERSION } from './version.js';

const $ = (id) => document.getElementById(id);
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const now = () => performance.now() / 1000;

// ---------- durum ----------
const audio = new EngineAudio();
let prof = engineById((() => { try { return localStorage.getItem('togg-v8-engine'); } catch (_) { return null; } })());
const engine = new VirtualEngine(prof);
// elde tutulan telefon: kamera (Togg hızı) + GPS + ivmeölçer/jiroskop aynı anda (handheld.js)
const hf = new HandheldFusion();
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
const accelBot = new AccelBot(); // gaz/fren: Togg hızının zamanla değişiminden ivme
let botEpoch = axis.epoch;

const S = {
  running: false,
  mode: 'drive',          // 'drive' | 'garage'
  imuT: -1e9,             // son ivmeölçer olayı
  aF: 0,                  // süzülmüş, bot düzeltmeli ileri ivme
  gLP: null,              // acceleration yoksa yerçekimi alçak geçiren
  lastMotion: 0,
  still: [],              // durağanlık için |a| geçmişi
  gps: null,              // {t, v, acc}
  aGps: 0,                // GPS hız farkından ivme (yalnız Doppler hızı yoksa)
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
  cam: { spdT: -1e9, spd: null, powT: -1e9, pow: 0, reg: 0, bat: null, acc: 0, accT: -1e9, kN: 0, kCam: null, learned: 0 },
  src: '-',               // ivme kaynağı (ayarlar > teknik ayrıntılar)
  abT: 0,                 // ard yakıcı süresi (ses duvarı için)
  machT: -1e9,
  page: 'pgTogg',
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
const e3d = new Engine3D($('engCv'));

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
  // jiroskop varsa elde tutma füzyonu (telefonun dünyaya göre yönü + ileri yön öğrenimi)
  const rr = e.rotationRate;
  if (rr && rr.alpha != null && dt > 0 && dt < 0.2 && S.mode === 'drive') {
    const D = Math.PI / 180;
    hf.motion(t, [(rr.beta || 0) * D, (rr.gamma || 0) * D, (rr.alpha || 0) * D], aig, dt);
  }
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
  // Doppler hızı (alıcının kendi ölçümü) konum farkından türetilenden çok daha kesin:
  // ivme yalnız ondan hesaplanır
  const doppler = c.speed != null && !Number.isNaN(c.speed) && c.speed >= 0;
  const hd = c.heading != null && !Number.isNaN(c.heading) ? c.heading : null;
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
    // GPS ivmesi (Kalman, bozuk ölçüm kapısı) + elde ivmeölçer füzyonu için referans
    hf.gps(now(), v, hd, c.accuracy, doppler, tMeas);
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
    const steady = Math.abs(gpsAccel(now()) ?? 9) < 0.35;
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
      // kamera aracın kendi göstergesini okuyor: tahmin ondan uzaklaştıysa (ivme hatası) ölçüm
      // "aykırı" diye reddedilmez; 3 ardışık okuma aynı yönde 1,5 km/s'den fazla farklıysa eşitlenir
      const off = vm - fusion.vAt(tMeas);
      C.offN = Math.abs(off) > 0.42 && Math.sign(off) === Math.sign(C.off || 0) ? (C.offN || 0) + 1 : Math.abs(off) > 0.42 ? 1 : 0;
      C.off = off;
      if (C.offN >= 3) { fusion.reset(vm, tMeas); C.offN = 0; } else fusion.update(vm, 0.2, tMeas);
      // Togg hızının değişiminden ivme: telefon elde sallansa da aracın kendi ivmesi
      accelBot.speed(tMeas, vm);
      if (accelBot.measT === tMeas) { C.acc = accelBot.meas; C.accT = now(); }
      // aynı anda ivmeölçer füzyonu: ileri yönü kamera ivmesinden öğrenir, sarsıntıyı ölçer
      hf.camSpeed(now(), tMeas, vm, accelBot);
    }
  },
  onPower(powDeg, regDeg, tMeas, battery) {
    const C = S.cam;
    // tek karelik yanlış okuma (frende bir an GÜÇ, gazda bir an boş) sesi zıplatmasın: son 3
    // okumanın medyanı (işaretli: GÜÇ +, ŞARJ −). Gerçek değişim yalnız 1 kare gecikir.
    const tn0 = now();
    if (tn0 - C.powT > 0.5) C.rh = [];
    C.rh = (C.rh || []).concat(powDeg > 0 ? powDeg : -regDeg).slice(-3);
    const med = C.rh.length < 3 ? C.rh[C.rh.length - 1] : C.rh.slice().sort((a, b) => a - b)[1];
    powDeg = Math.max(0, med); regDeg = Math.max(0, -med);
    C.powT = tn0; C.pow = powDeg; C.reg = regDeg;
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
    // halka yalnız ivme botuna "ileri tahmin" olarak gider: gaz hızdan/güçten değil ivmeden
    accelBot.ring(tMeas, powDeg > 1 ? powDeg : regDeg > 1 ? -regDeg : 0);
  },
  onStatus(st, info) {
    // kamera düğmesi ve vizör yeşil: Togg ekranına kilitli
    const lk = !!(info && info.locked) && st !== 'off';
    thumb.classList.toggle('lock', lk);
    camBtn.classList.toggle('lock', lk);
    if (st === 'off') return;
    S.cam.noRing = info && info.speed != null && !info.power ? (S.cam.noRing || 0) + 1 : 0;
    if (S.cam.noRing > 30 && !S.cam.ringWarned && cam.running) {
      S.cam.ringWarned = true;
      msg('Kamera hızı okuyor, GÜÇ/ŞARJ halkasını arıyor: iki kadran da kadrajda olsun. Bulana dek gaz/fren hız değişiminden.', true, 10);
    }
  },
});
// GPS hızı kameraya bağımsız denetim: kamera yanlış sayıya (batarya yüzdesi) kilitlenirse yakalanır
cam.refSpeed = () => {
  const g = S.gps;
  if (S.mode !== 'drive' || !g || now() - g.t > 2 || !(g.acc < 30)) return null;
  return g.v * 3.6 * S.k;
};
const camBtn = $('camBtn');
// vizör: kamera açıkken küçük canlı görüntü (yeşil çerçeve = Togg ekranına kilitli)
const thumb = $('camThumb');
function placeVideo() {
  if (cam.running && !live.isOpen) {
    thumb.appendChild(cam.video);
    thumb.hidden = false;
    cam.video.play().catch(() => {});
  } else if (!cam.running) thumb.hidden = true;
}
// canlı görünüm: fotoğraf / dokunma yok, yalnız botun ne bulduğunu gösterir
const live = new LiveView(cam, { onClose: placeVideo });

async function startCam() {
  try {
    await cam.start();
    camBtn.setAttribute('aria-pressed', 'true');
    placeVideo();
    save('togg-v8-cam', 1);
    return true;
  } catch (e) {
    msg('Kamera açılamadı: ' + (e.message || e.name), true, 10);
    return false;
  }
}
function stopCam() {
  cam.stop();
  camBtn.setAttribute('aria-pressed', 'false');
  camBtn.classList.remove('lock');
  save('togg-v8-cam', 0);
  placeVideo();
}
async function openLive() {
  if (dlg.open) dlg.close();
  if (!cam.running && !(await startCam())) return;
  live.open();
}
// kamera düğmesi doğrudan açar: ayar yok, bot ekranı kendisi bulur
camBtn.onclick = async () => {
  if (cam.running) stopCam();
  else if (await startCam()) msg('Kamera açık: telefonu Togg ekranına tut, hız rakamını kendisi bulur. Elde sallanması sorun değil.');
};
thumb.onclick = openLive;
$('camReset').onclick = () => { cam.resetRef(); updateBotPanel(); msg('Kamera öğrenimi sıfırlandı.'); };

// ---------- motor seçimi ----------
const engDlg = $('engines');
function setEngine(id) {
  prof = engineById(id);
  try { localStorage.setItem('togg-v8-engine', prof.id); } catch (_) {}
  engine.setProfile(prof);
  audio.send({ engine: prof.id });
  loadReal(prof.id);
  e3d.setEngine(prof);
  $('engBtn').textContent = prof.short;
  for (const b of $('engList').children) b.setAttribute('aria-pressed', String(b.dataset.id === prof.id));
  S.abT = 0;
  lastKey = '';
}
for (const p of ENGINES) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'engCard' + (p.type === 'jet' ? ' jet' : '');
  b.dataset.id = p.id;
  const rl = p.type === 'jet' ? `N1 ${p.redline} dev/dk` : `${(p.redline / 1000).toFixed(1).replace('.', ',')}k dev/dk`;
  b.innerHTML = `<span class="short"></span><span class="nm"></span><span class="rl"></span><span class="ds"></span>`;
  b.querySelector('.short').textContent = p.short;
  b.querySelector('.nm').textContent = p.name;
  b.querySelector('.rl').textContent = rl;
  b.querySelector('.ds').textContent = p.desc || '';
  b.onclick = () => { setEngine(p.id); engDlg.close(); msg(`${p.name} seçildi.`, false, 4); };
  $('engList').appendChild(b);
}
$('engBtn').onclick = () => (engDlg.showModal ? engDlg.showModal() : engDlg.setAttribute('open', ''));
$('closeEng').onclick = () => engDlg.close();
engDlg.addEventListener('click', (e) => { if (e.target === engDlg) engDlg.close(); });

// ---------- sayfalar ----------
const TABS = { tTogg: 'pgTogg', tMotor: 'pgMotor' };
function showPage(tab) {
  for (const [t, pg] of Object.entries(TABS)) {
    $(t).setAttribute('aria-selected', String(t === tab));
    $(pg).classList.toggle('on', t === tab);
  }
  S.page = TABS[tab];
  lastKey = '';
  if (S.page === 'pgTogg') layoutDials();
  if (S.page === 'pgMotor') e3d.resize();
  try { localStorage.setItem('togg-v8-page', tab); } catch (_) {}
}
for (const t of Object.keys(TABS)) $(t).onclick = () => showPage(t);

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
// ---------- sürüm: telefondaki uygulama güncel mi ----------
// Sunucu dosyaları ~10 dk önbellekte tutar: yeni yayından sonra telefon eski (ya da yarı eski)
// dosyaları çalıştırabilir. Açılışta sunucudaki sürüme bakılır; farklıysa güncelleme önerilir.
$('ver').textContent = VERSION;
async function checkVersion() {
  const st = $('verState');
  try {
    const r = await fetch(new URL('../version.json', import.meta.url), { cache: 'no-store' });
    const v = (await r.json()).v;
    const old = v && v !== VERSION;
    st.textContent = old ? `· yeni sürüm var (${v})` : '· güncel ✓';
    st.className = old ? 'new' : 'ok';
    $('update').hidden = !old;
    if (old) msg(`Yeni sürüm var (${v}). Ayarlar › Güncelle'ye dokun.`, true, 0);
  } catch (_) {
    st.textContent = '· denetlenemedi (internet yok)';
    st.className = '';
  }
}
// güncelle: sayfanın yüklediği her dosyayı önbelleği atlayarak yeniden indir, sonra yeniden başlat
$('update').onclick = async () => {
  $('update').disabled = true;
  $('verState').textContent = '· indiriliyor…';
  const urls = new Set([location.href.split('#')[0], new URL('../version.json', import.meta.url).href]);
  for (const e of performance.getEntriesByType('resource')) if (e.name.startsWith(location.origin)) urls.add(e.name);
  await Promise.all([...urls].map((u) => fetch(u, { cache: 'reload' }).catch(() => null)));
  location.reload();
};
checkVersion();
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkVersion(); });

$('relearn').onclick = () => {
  axis.reset();
  bot.reset();
  botEpoch = axis.epoch;
  updateBotPanel();
  msg('Yön ve kalibrasyon sıfırlandı; ilk hızlanmalarda yeniden öğrenilir.');
};

const fmt = (x, d = 2) => x.toFixed(d).replace('.', ',');
// GPS'ten araç ivmesi: Doppler hızlarının sınırlı ortalaması (bozuk ölçüm kapısıyla), yoksa
// konum farkından türetilen hızın farkı
function gpsAccel(t) {
  if (!S.gps || t - S.gps.t > 3) return null;
  const a = hf.gpsAccel(t);
  return a != null && t - hf.gpsT < 3 ? a : S.aGps;
}
function updateBotPanel() {
  const C = S.cam, tn0 = now();
  $('cState').textContent = cam.running ? (cam.locked ? 'kilitli' : 'arıyor') : 'kapalı';
  $('cRef').textContent = cam.refLearned >= 20 ? `öğrenildi (${cam.refLearned} kare)${cam.ref.light ? '' : ' · koyu tema'}`
    : cam.refLearned ? `öğreniliyor (${cam.refLearned} kare)` : 'varsayılan Togg yerleşimi';
  $('cFont').textContent = `${cam.learnedCount}/10 rakam öğrenildi`;
  $('cPow').textContent = !cam.running || tn0 - C.powT > 1.5 ? '-'
    : `GÜÇ ${Math.round(C.pow)}° · ŞARJ ${Math.round(C.reg)}°${accelBot.learned ? ' · bağ öğrenildi' : ''}`;
  $('cArc').textContent = `${arcPow.learned || arcReg.learned ? '' : 'varsayılan: '}90° = GÜÇ ${Math.round(90 * arcPow.k * PMAX / 1000)} kW · ŞARJ ${Math.round(90 * arcReg.k * PMAX / 1000)} kW`;
  $('cMs').textContent = cam.running ? `${fmt(cam.procMs, 1)} ms / kare` : '-';
  $('hAcc').textContent = `${fmt(S.aLong)} m/s² · ${S.src}`;
  const hfOk = hf.confidence > 0.3, imuLive = tn0 - S.imuT < 0.5;
  $('hDir').textContent = imuLive ? `%${Math.round(clamp(hf.confidence, 0, 1) * 100)}` : 'sensör yok';
  $('hShake').textContent = hfOk ? `${fmt(cam.running ? hf.shake : Math.sqrt(hf.hfVar))} m/s²` : '-';
  $('hW').textContent = !hfOk ? '%0' : `%${Math.round((tn0 - C.spdT < 1.5 ? hf.imuWeight : hf.gpsWeight) * 100)}`;
  $('bPct').textContent = `%${Math.round(bot.progress * 100)}`;
  $('bAxis').textContent = axis.confidence >= 1 ? 'öğrenildi' : `%${Math.round(axis.confidence * 100)}`;
  $('bScale').textContent = bot.nL >= 6 ? `×${fmt(bot.scale)} / ${bot.bias >= 0 ? '+' : ''}${fmt(bot.bias)} m/s²` : 'hızlanınca öğrenilir';
  $('bErr').textContent = bot.nL >= 6 ? `${Math.round(bot.errG * 1000)} mg` : '-';
  const ga = gpsAccel(tn0);
  $('gAcc').textContent = ga == null ? '-' : `${fmt(ga)} m/s²${hf.gacc.ok ? '' : ' (başlıyor)'}`;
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
      chip('cImu', 'Sensör ✕', 'warn');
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

// Rejen frende çalan gerçek patlama kayıtları (Freesound CC0; tools/build_pops.py)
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

// Gerçek egzoz kayıtları (Wikimedia Commons CC BY 3.0; tools/build_engines.py): seçilen motor
// yüklenince sentezin yerini alır; yüklenemezse sentez sesi çalmaya devam eder.
// Şimdilik kapalı: Commons kayıtlarındaki rüzgâr/lastik gürültüsü sese karışıyordu. Temiz kayıtlarla
// banka yeniden üretilince true yapılacak.
const USE_REAL = false;
let realIx = null;
const realLoaded = new Set();
async function loadReal(id) {
  if (!USE_REAL || !audio.ctx || realLoaded.has(id)) return;
  realLoaded.add(id);
  try {
    realIx = realIx || (await fetch(new URL('../sounds/engines.json', import.meta.url)).then((r) => r.json()));
    const b = realIx[id];
    if (!b) return;
    const buf = await fetch(new URL('../sounds/' + b.file, import.meta.url)).then((r) => r.arrayBuffer());
    const dec = await audio.ctx.decodeAudioData(buf);
    const k = dec.sampleRate / b.sr;
    audio.send({ realBank: { id, data: dec.getChannelData(0), marks: b.marks.map((m) => Math.round(m * k)), rpm: b.rpm } });
  } catch (e) {
    realLoaded.delete(id);
    console.warn('Motor kaydı yüklenemedi, sentez kullanılıyor', e);
  }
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
    // kamera son kullanımda açıktıysa motorla birlikte yeniden aç (izin bir kez istenir)
    if (!cam.running && stored('togg-v8-cam', 0, 1) === 1) startCam();
    if (!popsLoaded) loadPops().catch(() => msg('Patlama kayıtları yüklenemedi, sentetik patlama kullanılıyor.', true));
    keepAwake();
    engine.start();
    setRunning(true);
    audio.send({ on: true, volume: S.vol, pops: S.pops, engine: prof.id });
    loadReal(prof.id);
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

  let load = 0, kmh = 0, sure = false;   // sure: gaz doğrudan pedaldan/halkadan (tahmin değil)
  if (S.mode === 'garage') {
    const thr = S.running ? S.thr : 0;
    const a = simulateAccel(thr, S.gv);
    S.gv = Math.max(0, S.gv + a * dt);
    kmh = S.gv * 3.6;
    // gaz yokken tek pedal rejen: negatif gaz gerçek fren kuvvetinden (kadranda ŞARJ, patlamalar)
    load = thr > 0.02 ? thr : a < -0.3 ? Math.max(-1, estimateLoad(a, S.gv)) : 0;
    S.aLong = a; S.src = 'garaj'; sure = true;
  } else {
    // ivmeölçer ancak ileri ekseni öğrenildiyse (telefon tutucuda, GPS'le) güvenilir. Telefon
    // elde ve kamera Togg'a tutuluyorsa el hareketi "gaz/fren" sanılır: o zaman Togg'un
    // kendi hızının değişimi (kamera), o da yoksa GPS türevi kullanılır.
    // İVME BOTU: gaz/fren hızdan değil, Togg hızının zamanla artışından (dv/dt) hesaplanır.
    // Kamera hızı yoksa: tutucudaki ivmeölçer, o da yoksa GPS türevi.
    const imuOk = imuLive && axis.confidence >= 0.6;
    const aCam = accelBot.accel(t - cam.lag);
    const aImu = imuOk ? S.aF - fusion.b : null;
    // kamerasız: GPS ivmesi; telefon eldeyse ivmeölçerin GPS ölçümünden bu yana değişimi eklenir
    // (frene basış GPS'in ~1-2 sn gecikmesi yerine ~0,4 sn'de; sarsıntıya göre ağırlıklı)
    const aG = gpsAccel(t);
    if (aImu == null) fusion.predict(aCam ?? aG ?? 0, dt, t, aCam != null ? 0.6 : 2);
    if (imuOk && isStationary(t)) fusion.zeroVelocity();
    const v = fusion.v;
    // ivmeölçerin yalnız hızlı değişimi (tutucuda) kamera ivmesine eklenir
    if (aImu != null) S.imuLP += (aImu - S.imuLP) * (1 - Math.exp(-dt / 0.3));
    let aLong;
    const hand = hf.confidence > 0.3 && imuLive && !imuOk;
    if (aCam != null && hand) {
      // elde: kamera ivmesi + ivmeölçerin son anlık değişimi (sarsıntıya göre ağırlıklı)
      aLong = hf.accel(t, accelBot, cam.lag) ?? aCam;
      S.src = hf.imuWeight > 0.15 ? 'kamera+IMU' : 'kamera';
    } else if (aCam != null) {
      aLong = aCam + (aImu != null ? clamp(aImu - S.imuLP, -1, 1) : 0);
      S.src = aImu != null ? 'kamera+tutucu' : 'kamera';
    } else if (aImu != null) {
      aLong = aImu + clamp(S.jerk, -15, 15) * bot.tune.lead;
      S.src = 'tutucu IMU';
    } else {
      aLong = aG ?? 0;
      S.src = aG == null ? '-' : hand && hf.gpsWeight > 0.3 ? 'GPS+IMU' : 'GPS';
    }
    S.aLong = aLong;
    load = estimateLoad(aLong, v, grade.grade);
    // GÜÇ/ŞARJ halkası gaz pedalının kendisidir: kamera halkayı okuyorsa gaz ondan gelir.
    // Yokuş aşağı hızlanırken halka ŞARJ/boş gösterir -> gaz yok (ivmeden "gaz" sanılmaz).
    const C = S.cam, ringAge = t - C.powT;
    if (ringAge < 0.8) {
      load = ringLoad(C.pow > 1.5 ? arcPow.frac(C.pow) : 0, C.reg > 1.5 ? arcReg.frac(C.reg) : 0, v);
      S.src += '+halka'; sure = true;
    } else if (ringAge < 2.5 && C.pow < 2) {
      // halka kısa süre önce gaz yok diyordu: ivme tahminine yalnız belirgin ivmede ve sınırlı güven
      load = Math.min(load, aLong > 1.2 ? 0.25 : 0.02);
    }
    // dururken ya da sürünürken belirgin ivme yoksa gaz yok (halka GÜÇ gösteriyorsa kalkıştır)
    if (v < 0.5 && aLong < 0.4 && !(ringAge < 0.8 && C.pow > 3)) load = Math.min(load, 0);
    kmh = v * 3.6 * S.k;
    // kamera hızı tazeyse gösterilen hız odur (Togg ekranındaki sayı), gecikme kadar ileri alınır.
    // İleri alma yalnız Togg hızının kendi eğiminden (kamera ivmesi): telefon sarsılınca ivmeölçer
    // sayıyı oynatmasın (72 iken 76-77). Sabit hızda (|a| < 0,6 m/s²) hiç ileri alınmaz: sayı titremez.
    const ca = t - S.cam.spdT;
    if (S.cam.spd != null && ca < 0.8) {
      const aD = aCam != null && Math.abs(aCam) > 0.6 ? clamp(aCam, -8, 5) : 0;
      kmh = Math.max(0, S.cam.spd + aD * 3.6 * Math.min(0.45, ca + cam.lag));
    }
  }
  if (!S.running) load = 0; // motor kapalı: gaz yemez

  // Gaz pedaldan/halkadan biliniyorsa sürücüyle eş zamanlı: basınca ~0,05 sn'de yarısı, bırakınca/
  // frende ~0,04 sn'de yarısı (gerçek arabada ayak kalkınca ses hemen değişir). Yalnız hız
  // değişiminden tahmin ediliyorsa (halka görünmüyor) gürültülüdür: daha yumuşak süzülür.
  const kl = 1 - Math.exp(-dt / (sure ? (load > S.load ? 0.07 : 0.06) : load > S.load ? 0.12 : 0.35));
  S.load += (load - S.load) * kl;
  S.kmh = kmh;

  const r = engine.update(dt, kmh, S.load, S.running);
  S.rpm = r.rpm;
  S.limiter = r.limiter;
  S.audioLoad = r.load;
  S.ab = !!r.afterburner;
  // egzoz patlamaları yalnız gaz kesik + rejen frenlemede (halkada ŞARJ ya da belirgin yavaşlama)
  S.regen = S.running ? regenLevel(S.load, S.mode === 'garage' ? S.gv : fusion.v) : 0;
  if (S.running) audio.send({ rpm: r.rpm, load: r.load, limiter: r.limiter, regen: S.regen });
  // jet: ard yakıcı 1,8 sn yanınca ses duvarı (ses motoru kendisi patlatır; görüntü burada)
  if (S.ab) {
    const was = S.abT;
    S.abT += dt;
    if (was < 1.8 && S.abT >= 1.8) { S.machT = t; e3d.boom(); }
  } else if (r.load < 0.75) S.abT = 0;

  S.kmhShown += (kmh - S.kmhShown) * (1 - Math.exp(-dt / 0.06));
  // kadrandaki güç: motor gücü / 160 kW (− rejen)
  const vk = Math.max(S.mode === 'garage' ? S.gv : fusion.v, 1);
  const pf = (S.load * maxTractiveForce(vk) * vk) / SPEC.driveEff / PMAX;
  S.powShown += (clamp(pf, -90 * arcReg.k, 1) - S.powShown) * (1 - Math.exp(-dt / 0.08));

  // durum çipleri
  if (S.mode === 'drive' && S.running) {
    // sensör: tutucuda kalibrasyon ilerlemesi ya da elde ileri yön güveni (hangisi yüksekse)
    if (imuLive) {
      const p = clamp(Math.max(Math.min(axis.confidence, bot.progress / 0.95), hf.confidence), 0, 1);
      chip('cImu', p >= 1 ? 'Sensör' : `Sensör %${Math.round(p * 100)}`, p >= 1 ? 'ok' : 'warn');
    } else chip('cImu', 'Sensör ✕', 'warn');
  }
  if (dlg.open && t - panelT > 0.5) { panelT = t; updateBotPanel(); }
  draw(t, dt);
  requestAnimationFrame(tick);
}

// ---------- çizim ----------
let lastKey = '', lastPedal = '';
function draw(t, dt) {
  const flash = S.limiter && Math.floor(t * 8) % 2 === 0;
  const jet = prof.type === 'jet', n1 = jet ? S.rpm / prof.redline : 0;
  if (S.page === 'pgTogg') {
    // Togg'unkiyle aynı ölçek: çeyrek tur = halkanın (öğrenilen) tam gücü
    const power = clamp(S.powShown / (90 * arcPow.k), 0, 1), regen = clamp(-S.powShown / (90 * arcReg.k), 0, 1);
    const battery = S.cam.bat;   // Togg ekranından (kamera); yoksa batarya yarısı boş kalır
    // değişen bir şey yoksa kadranları yeniden çizme (pil)
    const key = [Math.round(S.rpm / 10), Math.round(S.kmhShown * 4), flash, S.running, S.limiter, S.ab,
      power.toFixed(3), regen.toFixed(3), battery == null ? '-' : battery.toFixed(2), spdDial.size, powDial.size, $('spdDial').clientWidth].join('|');
    if (key !== lastKey) {
      lastKey = key;
      spdDial.draw({ kmh: S.kmhShown, on: S.running });
      powDial.draw({ power, regen, battery, rpm: S.rpm, limiter: S.limiter, flash, on: S.running, jet, n1, ab: S.ab });
    }
  } else if (S.page === 'pgMotor') {
    e3d.frame(dt, S.rpm, S.running ? S.audioLoad || 0 : 0, S.running, { afterburner: S.ab });
    $('mach').classList.toggle('on', t - S.machT < 1.6);
  }
  const ped = S.thr.toFixed(2);
  if (ped !== lastPedal) { lastPedal = ped; $('pedalFill').style.width = S.thr * 100 + '%'; }
}

// başlangıç: seçili motor, son sayfa; kamera önceden açıksa ilk dokunuşta yeniden açılır
setEngine(prof.id);
try { const pg = localStorage.getItem('togg-v8-page'); if (pg && TABS[pg]) showPage(pg); } catch (_) {}

// test/hata ayıklama: ?debug ile iç durum konsoldan okunabilir
if (/[?&]debug/.test(location.search)) window.__v8 = { S, cam, live, bot, accelBot, arcPow, arcReg, fusion, axis, engine, hf, e3d, setEngine, showPage, gpsAccel, audio, get prof() { return prof; } };

requestAnimationFrame(tick);
