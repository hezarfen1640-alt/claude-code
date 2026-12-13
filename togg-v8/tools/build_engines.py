#!/usr/bin/env python3
"""Gerçek egzoz kayıtlarından motor ses bankasını üretir (sounds/eng-*.wav + sounds/engines.json).

Yöntem: her motor için temiz bir rölanti (rotorda sabit devir) bölümü seçilir, periyot
işaretleri (pitch mark) çıkarılır. Uygulama bu işaretlerdeki tek tek egzoz darbelerini
(2 periyotluk Hann taneleri) sanal devre göre yeniden dizer (TD-PSOLA). Böylece tını
gerçek kayıttan gelir, perde/devir bizim motor modelimizden; borunun rezonansları
(formantlar) devirle kaymaz, "arı sesi" olmaz.

Kaynaklar: Wikimedia Commons, hepsi Creative Commons Attribution 3.0 (YouTube'dan aktarılmış).
Atıflar SOURCES içinde; README ve uygulamadaki "Teknik ayrıntılar" bölümünde de yazılıdır.

Kullanım: python3 tools/build_engines.py
  ENG_CACHE klasöründe <anahtar>.wav (48 kHz mono) yoksa .opus dosyası Commons'tan indirilir
  (curl + ffmpeg gerekir). numpy, scipy gerekir.
"""
import hashlib
import json
import os
import subprocess
import sys
import urllib.parse

import numpy as np
import scipy.io.wavfile as wf
import scipy.signal as ss

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', 'sounds')
CACHE = os.environ.get('ENG_CACHE', '/tmp/togg-eng-cache')
SR_IN, SR = 48000, 16000

SOURCES = {
    # motor: (önbellek anahtarı, Commons dosya adı, yazar, başlangıç s, bitiş s, yaklaşık periyot frekansı Hz,
    #         kayıttaki devir; None = uygulamadaki rölanti devri)
    'v8': ('v8b', 'Chevrolet Corvette C6 Z06 - engine and exhaust sound (YouTube N3I-54kjT7I).opus',
           'Neighborhood Car Reviews', 92.3, 98.8, 55, None),
    'v10': ('v10c', 'BMW M5 E60 - engine and exhaust sound (YouTube lFomO9-3vdM).opus',
            'asTUBE', 1.0, 9.4, 41, None),
    'v12': ('v12b', 'Ferrari 812 Superfast - engine and exhaust sound (YouTube UbQ5e4z5WXc).opus',
            'Hungarian Supercar Spotters', 14.6, 21.4, 42.5, None),
    'f6': ('f6b', 'Porsche 911 GT3 (992) with Fi Exhaust - engine and exhaust sound (YouTube -ZK8A1PT-4k).opus',
           'CARSMANIA', 17.7, 21.3, 45, None),
    'rot': ('rotb', 'Mazda RX-8 - engine and exhaust sound (YouTube u-Lc2Nt3OR8).opus',
            'cz125cz125', 20.8, 22.15, 170, 5100),
}


def commons_url(name):
    n = name.replace(' ', '_')
    h = hashlib.md5(n.encode()).hexdigest()
    return f'https://upload.wikimedia.org/wikipedia/commons/{h[0]}/{h[:2]}/{urllib.parse.quote(n)}'


def load(key, name):
    os.makedirs(CACHE, exist_ok=True)
    wav = os.path.join(CACHE, f'{key}.wav')
    if not os.path.exists(wav):
        src = os.path.join(CACHE, f'{key}.opus')
        if not os.path.exists(src):
            subprocess.run(['curl', '-sfL', '-A', 'togg-v8-build/1.0', '-o', src, commons_url(name)], check=True)
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', src, '-ac', '1', '-ar', str(SR_IN), wav], check=True)
    sr, x = wf.read(wav)
    assert sr == SR_IN
    return x.astype(np.float64) / 32768


def refine_f0(y, f0):
    """Ortalama spektrumdaki harmonik tarağa göre periyot frekansını ±%8 içinde incelt."""
    f, P = ss.welch(y, SR, nperseg=8192)
    L = np.log(P + 1e-12)
    L -= ss.medfilt(L, 31)
    best, bf = -1e9, f0
    for g in np.linspace(f0 * 0.92, f0 * 1.08, 400):
        h = np.arange(1, max(4, int(1500 / g)))
        s = np.interp(h * g, f, L).mean() - 0.9 * np.interp((h - 0.5) * g, f, L).mean()
        if s > best:
            best, bf = s, g
    return bf


def pitch_marks(y, f0):
    """Ardışık periyot işaretleri: her adımda bir önceki 2 periyotluk dalgayla en iyi örtüşen konum."""
    b, a = ss.butter(2, [20 / (SR / 2), min(0.95, 8 * f0 / (SR / 2))], 'band')
    z = ss.filtfilt(b, a, y)
    T = SR / f0
    w = int(T)
    m = int(np.argmax(np.abs(z[w:2 * w + w // 2]))) + w
    marks = [m]
    while True:
        p = marks[-1] + T
        lo, hi = int(p - 0.07 * T), int(p + 0.07 * T)
        if hi + w + 1 >= len(z):
            break
        ref = z[marks[-1] - w:marks[-1] + w]
        best, bp = -1e9, int(round(p))
        for q in range(lo, hi + 1):
            c = np.dot(ref, z[q - w:q + w])
            if c > best:
                best, bp = c, q
        marks.append(bp)
        T = 0.8 * T + 0.2 * (bp - marks[-2])
    return np.array(marks)


def notch_tones(y, f0):
    """Kayıttaki motordan bağımsız sabit tonları (ör. kamera/arka plan ıslığı) çentikle sil:
    300 Hz üstünde, harmonik tarağın arasına düşen, çevresinden 12 dB yüksek dar tepeler."""
    f, P = ss.welch(y, SR, nperseg=16384)
    L = 10 * np.log10(P + 1e-15)
    pr = L - ss.medfilt(L, 101)
    pk, _ = ss.find_peaks(pr, height=12, distance=5)
    gone = []
    for i in pk:
        h = f[i] / f0
        if f[i] > 300 and abs(h - round(h)) > 0.2:
            b, a = ss.iirnotch(f[i], 25, SR)
            y = ss.filtfilt(b, a, y)
            gone.append(round(float(f[i])))
    return y, gone


def build(eid):
    key, name, author, t0, t1, f0, rpm_src = SOURCES[eid]
    x = load(key, name)
    seg = x[int(t0 * SR_IN):int(t1 * SR_IN)]
    seg = ss.sosfiltfilt(ss.butter(2, 25, 'hp', fs=SR_IN, output='sos'), seg)
    y = ss.resample_poly(seg, 1, SR_IN // SR)
    f0 = refine_f0(y, f0)
    marks = pitch_marks(y, f0)
    if rpm_src is None:   # rölanti kaydı (Wankel'in sabit devir kaydında yarım düzenler gerçektir)
        y, gone = notch_tones(y, SR / np.mean(np.diff(marks)))
        if gone:
            print(f'{eid}: sabit ton silindi {gone} Hz')
    per = np.diff(marks)
    y = y / (np.sqrt(np.mean(y ** 2)) + 1e-9) * 0.1        # −20 dBFS RMS
    peak = np.abs(y).max()
    if peak > 0.95:
        y *= 0.95 / peak
    wf.write(os.path.join(OUT, f'eng-{eid}.wav'), SR, (y * 32767).astype(np.int16))
    print(f'{eid}: {name[:44]:44s} f0 {f0:6.1f} Hz, {len(marks)} işaret, '
          f'periyot {per.min()}..{per.max()} örnek (ort {per.mean():.1f}), {len(y) / SR:.1f} s')
    return {
        'file': f'eng-{eid}.wav', 'sr': SR, 'rpm': rpm_src, 'marks': marks.tolist(),
        'credit': {'title': name.rsplit('.', 1)[0], 'author': author, 'license': 'CC BY 3.0',
                   'url': 'https://commons.wikimedia.org/wiki/File:' + urllib.parse.quote(name.replace(' ', '_'))},
    }


if __name__ == '__main__':
    ids = sys.argv[1:] or list(SOURCES)
    path = os.path.join(OUT, 'engines.json')
    bank = json.load(open(path)) if os.path.exists(path) else {}
    for eid in ids:
        bank[eid] = build(eid)
    with open(path, 'w') as fh:
        json.dump(bank, fh, separators=(',', ':'))
