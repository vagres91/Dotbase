# DotBase

Yerel medya merkezi — Music · TV · Edu · Media · Star (Electron)

## Kurulum
```bash
npm install        # (.npmrc, Linux'ta gereksiz CUDA indirmesini kapatır)
npm start          # geliştirme
npm run dist       # Windows .exe (release/ klasörüne)
```

## iPhone (iOS)
`mobile/` klasörü aynı `src/` arayüzünü Capacitor ile iOS uygulamasına sarar — bkz. [mobile/README.md](mobile/README.md).

## Klasör yapısı
İlk açılışta `D:\DotBase` oluşturulur (D: yoksa `Belgeler\DotBase`). Ayarlardan değiştirilebilir.

```
DotBase/
├─ Music/                     mp3, m4a, flac, wav, ogg (ID3 etiketleri + kapak okunur)
├─ TV/
│  ├─ Movies/                 Film.mp4  (+ Film.jpg veya poster.jpg = afiş)
│  ├─ Series/Dizi Adı/Season 1/S01E01.mp4
│  └─ TV Shows/
├─ Media/                     jpg, png, webp, gif + mp4/mov videolar (alt klasör olur; eski `Photos` klasörü otomatik `Media` olur)
└─ Edu/
   ├─ SAT Math/               her alt klasör = bir kurs (video + pdf/txt/md/html)
   ├─ IELTS/
   └─ Programming/
```

**Edu → YouTube:** Edu'nun sol menüsündeki *YouTube* sekmesinden playlist / video linki ekle; uygulama içinde oynatılır (ayrı bir klasör gerekmez, liste `dotbase-data.json` içinde saklanır).
Klasörlere dosya eklendiği/silindiği an (chokidar) uygulama güncellenir ve bildirim çıkar.

## Star API'leri
| Veri | Kaynak | Anahtar |
|---|---|---|
| Bulut örtüsü (alçak/orta/yüksek), nem, rüzgar | Open-Meteo | Yok |
| Seeing / transparency | 7Timer! ASTRO | Yok |
| Uzay haberleri | Spaceflight News API v4 | Yok |
| Işık kirliliği (Bortle, SQM) | lightpollutionmap.info QueryRaster (World Atlas 2015) | Ücretsiz, site sahibinden istenir → Ayarlar |
| Gezegen / Ay / yıldız konumları, evreler | astronomy-engine (çevrimdışı) | Yok |
| Planetaryum | Stellarium Web (ayrı pencere) | Yok |

İstekler ana süreçten yapılır (CORS sorunu yok), 30 dk cache'lenir.

## Yeni (v1.1)
- Her uygulamanın kendi **Home** sekmesi var; ana DotBase menüsüne sadece sol üstteki logo götürür.
- Sağ üstte **profil** (isim, e-posta, şifre, fotoğraf). Şifre düz metin saklanmaz (scrypt hash); gerçek giriş/kayıt DB gelince bağlanacak.
- **Music:** tam ekran oynatıcı (alt çubukta ⛶ / şarkı adına tık / `Esc`), kapak renklerinden animasyonlu arka plan; sanatçı birleştirme/yeniden adlandırma (sanatçı kartında ⋯), şarkı bilgisi düzenleme (⋯ → Edit info), playlist kapağı + yeniden adlandırma, sütun başlıklarına tıklayarak sıralama, shuffle'da her şarkı turda bir kez.
- **Klavye:** ⏮ ⏭ ⏯ medya tuşları (uygulama arkadayken de), `Ctrl+→/←` sonraki/önceki, `→/←` ±5 sn, `Space` oynat/duraklat.
- **Media/TV/Edu:** çok daha fazla video ve foto uzantısı taranır (mpg, avi, wmv, flv, ts, vob, 3gp, tiff, heic, raw …). Chromium'un oynatamadığı formatlar `ffmpeg-static` ile ilk açılışta mp4/jpg'e çevrilip `%APPDATA%\DotBase\converted` içinde önbelleğe alınır. `npm install` gerekir.

## Notlar
- Video ilerlemesi, playlistler ve ayarlar: `%APPDATA%\DotBase\dotbase-data.json`
- Video küçük resimleri ilk görüntülemede üretilip `%APPDATA%\DotBase\thumbs` içine kaydedilir.
- `.mkv` dosyaları codec'e bağlı: H.264/AAC çalışır, HEVC/DTS çalışmayabilir.
- **Voice Manager (mikrofon butonu):** Whisper ile Türkçe + İngilizce sesli yazma. Küçük bir hap açılır; konuştukça son odaklandığın metin kutusuna (varsayılan: arama çubuğu) yazar. `TR+EN` çipi dili Auto → TR → EN arasında değiştirir, `Esc` durdurur. Model ilk kullanımda indirilir (Ayarlar'dan Tiny/Base/Small seçilir), sonra çevrimdışı çalışır. `npm install` gerekir (`@huggingface/transformers`).
- **Tema:** üst çubuktaki güneş/ay düğmesi (Ayarlar'da Dark / Light / System).
- **Edu → YouTube:** izlediğin playlist ve videonun sırası/süresi kaydedilir; *Lessons* sekmesindeki "Continue on last lesson" en son neye baktıysan onu (yerel ders ya da YouTube) gösterir.
- **Edu başlık ikonları:** ders kartının üstündeki kalem düğmesi (veya ders sayfasındaki *Customize*) ile hazır ikon havuzundan ikon + renk seç.
- `src/dev-mock.js` sadece tarayıcıda önizleme içindir, Electron'da yüklenmez.
