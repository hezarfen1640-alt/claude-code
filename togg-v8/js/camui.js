// Kamera ayarı (bir kez): Togg ekranının fotoğrafı çekilir, donmuş karede
// 1) hız rakamları kutuya alınır, 2) sağdaki güç (batarya %) kadranının merkezine, 3) dış halkasına dokunulur.
// Bundan ekranın yerleşimi öğrenilir (rakama göre göreli); sonra telefon istenildiği gibi
// tutulabilir: her karede hız rakamı aranır, güç kadranı ondan bulunur.

const $ = (id) => document.getElementById(id);

const STEPS = {
  aim: 'Togg ekranındaki kadranları kadraja al ve <b>Çek</b>. Telefonu sadece bu an için sabit tut.',
  speed: '1/3 · Fotoğrafta <b>hız rakamlarının</b> (km/s, soldaki) üzerinden parmağını sürükleyip kutu çiz.',
  gc: '2/3 · Sağdaki <b>batarya % / GÜÇ kadranının ortasına</b> dokun.',
  gr: '3/3 · Aynı kadranın <b>en dış halkasına</b> dokun.',
  live: 'Telefonu oynat, yaklaştır, uzaklaştır: yeşil kutu hız rakamını, turuncu çember güç kadranını izlemeli. Doğruysa <b>Kaydet</b>.',
};

export class CalibrationUI {
  constructor(cam, { onClose, onMessage } = {}) {
    this.cam = cam;
    this.onClose = onClose || (() => {});
    this.onMessage = onMessage || (() => {});
    this.el = $('camCal');
    this.view = $('calView');
    this.cv = $('calCv');
    this.ctx = this.cv.getContext('2d');
    this.frozen = null;
    this.mark = null;       // {box, dial} kaynak pikseli
    this.drag = null;
    this.raf = 0;
    this.cv.addEventListener('pointerdown', (e) => this.down(e));
    this.cv.addEventListener('pointermove', (e) => this.move(e));
    this.cv.addEventListener('pointerup', (e) => this.up(e));
    $('calClose').onclick = () => this.close(false);
    $('calDone').onclick = () => this.close(true);
    $('calSkip').onclick = () => this.skip();
    $('calShot').onclick = () => this.shoot();
  }

  open() {
    this.prevRef = this.cam.ref;
    this.frozen = null;
    this.mark = { box: null, dial: null };
    this.el.hidden = false;
    this.view.insertBefore(this.cam.video, this.cv);
    this.setStep('aim');   // her açılışta yeniden ayar; bitince ekran kendiliğinden kapanır
    const loop = () => { this.draw(); this.raf = requestAnimationFrame(loop); };
    this.raf = requestAnimationFrame(loop);
  }

  close(save) {
    cancelAnimationFrame(this.raf);
    if (save && this.cam.ref) this.cam.saveRef();
    else this.cam.ref = this.prevRef;
    this.frozen = null;
    this.el.hidden = true;
    this.onClose(save && !!this.cam.ref);
  }

  setStep(s) {
    this.step = s;
    $('calStep').innerHTML = STEPS[s];
    $('calShot').hidden = !(s === 'aim' || s === 'live');
    $('calShot').textContent = s === 'aim' ? 'Çek' : 'Yeniden çek';
    $('calSkip').hidden = !(s === 'gc' || s === 'gr');
    $('calDone').hidden = s !== 'live';
  }

  /** Anlık kareyi dondur: işaretleme bunun üzerinde yapılır, el titremesi önemsiz */
  shoot() {
    const v = this.cam.video;
    if (!v.videoWidth) return;
    const c = document.createElement('canvas');
    c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext('2d').drawImage(v, 0, 0);
    this.frozen = c;
    this.mark = { box: null, dial: null };
    this.setStep('speed');
  }

  skip() {
    this.mark.dial = null;
    this.finish();
  }

  finish() {
    const r = this.cam.buildRef(this.frozen, this.mark.box, this.mark.dial);
    if (!r) {
      this.onMessage('Rakam okunamadı: kutuyu yalnız hız rakamlarının çevresine çiz.');
      this.mark = { box: null, dial: null };
      this.setStep('speed');
      return;
    }
    this.cam.ref = r.ref;
    this.cam.lock = null;
    this.frozen = null;
    // ayar tamam: kaydet ve ana ekrana dön (kilit durumu küçük vizörde görünür)
    this.close(true);
  }

  /** Ekran noktası -> kaynak pikseli (object-fit: contain hesabı) */
  map(e) {
    const r = this.cv.getBoundingClientRect();
    const [vw, vh] = this.srcSize();
    const s = Math.min(r.width / vw, r.height / vh);
    const ox = (r.width - vw * s) / 2, oy = (r.height - vh * s) / 2;
    return {
      x: Math.min(vw, Math.max(0, (e.clientX - r.left - ox) / s)),
      y: Math.min(vh, Math.max(0, (e.clientY - r.top - oy) / s)),
    };
  }

  srcSize() {
    if (this.frozen) return [this.frozen.width, this.frozen.height];
    const v = this.cam.video;
    return [v.videoWidth || 16, v.videoHeight || 9];
  }

  down(e) {
    if (!this.frozen) return;
    this.cv.setPointerCapture(e.pointerId);
    const p = this.map(e);
    if (this.step === 'speed') this.drag = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
  }

  move(e) {
    if (!this.drag) return;
    const p = this.map(e);
    this.drag.x1 = p.x; this.drag.y1 = p.y;
  }

  up(e) {
    if (!this.frozen) return;
    const p = this.map(e);
    if (this.step === 'speed' && this.drag) {
      const d = this.drag;
      this.drag = null;
      const box = { x: Math.min(d.x0, d.x1), y: Math.min(d.y0, d.y1), w: Math.abs(d.x1 - d.x0), h: Math.abs(d.y1 - d.y0) };
      if (box.w < 8 || box.h < 8) return;
      this.mark.box = box;
      this.setStep('gc');
    } else if (this.step === 'gc') {
      this.mark.dial = { cx: p.x, cy: p.y, r: 0 };
      this.setStep('gr');
    } else if (this.step === 'gr' && this.mark.dial) {
      const r = Math.hypot(p.x - this.mark.dial.cx, p.y - this.mark.dial.cy);
      if (r < 6) return;
      this.mark.dial.r = r;
      this.finish();
    }
  }

  draw() {
    const cv = this.cv, c = this.ctx;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = cv.clientWidth, H = cv.clientHeight;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
      cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    }
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, W, H);
    const [vw, vh] = this.srcSize();
    const s = Math.min(W / vw, H / vh), ox = (W - vw * s) / 2, oy = (H - vh * s) / 2;
    const X = (x) => ox + x * s, Y = (y) => oy + y * s;
    if (this.frozen) c.drawImage(this.frozen, ox, oy, vw * s, vh * s);
    c.lineWidth = 2;
    c.font = '600 14px "Saira Semi Condensed", system-ui, sans-serif';
    const now = performance.now() / 1000;
    if (this.frozen) {
      const d = this.drag;
      const box = d ? { x: Math.min(d.x0, d.x1), y: Math.min(d.y0, d.y1), w: Math.abs(d.x1 - d.x0), h: Math.abs(d.y1 - d.y0) } : this.mark.box;
      if (box) { c.strokeStyle = '#3ddc84'; c.strokeRect(X(box.x), Y(box.y), box.w * s, box.h * s); }
      const g = this.mark.dial;
      if (g) {
        c.strokeStyle = '#ff8a3d';
        c.beginPath(); c.moveTo(X(g.cx) - 8, Y(g.cy)); c.lineTo(X(g.cx) + 8, Y(g.cy)); c.moveTo(X(g.cx), Y(g.cy) - 8); c.lineTo(X(g.cx), Y(g.cy) + 8); c.stroke();
      }
      $('calRead').textContent = '';
      return;
    }
    // canlı: bulunan rakam, kadran ve güç yayı
    const L = this.cam.last;
    const a = L.anchor && now - L.anchor.t < 0.4 ? L.anchor : null;
    if (a) {
      // kamera işlerken kareyi telefonun tutuş yönüne göre döndürür: çizim için geri çevir
      const cam = this.cam, r = a.rot || 0, V = (x, y) => cam.toVideo(x, y, r);
      const b = a.box, pts = [V(b.x0, b.y0), V(b.x1, b.y0), V(b.x1, b.y1), V(b.x0, b.y1)];
      c.strokeStyle = '#3ddc84';
      c.beginPath(); pts.forEach(([x, y], i) => (i ? c.lineTo(X(x), Y(y)) : c.moveTo(X(x), Y(y)))); c.closePath(); c.stroke();
      c.fillStyle = '#3ddc84';
      const top = pts.reduce((m, q) => (q[1] < m[1] ? q : m));
      c.fillText(`${a.res.value} km/s · %${Math.round(a.res.conf * 100)}`, X(top[0]), Y(top[1]) - 6);
      const d = L.dial;
      if (d && cam.ref && cam.ref.g) {
        const [dx, dy] = V(d.cx, d.cy);
        c.strokeStyle = d.fit ? '#ff8a3d' : 'rgba(255,138,61,.5)';
        c.beginPath(); c.arc(X(dx), Y(dy), d.r * s, 0, Math.PI * 2); c.stroke();
        const pw = L.power && now - L.power.t < 0.4 ? L.power : null;
        if (pw) {
          // okunan GÜÇ (turuncu) / ŞARJ (mavi) yayını kadranın biraz dışına çiz
          const rr = (d.r * 1.08) * s, base = a.ang - Math.PI / 2 - (r * Math.PI) / 180;
          c.lineWidth = 5;
          if (pw.power > 0) { c.strokeStyle = '#f9b10f'; c.beginPath(); c.arc(X(dx), Y(dy), rr, base, base + (pw.power * Math.PI) / 180); c.stroke(); }
          if (pw.regen > 0) { c.strokeStyle = '#2bb7e6'; c.beginPath(); c.arc(X(dx), Y(dy), rr, base - (pw.regen * Math.PI) / 180, base); c.stroke(); }
          c.lineWidth = 2;
        }
      }
    }
    const sp = L.speed && now - L.speed.t < 1 ? `${L.speed.value} km/s` : '-';
    const pw = L.power && now - L.power.t < 0.5 ? L.power : null;
    const pt = pw ? (pw.regen > 0 ? `ŞARJ ${Math.round(pw.regen)}°` : `GÜÇ ${Math.round(pw.power)}°`) : '-';
    $('calRead').textContent = `Hız: ${sp} · ${pt}`;
  }
}
