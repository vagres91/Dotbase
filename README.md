# DotBase

All your media in one app on your computer: music, movies and series, photos, courses, IPTV channels, the night sky and saved pages.

## What you can do
- **Music:** your songs, albums and playlists, with lyrics, smart mixes and a mini player.
- **TV:** movies and series with posters, subtitles, "continue watching" and the next episode.
- **Media:** your photos and videos on a timeline, on a map and in "On this day" memories.
- **Edu:** your courses with progress, notes, a focus timer and flashcards.
- **IPTV:** your channel lists, groups and favorites.
- **Star:** tonight's sky, Moon phases and when the space station flies over you.
- **Link:** pages you save to read later, with a private Secret folder.
- **Store:** install more DotBase apps on your computer or Samsung TV in one click.
- **Linux apps:** on Linux the Store also has Flatpak apps (Flathub), snaps, fonts and system updates. Flatpak is set up with the first app you install; Snap turns on in the Store's settings.

## Get it
Download the latest version from [Releases](../../releases/latest):
- **Windows:** `DotBase_x.y.z_x64-setup.exe`
- **Linux (Debian, Ubuntu, Kali):** `DotBase_x.y.z_amd64.deb`

## Use it on your phone or TV
Turn on **Settings → Phone access** in DotBase. Then open DotBase on your iPhone, in your phone's browser (scan the QR code and enter the PIN), or on your Samsung TV with DotBase TV.

## Show what you're playing on Discord
1. Create an application named **DotBase** at <https://discord.com/developers/applications>.
2. Copy its **Application ID** into DotBase → Settings → *Show what I'm playing on Discord*.
3. Keep the Discord desktop app open.

## For developers
Built with Tauri 2 (Rust) and plain HTML, CSS and JS.

```bash
# Linux build dependencies
sudo apt install -y build-essential curl wget file libssl-dev libgtk-3-dev libwebkit2gtk-4.1-dev \
  libayatana-appindicator3-dev librsvg2-dev patchelf libxdo-dev ffmpeg xdg-utils \
  gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-libav

npm install
npm run dev      # run in development
npm run build    # build the installers
```

- Open a single section as its own app: `dotbase --app music` (music, tv, edu, media, star).
- The version lives in `package.json`, `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`.
- The Samsung TV app is in `vagres91/dotbase-tv`.
