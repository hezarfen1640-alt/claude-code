# T10X V8: Togg T10X V2 RWD için sanal egzoz sesi

Telefonda çalışan bir web uygulaması (PWA). Togg hareket ettikçe gerçek zamanlı
sentezlenen bir motor sesi çalar: gaz verince bağırır, gaz kesince patlar, 185 km/s'de
kesiciye dayanır. Vites geçişi yoktur. **Altı motor** seçilebilir (V8, V10, V12, Boxer-6,
Wankel, jet + ard yakıcı); seçilen motor **canlı 3D modelde** devirle birlikte döner.

## Motorlar

| Motor | Ses karakteri | Gerçek veri |
| --- | --- | --- |
| V8 5.0 crossplane | 1-8-7-2-6-5-4-3, bank başına düzensiz darbe: kalın homurtu | 90° aralık, 7800 dev/dk |
| V10 5.2 (90/54°) | Huracán tipi tek-pimli krank: 90° ve 54° arayla düzensiz ateşleme, yüksek perdeli çığlık | ~8700 dev/dk |
| V12 6.5 (65°) | 65°/55° arayla 12 ateşleme: pürüzsüz, F1 benzeri ince ses | 8900 dev/dk |
| Boxer-6 4.0 | 120° eşit aralık, karşılıklı pistonlar: metalik, 9000 dev/dk'ya çıkan GT3 sesi | 9000 dev/dk |
| Wankel 2 rotor | Her rotor eksantrik mil turunda bir ateşler, uzun egzoz darbesi: "brap brap" | 9000 dev/dk, 13B |
| Jet + ard yakıcı | 23 kanatlı fan "buzz-saw", türbin ıslığı, gaza 1-3 sn türbin gecikmesi; tam gazda ard yakıcı gürlemesi ve **ses duvarı patlaması** (N dalgası, ekranda MACH 1) | Spey 202 (ThrustSSC): LP 8393, HP 12484 dev/dk |

Ateşleme aralıkları, sıraları ve devir sınırları gerçek motorlardan alındı. Ses sentezdir (gerçek kayıt yolu hazır ama şimdilik kapalı, aşağıda). Sentezde her silindirin egzoz
darbesi farklı uzunlukta manifolddan, biraz farklı şiddette gelir; bu fark (silindire göre gecikme ve
şiddet, yanmadan yanmaya titreşim) seste yarım/tam devir düzenlerinde alt tonlar üretir ve eşit
ateşlemeli motorları "vızıltı" olmaktan çıkarır. Jetin tonları ve gürültüsü kulağı yormayacak şekilde
alçak-orta frekanslarda tutulur (test: ağırlık merkezi < 700 Hz).
Motor çalışırken de değiştirilebilir (sol üstteki motor adı düğmesi).
Kaynaklar: [evo: V10 anatomisi](https://www.evo.co.uk/features/206394/the-anatomy-of-a-v10-audilamborghinis-final-naturally-aspirated-engine),
[IMSA: Lamborghini V10](https://www.imsa.com/news/2020/04/16/what-audi-added-to-lamborghinis-v-10/),
[Firing order](https://wikiwand.com/en/articles/Firing_order),
[Top Gear: 12Cilindri / V12](https://www.topgear.com/car-news/big-reads/new-dodici-cilindri-last-chance-celebrate-ferraris-glorious-v12),
[Ferrari F140](https://wikipedia.com/wiki/Ferrari_F140_engine),
[Porsche flat-six](https://www.wikipedia.org/wiki/Porsche_flat-six_engine),
[Mazda 13B](https://wikipedia.com/wiki/Mazda_13B),
[Toyota Times: rotary sesi](https://toyotatimes.jp/en/series/sound/003.html),
[ThrustSSC](https://wikipedia.com/wiki/ThrustSSC),
[Rolls-Royce Spey](https://wikiwand.com/EN/Rolls-Royce_Spey).

3D model (three.js r170, `js/vendor/`, MIT): V motorlarda krank, biyel ve pistonlar gerçek kinematikle,
ateşleme sırasına göre yanma ışığıyla; Wankel'de eksantrik rotorlar; jette dönen fan ve
ard yakıcı alevi. Parmakla çevrilir; görünür değilken çizilmez (pil).

## Nasıl çalışır

| Katman | Ne yapar |
| --- | --- |
| İvmeölçer (60 Hz) | Anlık ileri ivme. Telefonun araçtaki yönü, GPS hız değişimiyle korelasyondan **otomatik öğrenilir** (ilk birkaç hızlanma). |
| GPS (1 Hz) | Hızı Kalman filtresiyle düzeltir; ivmeölçer sapmasını tahmin eder, gecikmeyi telafi eder. İrtifadan yol eğimi hesaplanır. İvme yalnız alıcının **Doppler hızından** hesaplanır (konum farkından türetilen hız çok gürültülü): ölçüm zamanına hizalı Kalman süzgeci (hız + ivme) fiziksel olarak imkânsız sıçramaları kapıdan geçirmez; tek bozuk ölçümün git-gel sıçraması sınırlı ortalamayla bir ölçümde söner, aynı yönde süren büyük değişim (gazdan frene geçiş) ise sınırsız izlenir. Hız süzgecinin bozuk ölçüm kapısı 1,2 sn'den uzun süren sapmayı gerçek sayar (sert frende hız takılmaz). |
| Kamerasız, telefon elde | Son GPS aralığının ivmesi (aynı aralıktaki ivmeölçer ortalamasıyla birebir hizalı) + ivmeölçerin o aralıktan bu yana **değişimi**: eğim, sapma ve yön hataları farkta gider, frene basış GPS'in 1-2 sn gecikmesi yerine ~0,5 sn'de görünür. Aracın ileri yönü ardışık GPS aralıklarının farkından öğrenilir (telefonun eğim hatasından bağımsız), ani ivmede jiroskop yönü yerçekimine çekilmez. El sarsıntısı ivmeölçerin kendi titreşiminin kayan medyanı ve GPS ile karşılaştırmadan ölçülür; sarsıntı büyüdükçe "şimdi" penceresi uzar, ağırlık azalır ve sonuç yalnız GPS'e döner. Telefon sakinken ivmeölçer bozuk GPS ölçümünü de ayıklar. Simülasyonda (40 sn sürüş, 1 Hz GPS): sakin elde hata eski yönteme göre %40 az, fren ~0,5 sn'de; temiz GPS'te hiçbir sarsıntıda sahte fren yok; çok sarsıntıda eski yöntemle aynı. |
| Kamera (isteğe bağlı) | Telefon kamerası Togg ekranındaki kadran uygulamasını okur. **Telefonu sabit tutmak gerekmez:** her karede hız rakamı görüntünün herhangi bir yerinde aranır ve işaret noktası olur; rakamın boyu ölçeği, yeri konumu, eğimi açıyı verir. Ekranda aynı boyda iki sayı var (hız ve batarya yüzdesi): hız, kalibrasyondaki yerleşime göre güç kadranının ortasında batarya yüzdesini gören sayıdır; çevresi alttan kapalı halka olan sayı (batarya) hiç hız sayılmaz. Sağdaki güç kadranı rakamdan bulunur, halkanın ortak merkezi ve dış çembere uydurmayla düzeltilir; GÜÇ (turuncu, tepeden saat yönünde) ve ŞARJ (mavi, ters yönde) yayının açısı (her biri en çok çeyrek tur) ve alt yarıdaki batarya dolgusu okunur (renkli dolgu halkanın parlak dış kenarının biraz içinde: halka genişliği boyunca örneklenir, uzak/bulanık karede de GÜÇ ve ŞARJ kaçmaz); batarya yüzdesi rakamı görünüyorsa o kullanılır. Rakam okuma yereldir (OCR kütüphanesi yok, kare başına birkaç ms), hafif eğik tutmaya dayanıklıdır; Togg'un yazı tipini bot sürüşte öğrenir. **Ayar ya da fotoğraf yok:** kamera varsayılan Togg yerleşimiyle başlar, GÜÇ halkasını doğruladığı karelerden yerleşimi öğrenir; halka bulunamazsa ekranı tarar, koyu/açık temayı kendisi dener. Rakamları **yerel bir yapay zekâ ağı** (240→96→11 MLP, `js/digitnet.js`; onlarca yazı tipi, 7 segment ve gerçek Togg kareleriyle bulanıklık, hareket izi, eğim, parlama altında eğitildi; "rakam değil" sınıfı var) ve öğrenilen Togg yazı tipi birlikte okur; ikisi anlaşmazsa kare atlanır. Zayıf okumalar 3 kare üst üste tutarlı olmadan kabul edilmez. Okunan hız Kalman filtresine aracın kendi hızı olarak girer, gösterge farkı kendiliğinden öğrenilir. **Telefon yatay ya da ters tutulabilir; yön ve tema yalnız doğrulanınca değişir:** kamera bir ana yön/temada (düz, koyu ekran ya da bir kez doğrulanmış olan) okur. Ana yönde 1 sn okuma yoksa ya da ana yön son 10 sn'de batarya yüzdesiyle doğrulanmadıysa her 3 karenin birinde başka bir yön (90°/180°/270°) ya da tema denenir; ana yön ancak deneme karesinde hız batarya yüzdesiyle doğrulanırsa değişir, doğrulanmamış deneme okuması hiç kullanılmaz. Doğrulanmış okumadan kopmadan (0,6 sn'den kısa aralıkla) süren kilitli okumalar ana yönü doğrulanmış tutar. **Video 4 (yeni Togg teması, dalgalı duvar kâğıdı; Togg 60-80 iken uygulama 0-3, çoğu 1):** açılışta 4 boş kareden sonra kamera ters yöne geçiyor, orada duvar kâğıdındaki desenden "1" okuyup her okumayı yeterli sayarak o yönde kalıyordu. Artık açılışta GPS'le çok çelişen ilk okuma (önceki hız yokken) kabul edilmez ve kilit hiç doğrulanmadıysa 3 karede bir tüm kare de taranır: başka yerde doğrulanmış hız bulunursa oraya geçilir (açılışta hız okunamazken batarya yüzdesine kilitlenip orada kalmaz). Video 4 benzetiminde (küçük önizleme karelerinden, telefondakinden düşük çözünürlük) 0-5 arası kabul 10'dan 0'a indi, taze ve yanlış kamera hızı %9'dan %0'a; döndürülmüş video 2 karelerinde dört tutuşun dördü de bulundu (yanlış süre %0; eski kod 90°/180°/270°'de %46-95 yanlış). Kelimelerin içindeki harfler ("km/s"nin "s"si gibi) ve ekrandaki yazılar rakam sayılmaz. **Gaz/fren ivme botundan gelir, hızdan değil:** bot Togg hızının zamanla artışından (son 0,5 sn'deki km/s değerlerine doğru uydurarak) ivmeyi hesaplar, motor yükü bu ivmeden ve dirençlerden çıkar; çok yavaşken küçük ivme küçük gaz demektir (eskiden halka gücü hıza bölünüyordu, düşük hızda küçük bir okuma hatası tam gaz oluyordu). GÜÇ/ŞARJ halkası yalnız ileri tahmin olarak eklenir: halkanın son değişimi ivme değişimine çevrilir (bot halka açısı ile kütle başına güç arasındaki bağı GÜÇ ve ŞARJ için ayrı ayrı yolda öğrenir), böylece frene basış ~0,15 sn'de algılanır. Halkanın tam ölçeği (çeyrek tur kaç kW) kadrandaki güç göstergesi için fizikten öğrenilir. **Telefon elde ve kamera Togg'a tutulurken kamera, GPS ve ivmeölçer/jiroskop aynı anda çalışır** (`js/handheld.js`): jiroskop telefonun dünyaya göre yönünü izler (telefonu elde çevirmek ileri ekseni bozmaz), aracın ileri yönü Togg hızının değişimiyle öğrenilir ve GPS rotasıyla döndürülür. İvmeölçer yalnız kamera ölçümünden bu yana olan anlık değişimi ekler (frene basış daha erken). El sarsıntısı, ivmeölçerin değişimi kameranın ölçtüğüyle sürekli karşılaştırılarak ölçülür; sarsıntı büyüdükçe katkısı azalır, çok sarsıntıda sıfırlanır ve sonuç kamera kadar iyi kalır (testte sakin tutuşta hata %15 daha az, hiçbir sarsıntıda yanlış fren yok). İvmeölçer ancak telefon tutucuda ve ileri ekseni öğrenildiyse hızlı değişimi ekler. Kamera kare başına işlem süresine göre saniyede 30 kareye kadar okur. **Titreşim ve optik sabitleme (OIS):** tarayıcı OIS'i açıp kapatamaz, donanım kendisi yapar; ama OIS genelde yalnız ana kamerada vardır. Uygulama ilk açılışta ana arka kamerayı seçer (geniş açı/tele/çift değil; Android "camera2 0", iOS "Back Camera") ve kaydeder; 60 kare/sn ister (poz en çok 1/60 sn, daha az bulanıklık). Pozlamaya dokunulmaz: eksi pozlama denendi, görüntüyü karartıp güç halkasını okunmaz yaptı. Sarsıntıda bulanıklık kareden kareye değişir: rakam bölgesinin kenar dikliği (yatay ve dikey ayrı, zayıfı) net karelerin kayan tepesiyle karşılaştırılır, belirgin bulanık kare (%75'in altı) en çok 0,12 sn atlanıp sonraki net kare işlenir. Titreşimli 30 kare/sn denemede (yavaş telefon, 0,3 sn'de bir okuma; sert gaz 72→89) 6 km/s'den büyük hatalı süre %7,4'ten %1,1'e indi; eski kod bir denemede 4 sn 72'de takılı kalıyordu. **Hız kabulü:** önceki hızın akla yatkın devamı olan okuma (en çok ~0,45 g değişim, yeterli güven) tek karede kabul edilir; büyük sıçrama iki ardışık aynı okuma ister. Okuma 1,5 sn'den uzun kesildiyse sert gazda/frende sayı her karede değişir: iki ardışık net okuma birbirinin akla yatkın devamıysa (72 → 75, 0,3 sn) o da kabul edilir. Yavaş telefonda (5 kare/sn) hızlanıp frenlerken okuma geride kalmaz (eskiden 1-1,5 sn geride kalıyordu). İvme botunun eğim penceresi okuma sıklığına uyar (0,5–2 sn: 3 okumayı kapsar). Kamera hızı okunurken ivme hep kameradan çıkar; çıkmazsa gaz GPS ivmesine düşüyordu, o Togg'un ~1,7-2 sn gerisindedir (video 3: gaza basınca ses geç ve birden geliyor, bırakınca gaz sürüyordu; telefondaki GÜÇ halkası GPS'le hesaplanan gazla birebir örtüştü). Video 3'ün okumalarıyla: 0,3 sn'de bir okumada gaz 0,1 sn'lik okumaya göre 0,2 sn, 0,6 sn'de bir okumada 0,6 sn geride (GPS yolu 2,1 sn). **Kilit:** tek tük okunamayan kare (titreme, odak, parlama) kilidi bırakmaz; kilitli yerde aday bulunamazsa sayı doğrudan, birkaç eğimle okunur (altındaki "km/s" ve yandaki yay örtülür); yan yana kaynaşmış bulanık rakamlar da aday olur. Ana yönde okuma sürerken yön denenmez, deneme karesi kilidi bozmaz; kilit tazeyken uzaktaki batarya yüzdesine atlanmaz. **Batarya yüzdesine kilitlenme (video 3: Togg 81-104 iken 23 sn 54'te kalıyordu):** hız rakamı birkaç kare okunamayınca yalnız batarya yüzdesi okunuyordu; aynı sayıyı 4 kez görmek imkânsız sıçramayı (85 → 54) kabul ettiriyordu. Artık büyük sıçrama hem değer hem yer değiştiriyorsa ancak batarya yüzdesiyle doğrulanınca ya da GPS'le uyuşunca kabul edilir; yeni sayı son hız rakamına göre tam güç kadranının merkezindeyse (kesinti ne kadar sürerse sürsün) batarya yüzdesi sayılır. Bir karede doğrulanan hız, sonraki karelerde kilit yolundan doğrulamasız okunsa da doğrulanmış kalır (yanlış sayıdan gerçek hıza hemen dönülür). **GPS bağımsız denetimdir:** kamera hızı GPS'ten 3 sn boyunca çok farklıysa (en az 20 km/s ya da %30; sert frende GPS'in ~1,5 sn gecikmesi kadar pay) kilit bırakılır, o yer 5 sn aday olmaz ve hız yeniden aranır. Video 3 benzetiminde (hız rakamı 2 sn bulanık): GPS'le 54 hiç kabul edilmedi (ortalama hata 0,24 km/s), GPS'siz yanlış süre 0,3 sn (açılışta, hız rakamı okunamazken; eski kod videonun sonuna kadar 54'te kaldı). Simülasyonda (her 4 karede bir bulanık kare) kilit %98-100, en uzun kopma 0,2 sn. **Kamera hızı okurken gösterilen hız Togg ekranındaki sayıdır:** gecikme kadar yalnız Togg hızının kendi eğimiyle (kamera ivmesi) ileri alınır, telefonun ivmeölçeriyle değil (sarsıntıda 72 iken 76-77 gösteriyordu); sabit hızda (|a| < 0,6 m/s²) hiç ileri alınmaz, sayı titremez. Sert gazda (11 km/s/sn) gösterilen hız Togg'un ~1 km/s gerisinde (eskiden ~3,5), motor sesinin kullandığı hız ~0,5 km/s gerisinde. Tahmin kayarsa 3 okumada eşitlenir. Rakam görünmediğinde sensör ve GPS'le devam edilir. |
| Kalibrasyon botu | GPS hızından gerçek ivmeyi (dv/dt) ve viraj ivmesini (hız × yön değişimi) hesaplar; telefon sensörünün ölçek ve sapmasını, sağ/sol yönünü sürüş boyunca öğrenip düzeltir. Yol titreşimine göre süzgeci ve gaz ileri tahminini ayarlar. Ayarlar ekranında ilerlemesi ve bulduğu değerler görünür. |
| Gaz | **Kamera GÜÇ/ŞARJ halkasını okuyorsa gaz doğrudan halkadan gelir** (halka pedalın kendisidir): yokuş aşağı gazsız hızlanırken halka ŞARJ/boş gösterir, motor gaz yemez. Halka yoksa gaz ivmeden ve dirençlerden tahmin edilir; halka kısa süre önce "gaz yok" dediyse bu tahmine sınırlı güvenilir. Halka görünüyorken tepki sürücüyle eş zamanlı (kamera 15 kare/sn ile ölçüldü): gaza basınca ses ~0,13 sn'de yarıya, ~0,27 sn'de %90'a; ayak kalkınca/frende ses ~0,17 sn'de yarıya, ~0,25 sn'de %90 kesilir, devir hemen düşmeye başlar; devir en çok ~8000 dev/dk/sn yükselir (ani sıçrama yok). Tek karelik yanlış halka okuması (frende bir an GÜÇ gibi) son 3 okumanın medyanıyla elenir, sesi zıplatmaz (gerçek değişim yalnız 1 kare gecikir). Halka görünmüyorsa gaz tahmini gürültülü olduğundan geçişler daha yumuşak süzülür; hafif gazda halka az gösterdiği için ses de az yükselir. Motor kapalıyken gaz yok, devir 0. |
| Arayüz | Her bilgi tek yerde. İki sayfa: **Togg** (hız ve GÜÇ/ŞARJ/devir kadranları) ve **Motor 3D** (yalnız canlı model; ses duvarında MACH 1). Üst şerit: motor adı (dokununca motor seçici), GPS ve Sensör durumu, kamera düğmesi (Togg ekranına kilitlenince yeşil), ayarlar. Ayarlar tek sayfa: ses, patlama, gösterge farkı, iki sıfırlama düğmesi; ölçülen değerler "Teknik ayrıntılar" altında kapalı. |
| Kadranlar | Togg'un ön yolcu ekranındaki kadran uygulamasının görünümünde: solda altı açık, bölmeli hız yayı ve büyük hız rakamı (km/s, 185'e kadar); sağda 8 bölmeli halka: üst yarıda GÜÇ turuncu tepeden saat yönünde, ŞARJ mavi ters yönde, her biri çeyrek tur (kamera halkanın ölçeğini öğrendiyse Togg'unkiyle aynı ölçekte); alt yarı batarya (kameradan okunan Togg bataryası, dolu = yarım tur); ortada V8 devri, kesicide KESİCİ. |
| Gösterge farkı | Araç göstergesi gerçek hızdan biraz fazla gösterir; ayardan (0 - +8 %) eşitlenir, 185 km/s kesici de buna göre çalışır. |
| Araç modeli | 160 kW, 350 Nm, ~2200 kg, Cd 0,28, 235/50 R19, redüksiyon 10,5 (0-100 = 7,7 sn, resmi 7,6-7,8 sn). GÜÇ halkası motor mili gücüdür (tam gazda 160 kW), ŞARJ halkası 80 kW'a kadar rejen. İvme + direnç kuvvetleri, motor yüküne (gaz pedalına) çevrilir. |
| Sanal motor | Kademesiz sanal otomatik şanzıman: devir hıza ve gaza bağlı. Hafif gazda araç gibi düşük devirde gezer (V8: 30 km/s ≈ 1450, 50 ≈ 1700, 100 ≈ 2850 dev/dk), gaz arttıkça devir kalkar (tam gazda 30 km/s ≈ 4300, 100 ≈ 6200), 185'te kesici. Ses seviyesi ölçülü: rölanti tam gazdan ~12 dB, şehir içi seyir ~8-10 dB kısık (eskiden 20 dB; rölanti duyulmuyordu). Telefon hoparlörü 200 Hz altını veremediği için susturucu rölantide de ~1,4 kHz'e açık, 250-450 Hz bandı hafif öne çıkarılır, düşük devirde seviye telafisi var. Rejen frende patlamalar yine tam seviyede. |
| Ses | AudioWorklet'te örnek başına sentez: ateşleme sırası, bank başına manifold/egzoz borusu rezonansı, X-pipe, rölantide kam düzensizliği, yükle açılan susturucu. Egzoz patlamaları **yalnız gaz kesik ve rejen frenleme varken** gelir: kamera halkayı okuyorsa halkada ŞARJ, okumuyorsa serbest yuvarlanmadan belirgin fazla yavaşlama (~0,7 m/s² üstü; tek pedal rejen ya da fren). Boşta yuvarlanırken ve kesicide patlama yok. Rejen başlayınca 0,3-0,65 sn sonra başlar; tek seferde değil, aralarında 0,55-1,3 sn boşluk olan birkaç seri halinde: bazen tek büyük "BAM", bazen 2-4 küçük "pat-pat-pat". Sert frende daha sık ve güçlü; zamanla seyrekleşip söner; gaz geri gelince ya da rejen bitince durur. Şiddeti "Patlama" ayarıyla. |

## Telefonda açmak

Sensör ve GPS tarayıcıda yalnızca **HTTPS** ile çalışır. Klasörü
herhangi bir statik HTTPS sunucusuna koymak yeterli (derleme yok):

- **Netlify Drop** (app.netlify.com/drop): `togg-v8` klasörünü sürükle-bırak.
- **GitHub Pages**: depo herkese açıksa Settings → Pages → `main` / kök klasör.
- Bilgisayarda deneme: `npx serve togg-v8` (sensörler için telefondan HTTPS gerekir).

Açtıktan sonra "Ana ekrana ekle" ile tam ekran uygulama gibi kullanılır.

## Güncel mi?

Ayarlar › **Sürüm** satırı uygulamanın sürümünü gösterir (ör. `14.12.2026-4`) ve sunucudakiyle karşılaştırır: "güncel ✓" ya da "yeni sürüm var". Sunucu dosyaları ~10 dk önbellekte tutar; yeni yayından hemen sonra telefon eski (ya da yarı eski) dosyaları çalıştırabilir. Uygulama açılışta ve öne her gelişinde sunucudaki `version.json`'a bakar; yeni sürüm varsa altta uyarı çıkar, **Güncelle** düğmesi tüm dosyaları önbelleği atlayarak yeniden indirip uygulamayı yeniden başlatır. Her yayında `js/version.js` ve `version.json` birlikte artırılır (test ikisinin aynı olduğunu denetler).

## Kullanım

1. Telefonu tutucuya sabitle (dik ya da yatay, fark etmez).
2. **Motoru çalıştır**: hareket ve konum izni ver (iPhone'da hareket izni ayrıca sorulur).
3. Sür. Üstteki "Sensör" çipi yeşil olunca kalibrasyon tamamdır (birkaç hızlanma, fren ve viraj).
4. Sağ üstteki **ayar** düğmesi: ses, patlama şiddeti, gösterge farkı; botun bulduğu değerler "Teknik ayrıntılar" altında.
   Telefonu tutucuda çevirirsen "yeniden öğren"e bas (büyük dönüşleri bot kendisi de fark eder).
5. İsteğe bağlı **kamera** (üstteki kamera düğmesi). Ayar yok: düğmeye bas, telefonu Togg ekranına tut.
   Hız rakamını gördüğü anda kilitlenir (kamera düğmesi ve küçük vizör yeşil olur). Vizöre dokununca canlı
   görünüm açılır: botun bulduğu rakam ve güç halkası çizilir. Telefon elde sallanabilir, yan/ters tutulabilir.
6. **Motor seçimi**: sol üstteki motor adı. **Motor 3D** sayfasında çalışan model.
7. **Garaj** modu: araç dururken sesi denemek için. Motoru çalıştır, pedala basılı tut, sağa kaydırdıkça gaz artar.

Not: Bluetooth hoparlör 150-250 ms gecikme ekleyebilir; en keskin gaz tepkisi
telefon hoparlörü veya kablolu (AUX/USB) bağlantıyla olur.

## Motor sesleri (gerçek kayıt, şimdilik kapalı)

Bu yol `js/app.js` içindeki `USE_REAL` ile kapatıldı: aşağıdaki YouTube kaynaklı kayıtlardaki rüzgâr ve
lastik sesi motor sesine karışıyordu. Temiz kayıtlarla `tools/build_engines.py` yeniden çalıştırılıp açılacak.

Her motor için temiz bir rölanti (Wankel'de sabit devir) bölümü seçilir, her egzoz darbesinin yeri
(periyot işareti) çıkarılır. Uygulama bu darbeleri 2 periyotluk Hann taneleri olarak alır ve sanal
devrin ateşleme aralığıyla, kayıttaki sırasıyla üst üste ekler (TD-PSOLA). Darbenin biçimi, yani
boru ve susturucunun rezonansları korunur, yalnızca ateşleme hızı değişir; kayıt hızlandırılmadığı için
"arı sesi" olmaz. Rölantideki doğal düzensizlik düşük devirde kalır, devir arttıkça aralıklar eşitlenir.
Seviye: darbe enerjisi sabit, darbe sayısı devirle artar. Kayıtlar Wikimedia Commons'tan,
hepsi [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/) (YouTube'dan aktarılmış):

| Motor | Kayıt | Yazar |
| --- | --- | --- |
| V8 | [Chevrolet Corvette C6 Z06 - engine and exhaust sound](https://commons.wikimedia.org/wiki/File:Chevrolet_Corvette_C6_Z06_-_engine_and_exhaust_sound_(YouTube_N3I-54kjT7I).opus) | Neighborhood Car Reviews |
| V10 | [BMW M5 E60 - engine and exhaust sound](https://commons.wikimedia.org/wiki/File:BMW_M5_E60_-_engine_and_exhaust_sound_(YouTube_lFomO9-3vdM).opus) | asTUBE |
| V12 | [Ferrari 812 Superfast - engine and exhaust sound](https://commons.wikimedia.org/wiki/File:Ferrari_812_Superfast_-_engine_and_exhaust_sound_(YouTube_UbQ5e4z5WXc).opus) | Hungarian Supercar Spotters |
| Boxer-6 | [Porsche 911 GT3 (992) with Fi Exhaust - engine and exhaust sound](https://commons.wikimedia.org/wiki/File:Porsche_911_GT3_(992)_with_Fi_Exhaust_-_engine_and_exhaust_sound_(YouTube_-ZK8A1PT-4k).opus) | CARSMANIA |
| Wankel | [Mazda RX-8 - engine and exhaust sound](https://commons.wikimedia.org/wiki/File:Mazda_RX-8_-_engine_and_exhaust_sound_(YouTube_u-Lc2Nt3OR8).opus) | cz125cz125 |

Kayıtlardan yalnızca birkaç saniyelik bölümler kesilip seviyesi ayarlandı (değişiklik yapıldı).
`tools/build_engines.py` kayıtları indirir, bölümü keser, periyot işaretlerini bulur ve
`sounds/eng-*.wav` (16 kHz) + `sounds/engines.json` (işaretler, atıf) üretir.

## Patlama sesleri

Rejen frende çalan patlamalar **gerçek kayıtlardır** (Freesound, CC0 / kamu malı):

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
- `js/camui.js`: canlı kamera görünümü (algılananı gösterir)
- `js/digitnet.js`: rakam tanıma ağı ağırlıkları (`tools/train_digits.*` ile üretilir)
- `js/version.js`, `version.json`: uygulama sürümü (telefon güncel mi denetimi)
- `js/handheld.js`: elde tutma füzyonu (jiroskop yönü, ileri yön öğrenimi, sarsıntıya göre ağırlık, GPS ivme süzgeci)
- `js/engines.js`: motor profilleri · `js/engine3d.js` + `js/vendor/three.module.min.js`: 3D model
- `js/vehicle.js`: Togg modeli, yük tahmini, sanal devir
- `js/fusion.js`: Kalman filtresi, eksen öğrenme, eğim
- `js/engine-dsp.js` + `js/engine-worklet.js` + `js/audio.js`: motor ve jet ses sentezi
- `sounds/pops.wav`, `sounds/pops.json`: varsayılan gerçek patlama kütüphanesi
- `sounds/eng-*.wav`, `sounds/engines.json`: gerçek egzoz kayıtlarından motor ses bankası
- `tools/build_engines.py`: motor ses bankasını Wikimedia Commons CC BY 3.0 kayıtlarından üretir
- `tools/build_pops.py`: kütüphaneyi Freesound CC0 kayıtlarından üretir
- `tools/digit-data.html`, `tools/train_digits.mjs`, `tools/train_digits.py`: rakam ağının eğitim verisi (tarayıcıda, uygulamanın kendi görüntü işlemesiyle) ve numpy eğitimi

## Test

```
node togg-v8/test/sim.mjs
```

0-100 süresi, son hız, sensör füzyonu (eğik telefon, sapmalı/gürültülü ivmeölçer,
gecikmeli GPS), kalibrasyon botu (ölçek/sapma hatalı ve ters takılı sensör), kameradan rakam okuma, GÜÇ/ŞARJ halkası okuma, serbest tutulan telefonda hızın batarya yüzdesiyle karışmaması, "km/s" harfinin rakam sanılmaması, yatay/ters tutuş, ivme botu (yavaşken az gaz, fren algılama, halka bağını öğrenme), halkanın bilinmeyen tam ölçeğini öğrenme, motor kapalıyken
gaz kilidi, ses motoru (rölanti, seyir, tam gaz, kesici, patlama; patlamaların yalnız rejen frende, aralıklı seriler halinde gelmesi), gerçek kayıt bankası (darbe hızının devri izlemesi, temiz çıkış, rölanti < seyir < tam gaz), her motorun ateşleme frekansı,
jet türbin gecikmesi / ard yakıcı / ses duvarı, elde tutma füzyonu (0-6 m/s² el sarsıntısı, telefon
±15° dönerken), kamerasız elde GPS + ivmeölçer füzyonu (sarsıntı 0-6 m/s², temiz ve %4 bozuk GPS; eski yöntemden kötü olmaması, sahte fren) ve tek bozuk GPS ölçümü, yapay zekânın rakam olmayanı reddetmesi kontrol edilir;
örnek sesler `togg-v8/test/out/*.wav` olarak yazılır.
