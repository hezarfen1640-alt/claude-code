// Kamera ayar ekranı: kullanıcı canlı görüntüde Togg ekranındaki
// 1) hız rakamlarını kutu içine alır, 2) ivme kadranının merkezine,
// 3) en dış halkasına dokunur. Sonra canlı okuma gösterilir.

const $ = (id) => document.getElementById(id);

const STEPS = {
  speed: 'Adım 1/3 · <b>Hız rakamlarının</b> üzerinden parmağını sürükleyip kutu çiz.',
  gc: 'Adım 2/3 · <b>İvme kadranının ortasına</b> dokun.',
  gr: 'Adım 3/3 · İvme kadranının <b>en dış halkasına</b> dokun.',
  live: 'Canlı okuma. Doğruysa <b>Kaydet</b>; değilse kutuya yeniden dokunup çiz.',
};

export class CalibrationUI {
  constructor(cam, { onClose } = {}) {
    this.cam = cam;
    this.onClose = onClose || (() => {});
    this.el = $('camCal');
    this.view = $('calView');
    this.cv = $('calCv');
    this.ctx = this.cv.getContext('2d');
    this.step = 'speed';
    this.draft = null;
    this.drag = null;
    this.raf = 0;
    this.cv.addEventListener('pointerdown', (e) => this.down(e));
    this.cv.addEventListener('pointermove', (e) => this.move(e));
    this.cv.addEventListener('pointerup', (e) => this.up(e));
    $('calClose').onclick = () => this.close(false);
    $('calDone').onclick = () => this.close(true);
    $('calSkip').onclick = () => this.skip();
  }

  open() {
    const c = this.cam.cal;
    this.draft = { speed: c.speed ? { ...c.speed } : null, g: c.g ? { ...c.g } : null };
    this.step = this.draft.speed || this.draft.g ? 'live' : 'speed';
    this.el.hidden = false;
    // video tam görünür olsun (sürüşte gizli küçük öğe)
    this.view.insertBefore(this.cam.video, this.cv);
    this.cam.video.classList.remove('camvid');
    this.cam.cal = this.draft;
    this.setStep(this.step);
    const loop = () => { this.draw(); this.raf = requestAnimationFrame(loop); };
    this.raf = requestAnimationFrame(loop);
  }

  close(save) {
    cancelAnimationFrame(this.raf);
    if (save) {
      this.cam.cal = this.draft;
      this.cam.saveCal();
    } else this.cam.cal = this.cam.loadCal();
    this.cam.video.classList.add('camvid');
    document.body.appendChild(this.cam.video);
    this.el.hidden = true;
    this.onClose(save);
  }

  setStep(s) {
    this.step = s;
    $('calStep').innerHTML = STEPS[s];
    $('calSkip').hidden = s === 'live';
    $('calSkip').textContent = s === 'speed' ? 'Hız yok, atla' : 'İvme yok, atla';
  }

  skip() {
    if (this.step === 'speed') { this.draft.speed = null; this.setStep('gc'); }
    else { this.draft.g = null; this.setStep('live'); }
  }

  /** Ekran noktası -> video oranı (object-fit: contain hesabı) */
  map(e) {
    const r = this.cv.getBoundingClientRect();
    const v = this.cam.video;
    const vw = v.videoWidth || 16, vh = v.videoHeight || 9;
    const s = Math.min(r.width / vw, r.height / vh);
    const ox = (r.width - vw * s) / 2, oy = (r.height - vh * s) / 2;
    return {
      x: Math.min(1, Math.max(0, (e.clientX - r.left - ox) / (vw * s))),
      y: Math.min(1, Math.max(0, (e.clientY - r.top - oy) / (vh * s))),
      s, ox, oy, vw, vh,
    };
  }

  down(e) {
    this.cv.setPointerCapture(e.pointerId);
    const p = this.map(e);
    if (this.step === 'live') {
      // canlı modda kutunun içine dokunmak hız kutusunu yeniden çizer
      this.setStep('speed');
    }
    if (this.step === 'speed') this.drag = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
  }

  move(e) {
    if (!this.drag) return;
    const p = this.map(e);
    this.drag.x1 = p.x; this.drag.y1 = p.y;
  }

  up(e) {
    const p = this.map(e);
    if (this.step === 'speed' && this.drag) {
      const d = this.drag;
      this.drag = null;
      const x = Math.min(d.x0, d.x1), y = Math.min(d.y0, d.y1), w = Math.abs(d.x1 - d.x0), h = Math.abs(d.y1 - d.y0);
      if (w < 0.02 || h < 0.02) return;
      this.draft.speed = { x, y, w, h };
      this.setStep(this.draft.g && this.draft.g.r ? 'live' : 'gc');
    } else if (this.step === 'gc') {
      this.draft.g = { cx: p.x, cy: p.y, r: 0 };
      this.setStep('gr');
    } else if (this.step === 'gr' && this.draft.g) {
      const g = this.draft.g;
      const dx = (p.x - g.cx) * p.vw, dy = (p.y - g.cy) * p.vh;
      const r = Math.hypot(dx, dy) / p.vw;
      if (r < 0.01) return;
      g.r = r;
      this.setStep('live');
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
    const v = this.cam.video;
    const vw = v.videoWidth || 16, vh = v.videoHeight || 9;
    const s = Math.min(W / vw, H / vh), ox = (W - vw * s) / 2, oy = (H - vh * s) / 2;
    const X = (x) => ox + x * vw * s, Y = (y) => oy + y * vh * s;
    c.lineWidth = 2;
    c.font = '600 14px "Saira Semi Condensed", system-ui, sans-serif';
    const box = this.drag
      ? { x: Math.min(this.drag.x0, this.drag.x1), y: Math.min(this.drag.y0, this.drag.y1), w: Math.abs(this.drag.x1 - this.drag.x0), h: Math.abs(this.drag.y1 - this.drag.y0) }
      : this.draft.speed;
    const last = this.cam.last;
    if (box) {
      c.strokeStyle = '#38d6c8';
      c.strokeRect(X(box.x), Y(box.y), box.w * vw * s, box.h * vh * s);
      if (!this.drag) {
        // okunan rakam kutuları
        const raw = last.speedRaw;
        if (raw && raw.boxes) {
          const kx = (box.w * vw * s) / 160, ky = (box.h * vh * s) / this.cam.sCv.height;
          c.strokeStyle = 'rgba(255,255,255,.7)'; c.lineWidth = 1;
          for (const b of raw.boxes) c.strokeRect(X(box.x) + b.x0 * kx, Y(box.y) + b.y0 * ky, (b.x1 - b.x0 + 1) * kx, (b.y1 - b.y0 + 1) * ky);
          c.lineWidth = 2;
        }
        c.fillStyle = '#38d6c8';
        c.fillText(raw ? `${raw.value} km/s · %${Math.round(raw.conf * 100)}` : 'rakam aranıyor', X(box.x), Y(box.y) - 6);
      }
    }
    const g = this.draft.g;
    if (g) {
      const cx = X(g.cx), cy = Y(g.cy), R = g.r * vw * s;
      c.strokeStyle = '#ff8a3d';
      c.beginPath(); c.moveTo(cx - 8, cy); c.lineTo(cx + 8, cy); c.moveTo(cx, cy - 8); c.lineTo(cx, cy + 8); c.stroke();
      if (R > 0) {
        c.beginPath(); c.arc(cx, cy, R, 0, Math.PI * 2); c.stroke();
        const b = last.ball;
        if (b && performance.now() / 1000 - b.t < 0.5) {
          c.fillStyle = '#ff8a3d';
          c.beginPath(); c.arc(cx + b.x * R, cy + b.y * R, 6, 0, Math.PI * 2); c.fill();
        }
      }
    }
    const sp = last.speed && performance.now() / 1000 - last.speed.t < 1 ? `${last.speed.value} km/s` : '-';
    const bl = last.ball && performance.now() / 1000 - last.ball.t < 0.5 ? 'bulundu' : '-';
    $('calRead').textContent = `Hız: ${sp} · Top: ${bl}`;
  }
}
