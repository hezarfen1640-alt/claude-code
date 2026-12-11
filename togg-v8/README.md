# T10X V8: Togg T10X V2 RWD için sanal egzoz sesi

Telefonda çalışan bir web uygulaması (PWA). Togg hareket ettikçe gerçek zamanlı
sentezlenen bir **crossplane V8** sesi çalar: gaz verince bağırır, gaz kesince
patlar, **185 km/s'de 8000 rpm kesiciye** dayanır. Vites geçişi yoktur.

## Nasıl çalışır

| Katman | Ne yapar |
| --- | --- |
| İvmeölçer (60 Hz) | Anlık ileri ivme. Telefonun araçtaki yönü, GPS hız değişimiyle korelasyondan **otomatik öğrenilir** (ilk birkaç hızlanma). |
| GPS (1 Hz) | Hızı Kalman filtresiyle düzeltir; ivmeölçer sapmasını tahmin eder, gecikmeyi telafi eder. İrtifadan yol eğimi hesaplanır. |
| Kamera (isteğe bağlı) | Telefon kadrana tutulur. Mavi kutu **hız rakamlarını** OCR ile okur (Kalman'a en güvenilir ölçüm olarak girer, gösterge/GPS oranı öğrenilir). Turuncu kutu **güç barının** doluluğunu okur ve doğrudan gaz olarak kullanılır. |
| Araç modeli | 160 kW, 350 Nm, ~2200 kg, Cd 0,28, 235/50 R19, redüksiyon 10,5 (0-100 = 7,7 sn, resmi 7,6-7,8 sn). Göstergedeki kW motor mili gücüdür (tam gazda 160 kW). İvme + direnç kuvvetleri, motor yüküne (gaz pedalına) çevrilir. |
| Sanal motor | Tek uzun vites: 850 rpm rölanti → 7800 rpm @ 185 km/s, gaz verince devir fırlar (launch flare), 185'te kesici. |
| Ses | AudioWorklet'te örnek başına sentez: 1-8-7-2-6-5-4-3 ateşleme sırası, bank başına ayrı manifold/egzoz borusu rezonansı, X-pipe, rölantide kam düzensizliği, yükle açılan susturucu, gaz kesince ralli tipi (anti-lag) patlama serileri, şiddeti "Patlama" ayarıyla. Ses dosyası yok, tamamen hesaplanıyor. |

## Telefonda açmak

Sensör, GPS ve kamera tarayıcıda yalnızca **HTTPS** ile çalışır. Klasörü
herhangi bir statik HTTPS sunucusuna koymak yeterli (derleme yok):

- **Netlify Drop** (app.netlify.com/drop): `togg-v8` klasörünü sürükle-bırak.
- **GitHub Pages**: depo herkese açıksa Settings → Pages → `main` / kök klasör.
- Bilgisayarda deneme: `npx serve togg-v8` (sensörler için telefondan HTTPS gerekir).

Açtıktan sonra "Ana ekrana ekle" ile tam ekran uygulama gibi kullanılır.

## Kullanım

1. Telefonu tutucuya sabitle (dik ya da yatay, fark etmez).
2. **Motoru çalıştır**: hareket ve konum izni ver (iPhone'da hareket izni ayrıca sorulur).
3. Sür. Üstteki çip "Sensör kalibre" olunca ileri yön öğrenilmiştir.
4. İsteğe bağlı **Kamera**: telefonun arka kamerasını kadrana çevir, kutuları sürükle
   (sağ alt köşeden boyutlandır). Sağdaki GÜÇ / ŞARJ yayı ortadan yukarı (güç) ve aşağı (şarj) okunur; beyaz kesikli sıfır çizgisi sürüklenebilir, araç dururken "Sıfırı bul". Kutular hatırlanır.
5. İsteğe bağlı **Gerçek patlama kaydı yükle**: gerçek bir arabanın patlama / ralli anti-lag
   kaydını (ses ya da video dosyası) seç. Uygulama içindeki her patlamayı otomatik bulup ayırır
   (en yüksek 24 tanesi), gaz kesince sentetik patlamalar yerine bunları çalar. Kayıt telefonda
   saklanır. Lisansı serbest kayıt için Freesound'da "backfire", "exhaust pops", "anti lag"
   aratıp lisans filtresini **CC0** seçebilirsin. "Sentetiğe dön" ile eski haline döner.
6. **Garaj** modu: araç dururken sesi denemek için. Pedalı basılı tut, yukarı kaydırdıkça gaz artar.

Not: Bluetooth hoparlör 150-250 ms gecikme ekleyebilir; en keskin gaz tepkisi
telefon hoparlörü veya kablolu (AUX/USB) bağlantıyla olur.

## Patlama sesleri

Gaz kesince ve kesicide çalan patlamalar **gerçek kayıtlardır** (Freesound, CC0 / kamu malı):

| Kayıt | Kullanım |
| --- | --- |
| [Car Antilag](https://freesound.org/people/modusmogulus/sounds/797835/) (modusmogulus) | 16 keskin ralli anti-lag "çat"ı |
| [S012 Engine Backfire](https://freesound.org/people/P%C3%B3l/sounds/385935/) (Pól) | 1 çat |
| [S41-25 Car backfires](https://freesound.org/people/craigsmith/sounds/675723/) (craigsmith) | 6 çat |
| [BACKFIRE](https://freesound.org/people/CeebFrack/sounds/105351/) (CeebFrack) | 5 derin "güm"; büyük patlamalarda çatın altına katmanlanır |

`tools/build_pops.py` kayıtları indirir, her patlamayı ayırır, çoklu patlama içeren parçaları eler,
arka plan uğultusunu doğal bir sönümle temizler ve `sounds/pops.wav` + `sounds/pops.json` üretir.
"Kendi patlama kaydını yükle" ile bunların yerine kendi kaydın kullanılabilir.

## Dosyalar

- `index.html`: arayüz
- `js/app.js`: sensörler, döngü, göstergeler
- `js/vehicle.js`: Togg modeli, yük tahmini, sanal devir
- `js/fusion.js`: Kalman filtresi, eksen öğrenme, eğim
- `js/engine-dsp.js` + `js/engine-worklet.js` + `js/audio.js`: V8 ses sentezi
- `js/pops.js`: kayıttan patlama ayıklama, kalıcı saklama
- `sounds/pops.wav`, `sounds/pops.json`: varsayılan gerçek patlama kütüphanesi
- `tools/build_pops.py`: kütüphaneyi Freesound CC0 kayıtlarından üretir
- `js/camera.js`: kamera, rakam okuma (Tesseract.js, CDN), güç barı analizi

## Test

```
node togg-v8/test/sim.mjs
```

0-100 süresi, son hız, sensör füzyonu (eğik telefon, sapmalı/gürültülü ivmeölçer,
gecikmeli GPS) ve ses motoru (rölanti, seyir, tam gaz, kesici, patlama) kontrol edilir;
örnek sesler `togg-v8/test/out/*.wav` olarak yazılır.
