# DotBase — iPhone (Capacitor)

Electron iOS'ta çalışmaz, bu yüzden `../src` arayüzü **olduğu gibi** kullanılır ve Capacitor ile iOS uygulamasına sarılır.
Electron'a özel kısımlar (`main.js` / `preload.js`) `bridge/` içindeki iPhone karşılıklarıyla değiştirilir. `src/` dosyalarına dokunulmaz;
`npm run build:web` bir kopyasını `www/` içine alıp küçük yamalar uygular.

## Gereksinimler
- **Mac + Xcode 26** (Capacitor 8 için), Node 22+
- Apple ID (ücretsiz hesapla kendi telefonuna kurulur, 7 günde bir yenilenir; TestFlight/App Store için Apple Developer üyeliği gerekir)

## Kurulum
```bash
cd mobile
npm install
npm run build:web        # ../src -> www/ (+ köprü paketlenir)
npm run ios:add          # ilk seferde: ios/ projesini oluşturur ve Info.plist/AppDelegate yamalarını uygular
npm run assets           # (opsiyonel) assets/ içindeki ikon + splash'ı iOS'a işler
npx cap sync ios
npm run open             # Xcode açılır
```
Xcode'da: **App** target → *Signing & Capabilities* → Team seç → telefonu bağla → ▶ Run.
`src/` değiştikçe: `npm run sync`.

### .ipa almak
Xcode → *Product ▸ Archive* → *Distribute App* → **Development / Ad Hoc** (kendi cihazların) ya da **App Store Connect** (TestFlight).
Mac yoksa macOS runner'lı bir CI (GitHub Actions, Codemagic vb.) gerekir; iOS derlemesi Windows/Linux'ta yapılamaz.

## Müzik / film / foto nasıl eklenir?
Uygulama klasörünü Dosyalar'da gösterir: **Dosyalar ▸ iPhone'umda ▸ DotBase** altında `Music`, `TV/{Movies,Series,TV Shows}`, `Media`, `Edu/…` otomatik oluşur.
Mac'ten Finder → iPhone → *Dosyalar* sekmesi ile, ya da telefondaki Dosyalar uygulamasından kopyala/taşı. Klasör yapısı masaüstü sürümüyle aynıdır (afiş: `Film.jpg` / `poster.jpg`).

## Electron → iPhone karşılıkları
| Electron | iPhone |
|---|---|
| `fs` + chokidar (tarama, canlı izleme) | `@capacitor/filesystem` ile tarama; canlı izleme yerine **uygulamaya dönünce + 30 sn'de bir** değişiklik kontrolü |
| `music-metadata` (Node) | `music-metadata` WebView içinde; etiketler/kapaklar arka planda okunur ve `@data/` altında önbelleğe alınır (ilk açılışta liste önce etiketsiz gelir, sonra dolar) |
| `dotbase-data.json` (userData) | aynı dosya, uygulamanın `Library` klasöründe |
| thumbs/ (canvas + ffmpeg) | canvas ile aynı mantık (iPhone'un oynattığı formatlar için); ffmpeg yok |
| ffmpeg dönüştürme | **yok** — iPhone'un doğal formatları (mp4/m4v/mov/3gp, HEIC/TIFF/JXL foto) doğrudan oynar; mkv/avi/wmv/flv/mpg… oynatılamaz, uygulama bunu söyler |
| `fetch-json` (ana süreç) | `CapacitorHttp` (CORS yok, aynı izinli host listesi) |
| `shell.openExternal` / planetaryum penceresi | `@capacitor/browser` (Safari görünümü) |
| klasörü aç / klasörde göster | Dosyalar uygulamasını açar / paylaşım sayfası |
| medya tuşları (globalShortcut) | `MediaSession` — kilit ekranı ve kulaklık tuşları; arka planda çalma için `UIBackgroundModes=audio` + `AVAudioSession(.playback)` |
| Voice Manager (Whisper, onnxruntime) | iOS yerel konuşma tanıma (`@capgo/capacitor-speech-recognition`), **TR / EN** çipi (Auto yok) |
| klasör seç diyaloğu | kaldırıldı (klasör sabit) |
| scrypt şifre hash'i | PBKDF2 (WebCrypto); gerçek giriş DB gelince bağlanacak |

## Bilinen sınırlar
- Kod burada **cihazda/Xcode'da denenmedi**: `build-web` betiği ve söz dizimi kontrol edildi, ama `npm install`/esbuild paketlemesi ve uygulamanın telefonda çalışması senin Mac'inde ilk çalıştırmada doğrulanmalı.
- `bridge/mobile.css` (telefon yerleşimi) arayüzü görmeden yazıldı; sekme şeridi, oynatıcı çubuğu ve ızgaralar için ince ayar gerekebilir.
- Konuşma tanıma Apple'ın motorudur; çevrimdışı çalışıp çalışmaması cihaza/dile bağlıdır.
- Sesli yazma sırasında iOS ses oturumunu geçici değiştirir; müzik duraklayabilir.
- Edu → YouTube gömmeleri internet ister.
