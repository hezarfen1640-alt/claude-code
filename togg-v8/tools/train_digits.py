#!/usr/bin/env python3
"""Rakam ağını (küçük çok katmanlı algılayıcı) eğitir ve js/digitnet.js'e yazar.

Girdi: tools/train_digits.mjs çıktısı (train/test .f32 + .json): uygulamanın glif
vektörleri (12x20 = 240, sıfır ortalamalı birim vektör) ve etiketler (0-9 rakam, 10 = rakam değil).
Ağ: 240 -> 96 (ReLU) -> 11 (softmax). Yalnız numpy.

  python3 tools/train_digits.py [veri-klasörü]
"""
import base64
import json
import os
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
D = sys.argv[1] if len(sys.argv) > 1 else '/tmp/digit-data'
H = 96
rng = np.random.default_rng(7)


def load(name):
    meta = json.load(open(os.path.join(D, name + '.json')))
    x = np.fromfile(os.path.join(D, name + '.f32'), dtype=np.float32).reshape(-1, 240)
    return x, np.array(meta['labels']), np.array(meta['groups'])


xtr, ytr, gtr = load('train')
xte, yte, gte = load('test')
print('eğitim', xtr.shape, 'sınama', xte.shape, 'sınıf sayıları', np.bincount(ytr, minlength=11))

# gerçek Togg örnekleri az ama değerli: ağırlıklandır
w_s = np.where(gtr == 1, 3.0, 1.0)

W1 = rng.normal(0, np.sqrt(2 / 240), (240, H)).astype(np.float32)
b1 = np.zeros(H, np.float32)
W2 = rng.normal(0, np.sqrt(2 / H), (H, 11)).astype(np.float32)
b2 = np.zeros(11, np.float32)
params = [W1, b1, W2, b2]
m = [np.zeros_like(p) for p in params]
v = [np.zeros_like(p) for p in params]


def forward(x):
    h = np.maximum(0, x @ W1 + b1)
    z = h @ W2 + b2
    z -= z.max(1, keepdims=True)
    p = np.exp(z)
    p /= p.sum(1, keepdims=True)
    return h, p


def augment(x):
    # vektör düzeyinde ek bozulma: gürültü ve küçük kaydırma (12x20 ızgarada)
    x = x + rng.normal(0, 0.02, x.shape).astype(np.float32)
    k = rng.integers(-1, 2)
    if k:
        g = x.reshape(-1, 20, 12)
        x = np.roll(g, k, axis=2 if rng.random() < 0.5 else 1).reshape(-1, 240)
    n = np.linalg.norm(x - x.mean(1, keepdims=True), axis=1, keepdims=True) + 1e-6
    return ((x - x.mean(1, keepdims=True)) / n).astype(np.float32)


lr, B, EPOCHS, wd, ls = 2e-3, 256, 40, 1e-4, 0.05
step = 0
for ep in range(EPOCHS):
    idx = rng.permutation(len(xtr))
    for s in range(0, len(idx), B):
        j = idx[s:s + B]
        x = augment(xtr[j]) if ep < EPOCHS - 5 else xtr[j]
        y = ytr[j]
        h, p = forward(x)
        t = np.full((len(j), 11), ls / 11, np.float32)
        t[np.arange(len(j)), y] += 1 - ls
        dz = (p - t) * w_s[j][:, None] / len(j)
        gW2 = h.T @ dz + wd * W2
        gb2 = dz.sum(0)
        dh = (dz @ W2.T) * (h > 0)
        gW1 = x.T @ dh + wd * W1
        gb1 = dh.sum(0)
        step += 1
        a = lr * (0.5 * (1 + np.cos(np.pi * ep / EPOCHS)))
        for i, g in enumerate([gW1, gb1, gW2, gb2]):
            m[i] = 0.9 * m[i] + 0.1 * g
            v[i] = 0.999 * v[i] + 0.001 * g * g
            params[i] -= a * (m[i] / (1 - 0.9 ** step)) / (np.sqrt(v[i] / (1 - 0.999 ** step)) + 1e-8)
    if ep % 5 == 4 or ep == EPOCHS - 1:
        _, p = forward(xte)
        acc = (p.argmax(1) == yte).mean()
        print(f'tur {ep + 1}: sınama doğruluğu {acc:.4f}')

_, p = forward(xte)
pred = p.argmax(1)
for name, sel in [('rakam', yte < 10), ('ret', yte == 10), ('gerçek Togg', gte == 1)]:
    if sel.any():
        print(f'{name}: {(pred[sel] == yte[sel]).mean():.4f} ({sel.sum()} örnek)')
# güvenli karar: rakam olasılığı > 0.8 ise kabul; yanlış kabul oranı
conf = p.max(1)
acc_hi = (pred == yte)[(conf > 0.8)].mean()
print(f'olasılık > 0.8: kapsama {(conf > 0.8).mean():.3f}, doğruluk {acc_hi:.4f}')
cm = np.zeros((11, 11), int)
for a, b in zip(yte, pred):
    cm[a, b] += 1
print('karışıklık (satır gerçek, sütun tahmin):')
print(cm)

blob = np.concatenate([W1.ravel(), b1, W2.ravel(), b2]).astype(np.float32)
b64 = base64.b64encode(blob.tobytes()).decode()
out = os.path.join(HERE, '..', 'js', 'digitnet.js')
with open(out, 'w') as f:
    f.write('// Otomatik üretildi: tools/train_digits.py. Rakam ağı (240 -> %d -> 11), %d parametre.\n' % (H, blob.size))
    f.write('// Sınama doğruluğu %.4f (sentetik + gerçek Togg kırpımları, bozulmalarla).\n' % (pred == yte).mean())
    f.write("export const DIGITNET = { h: %d, w: '%s' };\n" % (H, b64))
print('yazıldı', out, len(b64) // 1024, 'KB')
