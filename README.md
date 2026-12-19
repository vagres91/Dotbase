# DotBase (Tauri 2)

Electron ana süreci Rust ile baştan yazıldı. Arayüz (HTML/CSS/JS) korundu.

> **Durum:** Rust kodunun tamamı henüz derlenmedi (hazırlandığı ortamda Rust paketleri indirilemiyordu).
> İlk `npm run dev` sırasında derleme hatası çıkabilir.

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
| voice.rs | whisper.cpp ile sesle yazma |

`src/bridge.js`, eski preload dosyasının yerini alır (`window.dotbase`).

## Bilinen sınırlar

- **Electron kaynağı yoktu:** `main.js` / `preload.js` pakette bulunmadığı için arka uç, arayüzün
  beklediği davranışa göre yazıldı. Electron sürümüne özel davranışlar eksik veya farklı olabilir.
- **Eski veriler** Electron sürümünden otomatik aktarılmaz.
- **Kütüphane klasörü:** varsayılan `Belgeler/DotBase`. Ayarlar'dan değiştirilebilir.
- **Sesle yazma:** `whisper-cli` (whisper.cpp) PATH'te olmalı ya da `DOTBASE_WHISPER` ile yolu verilmeli.
  Linux'ta WebKitGTK mikrofon iznini engelleyebilir; bunun için ek bir çözüm eklenmedi.
- **Medya tuşları:** yalnızca WebView'in MediaSession desteğine bağlı. Global kısayol ve ayrı MPRIS kodu yok.
- **PDF:** Linux'ta sistemin PDF görüntüleyicisinde açılır.
- **Android / iOS:** desteklenmiyor.
