# T10X V8: Togg T10X V2 RWD için sanal egzoz sesi

Telefonda çalışan bir web uygulaması (PWA). Togg hareket ettikçe gerçek zamanlı
sentezlenen bir **crossplane V8** sesi çalar: gaz verince bağırır, gaz kesince
patlar, **185 km/s'de 8000 rpm kesiciye** dayanır. Vites geçişi yoktur.

## Nasıl çalışır

| Katman | Ne yapar |
| --- | --- |
| İvmeölçer (60 Hz) | Anlık ileri ivme. Telefonun araçtaki yönü, GPS hız değişimiyle korelasyondan **otomatik öğrenilir** (ilk birkaç hızlanma). |
| GPS (1 Hz) | Hızı Kalman filtresiyle düzeltir; ivmeölçer sapmasını tahmin eder, gecikmeyi telafi eder. İrtifadan yol eğimi hesaplanır. |
| Kamera (isteğe bağlı) | Telefon kamerası Togg ekranındaki kadran uygulamasını okur. **Telefonu sabit tutmak gerekmez:** her karede hız rakamı görüntünün herhangi bir yerinde aranır ve işaret noktası olur; rakamın boyu ölçeği, yeri konumu, eğimi açıyı verir. Ekranda aynı boyda iki sayı var (hız ve batarya yüzdesi): hız, kalibrasyondaki yerleşime göre güç kadranının ortasında batarya yüzdesini gören sayıdır; çevresi alttan kapalı halka olan sayı (batarya) hiç hız sayılmaz. Sağdaki güç kadranı rakamdan bulunur, halkanın ortak merkezi ve dış çembere uydurmayla düzeltilir; GÜÇ (turuncu, tepeden saat yönünde) ve ŞARJ (mavi, ters yönde) yayının açısı (her biri en çok çeyrek tur) ve alt yarıdaki batarya dolgusu okunur; batarya yüzdesi rakamı görünüyorsa o kullanılır. Rakam okuma yereldir (OCR kütüphanesi yok, kare başına birkaç ms), hafif eğik tutmaya dayanıklıdır; Togg'un yazı tipini bot sürüşte öğrenir. Okunan hız Kalman filtresine aracın kendi hızı olarak girer, gösterge farkı kendiliğinden öğrenilir. **Telefon yatay ya da ters tutulabilir:** rakam bulunamazsa görüntü 90°/180°/270° döndürülerek aranır, ayarda bulunan yön kaydedilir. Kelimelerin içindeki harfler ("km/s"nin "s"si gibi) ve ekrandaki yazılar rakam sayılmaz. **Gaz/fren ivme botundan gelir, hızdan değil:** bot Togg hızının zamanla artışından (son 0,5 sn'deki km/s değerlerine doğru uydurarak) ivmeyi hesaplar, motor yükü bu ivmeden ve dirençlerden çıkar; çok yavaşken küçük ivme küçük gaz demektir (eskiden halka gücü hıza bölünüyordu, düşük hızda küçük bir okuma hatası tam gaz oluyordu). GÜÇ/ŞARJ halkası yalnız ileri tahmin olarak eklenir: halkanın son değişimi ivme değişimine çevrilir (bot halka açısı ile kütle başına güç arasındaki bağı GÜÇ ve ŞARJ için ayrı ayrı yolda öğrenir), böylece frene basış ~0,15 sn'de algılanır. Halkanın tam ölçeği (çeyrek tur kaç kW) kadrandaki güç göstergesi için fizikten öğrenilir. Telefon elde ve kamera Togg'a tutuluyorsa ivmeölçer kullanılmaz (el hareketi gaz/fren sanılırdı). İvmeölçer ancak telefon tutucuda ve ileri ekseni öğrenildiyse hızlı değişimi ekler. Kamera kare başına işlem süresine göre saniyede 30 kareye kadar okur. Rakam görünmediğinde sensör ve GPS'le devam edilir. |
| Kalibrasyon botu | GPS hızından gerçek ivmeyi (dv/dt) ve viraj ivmesini (hız × yön değişimi) hesaplar; telefon sensörünün ölçek ve sapmasını, sağ/sol yönünü sürüş boyunca öğrenip düzeltir. Yol titreşimine göre süzgeci ve gaz ileri tahminini ayarlar. Ayarlar ekranında ilerlemesi ve bulduğu değerler görünür. |
| Gaz tepkisi | İvmedeki ani değişim (jerk) ile 40-70 ms ileri tahmin: süzgeç gecikmesi telafi edilir, gaza basınca ses hemen kalkar. Motor kapalıyken gaz yok, devir 0. |
| Kadranlar | Togg'un ön yolcu ekranındaki kadran uygulamasının görünümünde: solda altı açık, bölmeli hız yayı ve büyük hız rakamı (km/s, 185'e kadar); sağda 8 bölmeli halka: üst yarıda GÜÇ turuncu tepeden saat yönünde, ŞARJ mavi ters yönde, her biri çeyrek tur (kamera halkanın ölçeğini öğrendiyse Togg'unkiyle aynı ölçekte); alt yarı batarya (kameradan okunan Togg bataryası, dolu = yarım tur); ortada V8 devri, kesicide KESİCİ. |
| Gösterge farkı | Araç göstergesi gerçek hızdan biraz fazla gösterir; ayardan (0 - +8 %) eşitlenir, 185 km/s kesici de buna göre çalışır. |
| Araç modeli | 160 kW, 350 Nm, ~2200 kg, Cd 0,28, 235/50 R19, redüksiyon 10,5 (0-100 = 7,7 sn, resmi 7,6-7,8 sn). GÜÇ halkası motor mili gücüdür (tam gazda 160 kW), ŞARJ halkası 80 kW'a kadar rejen. İvme + direnç kuvvetleri, motor yüküne (gaz pedalına) çevrilir. |
| Sanal motor | Tek uzun vites: 850 rpm rölanti → 7800 rpm @ 185 km/s, gaz verince devir fırlar (launch flare), 185'te kesici. |
| Ses | AudioWorklet'te örnek başına sentez: 1-8-7-2-6-5-4-3 ateşleme sırası, bank başına ayrı manifold/egzoz borusu rezonansı, X-pipe, rölantide kam düzensizliği, yükle açılan susturucu. Gaz kesince gerçek patlama kayıtları (aşağıda), şiddeti "Patlama" ayarıyla. |

## Telefonda açmak

Sensör ve GPS tarayıcıda yalnızca **HTTPS** ile çalışır. Klasörü
herhangi bir statik HTTPS sunucusuna koymak yeterli (derleme yok):

- **Netlify Drop** (app.netlify.com/drop): `togg-v8` klasörünü sürükle-bırak.
- **GitHub Pages**: depo herkese açıksa Settings → Pages → `main` / kök klasör.
- Bilgisayarda deneme: `npx serve togg-v8` (sensörler için telefondan HTTPS gerekir).

Açtıktan sonra "Ana ekrana ekle" ile tam ekran uygulama gibi kullanılır.

## Kullanım

1. Telefonu tutucuya sabitle (dik ya da yatay, fark etmez).
2. **Motoru çalıştır**: hareket ve konum izni ver (iPhone'da hareket izni ayrıca sorulur).
3. Sür. Üstteki "Bot" çipi "Bot hazır" olunca kalibrasyon tamamdır (birkaç hızlanma, fren ve viraj).
4. Sağ üstteki **ayar** düğmesi: ses, patlama şiddeti, gösterge farkı ve botun durumu.
   Telefonu tutucuda çevirirsen "yeniden öğren"e bas (büyük dönüşleri bot kendisi de fark eder).
5. İsteğe bağlı **kamera** (üstteki kamera düğmesi). Bir kez ayarlanır: Togg ekranını kadraja alıp
   **Çek**, donmuş fotoğrafta soldaki hız rakamlarının üzerine kutu çiz, sağdaki batarya % / GÜÇ kadranının
   ortasına ve en dış halkasına dokun; ayar kaydedilir ve ekran kendiliğinden kapanır. Sonra telefonu istediğin gibi tut, yaklaştır,
   uzaklaştır: hız rakamını gördüğü anda kilitlenir (sol üstteki küçük vizör yeşil olur).
6. **Garaj** modu: araç dururken sesi denemek için. Motoru çalıştır, pedala basılı tut, sağa kaydırdıkça gaz artar.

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

## Dosyalar

- `index.html`: arayüz
- `js/app.js`: sensörler, döngü
- `js/gauges.js`: Togg tarzı hız ve GÜÇ/ŞARJ/devir kadranları
- `js/bot.js`: kalibrasyon botu, güç halkası ölçeği öğrenimi, ivme botu (Togg hızının değişiminden gaz/fren)
- `js/screencam.js`: kamerayla Togg ekranından hız rakamı ve GÜÇ/ŞARJ halkası okuma
- `js/camui.js`: kamera ayar ekranı
- `js/vehicle.js`: Togg modeli, yük tahmini, sanal devir
- `js/fusion.js`: Kalman filtresi, eksen öğrenme, eğim
- `js/engine-dsp.js` + `js/engine-worklet.js` + `js/audio.js`: V8 ses sentezi
- `sounds/pops.wav`, `sounds/pops.json`: varsayılan gerçek patlama kütüphanesi
- `tools/build_pops.py`: kütüphaneyi Freesound CC0 kayıtlarından üretir

## Test

```
node togg-v8/test/sim.mjs
```

0-100 süresi, son hız, sensör füzyonu (eğik telefon, sapmalı/gürültülü ivmeölçer,
gecikmeli GPS), kalibrasyon botu (ölçek/sapma hatalı ve ters takılı sensör), kameradan rakam okuma, GÜÇ/ŞARJ halkası okuma, serbest tutulan telefonda hızın batarya yüzdesiyle karışmaması, "km/s" harfinin rakam sanılmaması, yatay/ters tutuş, ivme botu (yavaşken az gaz, fren algılama, halka bağını öğrenme), halkanın bilinmeyen tam ölçeğini öğrenme, motor kapalıyken
gaz kilidi ve ses motoru (rölanti, seyir, tam gaz, kesici, patlama) kontrol edilir;
örnek sesler `togg-v8/test/out/*.wav` olarak yazılır.
