// Seçilebilir motorlar. Ateşleme aralıkları, devir sınırları ve yerleşim gerçek motorlardan
// (bkz. README "Motorlar" bölümü ve kaynakları); ses sentezle üretilir, kayıt çalınmaz.
//
// fire : bir çevrimdeki (4 zamanlıda 720° krank, Wankel'de eksantrik mil) ateşlemeler
//        arası açılar; toplam 720.
// bank : her ateşlemenin hangi egzoz hattına gittiği (0/1).
// pulse: egzoz darbesinin krank derecesi cinsinden uzunluğu; attack: açılma keskinliği.
// pipes/heads: hat başına [gecikme sn, geri besleme, sönüm] (boru rezonansı).
// body : [Hz, Q, dB] gövde/susturucu rezonansları.

const alt = (a, b, n) => Array.from({ length: 2 * n }, (_, i) => (i % 2 ? b : a));

export const ENGINES = [
  {
    id: 'v8', name: 'V8 5.0 Crossplane', short: 'V8', type: 'piston', layout: 'V', cyl: 8, bankAngle: 90,
    desc: 'Klasik Amerikan V8: düzensiz bank darbeleri, kalın homurtu',
    fire: Array(8).fill(90), bank: [0, 1, 0, 1, 1, 0, 1, 0],
    amp: [1.0, 0.94, 1.05, 0.97, 1.03, 0.95, 1.04, 0.98],
    pulse: 170, attack: 0.09,
    heads: [[0.0021, -0.35, 0.7], [0.0026, -0.35, 0.7]],
    pipes: [[0.0098, -0.5, 0.55], [0.0113, -0.5, 0.5]],
    body: [[115, 1.1, 7], [380, 1.4, 4], [1250, 1.2, 2.5]],
    raspHz: 2100, rasp: 1, lope: 0.22, xmix: 0.55, muff: 650, muffLoad: 4200, drive: 1,
    idle: 850, redline: 7800, limiter: 8000, limHz: 13, pops: 1, gain: 1,
  },
  {
    id: 'v10', name: 'V10 5.2 (90/54° düzensiz)', short: 'V10', type: 'piston', layout: 'V', cyl: 10, bankAngle: 90,
    desc: 'İtalyan-Alman süper otomobil V10: 90° ve 54° arayla ateşler, sert ve yüksek çığlık',
    fire: alt(90, 54, 5), bank: alt(0, 1, 5),
    amp: [1.0, 0.97, 1.03, 0.98, 1.02, 0.96, 1.04, 0.99, 1.01, 0.97],
    runner: [0, 7, 3, 11, 1, 9, 4, 13, 2, 8], pw: [1.0, 0.86, 1.08, 0.9, 1.0, 0.84, 1.1, 0.92, 0.96, 0.88], jit: 3,
    pulse: 175, attack: 0.1,
    heads: [[0.0017, -0.35, 0.72], [0.0019, -0.35, 0.72]],
    pipes: [[0.0083, -0.48, 0.58], [0.0091, -0.48, 0.56]],
    body: [[125, 1.0, 7], [420, 1.3, 4], [1350, 1.2, 1.5]],
    raspHz: 2000, rasp: 0.7, lope: 0.07, xmix: 0.5, muff: 600, muffLoad: 3600, drive: 1.05,
    idle: 1000, redline: 8700, limiter: 8800, limHz: 15, pops: 0.8, gain: 0.95,
  },
  {
    id: 'v12', name: 'V12 6.5 (65°)', short: 'V12', type: 'piston', layout: 'V', cyl: 12, bankAngle: 65,
    desc: '65° V12: 65°/55° arayla 12 ateşleme, pürüzsüz ve tiz Formula sesi',
    fire: alt(65, 55, 6), bank: alt(0, 1, 6),
    amp: [1.0, 0.98, 1.02, 0.99, 1.01, 0.98, 1.02, 1.0, 0.99, 1.01, 0.98, 1.0],
    runner: [0, 6, 2, 9, 4, 11, 1, 7, 3, 10, 5, 8], pw: [1.0, 0.88, 1.06, 0.92, 1.02, 0.86, 1.08, 0.9, 0.98, 0.87, 1.05, 0.93], jit: 2.5,
    pulse: 160, attack: 0.1,
    heads: [[0.0014, -0.32, 0.75], [0.0015, -0.32, 0.75]],
    pipes: [[0.0069, -0.46, 0.6], [0.0074, -0.46, 0.6]],
    body: [[140, 1.0, 6.5], [500, 1.3, 4], [1550, 1.2, 1.5]],
    raspHz: 2200, rasp: 0.6, lope: 0.04, xmix: 0.5, muff: 620, muffLoad: 3600, drive: 0.95,
    idle: 1000, redline: 8900, limiter: 9000, limHz: 16, pops: 0.5, gain: 0.95,
  },
  {
    id: 'f6', name: 'Boxer-6 4.0 (9000 dev/dk)', short: 'B6', type: 'piston', layout: 'boxer', cyl: 6, bankAngle: 180,
    desc: 'Karşılıklı 6 silindir, 120° eşit ateşleme: metalik emme uğultusu ve 9000 devir',
    fire: Array(6).fill(120), bank: [0, 1, 0, 1, 0, 1],
    amp: [1.0, 0.97, 1.02, 0.99, 1.01, 0.97],
    runner: [0, 15, 5, 19, 3, 17], pw: [1.0, 0.78, 1.06, 0.82, 0.96, 0.8], jit: 4, cov: 0.08,
    pulse: 175, attack: 0.095,
    heads: [[0.0016, -0.4, 0.68], [0.0017, -0.4, 0.68]],
    pipes: [[0.0078, -0.52, 0.55], [0.0081, -0.52, 0.55]],
    body: [[120, 1.0, 6.5], [560, 1.4, 4], [1700, 1.5, 2]],
    raspHz: 2100, rasp: 0.75, lope: 0.05, xmix: 0.6, muff: 600, muffLoad: 3800, drive: 1.05,
    idle: 950, redline: 9000, limiter: 9100, limHz: 15, pops: 0.7, gain: 1,
  },
  {
    id: 'rot', name: 'Wankel 2 rotor (brap)', short: 'R2', type: 'piston', layout: 'rotary', cyl: 2, bankAngle: 0,
    desc: 'Çift rotorlu Wankel: her rotor mil turunda bir ateşler, uzun egzoz darbesi "brap-brap"',
    fire: [180, 180, 180, 180], bank: [0, 0, 0, 0], amp: [1.0, 0.95, 1.0, 0.95],
    runner: [0, 22, 5, 27], pw: [1.0, 0.68, 0.9, 0.72], jit: 14, cov: 0.2,
    pulse: 250, attack: 0.06,
    heads: [[0.0024, -0.45, 0.6], [0.0024, -0.45, 0.6]],
    pipes: [[0.0106, -0.6, 0.5], [0.0106, -0.6, 0.5]],
    body: [[90, 0.9, 7], [380, 1.0, 4.5], [1250, 0.9, 2.5]],
    raspHz: 1500, rasp: 1.3, lope: 0.38, xmix: 1, muff: 560, muffLoad: 3400, drive: 1.35, realGain: 1.6,
    idle: 1000, redline: 9000, limiter: 9200, limHz: 12, pops: 1.35, gain: 0.85,
  },
  {
    id: 'jet', name: 'Jet + ard yakıcı (süpersonik)', short: 'JET', type: 'jet', layout: 'jet', cyl: 0,
    desc: 'Süpersonik kara rekoru aracındaki gibi ard yakıcılı turbofan: türbin ıslığı, fan "buzz-saw", ard yakıcı gürlemesi ve ses duvarı patlaması',
    idle: 2600, redline: 8393, limiter: 8393, gain: 1, pops: 0,
    blades: 23,            // fan kanat geçiş frekansı = N1/60 × 23
    hpMax: 12484,          // yüksek basınç mili azami devri
    spoolUp: 1.6, spoolDown: 1.1,
  },
];

export const engineById = (id) => ENGINES.find((e) => e.id === id) || ENGINES[0];

/** Bir çevrimdeki (720°) ateşleme sayısı -> sn'deki ateşleme frekansı */
export function firingHz(p, rpm) {
  return p.type === 'jet' ? 0 : ((rpm / 60) * p.fire.length) / 2;
}
