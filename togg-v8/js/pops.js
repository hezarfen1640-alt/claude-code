// Gerçek kayıttan patlama ayıklama: yüklenen ses/videodaki her egzoz
// patlamasının başlangıcını bulur, ayrı parçalara keser ve normalize eder.

const HOP_MS = 2;

/** Kanalları tek kanala indir */
export function mixdown(channels) {
  if (channels.length === 1) return channels[0];
  const n = channels[0].length, out = new Float32Array(n);
  for (const ch of channels) for (let i = 0; i < n; i++) out[i] += ch[i] / channels.length;
  return out;
}

/**
 * data: mono örnekler, sr: örnekleme hızı. Dönüş: en yüksekten başlayarak
 * en fazla `max` adet patlama parçası (Float32Array, tepe 0,9).
 */
export function slicePops(data, sr, max = 24) {
  const hop = Math.max(1, Math.round((sr * HOP_MS) / 1000));
  const H = Math.floor(data.length / hop);
  if (H < 10) return [];
  // 2 ms'lik pencerelerde tepe genliği
  const env = new Float32Array(H);
  let gPeak = 0;
  for (let h = 0; h < H; h++) {
    let p = 0;
    for (let i = h * hop, e = i + hop; i < e; i++) {
      const a = Math.abs(data[i]);
      if (a > p) p = a;
    }
    env[h] = p;
    if (p > gPeak) gPeak = p;
  }
  if (gPeak < 1e-3) return [];

  // genel gürültü tabanı (en sessiz %10) + son 300 ms'nin ortalaması;
  // başlangıç = ani sıçrama (kayıt doğrudan patlamayla başlasa da yakalanır)
  const sorted = Float32Array.from(env).sort();
  const floor = Math.max(sorted[Math.floor(H * 0.1)], 1e-4);
  const bgN = Math.round(300 / HOP_MS), riseN = Math.round(20 / HOP_MS);
  const refr = Math.round(60 / HOP_MS);
  const onsets = [], bgAt = [];
  let bgSum = 0, last = -1e9;
  for (let h = 0; h < H; h++) {
    const local = h > 0 ? bgSum / Math.min(h, bgN) : floor;
    const bg = Math.max(floor, Math.min(local, 4 * floor));
    let prev = floor;
    for (let k = Math.max(0, h - riseN); k < h; k++) prev = Math.max(prev, env[k]);
    if (env[h] > 0.15 * gPeak && env[h] > 3 * bg && env[h] > 2 * prev && h - last > refr) {
      onsets.push(h);
      bgAt.push(bg);
      last = h;
    }
    bgSum += env[h];
    if (h >= bgN) bgSum -= env[h - bgN];
  }

  const slices = [];
  const fadeIn = Math.round(sr * 0.002), fadeOut = Math.round(sr * 0.02);
  for (let k = 0; k < onsets.length; k++) {
    const s0 = Math.max(0, (onsets[k] - 2) * hop);
    const lim = k + 1 < onsets.length ? (onsets[k + 1] - 1) * hop : data.length;
    let s1 = Math.min(lim, s0 + Math.round(sr * 0.3));
    // tepe ve kuyruk
    let pk = 0;
    for (let i = s0; i < s1; i++) pk = Math.max(pk, Math.abs(data[i]));
    if (pk < 0.25 * gPeak) continue;
    let end = s0;
    const floor = Math.max(0.03 * pk, 2.5 * bgAt[k]); // arka plan gürültüsünü kesme
    for (let h = Math.floor(s0 / hop); h * hop < s1; h++) if (env[h] > floor) end = Math.min(s1, (h + 1) * hop);
    s1 = Math.min(s1, end + fadeOut);
    if (s1 - s0 < sr * 0.015) continue;
    const out = new Float32Array(s1 - s0);
    const g = 0.9 / pk;
    for (let i = 0; i < out.length; i++) {
      let w = 1;
      if (i < fadeIn) w = i / fadeIn;
      const fromEnd = out.length - 1 - i;
      if (fromEnd < fadeOut) w *= fromEnd / fadeOut;
      out[i] = data[s0 + i] * g * w;
    }
    slices.push({ pk, out });
  }
  slices.sort((a, b) => b.pk - a.pk);
  return slices.slice(0, max).map((s) => s.out);
}

// ---- kalıcı saklama (IndexedDB): yüklenen dosya tekrar açılışta kullanılır ----
const DB = 'togg-v8', STORE = 'files';

function open() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

export async function saveFile(key, value) {
  try {
    const db = await open();
    await new Promise((res, rej) => {
      const tx = db.transaction(STORE, 'readwrite');
      value == null ? tx.objectStore(STORE).delete(key) : tx.objectStore(STORE).put(value, key);
      tx.oncomplete = res;
      tx.onerror = () => rej(tx.error);
    });
  } catch (_) {}
}

export async function loadFile(key) {
  try {
    const db = await open();
    return await new Promise((res) => {
      const r = db.transaction(STORE).objectStore(STORE).get(key);
      r.onsuccess = () => res(r.result || null);
      r.onerror = () => res(null);
    });
  } catch (_) {
    return null;
  }
}
