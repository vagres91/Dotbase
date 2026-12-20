# DotBase (Tauri 2)

Electron ana süreci Rust ile baştan yazıldı. Arayüz (HTML/CSS/JS) korundu.

> **Durum (2.6.0):** Rust kodu Linux hedefinde `cargo check` ile temiz geçiyor; saf Rust modüllerinin
> birim testleri (sunucu, EXIF, altyazı bulma, Discord yardımcıları) geçiyor. Windows hedefi bu ortamda
> denenemedi; Windows'ta ilk derlemede sorun çıkarsa hata metnini gönder.

## 2.6.0'da yeni

| Bölüm | Özellik |
|---|---|
| Genel | **Discord'da "Şu an dinliyor"** (Listening / Watching), albüm kapağıyla ve ilerleme çubuğuyla |
| Genel | **Sistem medya kontrolleri** — Linux'ta MPRIS (GNOME/KDE medya kutusu), Windows'ta SMTC; klavye medya tuşları arka planda da çalışır |
| Genel | **Tepsi simgesi** (Göster, Oynat/Duraklat, Sonraki, Önceki, Mini oynatıcı, Çıkış) ve "pencereyi kapatınca tepsiye küçült" |
| Genel | **Mini oynatıcı** — her zaman üstte duran küçük pencere |
| Genel | **Telefondan erişim** — aynı Wi-Fi'de telefon tarayıcısından müzik/video çalma ya da bilgisayarı kumanda etme (PIN + QR kod) |
| TV | **Altyazı** — yan `.srt/.vtt/.ass` dosyaları, `Subs/` klasörü, MKV içindeki yazı altyazılar; gecikme ve boyut ayarı; Türkçe (Windows-1254) dosyalar düzgün görünür |
| TV | **Sıradaki bölüm** — bölüm bitince 10 saniyelik sayaç |
| TV | **TMDB** — afişi olmayan film/dizilere afiş, arka plan, puan ve özet (ücretsiz API anahtarı gerekir) |
| Media | **Zaman çizelgesi** (EXIF çekim tarihine göre), yıl atlama çubuğu |
| Media | **Places** — GPS'li fotoğraflar haritada, kümelenmiş |
| Media | **"Bu gün, X yıl önce"** kartı |
| Media | **Kopya bulucu** — birebir aynı dosyaları bulur, seçilenleri Çöp Kutusu'na taşır |
| Music | **Akıllı listeler** — Daily Mix, On Repeat, All-time Top, Recently Added, Forgotten Favorites, Never Played |
| Edu | **Videoya zaman damgalı notlar** (N tuşu), not sayısı ders listesinde |
| Edu | **Çalışma süresi** — izlenen ders süresi otomatik sayılır, haftalık grafik, seri (streak), günlük hedef |
| Edu | **Pomodoro** odak sayacı (25/5, 50/10, 90/15) |
| Edu | **Flashcard** — desteler, toplu içe aktarma, aralıklı tekrar (Again/Hard/Good/Easy, 1-4 tuşları) |
| Star | **Space Station** — ISS'in senin yerinden görünür geçişleri, yön/yükseklik, 5 dk önce hatırlatma |

### Discord kurulumu (bir kere)

1. <https://discord.com/developers/applications> → **New Application** → adı **DotBase** (profilinde bu ad görünür).
2. **Application ID**'yi kopyala → DotBase → Ayarlar → *Show what I'm playing on Discord* → yapıştır → Save.
3. İsteğe bağlı: **Rich Presence → Art Assets** bölümüne DotBase logosunu `dotbase` adıyla yükle
   (kapak bulunamayan şarkılarda ve filmlerde bu görünür).
4. Discord masaüstü uygulaması açık olmalı (Flatpak ve Snap Discord da çalışır). Ayarlar penceresi bağlantı durumunu gösterir.

Şarkı duraklatılınca 1 dakika sonra durum gizlenir. Albüm kapakları iTunes Search API'den bulunur
(anahtar gerekmez, Ayarlar'dan kapatılabilir).

### Telefondan erişim

Ayarlar → *Phone access* → aç. Telefonda QR kodu okut ya da adresi yaz, 6 haneli PIN'i gir.
Varsayılan port 8765. Yanlış PIN 5 denemeden sonra 1 dakika kilitlenir; yeni PIN tüm telefonların oturumunu kapatır.
Telefon yalnızca tarayıcının oynatabildiği biçimleri çalar (mp4, webm, mp3, m4a, flac…); diğerleri bilgisayarda oynar.
Bağlanmıyorsa güvenlik duvarında portu aç: `sudo ufw allow 8765/tcp` (Windows'ta ilk açılıştaki izni onayla).

### Altyazı dosyası adları

`Film.srt`, `Film.tr.srt`, `Film.en.forced.vtt` ya da videonun yanındaki `Subs/` klasörü. İlk seferde Türkçe
altyazı varsa kendiliğinden açılır; sonra en son seçtiğin dil hatırlanır. MKV içindeki altyazılar için ffmpeg gerekir.

## Linux kurulumu (Debian / Ubuntu / Kali)

```bash
sudo apt update
sudo apt install -y build-essential curl wget file libssl-dev libgtk-3-dev libwebkit2gtk-4.1-dev \
  libayatana-appindicator3-dev librsvg2-dev patchelf libxdo-dev \
  ffmpeg xdg-utils gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-libav
```

Node LTS ve Rust (rustup) da kurulu olmalı.

```bash
npm install
npm run dev      # geliştirme
npm run build    # .deb ve AppImage
```

## Ayrı uygulamalar (Music, TV, Edu, Media, Star)

Tek program, beş ayrı uygulama gibi açılabilir. `--app` verilirse sadece o bölüm açılır: sol menüde ve
logoda başka bölüme geçiş yoktur, yalnızca kendi klasörünü tarar, pencere başlığı "DotBase Music" olur.

```bash
dotbase --app music     # music | tv | edu | media | star
DOTBASE_APP=music npm run dev
```

- `.deb` kurulunca uygulama menüsüne **DotBase Music / TV / Edu / Media / Star** kısayolları eklenir
  (`src-tauri/packaging/*.desktop`).
- AppImage ya da kaynaktan çalıştırırken: Ayarlar → **Add app shortcuts** kısayolları kullanıcı klasörüne yazar.
- Birkaç pencere aynı anda açık olabilir. Veri dosyası her kayıttan önce diskten tekrar okunur, bu yüzden
  biri diğerinin kaydını ezmez.

## Samsung TV (DotBase TV)

DotBase TV, TV'de yerel ağdan bu bilgisayardaki DotBase'e bağlanır (`tvApi` 2). TV; kaldığın yeri,
Edu kartlarını, Link sayfalarını (Secret hariç) ve Store'daki TV uygulamalarını buradan alır. Store'dan TV'ye
kurma isteği yalnızca Store → Samsung TV'de seçili TV'den kabul edilir. TV uygulamasının kodu:
`vagres91/dotbase-tv`.

## Sesle yazma (Linux)

- Mikrofon: WebKitGTK sayfaya mikrofon vermediği için kayıt Rust tarafında `parec` (PulseAudio/PipeWire)
  ya da `arecord` (ALSA) ile yapılır. Gerekirse: `sudo apt install pulseaudio-utils`
- Konuşma tanıma: `whisper-cli` Debian/Ubuntu/Kali depolarında yok. Mikrofon düğmesine ilk basışta
  DotBase onay isteyip whisper.cpp'yi kendisi derler (birkaç dakika, bir kere). Gerekenler:
  `sudo apt install git cmake build-essential`. Derlenen dosya `~/.local/share/com.alchemia.dotbase/engine/`
  içine konur; kendi `whisper-cli` dosyanı kullanmak için `DOTBASE_WHISPER=/yol/whisper-cli` ver.
- Model (tiny / base / small) ilk kullanımda indirilir, sonra internet gerekmez.

## Sürüm

`package.json`, `src-tauri/tauri.conf.json` ve `src-tauri/Cargo.toml` aynı sürümü taşır. Zip adındaki
sürümle aynıdır: `DotBaseV2_6_0.zip` → `2.6.0`.

## Yapı

| Dosya (src-tauri/src) | Görev |
|---|---|
| commands.rs | Arayüzün çağırdığı komutlar |
| store.rs | Ayarlar, playlist, ilerleme, geçmiş, profil |
| library.rs | Klasör tarama, müzik etiketleri ve kapaklar |
| watcher.rs | Klasörleri canlı izleme |
| server.rs | Yerel medya sunucusu (Linux'ta ses/video için) ve YouTube sayfası |
| ffmpeg.rs | Küçük resim ve video/fotoğraf dönüştürme |
| system.rs | Klasör, dosya ve bağlantı açma |
| net.rs | Hava durumu, uzay haberleri, YouTube bilgisi |
| voice.rs | whisper.cpp ile sesle yazma, Linux mikrofon kaydı ve whisper derlemesi |
| nowplaying.rs | Discord Rich Presence + sistem medya kontrolleri (MPRIS / SMTC) |
| tray.rs | Tepsi simgesi, tepsiye küçültme, mini oynatıcı penceresi |
| lan.rs, remote.html | Telefondan erişim sunucusu ve telefon sayfası |

| Dosya (src) | Görev |
|---|---|
| nowplaying.js | Çalan şeyi Rust'a bildirir, medya tuşları, mini oynatıcı, Ayarlar'daki entegrasyonlar |
| tvplus.js | Altyazı, sıradaki bölüm sayacı, TMDB |
| mediaplus.js | Zaman çizelgesi, harita, anılar, kopya bulucu |
| musicplus.js | Akıllı listeler |
| eduplus.js | Notlar, çalışma süresi, Pomodoro, flashcard |
| iss.js | ISS geçişleri |
| mini.html / mini.js / mini.css | Mini oynatıcı penceresi |
| plus.css | 2.6 arayüz stilleri |

Tarayıcı kütüphaneleri (`astronomy-engine`, `leaflet`, `satellite.js`) `npm install` ile gelir,
`npm run vendor` (dev/build bunu kendisi çalıştırır) bunları `src/vendor/` içine kopyalar.

`src/bridge.js`, eski preload dosyasının yerini alır (`window.dotbase`).

## Şarkı sözleri

Sıra: yan `.lrc` dosyası → ses dosyasının içindeki sözler → yan `.txt` dosyası.

## Bilinen sınırlar

- **Electron kaynağı yoktu:** `main.js` / `preload.js` pakette bulunmadığı için arka uç, arayüzün
  beklediği davranışa göre yazıldı. Electron sürümüne özel davranışlar eksik veya farklı olabilir.
- **Eski veriler** Electron sürümünden otomatik aktarılmaz.
- **Kütüphane klasörü:** varsayılan `Belgeler/DotBase`. Ayarlar'dan değiştirilebilir.
- **Sesle yazma:** `whisper-cli` (whisper.cpp) PATH'te olmalı ya da `DOTBASE_WHISPER` ile yolu verilmeli.
  Linux'ta WebKitGTK mikrofon iznini engelleyebilir; bunun için ek bir çözüm eklenmedi.
- **Medya tuşları / MPRIS:** Ayarlar'dan kapatılabilir. Bazı masaüstlerinde WebKit'in kendi medya oturumu da
  görünebilir; medya kutusunda iki DotBase görürsen *System media controls*'u kapatıp dene.
- **Tepsi simgesi (Linux):** `libayatana-appindicator3-1` gerekir (.deb paketi bunu kendisi ister). GNOME'da
  tepsi için "AppIndicator" uzantısı gerekebilir.
- **Harita karoları ve TMDB görselleri** internetten gelir; çevrimdışıyken harita boş görünür.
- **PDF:** Linux'ta sistemin PDF görüntüleyicisinde açılır.
- **Android:** desteklenmiyor. **iPhone:** `ios/` klasörüne bak (ayrı SwiftUI müzik uygulaması).
