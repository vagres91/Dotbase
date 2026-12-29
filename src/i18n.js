// ================= DotBase in Turkish (4.9.1) =================
// DotBase's screens are written in English. When the system language is Turkish (or Settings →
// Language says Türkçe), this file translates what appears on screen: every text and the
// placeholder, title and aria-label of every element, as it is drawn (a MutationObserver), so
// every page is covered without changing how the pages are built. App names (DB Music, DB Edu…),
// your own files, songs and pages are left as they are.
const I18N = (() => {
  const pick = (() => {
    let saved = '';
    try { saved = localStorage.getItem('db.lang') || ''; } catch { }
    if (saved === 'tr' || saved === 'en') return saved;
    const langs = (navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || 'en']).map((l) => String(l).toLowerCase());
    return langs[0] && langs[0].startsWith('tr') ? 'tr' : 'en';
  })();
  document.documentElement.lang = pick;

  // Exact texts. Keep the English side exactly as the page writes it.
  const TR = {
    // top bar, common
    'Settings': 'Ayarlar', 'Profile': 'Profil', 'Light / dark': 'Açık / koyu', 'Switch to light mode': 'Açık temaya geç', 'Switch to dark mode': 'Koyu temaya geç',
    'Voice Manager — dictate in English / Turkish': 'Sesli yazdırma: İngilizce / Türkçe', 'DotBase home': 'DotBase ana sayfa', 'Worlds': 'Uygulamalar',
    'Search everything in DotBase…': 'DotBase\'in her yerinde ara…', 'Search channels…': 'Kanallarda ara…', 'Search your library…': 'Kitaplığında ara…', 'Search': 'Ara',
    'Home': 'Ana sayfa', 'Cancel': 'Vazgeç', 'Save': 'Kaydet', 'Delete': 'Sil', 'Remove': 'Kaldır', 'Edit': 'Düzenle', 'Add': 'Ekle', 'Close': 'Kapat', 'Close (Esc)': 'Kapat (Esc)',
    'Open': 'Aç', 'Open folder': 'Klasörü aç', 'Done': 'Bitti', 'Continue': 'Devam', 'Create': 'Oluştur', 'Change': 'Değiştir', 'Show': 'Göster', 'More': 'Daha fazla', 'See all': 'Tümünü gör',
    'Refresh': 'Yenile', 'Try again': 'Tekrar dene', 'Check again': 'Tekrar kontrol et', 'Test': 'Dene', 'Import': 'İçe aktar', 'Export…': 'Dışa aktar…', 'Restore…': 'Geri yükle…', 'Install': 'Kur', 'Installed': 'Kurulu',
    'Updates': 'Güncellemeler', 'Updates by itself': 'Kendi kendine güncellenir', 'Connect': 'Bağlan', 'Sign in': 'Giriş yap', 'Create account': 'Hesap oluştur', 'Name': 'Ad', 'Title': 'Başlık', 'Size': 'Boyut', 'Time': 'Saat', 'Date': 'Tarih',
    'Password': 'Şifre', 'Repeat password': 'Şifre tekrar', 'Choose a password': 'Bir şifre seç', 'Username': 'Kullanıcı adı', 'Email': 'E-posta', 'Your name': 'Adın', 'Address': 'Adres', 'City': 'Şehir', 'Lat': 'Enlem', 'Lon': 'Boylam',
    'All': 'Tümü', 'Today': 'Bugün', 'today': 'bugün', 'This week': 'Bu hafta', 'This month': 'Bu ay', 'This year': 'Bu yıl', 'Last month': 'Geçen ay', 'All time': 'Tüm zamanlar', 'Yesterday': 'Dün',
    'Newest': 'En yeni', 'Oldest': 'En eski', 'Title A–Z': 'Başlık A–Z', 'Last opened': 'Son açılan', 'Default order': 'Varsayılan sıra', 'Your order': 'Senin sıran', 'Choose the order': 'Sırayı seç',
    'Nothing here': 'Burada bir şey yok', 'Nothing here yet': 'Henüz bir şey yok', 'Play': 'Oynat', 'Play all': 'Hepsini oynat', 'Shuffle': 'Karıştır', 'Shuffle all': 'Hepsini karıştır', 'Resume': 'Devam et',
    'Favorite': 'Favori', 'Favorites': 'Favoriler', 'Add to favorites': 'Favorilere ekle', 'Now playing': 'Şimdi çalıyor', 'Up next': 'Sıradaki', 'Lyrics': 'Şarkı sözleri', 'Sleep timer': 'Uyku zamanlayıcısı',
    'Crossfade & equalizer': 'Geçiş ve ekolayzer', 'Open mini player': 'Mini oynatıcıyı aç', 'Hide / show list': 'Listeyi gizle / göster', 'Zoom in': 'Yakınlaştır', 'Zoom out': 'Uzaklaştır',
    'Jump back in': 'Kaldığın yerden', 'Your music, films, lessons, memories, the night sky, saved pages and live TV — all in one base.': 'Müziğin, filmlerin, derslerin, anıların, gece göğü, kaydettiğin sayfalar ve canlı TV, hepsi tek yerde.',
    'Good morning': 'Günaydın', 'Good afternoon': 'İyi günler', 'Good evening': 'İyi akşamlar', 'Good night': 'İyi geceler',
    'Live': 'Canlı', 'Library': 'Kitaplık', 'Tonight\'s sky': 'Bu gecenin göğü', 'Open DB Music': 'DB Music\'i aç',
    // music
    'Songs': 'Şarkılar', 'Albums': 'Albümler', 'Album': 'Albüm', 'Artists': 'Sanatçılar', 'Artist': 'Sanatçı', 'Playlists': 'Çalma listeleri', 'Top': 'En çok', 'Duplicates': 'Kopyalar', 'Downloads': 'İndirilenler',
    'New playlist': 'Yeni çalma listesi', 'Add playlist': 'Çalma listesi ekle', 'Your playlists': 'Çalma listelerin', 'Made for you': 'Senin için', 'Recently Added': 'Son eklenenler', 'Recently added': 'Son eklenenler',
    'Never Played': 'Hiç çalınmayanlar', 'Daily Mix': 'Günlük karışım', 'Your starred songs': 'Yıldızladığın şarkılar', 'No favorites yet': 'Henüz favori yok', 'Tap the star next to a song to keep it here.': 'Bir şarkıyı burada tutmak için yanındaki yıldıza dokun.',
    'Unknown Album': 'Bilinmeyen albüm', 'Unknown Artist': 'Bilinmeyen sanatçı', 'No album': 'Albüm yok', 'Single': 'Single', 'In album': 'Albümde', 'Merge / rename artist': 'Sanatçıyı birleştir / yeniden adlandır',
    'Waiting for music': 'Müzik bekleniyor', 'Play some music — songs count after about 30 seconds of listening.': 'Biraz müzik çal: bir şarkı yaklaşık 30 saniye dinlenince sayılır.',
    'Monthly & yearly summaries': 'Aylık ve yıllık özetler', 'Every month you listened, and each year\'s story': 'Dinlediğin her ay ve her yılın hikâyesi', 'Summaries': 'Özetler',
    'Scan for duplicates': 'Kopyaları tara', 'Scan now': 'Şimdi tara', 'Free up space': 'Yer aç', 'Keep': 'Tut', 'Not duplicates': 'Kopya değil', 'These are different songs': 'Bunlar farklı şarkılar',
    'Artist spelled differently': 'Sanatçı adı farklı yazılmış', 'Messy name': 'Dağınık ad', 'Best': 'En iyisi', 'FLAC · lossless': 'FLAC · kayıpsız',
    'Music → Duplicates shows them. Nothing is removed until you say so.': 'Müzik → Kopyalar bunları gösterir. Sen demeden hiçbir şey silinmez.',
    'DotBase found the better copy of each. Have a look and remove the rest.': 'DotBase her birinin daha iyi kopyasını buldu. Bir bak ve gerisini kaldır.',
    'Songs and albums from Soulseek, saved in Music / Nicotine+': 'Soulseek\'ten şarkılar ve albümler, Music / Nicotine+ içine kaydedilir', 'Sign in to Soulseek once': 'Soulseek\'e bir kez giriş yap',
    // TV, IPTV
    'Movies': 'Filmler', 'Series': 'Diziler', 'TV Shows': 'TV programları', 'All movies': 'Tüm filmler', 'Continue watching': 'İzlemeye devam et', 'Recently watched': 'Son izlenenler', 'Watching': 'İzleniyor',
    '✓ Watched': '✓ İzlendi', 'Live channels': 'Canlı kanallar', 'All channels': 'Tüm kanallar', 'All groups': 'Tüm gruplar', 'Channel lists': 'Kanal listeleri', 'Add channel list': 'Kanal listesi ekle', 'Add list': 'Liste ekle',
    'Import a list': 'Liste içe aktar', 'Refresh list': 'Listeyi yenile', 'Pick a channel': 'Bir kanal seç', 'Show TV': 'TV\'yi göster', '↑ ↓ change channel · F full screen': '↑ ↓ kanal değiştir · F tam ekran',
    'No videos yet': 'Henüz video yok', 'My streams': 'Yayınlarım',
    // media
    'All media': 'Tüm medya', 'Videos': 'Videolar', 'Photos': 'Fotoğraflar', 'Places': 'Yerler', 'On the map': 'Haritada', 'No media yet': 'Henüz medya yok', 'Video': 'Video',
    'Find photos and videos that are stored more than once': 'Birden fazla kez kaydedilmiş fotoğraf ve videoları bul',
    'DotBase finds exact copies (same content, any file name or folder). You choose what goes — removed files go to the Trash, so you can still get them back.': 'DotBase birebir kopyaları bulur (aynı içerik, dosya adı ya da klasör fark etmez). Neyin gideceğini sen seçersin; kaldırılan dosyalar Çöp Kutusu\'na gider, yani geri alabilirsin.',
    'This week, years ago': 'Yıllar önce bu hafta',
    // edu
    'Your courses': 'Kursların', 'All lessons': 'Tüm dersler', 'Documents': 'Belgeler', 'Flashcards': 'Kartlar', 'Cards': 'Kartlar', 'Review': 'Tekrar et', 'New deck': 'Yeni deste', 'No decks yet': 'Henüz deste yok',
    'Make your first deck': 'İlk desteni oluştur', 'Continue on last lesson': 'Son dersten devam et', 'Your progress': 'İlerlemen', 'No study time yet': 'Henüz çalışma süresi yok', 'Start focus': 'Odaklanmayı başlat', 'Focus': 'Odak',
    'Lessons you watch and focus sessions count here': 'İzlediğin dersler ve odak seansları burada sayılır', 'Course': 'Kurs', 'Notes': 'Notlar', 'Change icon & color': 'Simge ve rengi değiştir',
    'No YouTube playlists yet': 'Henüz YouTube listesi yok', 'Paste a playlist link (…list=PL…) or a single video link and it plays right here.': 'Bir liste bağlantısı (…list=PL…) ya da tek bir video bağlantısı yapıştır, burada oynasın.',
    'Words, formulas, dates — DotBase asks again right before you forget.': 'Kelimeler, formüller, tarihler: DotBase unutmadan hemen önce tekrar sorar.',
    'Make a deck per topic — SAT words, formulas, TOEFL phrases. DotBase shows each card again right before you\'d forget it.': 'Her konu için bir deste yap: SAT kelimeleri, formüller, TOEFL kalıpları. DotBase her kartı unutmadan hemen önce tekrar gösterir.',
    // star
    'Sky Info': 'Gökyüzü', 'Star Info': 'Yıldızlar', 'Moons Info': 'Ay', 'Space Station': 'Uzay İstasyonu', 'Others': 'Diğer', 'Tools & sources': 'Araçlar ve kaynaklar', 'Space news': 'Uzay haberleri', 'Last News': 'Son haberler',
    'What\'s up tonight': 'Bu gece gökte neler var', 'Sky chart · now': 'Gök haritası · şimdi', 'The Moon': 'Ay', 'Clouds': 'Bulutlar', 'Moon': 'Ay', 'Seeing': 'Görüş', 'Transparency': 'Şeffaflık', 'Humidity': 'Nem',
    'Dark window': 'Karanlık süre', 'astronomical night': 'astronomik gece', 'avg. while dark': 'karanlıkta ortalama', 'Tonight\'s cloud cover': 'Bu gecenin bulut örtüsü', 'Clear': 'Açık', 'Partly': 'Parçalı', 'Cloudy': 'Bulutlu',
    'Moon above horizon': 'Ay ufkun üstünde', 'Clearest around': 'En açık saat', 'Poor night': 'Kötü bir gece', 'Good night for observing': 'Gözlem için iyi bir gece', 'Great night': 'Harika bir gece', 'Good': 'İyi', 'Poor': 'Kötü',
    'score': 'puan', 'SCORE': 'PUAN', 'Sunrise': 'Gün doğumu', 'Sunset': 'Gün batımı', 'Moonrise': 'Ay doğuşu', 'Moonset': 'Ay batışı', 'Illumination': 'Aydınlanma', 'Distance': 'Uzaklık', 'Age': 'Yaş',
    'New Moon': 'Yeni Ay', 'First Quarter': 'İlk Dördün', 'Full Moon': 'Dolunay', 'Last Quarter': 'Son Dördün', 'Waxing Crescent': 'Büyüyen Hilal', 'Waxing Gibbous': 'Büyüyen Şişkin Ay', 'Waning Gibbous': 'Küçülen Şişkin Ay', 'Waning Crescent': 'Küçülen Hilal',
    'Visible': 'Görünür', 'Not visible': 'Görünmez', 'Below': 'Altında', 'horizon': 'ufuk', 'Altitude now': 'Şu anki yükseklik', 'magnitude': 'parlaklık', 'rise': 'doğuş', 'set': 'batış', 'Orbit': 'Yörünge',
    'Light pollution': 'Işık kirliliği', 'Light pollution map': 'Işık kirliliği haritası', 'Naked-eye limit': 'Çıplak göz sınırı', 'Milky Way': 'Samanyolu', 'Zodiacal light': 'Zodyak ışığı', 'Bright suburban sky': 'Aydınlık banliyö göğü',
    'Above natural sky': 'Doğal göğün üstünde', 'Planetarium': 'Planetaryum', 'Open planetarium': 'Planetaryumu aç', 'Open map': 'Haritayı aç', 'Refresh data': 'Verileri yenile', 'Data credits': 'Veri kaynakları',
    'Location & API key': 'Konum ve API anahtarı', 'Location (for Star)': 'Konum (Star için)', 'Data is cached for 30 minutes.': 'Veriler 30 dakika saklanır.', 'Everything Star uses, in one place.': 'Star\'ın kullandığı her şey, tek yerde.',
    'Change city, coordinates or the light-pollution key.': 'Şehri, koordinatları ya da ışık kirliliği anahtarını değiştir.', 'Could not load the orbit data': 'Yörünge verisi yüklenemedi',
    'Without a key, Star shows clouds, seeing, moon & planets — light pollution needs the key.': 'Anahtar olmadan Star bulutları, görüşü, Ay\'ı ve gezegenleri gösterir; ışık kirliliği için anahtar gerekir.',
    'Full interactive sky (Stellarium Web) at your location.': 'Konumunda tam etkileşimli gökyüzü (Stellarium Web).', 'Seeing, transparency and cloud forecast charts.': 'Görüş, şeffaflık ve bulut tahmin grafikleri.',
    'Latest launches & missions (Spaceflight News API).': 'Son fırlatmalar ve görevler (Spaceflight News API).', 'Explore VIIRS & World Atlas layers around you.': 'Çevrendeki VIIRS ve World Atlas katmanlarını keşfet.',
    'Cloud layers · next 48 h': 'Bulut katmanları · sonraki 48 saat', 'Astro dawn': 'Astronomik şafak', 'Astro dusk': 'Astronomik alacakaranlık', 'Paste key for live light-pollution data': 'Canlı ışık kirliliği verisi için anahtarı yapıştır',
    'Mercury': 'Merkür', 'Venus': 'Venüs', 'Mars': 'Mars', 'Jupiter': 'Jüpiter', 'Saturn': 'Satürn', 'Uranus': 'Uranüs', 'Neptune': 'Neptün', 'Sun': 'Güneş',
    // link
    'All pages': 'Tüm sayfalar', 'Recently opened': 'Son açılanlar', 'Unsorted': 'Sınıflanmamış', 'Secret': 'Gizli', 'General': 'Genel', 'Read later': 'Sonra oku', 'New category': 'Yeni kategori',
    'Paste an address to save…': 'Kaydetmek için bir adres yapıştır…', 'Import HTML file': 'HTML dosyası içe aktar', 'Open in a private window': 'Gizli pencerede aç', 'Private browser': 'Gizli tarayıcı',
    'Set up Secret': 'Gizli\'yi kur', 'Change password': 'Şifreyi değiştir', 'Lock': 'Kilitle', 'Unlock': 'Kilidi aç', 'Encrypted': 'Şifreli', 'locks itself after 10 minutes idle': '10 dakika boşta kalınca kendini kilitler',
    'Pages in Secret are encrypted on disk with your password: their content, titles and addresses.': 'Gizli\'deki sayfalar diskte şifrenle şifrelenir: içerikleri, başlıkları ve adresleri.',
    'If you forget the password, they cannot be recovered.': 'Şifreyi unutursan geri getirilemezler.', 'Drag cards onto a category in the sidebar to sort them.': 'Sıralamak için kartları kenar çubuğundaki bir kategoriye sürükle.',
    'No saved pages yet': 'Henüz kaydedilmiş sayfa yok', 'Secret is empty': 'Gizli boş',
    // reminders (4.9.0)
    'Reminders': 'Reminders', 'All reminders': 'Tüm hatırlatıcılar', 'Mark done': 'Yapıldı olarak işaretle', 'Nothing for today': 'Bugün için bir şey yok', 'No reminders this week': 'Bu hafta hatırlatıcı yok', 'No reminders yet': 'Henüz hatırlatıcı yok',
    'Weekly': 'Haftalık', 'Daily': 'Günlük', 'Once': 'Bir kez', 'No subject': 'Konu yok', 'Every day': 'Her gün', 'Loading…': 'Yükleniyor…', 'Minutes': 'Dakika',
    'New reminder, e.g. Khan Academy: Algebra 1': 'Yeni hatırlatıcı, ör. Khan Academy: Algebra 1', 'Math': 'Matematik', 'Chemistry': 'Kimya', 'Biology': 'Biyoloji', 'Japanese': 'Japonca', 'English': 'İngilizce',
    'The reminders app isn\'t answering': 'Hatırlatıcı uygulaması cevap vermiyor', 'Can\'t reach your reminders': 'Hatırlatıcılarına ulaşılamıyor', 'Secret (the app\'s API key)': 'Gizli anahtar (uygulamanın API anahtarı)',
    'Made by DotBase on first use': 'İlk kullanımda DotBase oluşturur', 'Your own copy\'s folder (empty: the copy that comes with DotBase)': 'Kendi kopyanın klasörü (boş: DotBase ile gelen kopya)',
    'DotBase runs your .NET reminders app for you. Change these only to use your own copy.': 'DotBase senin .NET hatırlatıcı uygulamanı kendisi çalıştırır. Bunları yalnızca kendi kopyanı kullanacaksan değiştir.',
    'Your iPhone reaches the same reminders through this computer, with the profile you sign in with. Nothing else to set up there.': 'iPhone\'un aynı hatırlatıcılara bu bilgisayar üzerinden, giriş yaptığın profille ulaşır. Orada kurulacak başka bir şey yok.',
    'Added': 'Eklendi', 'Saved': 'Kaydedildi', 'Connected': 'Bağlandı', 'DotBase uses these from now on.': 'DotBase bundan sonra bunları kullanır.', 'Delete this reminder and its history?': 'Bu hatırlatıcı ve geçmişi silinsin mi?',
    // store, pdev
    'Apps for PC & TV': 'PC ve TV için uygulamalar', 'The Store works in the desktop app': 'Mağaza masaüstü uygulamasında çalışır', 'Pdev works in the desktop app': 'Pdev masaüstü uygulamasında çalışır', 'Made here': 'Burada yapılanlar',
    // settings, profile, phone
    'Appearance': 'Görünüm', 'Dark': 'Koyu', 'Light': 'Açık', 'System': 'Sistem', 'Language': 'Dil', 'Backup': 'Yedek', 'About': 'Hakkında', 'Phone access': 'Telefon erişimi', 'DotBase folder': 'DotBase klasörü',
    'DotBase creates its folders here and watches them live.': 'DotBase klasörlerini burada oluşturur ve canlı izler.', 'Music, TV (Movies / Series / TV Shows), Media and Edu are created inside.': 'İçinde Music, TV (Movies / Series / TV Shows), Media ve Edu oluşturulur.',
    'Keep playing when the window is closed': 'Pencere kapanınca çalmaya devam et', 'Closing hides DotBase to the tray. Quit from the tray icon.': 'Kapatınca DotBase sistem tepsisine gizlenir. Tepsi simgesinden çık.',
    'Voice Manager model': 'Sesli yazdırma modeli', 'Tiny — fastest (~40 MB), weaker Turkish': 'Tiny: en hızlı (~40 MB), Türkçesi zayıf', 'Base — balanced (~80 MB)': 'Base: dengeli (~80 MB)', 'Small — best Turkish (~250 MB), slower': 'Small: en iyi Türkçe (~250 MB), daha yavaş',
    'Account for the phone': 'Telefon için hesap', 'Change photo': 'Fotoğrafı değiştir', 'No account yet': 'Henüz hesap yok', 'New PIN': 'Yeni PIN', 'Open on your phone': 'Telefonunda aç', 'Open DotBase on your phone': 'DotBase\'i telefonunda aç',
    'From anywhere (Tailscale)': 'Her yerden (Tailscale)', 'Computer': 'Bilgisayar', 'System media controls': 'Sistem medya kontrolleri', 'Show what I\'m playing on Discord': 'Discord\'da ne çaldığımı göster', 'Discord & system': 'Discord ve sistem',
    'Kept only on this computer, as a salted hash. Changing it signs every phone out.': 'Yalnızca bu bilgisayarda, tuzlanmış özet olarak saklanır. Değiştirmek bütün telefonların oturumunu kapatır.',
    'DotBase on your iPhone and DB Music sign in with this name and password.': 'iPhone\'daki DotBase ve DB Music bu ad ve şifreyle giriş yapar.',
    'Same Wi-Fi, or from anywhere with Tailscale. Play your music and videos on the phone, or use it as a remote.': 'Aynı Wi-Fi\'da ya da Tailscale ile her yerden. Müziğini ve videolarını telefonda oynat ya da telefonu kumanda olarak kullan.',
    'Connect a TV (DB Music on a Samsung TV)': 'TV bağla (Samsung TV\'de DB Music)', 'Type the code the TV shows. It connects with this profile, no password on the TV. The phone can scan the TV\'s QR code instead.': 'TV\'nin gösterdiği kodu yaz. TV bu profille bağlanır, TV\'de şifre gerekmez. Telefon bunun yerine TV\'nin QR kodunu da tarayabilir.',
    'One file with favorites, play counts, playlists, YouTube lists, watch progress and settings. Restoring replaces them on this device (your DotBase folder path is kept).': 'Favoriler, çalma sayıları, çalma listeleri, YouTube listeleri, izleme ilerlemesi ve ayarlar tek dosyada. Geri yüklemek bunları bu cihazda değiştirir (DotBase klasör yolun korunur).',
    'Downloaded once on first use, then works offline. Click the mic in the top bar to dictate (Esc stops). The TR+EN chip switches language.': 'İlk kullanımda bir kez indirilir, sonra internetsiz çalışır. Yazdırmak için üst çubuktaki mikrofona tıkla (Esc durdurur). TR+EN düğmesi dili değiştirir.',
    'Check your internet connection. (offline)': 'İnternet bağlantını kontrol et. (çevrimdışı)', 'Checking tools…': 'Araçlar kontrol ediliyor…', 'Stop (Esc)': 'Durdur (Esc)', 'Language: Auto / Türkçe / English': 'Dil: Otomatik / Türkçe / English',
    // toasts
    'Added to Favorites': 'Favorilere eklendi', 'Backup failed': 'Yedekleme başarısız', 'Backup restored': 'Yedek geri yüklendi', 'Backup saved': 'Yedek kaydedildi', 'Copied': 'Kopyalandı', 'Could not copy': 'Kopyalanamadı',
    'Could not scan': 'Taranamadı', 'Cover updated': 'Kapak güncellendi', 'Downloaded': 'İndirildi', 'Duplicates removed': 'Kopyalar kaldırıldı', 'Imported': 'İçe aktarıldı', 'Link copied': 'Bağlantı kopyalandı',
    'List updated': 'Liste güncellendi', 'Moved out of Secret': 'Gizli\'den çıkarıldı', 'Moved to Secret': 'Gizli\'ye taşındı', 'Not ready yet': 'Henüz hazır değil', 'Page updated': 'Sayfa güncellendi', 'Password changed': 'Şifre değişti',
    'Playing next': 'Sıradaki olarak çalacak', 'Playlist saved': 'Çalma listesi kaydedildi', 'Profile saved': 'Profil kaydedildi', 'Refreshing': 'Yenileniyor', 'Reminder set': 'Hatırlatıcı kuruldu', 'Removed': 'Kaldırıldı',
    'Restore failed': 'Geri yükleme başarısız', 'Secret is locked': 'Gizli kilitli', 'Secret locked': 'Gizli kilitlendi', 'Shortcuts added': 'Kısayollar eklendi', 'Sky data refreshed': 'Gökyüzü verisi yenilendi',
    'Sleep timer off': 'Uyku zamanlayıcısı kapalı', 'Sleep timer on': 'Uyku zamanlayıcısı açık', 'Artists merged': 'Sanatçılar birleştirildi', 'Artist separated': 'Sanatçı ayrıldı', 'Cards imported': 'Kartlar içe aktarıldı',
    'Cleaned up': 'Temizlendi', 'Focus block done': 'Odak bloğu bitti', 'Break over': 'Mola bitti', 'Nothing to review': 'Tekrar edilecek bir şey yok', 'Keep at least one': 'En az birini tut', 'DotBase updated': 'DotBase güncellendi',
    'Could not remove files': 'Dosyalar kaldırılamadı', 'Could not remove the songs': 'Şarkılar kaldırılamadı', 'Could not read that image': 'Bu resim okunamadı', 'Equalizer unavailable': 'Ekolayzer kullanılamıyor', 'ISS in 5 minutes': 'ISS 5 dakika sonra',
    // more screens
    'Monday': 'Pazartesi', 'Tuesday': 'Salı', 'Wednesday': 'Çarşamba', 'Thursday': 'Perşembe', 'Friday': 'Cuma', 'Saturday': 'Cumartesi', 'Sunday': 'Pazar',
    'Mon': 'Pzt', 'Tue': 'Sal', 'Wed': 'Çar', 'Thu': 'Per', 'Fri': 'Cum', 'Sat': 'Cmt', 'Sun': 'Paz', 'song': 'şarkı', 'High': 'Yüksek', 'Mid': 'Orta', 'Low': 'Alçak',
    'Album covers': 'Albüm kapakları', 'All tools': 'Tüm araçlar', 'Also show films & lessons': 'Filmleri ve dersleri de göster', 'Create a collection': 'Koleksiyon oluştur', 'Customize': 'Özelleştir', 'Data': 'Veri', 'List': 'Liste',
    'PDF document': 'PDF belgesi', 'TV posters': 'TV afişleri', 'TMDB API key (optional)': 'TMDB API anahtarı (isteğe bağlı)', 'lightpollutionmap.info API key (optional)': 'lightpollutionmap.info API anahtarı (isteğe bağlı)',
    'Looks up the cover online (iTunes) so friends see it': 'Arkadaşların görsün diye kapağı internette (iTunes) arar', 'Media keys, the GNOME / KDE media widget and lock screen control DotBase': 'Medya tuşları, GNOME / KDE medya bileşeni ve kilit ekranı DotBase\'i kontrol eder',
    'Changing the PIN signs out every phone. If the phone cannot connect, allow the port in your firewall (e.g. sudo ufw allow 8765/tcp).': 'PIN\'i değiştirmek bütün telefonların oturumunu kapatır. Telefon bağlanamıyorsa güvenlik duvarında portu aç (ör. sudo ufw allow 8765/tcp).',
    'Fills in posters, backdrops, ratings and plot summaries for films and series that have no poster image. Free key:': 'Afişi olmayan filmler ve diziler için afiş, arka plan, puan ve özet bilgisini doldurur. Ücretsiz anahtar:',
    'The best copy of each song stays: lossless before MP3, then the one in an album or tagged as a single, with the artist spelled right and the tidier tags. Tap Keep / Remove to change it. Removed songs go to the Trash, and their favorites, playlists and play counts move to the copy that stays.': 'Her şarkının en iyi kopyası kalır: önce kayıpsız olan, sonra albümde ya da single olarak etiketlenmiş, sanatçı adı doğru yazılmış ve etiketleri daha düzenli olan. Değiştirmek için Tut / Kaldır\'a dokun. Kaldırılan şarkılar Çöp Kutusu\'na gider; favorileri, listeleri ve çalma sayıları kalan kopyaya geçer.',
    'Use a new password. It’s kept on this computer without encryption. If you use the Nicotine+ app too, take a different name here: one name can only be online once.': 'Yeni bir şifre kullan. Bu bilgisayarda şifrelenmeden saklanır. Nicotine+ uygulamasını da kullanıyorsan burada başka bir ad seç: bir ad aynı anda yalnızca bir yerde çevrimiçi olabilir.',
    'Songs come from people on Soulseek. New there? Pick any free name and a password: your account is made when you sign in.': 'Şarkılar Soulseek\'teki insanlardan gelir. Orada yeni misin? Boşta olan bir ad ve şifre seç: giriş yapınca hesabın oluşur.',
    'Show what I\'m playing on Discord': 'Discord\'da ne çaldığımı göster',
  };

  const MONTHS = { January: 'Ocak', February: 'Şubat', March: 'Mart', April: 'Nisan', May: 'Mayıs', June: 'Haziran', July: 'Temmuz', August: 'Ağustos', September: 'Eylül', October: 'Ekim', November: 'Kasım', December: 'Aralık',
    Jan: 'Oca', Feb: 'Şub', Mar: 'Mar', Apr: 'Nis', Jun: 'Haz', Jul: 'Tem', Aug: 'Ağu', Sep: 'Eyl', Sept: 'Eyl', Oct: 'Eki', Nov: 'Kas', Dec: 'Ara' };
  const DAYS = { Monday: 'Pazartesi', Tuesday: 'Salı', Wednesday: 'Çarşamba', Thursday: 'Perşembe', Friday: 'Cuma', Saturday: 'Cumartesi', Sunday: 'Pazar',
    Mon: 'Pzt', Tue: 'Sal', Wed: 'Çar', Thu: 'Per', Fri: 'Cum', Sat: 'Cmt', Sun: 'Paz' };
  const UNITS = { song: 'şarkı', songs: 'şarkı', album: 'albüm', albums: 'albüm', artist: 'sanatçı', artists: 'sanatçı', playlist: 'çalma listesi', playlists: 'çalma listesi', track: 'parça', tracks: 'parça',
    item: 'öğe', items: 'öğe', video: 'video', videos: 'video', photo: 'fotoğraf', photos: 'fotoğraf', lesson: 'ders', lessons: 'ders', course: 'kurs', courses: 'kurs', page: 'sayfa', pages: 'sayfa',
    channel: 'kanal', channels: 'kanal', episode: 'bölüm', episodes: 'bölüm', show: 'program', shows: 'program', movie: 'film', movies: 'film', series: 'dizi', document: 'belge', documents: 'belge',
    card: 'kart', cards: 'kart', reminder: 'hatırlatıcı', reminders: 'hatırlatıcı', list: 'liste', lists: 'liste', title: 'başlık', titles: 'başlık', app: 'uygulama', apps: 'uygulama', copies: 'kopya', file: 'dosya', files: 'dosya',
    min: 'dk', minutes: 'dakika', day: 'gün', days: 'gün', hour: 'saat', hours: 'saat', more: 'tane daha', watched: 'izlendi', selected: 'seçili', left: 'kaldı' };

  // Texts made from numbers and words ("26 songs", "0 of 2 done", "Search Music…").
  const PATTERNS = [
    [/^(\d[\d.,]*) (song|songs|album|albums|artist|artists|playlist|playlists|track|tracks|item|items|video|videos|photo|photos|lesson|lessons|course|courses|page|pages|channel|channels|episode|episodes|show|shows|movie|movies|series|document|documents|card|cards|reminder|reminders|list|lists|title|titles|app|apps|copies|file|files|min|minutes|more|selected)$/, (m) => `${m[1]} ${UNITS[m[2]]}`],
    [/^(\d+) (\w+) · (\d+) watched$/, (m) => `${m[1]} ${UNITS[m[2]] || m[2]} · ${m[3]} izlendi`],
    [/^(\d+) of (\d+) done(.*)$/, (m) => `${m[2]} görevden ${m[1]} tamam${m[3].replace(', Monday to Sunday', ', pazartesiden pazara')}`],
    [/^(\d+) left today$/, (m) => `bugün ${m[1]} kaldı`], [/^All done today$/, () => 'Bugün hepsi tamam'], [/^Today's list$/, () => 'Bugünün listesi'],
    [/^(\d+) of (\d+)$/, (m) => `${m[2]} içinden ${m[1]}`],
    [/^(\d+) (min|h|d) ago$/, (m) => `${m[1]} ${{ min: 'dk', h: 'sa', d: 'gün' }[m[2]]} önce`], [/^just now$/, () => 'az önce'], [/^(\d+) years? ago$/, (m) => `${m[1]} yıl önce`],
    [/^(\d+)(h|d) ago$/, (m) => `${m[1]} ${{ h: 'sa', d: 'gün' }[m[2]]} önce`],
    [/^Search (.+)…$/, (m) => `${m[1]} içinde ara…`],
    [/^Live · (.+)$/, (m) => `Canlı · ${m[1]}`],
    [/^Every (Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)(.*)$/, (m) => `Her ${DAYS[m[1]]}${tr(m[2])}`],
    [/^Every day(.*)$/, (m) => `Her gün${tr(m[1])}`],
    [/^(\d+(?:\.\d+)?) days$/, (m) => `${m[1]} gün`], [/^(\d+):(\d+):(\d+) left$/, (m) => `${m[1]}:${m[2]}:${m[3]} kaldı`],
    [/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)(: | )(.*)$/, (m) => `${DAYS[m[1]]}${m[2]}${dateWords(m[3])}`],
    [/^(January|February|March|April|May|June|July|August|September|October|November|December)( \d{4})$/, (m) => `${MONTHS[m[1]]}${m[2]}`],
    [/^(\d{1,2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec|January|February|March|April|June|July|August|September|October|November|December)( \d{4})?$/, (m) => `${m[1]} ${MONTHS[m[2]] || m[2]}${m[3] || ''}`],
    [/^(.+) · (\d+) songs?$/, (m) => `${m[1]} · ${m[2]} şarkı`],
    [/^(\d+)% clouds$/, (m) => `%${m[1]} bulut`], [/^(\d\d:\d\d) · (\d+)% clouds$/, (m) => `${m[1]} · %${m[2]} bulut`],
    [/^(\d\d:\d\d) sunset → (\d\d:\d\d) sunrise$/, (m) => `${m[1]} gün batımı → ${m[2]} gün doğumu`],
    [/^rise (\S+) · set (\S+)$/, (m) => `doğuş ${m[1]} · batış ${m[2]}`],
    [/^This night sky · (.+)$/, (m) => `Bu gecenin göğü · ${m[1]}`],
    [/^(\d+) songs? (?:is|are) in your library twice$/, (m) => `${m[1]} şarkı kitaplığında iki kez var`],
    [/^(\d+) of (\d+) photos have a location$/, (m) => `${m[2]} fotoğrafın ${m[1]} tanesinde konum var`],
    [/^(-?\d+)°C · (\d+) km\/h wind$/, (m) => `${m[1]}°C · ${m[2]} km/sa rüzgâr`],
    [/^Lesson (\d+)$/, (m) => `Ders ${m[1]}`], [/^Lesson (\d+) of (\d+)$/, (m) => `Ders ${m[1]} / ${m[2]}`],
    [/^Computer, TV and phone together · Your (\w+)$/, (m) => `Bilgisayar, TV ve telefon birlikte · ${MONTHS[m[1]] || m[1]} ayın`],
    [/^Looking straight up — north at top, east on the left\. (\d+) bright stars above the horizon\.$/, (m) => `Tam yukarı bakış: kuzey üstte, doğu solda. Ufkun üstünde ${m[1]} parlak yıldız var.`],
    [/^When the ISS flies over (.+) — it looks like a bright, steady star crossing the sky in a few minutes\.$/, (m) => `ISS ${m[1]} üzerinden geçerken: birkaç dakikada gökyüzünü geçen parlak, sabit bir yıldız gibi görünür.`],
    [/^Live positions for (.+) · updated (.+)$/, (m) => `${m[1]} için canlı konumlar · ${m[2]} güncellendi`],
    [/^(\d+) to review today$/, (m) => `bugün tekrar edilecek ${m[1]}`],
    [/^watch playlists without leaving DotBase$/, () => 'listeleri DotBase\'den çıkmadan izle'],
    [/^%(\d+) complete$/, (m) => `%${m[1]} tamamlandı`],
    [/^(\d+) songs? with more than one copy$/, (m) => `birden fazla kopyası olan ${m[1]} şarkı`],
    [/^([\d.]+ [KMG]B) to free$/, (m) => `${m[1]} yer açılır`],
    [/^Remove (\d+) \(to Trash\)$/, (m) => `${m[1]} tanesini kaldır (Çöp Kutusu'na)`],
  ];

  function dateWords(s) {
    return s.replace(/\b(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\b/g, (w) => MONTHS[w] || w)
      .replace(/\b(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b/g, (w) => DAYS[w] || w)
      .replace(/\bmin\b/g, 'dk').replace(/\btoday\b/g, 'bugün');
  }

  // One text → Turkish, or null when nothing fits. Parts joined by " · " are tried one by one.
  function tr(text) {
    if (!text) return text;
    const t = text.trim();
    if (!t) return text;
    if (Object.prototype.hasOwnProperty.call(TR, t)) return text.replace(t, TR[t]);
    for (const [re, fn] of PATTERNS) { const m = re.exec(t); if (m) return text.replace(t, fn(m)); }
    if (t.includes(' · ')) {
      const parts = t.split(' · ');
      const out = parts.map((p) => { const r = tr(p); return r === p ? p : r; });
      if (out.some((p, i) => p !== parts[i])) return text.replace(t, out.join(' · '));
    }
    return text;
  }

  const SKIP = 'script,style,textarea,code,pre,[contenteditable],[data-no-i18n],.word.db,tr.row,.lk-title,.lk-note,.lk-host,.lk-rurl';
  const ATTRS = ['placeholder', 'title', 'aria-label'];
  function fix(node) {
    if (node.nodeType === 3) {
      const p = node.parentElement;
      if (!p || p.closest(SKIP)) return;
      const v = node.nodeValue, n = tr(v);
      if (n !== v) node.nodeValue = n;
      return;
    }
    if (node.nodeType !== 1 || node.closest(SKIP)) return;
    for (const a of ATTRS) { const v = node.getAttribute(a); if (v) { const n = tr(v); if (n !== v) node.setAttribute(a, n); } }
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
      acceptNode: (n) => (n.nodeType === 1 && n.matches(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
    });
    let n;
    while ((n = walker.nextNode())) {
      if (n.nodeType === 3) { const v = n.nodeValue, r = tr(v); if (r !== v) n.nodeValue = r; }
      else for (const a of ATTRS) { const v = n.getAttribute(a); if (v) { const r = tr(v); if (r !== v) n.setAttribute(a, r); } }
    }
  }

  function start() {
    if (pick !== 'tr' || !document.body) return;
    fix(document.body);
    new MutationObserver((list) => {
      for (const m of list) {
        if (m.type === 'characterData') fix(m.target);
        else if (m.type === 'attributes') { const v = m.target.getAttribute(m.attributeName); if (v && !m.target.closest(SKIP)) { const r = tr(v); if (r !== v) m.target.setAttribute(m.attributeName, r); } }
        else m.addedNodes.forEach(fix);
      }
    }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();

  /** Settings → Language: 'system', 'en' or 'tr'. Takes effect after a reload. */
  function set(choice) {
    try { if (choice === 'en' || choice === 'tr') localStorage.setItem('db.lang', choice); else localStorage.removeItem('db.lang'); } catch { }
    location.reload();
  }
  function choice() { try { return localStorage.getItem('db.lang') || 'system'; } catch { return 'system'; } }

  return { lang: pick, tr, set, choice };
})();
