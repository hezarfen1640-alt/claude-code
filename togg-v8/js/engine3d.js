// Seçili motorun canlı 3D modeli (three.js). Devir ve gazla hareket eder:
// pistonlu motorlarda krank-biyel-piston kinematiği ve ateşleme sırasına göre buji
// parlaması, Wankel'de eksantrik mil etrafında dönen üçgen rotorlar, jette fan/kompresör,
// yanma odası ışıması, ard yakıcı alevi, şok elmasları ve ses duvarı konisi.
// Gerçek devir ekranda izlenemeyecek kadar hızlı (8000 dev/dk = 133 tur/sn): görüntü
// yavaşlatılır (kırmızı çizgide ~7 tur/sn), oranlar ve sıra gerçektir.
import * as THREE from './vendor/three.module.min.js';

const TAU = Math.PI * 2;
const VIS = 0.05;           // görsel hız / gerçek hız

const M = {
  metal: () => new THREE.MeshStandardMaterial({ color: 0x9aa4ae, metalness: 0.55, roughness: 0.35 }),
  dark: () => new THREE.MeshStandardMaterial({ color: 0x4a525c, metalness: 0.6, roughness: 0.45 }),
  alu: () => new THREE.MeshStandardMaterial({ color: 0xd2d6dc, metalness: 0.45, roughness: 0.3 }),
  glass: () => new THREE.MeshPhysicalMaterial({ color: 0xbfd6e6, metalness: 0, roughness: 0.15, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide }),
  teal: () => new THREE.MeshStandardMaterial({ color: 0x38d6c8, metalness: 0.3, roughness: 0.4, emissive: 0x0b3a36 }),
  glow: (c) => new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }),
};

export class Engine3D {
  constructor(canvas) {
    this.canvas = canvas;
    this.ok = false;
    try {
      this.r = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' });
    } catch (e) {
      console.warn('WebGL yok', e);
      return;
    }
    this.ok = true;
    this.r.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.scene = new THREE.Scene();
    this.cam = new THREE.PerspectiveCamera(34, 1, 0.1, 100);
    this.scene.add(new THREE.HemisphereLight(0xdfe9f3, 0x1a1512, 1.1));
    const key = new THREE.DirectionalLight(0xffffff, 1.6);
    key.position.set(4, 6, 5);
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(0x38d6c8, 0.7);
    rim.position.set(-5, 2, -4);
    this.scene.add(rim);
    this.spark = new THREE.PointLight(0xffa040, 0, 3.5, 2);
    this.scene.add(this.spark);
    this.root = new THREE.Group();
    this.scene.add(this.root);
    this.yaw = 0.7; this.pitch = 0.32; this.dist = 7; this.auto = true;
    this.theta = 0;          // görsel krank açısı (rad, 0..4π)
    this.t = 0;
    this.drag(canvas);
    this.visible = true;
    if ('IntersectionObserver' in window) {
      new IntersectionObserver((es) => { this.visible = es[0].isIntersecting; }).observe(canvas);
    }
  }

  drag(el) {
    let p = null;
    el.addEventListener('pointerdown', (e) => { p = [e.clientX, e.clientY]; this.auto = false; el.setPointerCapture(e.pointerId); });
    el.addEventListener('pointermove', (e) => {
      if (!p) return;
      this.yaw -= (e.clientX - p[0]) * 0.01;
      this.pitch = Math.max(-0.2, Math.min(1.2, this.pitch + (e.clientY - p[1]) * 0.006));
      p = [e.clientX, e.clientY];
    });
    const up = () => { p = null; clearTimeout(this.autoT); this.autoT = setTimeout(() => (this.auto = true), 4000); };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  }

  clear() {
    this.root.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose?.(); });
    this.root.clear();
  }

  setEngine(prof) {
    if (!this.ok) return;
    this.prof = prof;
    this.clear();
    this.parts = null;
    if (prof.layout === 'rotary') this.buildRotary();
    else if (prof.layout === 'jet') this.buildJet(prof);
    else this.buildPiston(prof);
    // kadraj: modelin kapsadığı küre
    const box = new THREE.Box3().setFromObject(this.root);
    const sph = box.getBoundingSphere(new THREE.Sphere());
    this.center = sph.center;
    this.dist = (sph.radius / Math.sin((this.cam.fov * Math.PI) / 360)) * 0.88;
    this.yaw0 = prof.layout === 'rotary' ? 0.35 : prof.layout === 'jet' ? 0.45 : 0.75;
    this.yaw = this.yaw0;
  }

  // ---------- pistonlu (V / boxer) ----------
  buildPiston(p) {
    const n = p.cyl;
    const crankR = 0.32, rodL = 0.95, pistonR = 0.27, pistonH = 0.3, bore = pistonR + 0.03;
    const perBank = Math.ceil(n / 2);
    const pitch = 0.62;
    const half = p.layout === 'boxer' ? Math.PI / 2 : ((p.bankAngle / 2) * Math.PI) / 180;
    // ateşleme açıları (krank derecesi, 0..720)
    const fireAt = [];
    let a = 0;
    for (const d of p.fire) { fireAt.push(a); a += d; }
    // her bank için ateşleme sırasına göre silindir yerleşimi
    const slots = [[], []];
    const cyl = [];
    fireAt.forEach((F, k) => {
      const b = p.bank[k];
      const i = slots[b].length;
      slots[b].push(k);
      const beta = b ? half : -half;                        // silindir ekseni (dikeyden)
      const x = (i - (perBank - 1) / 2) * pitch + (b ? 0.14 : -0.14);
      // ateşleme anında piston ÜÖN'de: pim açısı ψ(F) = β
      const off = beta - (F * Math.PI) / 180;
      cyl.push({ k, b, beta, x, off, F: (F * Math.PI) / 180 });
    });
    const g = new THREE.Group();
    const steel = M.metal(), dark = M.dark(), alu = M.alu(), glass = M.glass(), teal = M.teal();
    // krank mili
    const shaftLen = perBank * pitch + 0.6;
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, shaftLen, 16), dark);
    shaft.rotation.z = Math.PI / 2;
    g.add(shaft);
    const crank = new THREE.Group();
    g.add(crank);
    const pistonGeo = new THREE.CylinderGeometry(pistonR, pistonR, pistonH, 24);
    const rodGeo = new THREE.BoxGeometry(0.07, 1, 0.12);
    const linerGeo = new THREE.CylinderGeometry(bore, bore, rodL + crankR * 2 + 0.25, 24, 1, true);
    const headGeo = new THREE.CylinderGeometry(bore + 0.04, bore + 0.04, 0.12, 24);
    const flashGeo = new THREE.SphereGeometry(0.22, 16, 12);
    for (const c of cyl) {
      // krank kolu: ağırlıklı iki yanak + pim
      const throwG = new THREE.Group();
      throwG.position.x = c.x;
      const web = new THREE.Mesh(new THREE.BoxGeometry(0.06, crankR + 0.22, 0.26), steel);
      web.position.y = crankR / 2 - 0.05;
      const web2 = web.clone(); web.position.x = -0.08; web2.position.x = 0.08;
      const pin = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.2, 12), alu);
      pin.rotation.z = Math.PI / 2; pin.position.y = crankR;
      throwG.add(web, web2, pin);
      crank.add(throwG);
      c.throwG = throwG;
      // silindir gömleği (şeffaf), kapak, piston, biyel
      const axis = new THREE.Group();
      axis.position.x = c.x;
      axis.rotation.x = c.beta;                 // Y ekseninden β kadar (Z'ye doğru) eğik
      const linerY = crankR + rodL - 0.05;
      const liner = new THREE.Mesh(linerGeo, glass);
      liner.position.y = linerY;
      const head = new THREE.Mesh(headGeo, teal);
      head.position.y = linerY + (rodL + crankR * 2 + 0.25) / 2 + 0.06;
      const flash = new THREE.Mesh(flashGeo, M.glow(0xffa53a));
      flash.position.y = head.position.y - 0.18;
      flash.scale.set(1, 0.6, 1);
      axis.add(liner, head, flash);
      g.add(axis);
      const piston = new THREE.Mesh(pistonGeo, alu);
      const rod = new THREE.Mesh(rodGeo, steel);
      g.add(piston, rod);
      Object.assign(c, { axis, piston, rod, flash, headY: head.position.y });
    }
    // kasnak ve volan
    const fly = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.62, 0.1, 40), dark);
    fly.rotation.z = Math.PI / 2; fly.position.x = shaftLen / 2 + 0.05;
    const mark = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.5, 0.06), teal);
    mark.position.set(shaftLen / 2 + 0.06, 0.32, 0);
    crank.add(fly, mark);
    g.position.y = -0.7;
    this.root.add(g);
    this.parts = { kind: 'piston', cyl, crank, crankR, rodL, pistonH };
  }

  // ---------- Wankel ----------
  buildRotary() {
    const g = new THREE.Group();
    const R = 0.75, e = 0.13;                       // rotor yarıçapı, eksantriklik
    const glass = M.glass(), dark = M.dark(), alu = M.alu(), teal = M.teal();
    // epitrokoid gövde çizgisi
    const pts = [];
    for (let i = 0; i <= 120; i++) {
      const a = (i / 120) * TAU;
      pts.push(new THREE.Vector2(e * Math.cos(3 * a) + (R + 0.04) * Math.cos(a), e * Math.sin(3 * a) + (R + 0.04) * Math.sin(a)));
    }
    const housingShape = new THREE.Shape(pts);
    // üçgen rotor: köşeler arası hafif şişkin yanaklar
    const rot = new THREE.Shape();
    const V = [0, 1, 2].map((k) => [R * Math.cos(Math.PI / 2 + (k * TAU) / 3), R * Math.sin(Math.PI / 2 + (k * TAU) / 3)]);
    rot.moveTo(V[0][0], V[0][1]);
    for (let k = 0; k < 3; k++) {
      const a = V[k], b = V[(k + 1) % 3];
      rot.quadraticCurveTo((a[0] + b[0]) * 0.62, (a[1] + b[1]) * 0.62, b[0], b[1]);
    }
    const rotors = [];
    for (let k = 0; k < 2; k++) {
      const z = (k - 0.5) * 0.7;
      const hs = new THREE.Mesh(new THREE.ExtrudeGeometry(housingShape, { depth: 0.36, bevelEnabled: false }), glass);
      hs.position.z = z - 0.18;
      const rim = new THREE.Mesh(new THREE.TorusGeometry(R + 0.2, 0.025, 8, 64), teal);
      rim.position.z = z;
      const rotor = new THREE.Mesh(new THREE.ExtrudeGeometry(rot, { depth: 0.28, bevelEnabled: true, bevelSize: 0.015, bevelThickness: 0.015, bevelSegments: 1 }), alu);
      const holder = new THREE.Group(); holder.position.z = z - 0.14; holder.add(rotor);
      const flash = new THREE.Mesh(new THREE.SphereGeometry(0.2, 12, 10), M.glow(0xffa53a));
      flash.position.set(R + 0.05, 0, z);
      g.add(hs, rim, holder, flash);
      rotors.push({ holder, rotor, flash, ph: k * Math.PI });
    }
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 2.2, 16), dark);
    shaft.rotation.x = Math.PI / 2;
    g.add(shaft);
    this.root.add(g);
    this.parts = { kind: 'rotary', rotors, e };
  }

  // ---------- jet ----------
  buildJet(p) {
    const g = new THREE.Group();
    const glass = M.glass(), dark = M.dark(), alu = M.alu(), teal = M.teal(), steel = M.metal();
    const L = 4.2;
    // nasel: yarısı kesik (içi görünsün)
    const nac = new THREE.Mesh(new THREE.CylinderGeometry(0.82, 0.7, L, 40, 1, true, 0, Math.PI * 1.25), steel);
    nac.material.side = THREE.DoubleSide;
    nac.rotation.z = Math.PI / 2;
    const shell = new THREE.Mesh(new THREE.CylinderGeometry(0.83, 0.71, L, 40, 1, true), glass);
    shell.rotation.z = Math.PI / 2;
    const lip = new THREE.Mesh(new THREE.TorusGeometry(0.82, 0.05, 10, 48), teal);
    lip.rotation.y = Math.PI / 2; lip.position.x = L / 2;
    g.add(nac, shell, lip);
    // fan (N1)
    const fan = new THREE.Group();
    fan.position.x = L / 2 - 0.35;
    const spinner = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.45, 24), alu);
    spinner.rotation.z = -Math.PI / 2; spinner.position.x = 0.2;
    fan.add(spinner);
    const blade = new THREE.BoxGeometry(0.04, 0.58, 0.16);
    for (let i = 0; i < p.blades; i++) {
      const b = new THREE.Mesh(blade, alu);
      const a = (i / p.blades) * TAU;
      b.position.set(0, Math.cos(a) * 0.48, Math.sin(a) * 0.48);
      b.rotation.x = -a; b.rotation.y = 0.5;
      fan.add(b);
    }
    g.add(fan);
    // kompresör ve türbin diskleri (N2)
    const comp = new THREE.Group();
    for (let s = 0; s < 7; s++) {
      const r = 0.5 - s * 0.035;
      const d = new THREE.Group();
      d.position.x = L / 2 - 0.8 - s * 0.17;
      const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.05, 20), dark);
      hub.rotation.z = Math.PI / 2;
      d.add(hub);
      for (let i = 0; i < 16; i++) {
        const b = new THREE.Mesh(new THREE.BoxGeometry(0.03, r - 0.2, 0.07), steel);
        const a = (i / 16) * TAU + s;
        b.position.set(0, Math.cos(a) * (0.2 + (r - 0.2) / 2), Math.sin(a) * (0.2 + (r - 0.2) / 2));
        b.rotation.x = -a; b.rotation.y = 0.6;
        d.add(b);
      }
      comp.add(d);
    }
    g.add(comp);
    const coreShaft = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, L - 0.6, 12), dark);
    coreShaft.rotation.z = Math.PI / 2;
    g.add(coreShaft);
    // yanma odası ışıması
    const burner = new THREE.Mesh(new THREE.TorusGeometry(0.36, 0.08, 12, 40), M.glow(0xff7a1a));
    burner.rotation.y = Math.PI / 2; burner.position.x = -0.15;
    g.add(burner);
    // ard yakıcı alevi + şok elmasları
    const flameMat = M.glow(0xff8a2a), coreMat = M.glow(0x9fd8ff);
    const flame = new THREE.Mesh(new THREE.ConeGeometry(0.55, 3.2, 32, 1, true), flameMat);
    flame.rotation.z = Math.PI / 2; flame.position.x = -L / 2 - 1.55;
    const core = new THREE.Mesh(new THREE.ConeGeometry(0.32, 2.4, 24, 1, true), coreMat);
    core.rotation.z = Math.PI / 2; core.position.x = -L / 2 - 1.15;
    g.add(flame, core);
    const diamonds = [];
    for (let i = 0; i < 6; i++) {
      const d = new THREE.Mesh(new THREE.SphereGeometry(0.16 - i * 0.015, 14, 10), M.glow(0xfff1c4));
      d.scale.set(1.9, 1, 1);
      d.position.x = -L / 2 - 0.45 - i * 0.52;
      g.add(d);
      diamonds.push(d);
    }
    // ses duvarı (Mach) konisi
    const cone = new THREE.Mesh(new THREE.ConeGeometry(1, 1, 48, 1, true), M.glow(0xcfefff));
    cone.rotation.z = -Math.PI / 2;
    cone.visible = false;
    g.add(cone);
    this.root.add(g);
    this.parts = { kind: 'jet', fan, comp, burner, flame, core, diamonds, cone, L, boomT: -1, n2: 0 };
  }

  /** Ses duvarı efekti */
  boom() { if (this.parts && this.parts.kind === 'jet') this.parts.boomT = 0; }

  resize() {
    if (!this.ok) return;
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (!w || !h) return;
    if (w !== this.w || h !== this.h) {
      this.w = w; this.h = h;
      this.r.setSize(w, h, false);
      this.cam.aspect = w / h;
      this.cam.updateProjectionMatrix();
    }
  }

  /** dt sn, rpm, load 0..1, on: motor çalışıyor mu */
  frame(dt, rpm, load, on, extra = {}) {
    if (!this.ok || !this.parts || !this.visible) return;
    this.resize();
    this.t += dt;
    const P = this.parts;
    // kendiliğinden yavaşça sağa-sola salınır; parmakla çevrilebilir
    if (this.auto) {
      this.sway = (this.sway || 0) + dt * 0.3;
      this.yaw += (this.yaw0 + 0.55 * Math.sin(this.sway) - this.yaw) * Math.min(1, dt * 1.5);
    }
    const fit = this.cam.aspect < 1 ? 1 / Math.max(0.5, this.cam.aspect) : 1;
    const d = this.dist * fit, c = this.center;
    this.cam.position.set(c.x + Math.sin(this.yaw) * Math.cos(this.pitch) * d, c.y + Math.sin(this.pitch) * d, c.z + Math.cos(this.yaw) * Math.cos(this.pitch) * d);
    this.cam.lookAt(c);
    const prev = this.theta;
    this.theta += (rpm / 60) * TAU * VIS * dt;
    let sparkI = 0;
    if (P.kind === 'piston') sparkI = this.animPiston(P, prev, load, on);
    else if (P.kind === 'rotary') sparkI = this.animRotary(P, prev, load, on);
    else this.animJet(P, dt, rpm, load, on, extra);
    this.spark.intensity += (sparkI - this.spark.intensity) * 0.5;
    if (this.theta > 1e4) this.theta -= 4 * Math.PI * 795; // taşmayı önle (720° katı)
    this.r.render(this.scene, this.cam);
  }

  animPiston(P, prev, load, on) {
    const { cyl, crank, crankR: r, rodL: Lr, pistonH } = P;
    crank.rotation.x = this.theta;
    const th = this.theta, c4 = 4 * Math.PI;
    let best = 0;
    for (const c of cyl) {
      const psi = th + c.off;                     // pim açısı (dikeyden)
      c.throwG.rotation.x = c.off;
      const al = psi - c.beta;
      const s = Math.sin(al), dd = r * Math.cos(al) + Math.sqrt(Lr * Lr - r * r * s * s);
      const ux = Math.sin(c.beta), uy = Math.cos(c.beta);
      // eksen: dikeyden β, Z yönüne (krank dönme ekseni X)
      const pinY = Math.cos(psi) * r, pinZ = Math.sin(psi) * r;
      const pY = uy * dd, pZ = ux * dd;
      c.piston.position.set(c.x, pY + uy * pistonH / 2, pZ + ux * pistonH / 2);
      c.piston.rotation.x = c.beta;
      const mY = (pinY + pY) / 2, mZ = (pinZ + pZ) / 2;
      const len = Math.hypot(pY - pinY, pZ - pinZ);
      c.rod.position.set(c.x, mY, mZ);
      c.rod.scale.y = len;
      c.rod.rotation.x = Math.atan2(pZ - pinZ, pY - pinY);
      // ateşleme: krank açısı (720° çevrimde) bu silindirin ateşleme açısını geçtiyse
      const ph = (((th - c.F) % c4) + c4) % c4;  // ateşlemeden beri geçen açı
      const f = on && ph < 0.9 ? (1 - ph / 0.9) * (0.35 + 0.65 * load) : 0;
      c.flash.material.opacity = f;
      if (f > best) { best = f; this.spark.position.set(c.x, c.headY * Math.cos(c.beta) - 0.85, c.headY * Math.sin(c.beta)); }
    }
    return best * 3;
  }

  animRotary(P, prev, load, on) {
    let best = 0;
    for (const R of P.rotors) {
      const a = this.theta + R.ph;
      // rotor merkezi eksantrik etrafında döner, rotor mil hızının 1/3'üyle kendi etrafında
      R.holder.position.x = Math.cos(a) * P.e;
      R.holder.position.y = Math.sin(a) * P.e;
      R.rotor.rotation.z = a / 3;
      const ph = ((a % TAU) + TAU) % TAU;
      const f = on && ph < 1.0 ? (1 - ph) * (0.4 + 0.6 * load) : 0;
      R.flash.material.opacity = f;
      if (f > best) { best = f; this.spark.position.set(0, 0, R.flash.position.z > 0 ? -0.9 : 0.9); }
    }
    return best * 3;
  }

  animJet(P, dt, rpm, load, on, extra) {
    const n1 = rpm / this.prof.redline;
    P.n2 += ((0.62 + 0.38 * n1) * (rpm > 50 ? 1 : 0) - P.n2) * Math.min(1, dt * 3);
    P.fan.rotation.x -= (rpm / 60) * TAU * 0.02 * dt;
    P.comp.rotation.x -= ((P.n2 * this.prof.hpMax) / 60) * TAU * 0.012 * dt;
    const burn = on ? 0.25 + 0.75 * load : 0;
    P.burner.material.opacity = burn * (0.75 + 0.25 * Math.sin(this.t * 40));
    const ab = extra.afterburner ? 1 : 0;
    P.ab = (P.ab || 0) + (ab - (P.ab || 0)) * Math.min(1, dt * 4);
    const fl = 0.85 + 0.15 * Math.sin(this.t * 53) * Math.sin(this.t * 17);
    P.flame.material.opacity = P.ab * 0.55 * fl;
    P.flame.scale.set(1, 0.6 + 0.5 * P.ab * fl, 1);
    P.core.material.opacity = (0.15 * n1 * on + 0.5 * P.ab) * fl;
    P.diamonds.forEach((d, i) => { d.material.opacity = P.ab * (0.85 - i * 0.12) * (0.8 + 0.2 * Math.sin(this.t * 30 + i)); });
    this.spark.position.set(-P.L / 2 - 0.5, 0, 0);
    if (P.boomT >= 0) {
      P.boomT += dt;
      const u = P.boomT / 1.2;
      P.cone.visible = u < 1;
      P.cone.scale.set(4 * u + 0.5, 6 * u + 1, 4 * u + 0.5);
      P.cone.position.x = -1 - 3 * u;
      P.cone.material.opacity = 0.5 * (1 - u);
      if (u >= 1) P.boomT = -1;
    }
    this.sparkLevel = P.ab;
    return P.ab * 4 + burn * 0.6;
  }
}
