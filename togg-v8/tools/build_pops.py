#!/usr/bin/env python3
"""Varsayılan patlama kütüphanesini gerçek CC0 kayıtlardan üretir.

Kaynaklar (hepsi Freesound, Creative Commons 0 / kamu malı):
  797835  modusmogulus  "Car Antilag (No cleanup, 32float)"  -> çat (ralli anti-lag)
  385935  Pól           "S012_Engine_Backfire_Mono.wav"     -> çat
  675723  craigsmith    "S41-25 Car backfires; reverberant" -> çat
  105351  CeebFrack     "BACKFIRE.ogg"                       -> güm (derin, bas)

Çıktı: sounds/pops.wav (48 kHz, 16 bit, mono, parçalar arka arkaya)
       sounds/pops.json ({sr, crack: [[başlangıç, uzunluk], ...], boom: [...]})

Kullanım: python3 tools/build_pops.py   (curl, ffmpeg ve numpy gerekir)
"""
import json
import os
import subprocess
import sys

import numpy as np

SR = 48000
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', 'sounds')
CACHE = os.environ.get('POPS_CACHE', '/tmp/togg-pops-cache')

SOURCES = [
    # id, kullanıcı id, grup, en fazla uzunluk (ms), en az aralık (ms), azami adet, sönüm (ms),
    # tek-patlama kontrolü (arka planda motor sesi olan kayıtlar için)
    ('797835', '15956618', 'crack', 220, 60, 18, 55, True),
    ('385935', '7097737', 'crack', 200, 60, 1, 60, False),
    ('675723', '2524442', 'crack', 200, 60, 6, 45, False),
    ('105351', '1553758', 'boom', 260, 50, 6, 90, False),
]


def load(sid, uid):
    os.makedirs(CACHE, exist_ok=True)
    mp3 = os.path.join(CACHE, f'{sid}.mp3')
    if not os.path.exists(mp3):
        url = f'https://cdn.freesound.org/previews/{sid[:-3]}/{sid}_{uid}-hq.mp3'
        subprocess.run(['curl', '-sf', '--max-time', '60', '-o', mp3, url], check=True)
    raw = subprocess.run(
        ['ffmpeg', '-nostdin', '-loglevel', 'error', '-i', mp3, '-ac', '1', '-ar', str(SR), '-f', 'f32le', '-'],
        check=True, capture_output=True).stdout
    return np.frombuffer(raw, dtype=np.float32).astype(np.float64)


def slices(x, max_ms, gap_ms, limit, tau_ms, single):
    hop = SR // 500  # 2 ms
    H = len(x) // hop
    env = np.abs(x[:H * hop]).reshape(H, hop).max(1)
    g = env.max()
    w = gap_ms // 2
    # tepe noktaları: ±gap içinde en yüksek ve genel tepenin %25'inden büyük
    peaks = [h for h in range(H) if env[h] > 0.25 * g and env[h] == env[max(0, h - w):h + w + 1].max()]
    out = []
    for k, p in enumerate(peaks):
        # başlangıç: tepeden geriye, zarf tepenin %15'inin altına inene kadar (en fazla 12 ms)
        on = p
        while on > 0 and p - on < 6 and env[on - 1] > 0.15 * env[p]:
            on -= 1
        s0 = max(0, on * hop - SR // 1000)
        nxt = peaks[k + 1] if k + 1 < len(peaks) else H
        nxt_on = nxt
        if nxt < H:
            while nxt_on > p and nxt - nxt_on < 6 and env[nxt_on - 1] > 0.15 * env[nxt]:
                nxt_on -= 1
        s1 = min(len(x), s0 + max_ms * SR // 1000, nxt_on * hop - SR // 1000)
        seg = x[s0:s1].copy()
        if len(seg) < SR * 0.02:
            continue
        a = np.abs(seg)
        pk = a.max()
        ip = int(a.argmax())
        # tek patlama mı? ana tepeden 10 ms uzakta %65'ten büyük ikinci tepe varsa ele
        far = np.ones(len(a), bool)
        far[max(0, ip - SR // 100):ip + SR // 100] = False
        if single and far.any() and a[far].max() > 0.65 * pk:
            continue
        # doğal sönüm zarfı: tepeden 12 ms sonra üstel sönüm (uğultu/yankı temizlenir)
        t = (np.arange(len(seg)) - ip - SR * 0.012) / SR
        seg *= np.where(t > 0, np.exp(-t / (tau_ms / 1000)), 1.0)
        e2 = np.abs(seg[:len(seg) // hop * hop]).reshape(-1, hop).max(1)
        idx = np.where(e2 > 0.02 * pk)[0]
        end = min(len(seg), (idx[-1] + 1) * hop) if len(idx) else len(seg)
        seg = seg[:end]
        fi, fo = SR // 500, min(SR // 50, len(seg) // 3)
        seg[:fi] *= np.linspace(0, 1, fi)
        seg[-fo:] *= np.linspace(1, 0, fo)
        out.append((pk, seg / pk * 0.9))
    out.sort(key=lambda t: -t[0])
    return [s for _, s in out[:limit]]


def main():
    groups = {'crack': [], 'boom': []}
    for sid, uid, grp, max_ms, gap_ms, limit, tau, single in SOURCES:
        sl = slices(load(sid, uid), max_ms, gap_ms, limit, tau, single)
        print(f'{sid}: {len(sl)} parça ({grp}), ms: {[round(len(s) / SR * 1000) for s in sl]}')
        groups[grp] += sl
    pad = np.zeros(SR // 50)
    buf, index, pos = [], {'sr': SR, 'crack': [], 'boom': []}, 0
    for grp in ('crack', 'boom'):
        for s in groups[grp]:
            buf += [s, pad]
            index[grp].append([pos, len(s)])
            pos += len(s) + len(pad)
    data = np.clip(np.concatenate(buf), -1, 1)
    os.makedirs(OUT, exist_ok=True)
    pcm = (data * 32767).astype('<i2').tobytes()
    with open(os.path.join(OUT, 'pops.wav'), 'wb') as f:
        hdr = b'RIFF' + (36 + len(pcm)).to_bytes(4, 'little') + b'WAVEfmt '
        hdr += (16).to_bytes(4, 'little') + (1).to_bytes(2, 'little') + (1).to_bytes(2, 'little')
        hdr += SR.to_bytes(4, 'little') + (SR * 2).to_bytes(4, 'little') + (2).to_bytes(2, 'little')
        hdr += (16).to_bytes(2, 'little') + b'data' + len(pcm).to_bytes(4, 'little')
        f.write(hdr + pcm)
    with open(os.path.join(OUT, 'pops.json'), 'w') as f:
        json.dump(index, f)
    print(f"toplam: {len(index['crack'])} çat + {len(index['boom'])} güm, {len(data) / SR:.2f} sn, {len(pcm) // 1024} KB")


if __name__ == '__main__':
    sys.exit(main())
