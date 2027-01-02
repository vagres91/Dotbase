## DotBase 5.2.1

**Hey Dot (new)**
- **Say "Hey Dot" at home** and the home hub phone (DotOS Server 0.7) passes the command to DotBase: "play music", "play Kendrick Lamar", "pause", "next", "previous", "louder", "quieter".
- **"Play" + a name** plays what matches it in your music library (title, artist or album). Just "play music" carries on, or shuffles your favorites.
- **Works offline:** speech is recognized on the phone; nothing leaves your home network. Old commands are skipped when DotBase starts.

## DotBase 5.2.0

**Home hub (new)**
- **Settings → Home hub** connects DotBase to DotHub, an always-on phone at home that keeps a log of what the DotBase apps do. Press Find, type the code the hub shows and press Connect.
- **What it logs:** when DotBase opens or closes, and what starts, pauses or stops playing (music, TV and Edu), with this computer's name and your profile.
- **Works offline:** nothing leaves your home network. While the hub is off, the events wait and go out when it is back.

## DotBase 5.1.0

**Everything on DotOS Server**
- **Music favorites and playlists** go to DotOS Server and come back on every DotBase. Songs are matched by their place inside the library folder, so a second computer (Windows too) with the same library finds them.
- **Where you left a film or an episode** moves between devices; the newest one wins.
- **Shared settings:** theme, city (Star), subtitles, equalizer, crossfade, music sort order, artist merges, Edu flashcards, notes, study goal and Pomodoro. Folders, volume and other device choices stay on each device.
- A device that joins for the first time takes what is already on the server instead of overwriting it.

## DotBase 5.0.1

**Wiki fixes**
- **PDF books open:** PDFs in the library (zimgit knots, water, food, medicine and others) now open inside DotBase, with zoom, dark page, favorite and share. Back returns to the book page.
- **Search finds more:** search now also matches page titles (fast, and it works in books without a full-text index), tries the older kiwix-serve search too, waits longer for the phone and says so when the library does not answer instead of "Nothing found".

## DotBase 5.0.0

**Map pins and Wiki favorites on every device**
- **Straight between the phone and the computer:** map pins, Wiki favorites and Wiki history now also move when the iPhone connects to this computer, even if DotOS Server is off. Through DotOS Server they keep moving as before. The newest change wins.
- **Wiki favorites use the 8-point star**, like favorites everywhere in DotBase.

## DotBase 4.11.0

**DotOS Server**
- **One shared library at home:** DotBase now syncs with DotOS Server (the phone at home, 192.168.1.62:8080). Edu YouTube lists, Link pages and IPTV lists go to the server and come back to every DotBase, even when the computer and the iPhone are never open at the same time.
- **On its own:** it syncs a few seconds after start and then every 90 seconds. Deleting something on one device deletes it on the others; adding it again later brings it back.
- **Settings → DotOS Server:** turn it on or off, change the address (a Tailscale address works too), press Sync now and see what came in and went out.
- **Secret stays private:** Link's Secret pages never go to the server.

**DB Map (new)**
- **An offline map of Turkey** from DotOS Server (OpenStreetMap, Protomaps dark style, drawn with MapLibre). Fonts and icons are inside DotBase, so no internet is needed.
- **Download it for hikes:** Offline map shows the size and downloads it once to this device; update or delete it there. A stopped download continues where it stopped.
- **My location, compass and scale bar.** Hold (or right-click) on the map to drop a pin; pins are kept on DotOS Server and show on every DotBase.
- © OpenStreetMap contributors is always shown on the map.

**DB Wiki (new)**
- **The offline library on DotOS Server:** Wikipedia, iFixit, Stack Exchange, energy, survival and medicine books, in a grid.
- **One search across every book** from the top bar, results grouped by book.
- **Reader:** back, forward, font size, dark pages, share link. Bookmarks and history sync between devices.
- Tailscale is tried first, then the home Wi-Fi; if neither answers, it says "Library unreachable".

## DotBase 4.10.0

**Music**
- **Mood lists, new every day:** Made for you now has Chill, Energy, Melancholy, Love and Late Night next to Daily Mix. They are made from your own songs (genre, words in the song and album names, and the artist) and change every morning. Save as playlist keeps today's list.
- **DB Music on the phone:** the phone and the computer swap the songs the other one lacks as soon as they connect, both ways.
- **Profile picture for DB Music:** DB Music's Profile page shows this computer's profile picture, name and email (only to the same account).
- **Top bar:** inside an app, "DB" is now as big as the app name (DB Edu, DB Music).
