#!/usr/bin/env python3
"""Rölantiden yüksek devire yavaşça çıkan TEK bir gerçek kayıttan çok devirli motor ses bankası.

Eski yöntem (build_engines.py) yalnız rölanti darbelerini her devre geriyordu: yüksek devirde
5-7 kat hızlandırma tınıyı bozuyordu. Burada kayıt baştan sona devirle etiketlenir; uygulama her
an hedef devre en yakın bölgedeki gerçek motor çevrimlerini çalar (en çok ±%6 zaman ölçekleme).

Çevrim (4 zamanlıda 2 tur, V8'de 8 ateşleme) izlenir ve işaretlenir: çevrim düzenli tekrar ettiği
için işaretler kaymaz. Çapraz krank V8'de ateşlemeler zamanca eşit aralıklı (90°) olduğundan her
çevrim 8 ateşleme işaretine bölünür; tane = 2 ateşleme. Taneler kayıttaki sırayla çalındığı için
gerçek ateşleme düzeni (bank'tan bank'a değişen darbeler = V8 homurtusu) korunur, perde ise ateşleme
düzeyinde doğru kayar. Devir = 120 · çevrim frekansı.

1) Çevrim frekansı izi: her 50 ms'de 12 harmoniklik tarak (çizgi tepeleri − aradaki çukurlar),
   ani sıçramaya ceza veren dinamik programlama (Viterbi).
2) Çevrim işaretleri: izden beklenen periyodun ±%6'sında, bir önceki çevrimle en iyi örtüşen yer.
3) Devirle kaymayan sabit tonlar (fan, kayıt cihazı uğultusu) çentiklenir; çok alçak frekans
   (rüzgâr) süzülür; seviye −20 dBFS RMS.

Kaynaklar (Freesound, serbest lisans; atıflar engines.json içinde):
  v8: 238847 "1953 Studebaker Idle up to 6000rpm" — lonemonk — CC BY 4.0

Kullanım: python3 tools/build_sweep_bank.py v8   (curl, ffmpeg, numpy, scipy gerekir)
"""
import json
import os
import subprocess
import sys

import numpy as np
import scipy.io.wavfile as wf
import scipy.signal as ss

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', 'sounds')
CACHE = os.environ.get('ENG_CACHE', '/tmp/togg-eng-cache')
SR = 16000

SOURCES = {
    # motor: (freesound id, kullanıcı id, kullanıcı adı, başlık, lisans, başlangıç s, bitiş s, çevrim frekansı aralığı Hz,
    #         çevrim başına ateşleme)
    'v8': ('238847', '230160', 'lonemonk', '1953 Studebaker Idle up to 6000rpm', 'CC BY 4.0', 4.0, 32.8, (8, 60), 8),
}


def load(sid, uid):
    os.makedirs(CACHE, exist_ok=True)
    mp3 = os.path.join(CACHE, f'fs{sid}.mp3')
    if not os.path.exists(mp3):
        url = f'https://cdn.freesound.org/previews/{int(sid) // 1000}/{sid}_{uid}-hq.mp3'
        subprocess.run(['curl', '-sf', '--max-time', '300', '-o', mp3, url], check=True)
    raw = subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-i', mp3, '-ac', '1', '-ar', str(SR), '-f', 'f32le', '-'],
                         check=True, capture_output=True).stdout
    return np.frombuffer(raw, np.float32).astype(np.float64)


def cycle_track(x, fmin, fmax, hop=0.05, n=16384, K=12, lam=80):
    """Çevrim frekansı izi (Hz) her hop sn'de: harmonik tarak + Viterbi."""
    H = int(hop * SR)
    w = np.hanning(n)
    fr = np.fft.rfftfreq(n, 1 / SR)
    cand = np.exp(np.linspace(np.log(fmin), np.log(fmax), 600))
    k = np.arange(1, K + 1)
    xp = np.pad(x, (n // 2, n // 2))
    S = []
    for s in range(0, len(x), H):
        X = 20 * np.log10(np.abs(np.fft.rfft(xp[s:s + n] * w)) + 1e-9)
        P = np.maximum(X - ss.medfilt(X, 61), 0)
        S.append(np.interp(np.outer(cand, k), fr, P).sum(1) - 0.8 * np.interp(np.outer(cand, k - 0.5), fr, P).sum(1))
    S = np.array(S)
    S /= S.std() + 1e-9
    N, M = S.shape
    lc = np.log(cand)
    pen = lam * (lc[None, :] - lc[:, None]) ** 2 / hop
    D = S[0].copy()
    B = np.zeros((N, M), int)
    for t in range(1, N):
        tot = D[:, None] - pen
        B[t] = tot.argmax(0)
        D = tot.max(0) + S[t]
    p = [int(D.argmax())]
    for t in range(N - 1, 0, -1):
        p.append(B[t][p[-1]])
    return np.arange(N) * hop, cand[np.array(p[::-1])]


def cycle_marks(x, tt, fc):
    """Çevrim başları: izden beklenen periyot, ±%6 içinde bir önceki çevrimle en iyi örtüşme."""
    z = ss.sosfiltfilt(ss.butter(2, [30, 2000], 'band', fs=SR, output='sos'), x)
    Tof = lambda m: SR / np.interp(m / SR, tt, fc)
    T = Tof(0)
    m0 = int(np.argmax(np.abs(z[int(T):int(2 * T)]))) + int(T)
    marks, cors = [m0], []
    while True:
        m = marks[-1]
        T = Tof(m)
        w = int(T)
        lo, hi = int(m + 0.94 * T), int(m + 1.06 * T)
        if hi + w >= len(z) or m - w // 2 < 0:
            break
        ref = z[m - w // 2:m + w // 2]
        seg = z[lo - w // 2:hi + w // 2]
        c = np.correlate(seg, ref, 'valid')
        e = np.sqrt(np.convolve(seg ** 2, np.ones(len(ref)), 'valid') * np.dot(ref, ref)) + 1e-12
        cn = c / e
        q = int(np.argmax(cn))
        marks.append(lo + q)
        cors.append(float(cn[q]))
    return np.array(marks), np.array(cors)


def notch_static(y, tt, fc):
    """Devirle kaymayan dar tepeler (zaman medyanı spektrumunda ±12 dB çıkıntı) çentiklenir."""
    f, t, Z = ss.stft(y, SR, nperseg=8192, noverlap=6144)
    L = 20 * np.log10(np.abs(Z) + 1e-12)
    med = np.median(L, axis=1)
    pr = med - ss.medfilt(med, 41)
    pk, _ = ss.find_peaks(pr, height=8, distance=4)
    gone = []
    for i in pk:
        if 120 < f[i] < 7000:
            b, a = ss.iirnotch(f[i], 30, SR)
            y = ss.filtfilt(b, a, y)
            gone.append(round(float(f[i])))
    return y, gone


def build(eid):
    sid, uid, user, title, lic, t0, t1, (fmin, fmax), nf = SOURCES[eid]
    x = load(sid, uid)
    y = x[int(t0 * SR):int(t1 * SR)]
    y = ss.sosfiltfilt(ss.butter(4, 28, 'hp', fs=SR, output='sos'), y)       # rüzgâr / gövde titreşimi
    tt, fc = cycle_track(y, fmin, fmax)
    y, gone = notch_static(y, tt, fc)
    marks, cors = cycle_marks(y, tt, fc)
    per = np.diff(marks)
    rpm = 120 * SR / per
    rpm = np.r_[rpm[0], ss.medfilt(rpm, 5)[1:]]
    # her çevrimi nf eşit ateşlemeye böl (kesirli işaretler; uygulama doğrusal ara değerler)
    fm, fr = [], []
    for j in range(len(per)):
        for k in range(nf):
            fm.append(marks[j] + per[j] * k / nf)
            fr.append(rpm[j])
    marks_c = marks
    marks = np.array(fm)
    rpms = np.array(fr)
    y = y / (np.sqrt(np.mean(y ** 2)) + 1e-9) * 0.1
    pk = np.abs(y).max()
    if pk > 0.95:
        y *= 0.95 / pk
    wf.write(os.path.join(OUT, f'eng-{eid}.wav'), SR, (y * 32767).astype(np.int16))
    print(f'{eid}: {title}: {len(marks_c)} çevrim / {len(marks)} ateşleme, devir {rpms.min():.0f}-{rpms.max():.0f}, '
          f'örtüşme medyanı {np.median(cors):.2f} (%{100 * np.mean(cors > 0.6):.0f} > 0,6), çentik {gone}, {len(y) / SR:.1f} s')
    return {
        'file': f'eng-{eid}.wav', 'sr': SR, 'rpm': None, 'phases': nf,
        'marks': [round(float(m), 2) for m in marks], 'rpms': [round(float(r)) for r in rpms],
        'credit': {'title': title, 'author': user, 'license': lic,
                   'url': f'https://freesound.org/people/{user}/sounds/{sid}/'},
    }


if __name__ == '__main__':
    ids = sys.argv[1:] or list(SOURCES)
    path = os.path.join(OUT, 'engines.json')
    bank = json.load(open(path)) if os.path.exists(path) else {}
    for eid in ids:
        bank[eid] = build(eid)
    with open(path, 'w') as fh:
        json.dump(bank, fh, separators=(',', ':'))
