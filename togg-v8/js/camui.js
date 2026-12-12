// Canlı kamera görünümü: fotoğraf çekme / dokunma yok. Kamera Togg ekranını kendisi bulur
// (hız rakamı + GÜÇ/ŞARJ halkası); burada yalnız ne algılandığı gösterilir.
// Yeşil çokgen: bulunan hız rakamı; turuncu çember: güç kadranı; sarı/mavi yay: okunan GÜÇ/ŞARJ.

const $ = (id) => document.getElementById(id);

export class LiveView {
  constructor(cam, { onClose, onOff, onReset } = {}) {
    this.cam = cam;
    this.onClose = onClose || (() => {});
    this.onOff = onOff || (() => {});
    this.onReset = onReset || (() => {});
    this.el = $('live');
    this.view = $('liveView');
    this.cv = $('liveCv');
    this.ctx = this.cv.getContext('2d');
    this.raf = 0;
    $('liveClose').onclick = () => this.close();
    $('liveReset').onclick = () => { this.cam.resetRef(); this.onReset(); };
    $('liveOff').onclick = () => { this.close(); this.onOff(); };
  }

  get isOpen() { return !this.el.hidden; }

  open() {
    if (this.isOpen) return;
    this.view.insertBefore(this.cam.video, this.cv);
    this.cam.video.play().catch(() => {});
    this.el.hidden = false;
    const loop = () => { this.draw(); this.raf = requestAnimationFrame(loop); };
    this.raf = requestAnimationFrame(loop);
  }

  close() {
    if (!this.isOpen) return;
    cancelAnimationFrame(this.raf);
    this.el.hidden = true;
    this.onClose();   // uygulama videoyu küçük vizöre geri koyar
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
    const X = (x) => ox + x * s, Y = (y) => oy + y * s;
    c.lineWidth = 2;
    c.font = '600 14px "Saira Semi Condensed", system-ui, sans-serif';
    const now = performance.now() / 1000;
    const cam = this.cam, L = cam.last;
    const a = L.anchor && now - L.anchor.t < 0.4 ? L.anchor : null;
    if (a) {
      // kamera kareyi telefonun tutuş yönüne göre döndürür: çizim için geri çevir
      const r = a.rot || 0, V = (x, y) => cam.toVideo(x, y, r);
      const b = a.box, pts = [V(b.x0, b.y0), V(b.x1, b.y0), V(b.x1, b.y1), V(b.x0, b.y1)];
      c.strokeStyle = a.weak ? 'rgba(61,220,132,.5)' : '#3ddc84';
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
          // okunan GÜÇ (sarı) / ŞARJ (mavi) yayını kadranın biraz dışına çiz
          const rr = (d.r * 1.08) * s, base = a.ang - Math.PI / 2 - (r * Math.PI) / 180;
          c.lineWidth = 5;
          if (pw.power > 0) { c.strokeStyle = '#f9b10f'; c.beginPath(); c.arc(X(dx), Y(dy), rr, base, base + (pw.power * Math.PI) / 180); c.stroke(); }
          if (pw.regen > 0) { c.strokeStyle = '#2bb7e6'; c.beginPath(); c.arc(X(dx), Y(dy), rr, base - (pw.regen * Math.PI) / 180, base); c.stroke(); }
          c.lineWidth = 2;
        }
      }
    } else if (cam.running) {
      c.fillStyle = 'rgba(255,255,255,.75)';
      c.textAlign = 'center';
      c.fillText('Togg ekranı aranıyor…', W / 2, H / 2);
      c.textAlign = 'start';
    }
    const sp = L.speed && now - L.speed.t < 1 ? `${L.speed.value} km/s` : '-';
    const pw = L.power && now - L.power.t < 0.5 ? L.power : null;
    const pt = pw ? (pw.regen > 0 ? `ŞARJ ${Math.round(pw.regen)}°` : `GÜÇ ${Math.round(pw.power)}°`) : '-';
    $('liveRead').textContent = `Hız: ${sp} · ${pt} · yerleşim ${cam.refLearned >= 20 ? 'öğrenildi' : 'öğreniliyor'}`;
  }
}
