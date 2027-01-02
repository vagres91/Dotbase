// Fake API for previewing the UI in a normal browser (not loaded in Tauri)
(() => {
  const ROOT = 'D:\\DotBase';
  const svgUrl = (s) => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(s);
  const rnd = (seed) => { seed = (seed * 2654435761) % 2147483647 + 1; const f = () => (seed = (seed * 16807) % 2147483647) / 2147483647; f(); f(); f(); return f; };
  const now = Date.now(), DAY = 864e5;

  function cover(i, w = 400, h = 400) {
    const r = rnd(i * 97 + 13), hue = Math.floor(r() * 360), hue2 = (hue + 40 + r() * 80) % 360;
    const shapes = Array.from({ length: 4 }, () => `<circle cx="${r() * w}" cy="${r() * h}" r="${40 + r() * 160}" fill="hsl(${(hue + r() * 120) % 360} 80% ${45 + r() * 25}%)" opacity="${0.35 + r() * 0.4}"/>`).join('');
    return svgUrl(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 70% 35%)"/><stop offset="1" stop-color="hsl(${hue2} 75% 14%)"/></linearGradient><filter id="b"><feGaussianBlur stdDeviation="30"/></filter></defs><rect width="100%" height="100%" fill="url(#g)"/><g filter="url(#b)">${shapes}</g></svg>`);
  }
  function landscape(i, w = 600, h = 400) {
    const r = rnd(i * 31 + 7);
    const skies = [['#ff9a5a', '#5b3a8c'], ['#7cc6ff', '#1f5fa8'], ['#ffd27a', '#e0607e'], ['#1b2a4a', '#0a0f1f'], ['#a8e6cf', '#3d84a8'], ['#ffb3c1', '#6a4c93'], ['#f6d365', '#fda085'], ['#89f7fe', '#66a6ff']];
    const [a, b] = skies[i % skies.length];
    const hill = (y, col, amp) => { let d = `M0 ${h}`; for (let x = 0; x <= w; x += 40) d += ` L${x} ${y + Math.sin(x / 90 + r() * 3) * amp + r() * 20}`; return `<path d="${d} L${w} ${h} Z" fill="${col}"/>`; };
    const sun = `<circle cx="${100 + r() * 400}" cy="${80 + r() * 100}" r="${20 + r() * 30}" fill="#fff" opacity=".75"/>`;
    return svgUrl(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${b}"/><stop offset="1" stop-color="${a}"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#s)"/>${sun}${hill(h * .55, 'rgba(30,30,60,.45)', 30)}${hill(h * .68, 'rgba(20,25,45,.7)', 24)}${hill(h * .82, 'rgba(10,12,25,.9)', 16)}</svg>`);
  }
  function poster(i, title, w = 400, h = 600) {
    const r = rnd(i * 53 + 3), hue = Math.floor(r() * 360);
    return svgUrl(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="hsl(${hue} 60% 30%)"/><stop offset=".6" stop-color="hsl(${(hue + 30) % 360} 55% 12%)"/><stop offset="1" stop-color="#050508"/></linearGradient><radialGradient id="l" cx=".5" cy=".35" r=".5"><stop offset="0" stop-color="hsl(${(hue + 180) % 360} 90% 70%)" stop-opacity=".8"/><stop offset="1" stop-color="transparent"/></radialGradient></defs>
      <rect width="100%" height="100%" fill="url(#g)"/><circle cx="${w / 2}" cy="${h * .36}" r="${w * .45}" fill="url(#l)"/>
      <path d="M0 ${h * .7} Q ${w * .3} ${h * .55} ${w * .5} ${h * .66} T ${w} ${h * .6} V ${h} H 0 Z" fill="rgba(0,0,0,.55)"/>
      <text x="${w / 2}" y="${h * .86}" text-anchor="middle" font-family="DM Sans, sans-serif" font-weight="800" font-size="34" fill="#fff" letter-spacing="2">${title.toUpperCase()}</text></svg>`);
  }
  function lessonThumb(i, label) {
    const cols = [['#1e3a8a', '#4f8cff'], ['#0f3b3a', '#2dd4a7'], ['#3b1d5a', '#c084fc']][i % 3];
    return svgUrl(`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${cols[0]}"/><stop offset="1" stop-color="#070a14"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/>
      <g stroke="${cols[1]}" stroke-opacity=".25">${Array.from({ length: 12 }, (_, k) => `<line x1="${k * 60}" y1="0" x2="${k * 60}" y2="360"/>`).join('')}${Array.from({ length: 7 }, (_, k) => `<line x1="0" y1="${k * 60}" x2="640" y2="${k * 60}"/>`).join('')}</g>
      <path d="M40 300 C 160 120, 300 340, 420 160 S 580 80, 620 60" stroke="${cols[1]}" stroke-width="5" fill="none"/>
      <text x="40" y="80" font-family="DM Sans" font-weight="800" font-size="44" fill="#fff">${label}</text></svg>`);
  }

  // ---- Music ----
  const albums = [
    ['Neon Harbor', 'Midnight Signals', 2024], ['Lumen Fields', 'Glasshouse', 2023], ['Ayla Demir', 'Kıyı', 2025], ['The Velvet Static', 'Low Orbit', 2022],
    ['Kuzey Rüzgârı', 'Bozkır', 2021], ['Mira Sol', 'Paper Moons', 2024], ['Orchid Avenue', 'Afterglow', 2023], ['Deniz Ateş', 'Gece Treni', 2025]
  ];
  const songNames = ['Midnight Drive', 'Satellite Hearts', 'Glass Rain', 'Slow Motion City', 'Kıyıda', 'Echoes of Mars', 'Paper Planes', 'Golden Hour', 'Static Bloom', 'Bozkır Yolu', 'Northern Shore', 'Afterglow', 'Gece Treni', 'Tidal', 'Lighthouse', 'Silver Lining', 'Gravity', 'Yalnız Sokaklar', 'Velvet Sky', 'Orbit', 'Sunday Haze', 'Heat Wave', 'Rüzgâr', 'Last Summer'];
  const music = songNames.map((n, i) => {
    const [artist, album, year] = albums[i % albums.length], ai = i % albums.length;
    return { path: `${ROOT}\\Music\\${artist}\\${album}\\${String(Math.floor(i / 8) + 1).padStart(2, '0')} ${n}.mp3`, name: n, title: n, artist, album, year, track: Math.floor(i / 8) + 1, ext: '.mp3', type: 'audio', size: 8e6, mtime: now - i * DAY / 3, sub: artist, folder: album, parts: [artist, album], duration: 150 + ((i * 47) % 140), cover: cover(ai + 1) };
  });

  // Preview of Music → Duplicates: an MP3 rip next to the album FLAC, and a loose single with the artist typed in lower case.
  music.push({ ...music[0], path: `${ROOT}\\Music\\Downloads\\neon harbor - Midnight Drive (Official Audio).mp3`, name: 'neon harbor - Midnight Drive (Official Audio)', title: 'Midnight Drive (Official Audio)', artist: 'neon harbor', album: '', year: undefined, track: undefined, size: 3.2e6, cover: null, mtime: now - 40 * DAY });
  music[0] = { ...music[0], path: music[0].path.replace('.mp3', '.flac'), ext: '.flac', size: 31e6 };
  music.push({ ...music[2], path: `${ROOT}\\Music\\Lumen Fields\\Glass Rain - Single\\Glass Rain.mp3`, album: 'Glass Rain - Single', size: 7.4e6, mtime: now - 2 * DAY });
  // ---- TV ----
  const movies = ['The Last Orbit', 'Silent Harbor', 'Dune Road', 'Kırmızı Oda', 'Paper Kingdom', 'Northbound', 'Glass City', 'Iron Tide', 'Lanterns', 'Echo Valley', 'Sahil', 'Starfall'];
  const tv = movies.map((m, i) => ({ path: `${ROOT}\\TV\\Movies\\${m}.mp4`, name: m, ext: '.mp4', type: 'video', size: 2.1e9 + i * 1e8, mtime: now - i * DAY, sub: 'Movies', folder: 'Movies', parts: ['Movies'], poster: null, thumb: poster(i + 1, m) }));
  [['Northern Lights', 2, 6], ['Code Black', 1, 8], ['Istanbul Nights', 1, 5]].forEach(([s, seasons, eps], si) => {
    for (let se = 1; se <= seasons; se++) for (let e = 1; e <= eps; e++)
      tv.push({ path: `${ROOT}\\TV\\Series\\${s}\\Season ${se}\\S0${se}E0${e} Episode ${e}.mp4`, name: `S0${se}E0${e} Episode ${e}`, ext: '.mp4', type: 'video', size: 6e8, mtime: now - (si * 10 + e) * DAY, sub: 'Series', folder: 'Season ' + se, parts: ['Series', s, 'Season ' + se], thumb: poster(40 + si, s) });
  });
  ['Late Show 2025-11-12', 'Cooking Night EP4', 'Documentary - Deep Sea'].forEach((n, i) => tv.push({ path: `${ROOT}\\TV\\TV Shows\\${n}.mp4`, name: n, ext: '.mp4', type: 'video', size: 9e8, mtime: now - i * DAY, sub: 'TV Shows', folder: 'TV Shows', parts: ['TV Shows'], thumb: poster(70 + i, n.split(' ')[0]) }));

  // ---- Photos ----
  const photos = Array.from({ length: 64 }, (_, i) => {
    const vid = i % 9 === 4;
    return { path: `${ROOT}\\Photos\\IMG_${2400 + i}.${vid ? 'mp4' : 'jpg'}`, name: `IMG_${2400 + i}`, ext: vid ? '.mp4' : '.jpg', type: vid ? 'video' : 'image', size: 3.4e6, mtime: now - (i < 22 ? i * DAY * .6 : i < 46 ? 32 * DAY + i * DAY * .4 : 64 * DAY + i * DAY * .3), sub: '', folder: '', parts: [], thumb: landscape(i), ...(vid ? {} : { taken: new Date(now - (i * 47 + 200) * DAY / 3).toISOString().slice(0, 19), ...(i % 3 === 0 ? { lat: 41.0 + (i % 7) * 0.4 - 1.2, lon: 29.0 + (i % 5) * 1.3 - 2 } : {}) }) };
  });

  // ---- Edu ----
  const edu = [];
  const courses = { 'SAT Math': ['Linear Equations', 'Systems of Equations', 'Quadratic Functions', 'Exponential Growth', 'Geometry Basics', 'Trigonometry Intro', 'Statistics & Data'], 'IELTS': ['Listening Strategies', 'Reading - Skimming', 'Writing Task 1', 'Writing Task 2', 'Speaking Part 2'], 'Programming': ['JavaScript Basics', 'Functions & Scope', 'Async and Promises', 'Node.js Intro', 'Electron App Structure'] };
  Object.entries(courses).forEach(([c, ls], ci) => ls.forEach((l, i) => {
    edu.push({ path: `${ROOT}\\Edu\\${c}\\${String(i + 1).padStart(2, '0')} ${l}.mp4`, name: `${String(i + 1).padStart(2, '0')} ${l}`, ext: '.mp4', type: 'video', size: 3e8, mtime: now - i * DAY, sub: c, folder: c, parts: [c], thumb: lessonThumb(ci, l) });
    if (i % 3 === 1) edu.push({ path: `${ROOT}\\Edu\\${c}\\${String(i + 1).padStart(2, '0')} ${l} - Notes.pdf`, name: `${String(i + 1).padStart(2, '0')} ${l} - Notes`, ext: '.pdf', type: 'doc', size: 1.2e6, mtime: now - i * DAY, sub: c, folder: c, parts: [c] });
  }));

  const progress = {};
  progress[tv[2].path] = { t: 2900, d: 6600, at: now - 3600e3 };
  progress[tv[5].path] = { t: 1200, d: 7200, at: now - 2 * DAY };
  progress[tv[0].path] = { t: 7000, d: 7000, at: now - 5 * DAY };
  const sat = edu.filter(e => e.sub === 'SAT Math' && e.type === 'video');
  progress[sat[0].path] = { t: 900, d: 900, at: now - 5 * DAY };
  progress[sat[1].path] = { t: 1000, d: 1000, at: now - 4 * DAY };
  progress[sat[2].path] = { t: 840, d: 1200, at: now - 3600e3 };
  progress[edu.find(e => e.sub === 'IELTS').path] = { t: 600, d: 600, at: now - 6 * DAY };
  tv.filter(x => x.sub === 'Series').slice(0, 3).forEach((e, i) => progress[e.path] = { t: i < 2 ? 2500 : 900, d: 2500, at: now - (10 - i) * DAY });

  const lib = { music, tv, photos, edu };
  const settings = { rootPath: ROOT, lat: 40.1885, lon: 29.061, city: 'Bursa', lpKey: 'demo', volume: 0.8 };
  const playlists = [{ id: 'p1', name: 'Gece Sürüşü', tracks: music.slice(0, 6).map(t => t.path) }, { id: 'p2', name: 'Focus', tracks: music.slice(6, 14).map(t => t.path) }, { id: 'p3', name: 'Chill Sunday', tracks: music.slice(14, 19).map(t => t.path) }];
  const recent = [{ path: sat[2].path, name: 'Quadratic Functions', cat: 'edu' }, { path: tv[2].path, name: 'Dune Road', cat: 'tv' }, { path: music[0].path, name: 'Midnight Drive', cat: 'music' }, { path: photos[3].path, name: 'IMG_2403', cat: 'photos' }];

  function weather() {
    const off = 10800, base = new Date(); base.setHours(0, 0, 0, 0);
    const time = [], cc = [], lo = [], mid = [], hi = [], hum = [], temp = [], wind = [];
    for (let h = 0; h < 72; h++) {
      const d = new Date(base.getTime() + h * 3600e3);
      const loc = new Date(d.getTime() + off * 1000 - d.getTimezoneOffset() * -60000 * 0);
      const iso = new Date(d.getTime() + off * 1000).toISOString().slice(0, 16);
      time.push(iso);
      const hr = h % 24, night = hr >= 20 || hr <= 4;
      const c = Math.max(0, Math.min(100, Math.round(night ? 8 + Math.abs(Math.sin(h / 2.3)) * 22 + (hr === 22 ? 25 : 0) : 35 + Math.sin(h / 3) * 30)));
      cc.push(c); lo.push(Math.round(c * .5)); mid.push(Math.round(c * .3)); hi.push(Math.round(c * .7)); hum.push(night ? 74 : 58); temp.push(night ? 6 : 13); wind.push(9);
    }
    return { utc_offset_seconds: off, hourly: { time, cloud_cover: cc, cloud_cover_low: lo, cloud_cover_mid: mid, cloud_cover_high: hi, relative_humidity_2m: hum, temperature_2m: temp, wind_speed_10m: wind } };
  }
  function astro() {
    const d = new Date(); const init = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}00`;
    return { init, dataseries: Array.from({ length: 24 }, (_, i) => ({ timepoint: (i + 1) * 3, cloudcover: 2, seeing: 3 + (i % 2), transparency: 3 })) };
  }
  const news = { results: [
    { title: 'New heavy-lift rocket completes first full-duration static fire ahead of debut', news_site: 'SpaceNews', published_at: new Date(now - 3 * 3600e3).toISOString(), url: 'https://example.com', image_url: null },
    { title: 'Webb spots water-rich disk around a young sun-like star', news_site: 'NASA', published_at: new Date(now - 9 * 3600e3).toISOString(), url: 'https://example.com', image_url: null },
    { title: 'ESA confirms launch window for next Mars sample mission study', news_site: 'ESA', published_at: new Date(now - 20 * 3600e3).toISOString(), url: 'https://example.com', image_url: null },
    { title: 'Geminid meteor shower forecast: best nights and viewing tips', news_site: 'Space.com', published_at: new Date(now - 30 * 3600e3).toISOString(), url: 'https://example.com', image_url: null },
    { title: 'Crew rotation flight docks at the space station', news_site: 'Spaceflight Now', published_at: new Date(now - 50 * 3600e3).toISOString(), url: 'https://example.com', image_url: null },
    { title: 'Lunar lander passes final integration tests', news_site: 'Teslarati', published_at: new Date(now - 70 * 3600e3).toISOString(), url: 'https://example.com', image_url: null }
  ] };

  window.dotbase = {
    getState: async () => ({ settings, playlists, progress, recent, yt: [] }),
    scan: async (c) => lib[c], scanAll: async () => lib,
    backupExport: async () => null, backupImport: async () => null,
    // Preview only: ?app=music opens one app, ?os=linux tries the Linux voice flow
    // Computer link (iPhone) — preview data.
    ...(() => {
      let pc = { connected: false };
      const vids = [['Dune Road', 'tv', 'Movies', 2.3e9], ['Silent Harbor', 'tv', 'Movies', 2.2e9], ['S01E01 Pilot', 'tv', 'Dark', 6e8], ['S01E02 Lies', 'tv', 'Dark', 6.1e8], ['01 Linear Equations', 'edu', 'SAT Math', 3e8]]
        .map(([name, cat, group, size], i) => ({ id: 'v' + i, name, cat, group, size, ok: true, ext: '.mp4', file: name + '.mp4' }));
      const photos = ['IMG_2401', 'IMG_2402', 'IMG_2403'].map((n, i) => ({ id: 'p' + i, name: n, type: 'image', ext: '.jpg', size: 3e6, file: n + '.jpg' }));
      return {
        pcStatus: async () => pc,
        pcConnect: async (host, account, pw) => { await new Promise(r => setTimeout(r, 600)); if (pw !== '1234') throw 'Wrong account name or password'; pc = { connected: true, host: host.includes(':') ? host : host + ':8765', name: 'Tengri', account }; return pc; },
        pcDisconnect: async () => { pc = { connected: false }; },
        pcLibrary: async () => ({ videos: vids, photos }),
        pcIptvImport: async () => 1,
        pcDownload: async (id) => { await new Promise(r => setTimeout(r, 1200)); return '/x/' + id; },
        pcUrl: (id) => 'data:,',
        onPcProgress: () => {},
      };
    })(),
    appInfo: async () => { const q = new URLSearchParams(location.search), a = (q.get('app') || '').replace('media', 'photos'); return { os: q.get('os') || 'browser', mode: ['music', 'tv', 'edu', 'photos', 'star', 'link', 'iptv'].includes(a) ? a : 'all', systemShortcuts: false }; },
    confirm: async () => true,
    createShortcuts: async () => '~/.local/share/applications',
    dotosStatus: async () => ({ on: true, url: 'http://192.168.1.62:8080', running: false, last: { ok: true, at: Date.now(), youtube: { in: 2, out: 1 }, link: { in: 0, out: 3 }, iptv: { in: 1, out: 0 }, errors: {} } }),
    // DB Map / DB Wiki preview: /__maps/ and /__wiki/ are served by the preview server.
    ...(() => {
      const items = { places: [{ id: 'p1', type: 'pin', name: 'Piazza del Duomo', lat: 43.7731, lon: 11.2560, at: Date.now() - 864e5 }], wiki_bookmarks: [], wiki_history: [] };
      const books = [['wikipedia_en_top', 'Wikipedia (best 1M, intros)', 'The best million English Wikipedia articles, intro sections', 1000000, 9.8e9],
        ['ifixit_en_all', 'iFixit', 'Repair guides for every thing', 85000, 3.1e9], ['electronics.stackexchange.com_en_all', 'Electronics Stack Exchange', 'Questions and answers for electronics engineers', 140000, 3.9e9],
        ['outdoors.stackexchange.com_en_all', 'Outdoors Stack Exchange', 'Questions and answers on hiking, camping and survival', 9000, 1.6e8], ['energypedia_en_all', 'Energypedia', 'Solar and renewable energy for development', 6200, 7.9e8],
        ['mdwiki_en_all', 'MDWiki', 'Medical articles for everyone', 30000, 2.2e9], ['zimgit-post-disaster_en', 'Post-disaster', 'Water, food, shelter and first aid after a disaster', 1100, 6.1e8], ['lowtechmagazine_en_all', 'Low-Tech Magazine', 'Doubts on progress and technology', 700, 5.3e8]];
      const catalog = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">${books.map(([n, t, d, a, l]) => `<entry><title>${t}</title><name>${n}</name><summary>${d}</summary><language>eng</language><articleCount>${a}</articleCount><link type="text/html" href="/content/${n}"/><link rel="http://opds-spec.org/acquisition/open-access" type="application/x-zim" length="${l}" href="/x"/></entry>`).join('')}</feed>`;
      const search = (book, q) => book.startsWith('wikipedia') || book.startsWith('outdoors') || book.startsWith('zimgit') ? `<div class="results"><ul>${[1, 2, 3].map((i) => `<li><a href="/content/${book}/A/${q}_${i}">${q[0].toUpperCase() + q.slice(1)} ${['purification', 'filter', 'in the wild'][i - 1]}</a><cite>How to make ${q} safe to drink: boiling, filters, chlorine and sunlight (SODIS)…</cite></li>`).join('')}</ul></div>` : '<div class="results"></div>';
      return {
        dotosItems: async (c) => items[c].slice(), dotosPut: async (c, id, d) => { items[c] = items[c].filter((x) => x.id !== id).concat({ ...d, id, at: Date.now() }); }, dotosRemove: async (c, id) => { items[c] = items[c].filter((x) => x.id !== id); },
        mapUrl: (n) => `${location.origin}/__maps/${n}`, mapInfo: async () => ({ online: true, remote: [{ name: 'turkey.pmtiles', size: 1.42e9, date: '2026-12-31' }], local: null }),
        mapDownload: async () => {}, mapCancel: async () => {}, mapDelete: async () => {},
        wikiProbe: async () => 'http://100.103.159.88:8081', wikiUrl: (p) => `${location.origin}/__wiki/${/\.pdf/i.test(p || '') ? 'knots.pdf' : 'article.html'}`,
        wikiGet: async (p) => { if (p.startsWith('/catalog')) return catalog; const book = decodeURIComponent(/(?:books\.name|content)=([^&]+)/.exec(p)[1]); if (p.startsWith('/suggest')) { const q = decodeURIComponent(/term=([^&]+)/.exec(p)[1]); return JSON.stringify(book.startsWith('zimgit') ? [{ value: 'Encyclopedia of Knots', label: 'Encyclopedia of <b>Knots</b>', kind: 'path', path: 'files/encyclopedia-of-knots.pdf' }, { value: q, kind: 'pattern' }] : []); } return search(book, decodeURIComponent(/pattern=([^&]+)/.exec(p)[1])); },
      };
    })(),
    dotosCheck: async (u) => ({ url: u }), dotosSyncNow: async () => ({ ok: true, at: Date.now(), youtube: { in: 0, out: 0 }, link: { in: 1, out: 0 }, iptv: { in: 0, out: 0 }, errors: {} }),
    saveSettings: async (s) => Object.assign(settings, s), chooseRoot: async () => null,
    openFolder: async () => {}, showInFolder: async () => {}, openExternal: async () => {},
    setProgress: async () => {}, addRecent: async () => {}, savePlaylists: async (p) => p, saveYT: async (l) => l,
    thumbGet: async () => null, thumbSave: async () => null,
    fetchJSON: async (u) => u.includes('open-meteo') ? weather() : u.includes('7timer') ? astro() : u.includes('spaceflight') ? news : u.includes('lightpollution') ? 1.62 : {},
    openPlanetarium: async () => {},
    voiceTranscribe: async () => ({ text: 'merhaba dünya' }), voiceWarmup: async () => (window.__engine === false ? { error: 'not-installed' } : { ok: true }), onVoiceProgress: (cb) => { window.__voiceProgress = cb; },
    voiceInstall: async () => { window.__engine = true; return { ok: true }; }, micStart: async () => ({ ok: true, tool: 'parec' }), micStop: async () => {}, onMicData: (cb) => { window.__mic = cb; }, onMicEnded: () => {},
    fileUrl: (p) => { const all = [...music, ...tv, ...photos, ...edu]; const it = all.find(x => x.path === p); return it && it.thumb ? it.thumb : 'about:blank'; },
    saveProfile: async (p) => ({ name: p.name, email: p.email, avatar: p.avatar || '', hasPassword: !!p.password }), saveImage: async (n, d) => d,
    videoPrepare: async () => ({ ok: false, error: 'no-ffmpeg' }), thumbFF: async () => null, imagePrepare: async () => null,
    onTranscodeProgress: () => {}, onMediaKey: (cb) => { window.__mediaKey = cb; }, onHubCmd: (cb) => { window.__hubCmd = cb; }, onRemotePlay: () => {}, onPhoneState: () => {}, phoneCmd: async () => {}, onTvState: (cb) => { window.__tvState = cb; }, tvCmd: async (id, cmd) => { (window.__tvCmds = window.__tvCmds || []).push([id, cmd]); },
    nowPlaying: async (t) => { window.__np = t; }, nowPlayingConfig: async () => ({ discord: 'waiting' }), nowPlayingStatus: async () => ({ discord: 'waiting' }),
    subtitlesList: async () => ({ files: [{ path: 'demo.srt', lang: 'tr', label: 'tr', format: 'srt' }], embedded: [{ stream: 0, lang: 'eng', title: 'English' }] }), subtitleExtract: async () => null,
    mediaDuplicates: async () => [[photos[1].path, photos[30].path], [photos[2].path, photos[40].path, photos[50].path]], trashFiles: async (p) => p.length,
    lanInfo: async () => ({ enabled: true, running: true, port: 8765, pin: '482913', url: 'http://192.168.1.34:8765', qr: '', account: '', accountReady: false, tailscale: new URLSearchParams(location.search).get('ts') || null }),
    lanSet: async (on) => ({ enabled: on, running: on, port: 8765, pin: '482913', url: 'http://192.168.1.34:8765', appQr: '', qr: on ? '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#fff"/><rect x="1" y="1" width="3" height="3"/><rect x="6" y="1" width="3" height="3"/><rect x="1" y="6" width="3" height="3"/></svg>' : '' }),
    // Preview only: code 000000 is refused; any other code pairs with the found hub.
    hubInfo: async () => window.__hub || { paired: false, addr: '', device: '', hubName: '', status: 'off', queued: 0 },
    hubFind: async () => { await new Promise(r => setTimeout(r, 600)); return [{ addr: '192.168.1.40:8770', name: 'A12' }]; },
    hubPair: async (addr, code) => { if (code.replace(/\D/g, '') === '000000') throw 'Wrong or expired code. Run dothub pair on the hub again.'; return (window.__hub = { paired: true, addr, device: 'tengri', hubName: 'A12', status: 'connected', queued: 0 }); },
    hubForget: async () => (window.__hub = null, { paired: false, addr: '', device: '', hubName: '', status: 'off', queued: 0 }),
    miniOpen: async () => {}, miniClose: async () => {}, showMain: async () => {}, emit: async () => {}, onEvent: () => {},
    onLibraryChanged: (cb) => { window.__fireChange = cb; },
    // Preview only: any search finds copies, unless it contains "mp3" (then only MP3s); the password "wrong" is refused. ?nic=in starts signed in.
    nicotine: (() => {
      const inn = new URLSearchParams(location.search).get('nic') === 'in';
      const st = { state: inn ? 'online' : 'signed_out', user: inn ? 'vagres' : '', downloads: [], listing: [], partial: [] };
      const mk = (id, name, user, more) => ({ id, name, user, size: 31e6, ext: 'flac', duration: 214, rate: 44100, bits: 16, free: true, queue: 0, speed: 2e6, folder: 'Neon Harbor / Blue Hour (2024)', ...more });
      const found = [mk('f1', '03 Blue Hour', 'kaya'), mk('f2', 'Neon Harbor - Blue Hour', 'lumen', { rate: 96000, bits: 24, size: 78e6, free: false, queue: 4 }), mk('f3', 'Blue Hour', 'orbit77', { ext: 'wav', size: 44e6 })];
      const low = [mk('m1', '03 - Blue Hour', 'vera', { ext: 'mp3', lossless: false, bitrate: 320, size: 8.4e6 }), mk('m2', 'blue hour', 'tapes4', { ext: 'mp3', lossless: false, bitrate: 128, size: 3.4e6 })];
      const alb = (id, name, songs, more) => mk(id, name, 'kaya', { songs, size: songs * 31e6, duration: songs * 214, folder: 'Music / Neon Harbor', copies: 3, ...more });
      const albums = [alb('a1', 'Blue Hour (2024)', 6), alb('a2', 'Blue Hour (Deluxe)', 9, { free: false, queue: 12, bits: 24, rate: 96000 })];
      const lowAlbum = alb('a3', 'Blue Hour [320]', 6, { ext: 'mp3', lossless: false, bitrate: 320, size: 50e6 });
      let at = 0, text = '';
      setInterval(() => st.downloads.forEach((d) => { if (d.status === 'Queued') d.status = 'Transferring'; else if (d.status === 'Transferring') { d.done = Math.min(d.size, d.done + 4e6); d.speed = 4e6; d.left = (d.size - d.done) / 4e6; if (d.done >= d.size) { d.status = 'Finished'; d.path = music[0].path; } } }), 1000);
      return async (r) => {
        if (r.op === 'state') return structuredClone(st);
        if (r.op === 'login') { st.user = r.user; st.state = 'connecting'; setTimeout(() => { st.state = r.password === 'wrong' ? 'refused' : 'online'; }, 700); }
        if (r.op === 'connect') st.state = 'online';
        if (r.op === 'logout') st.state = 'signed_out';
        if (r.op === 'search') { at = Date.now(); text = r.text; return 1; }
        if (r.op === 'results') {
          const only = /mp3/i.test(text), t = Date.now() - at, wait = t < 900;
          return { found: wait ? [] : [...(only ? [] : found), ...(r.everything ? low : [])], albums: wait ? [] : [...(only ? [] : albums), ...(r.everything ? [lowAlbum] : [])],
            first: /neon/i.test(text) ? 'album' : 'song', total: only ? 0 : 3, lossy: 2, done: t > 3000 };
        }
        const same = (d) => r.album ? d.album === r.album : d.id === r.id;
        const add = (f, album = '') => st.downloads.push({ id: f.id, origin: f.id, album, name: f.name + '.' + f.ext, user: f.user, size: f.size, done: 0, speed: 0, left: 0, queue: 0, status: 'Queued', others: 1 });
        if (r.op === 'download') {
          window.__nic = st;
          if (!r.album && !r.whole) return add([...found, ...low].find((x) => x.id === r.id)), null;
          const a = [...albums, lowAlbum].find((x) => x.id === r.album) || albums[0];
          const titles = ['Harbor Lights', 'Slow Tide', 'Blue Hour', 'Paper Boats', 'Signal', 'Last Ferry', 'Undertow', 'Night Swim', 'Home Again'];
          const put = (from, to) => titles.slice(from, to).forEach((t, i) => add(mk(a.id + (from + i), `0${from + i + 1} ${t}`, a.user, { ext: a.ext, size: 12e6 + i * 2e6 }), a.name));
          put(0, a.songs - 2); st.listing = [a.name]; setTimeout(() => { put(a.songs - 2, a.songs); st.listing = []; }, 1800);
          return a.name;
        }
        if (r.op === 'remove') st.downloads = st.downloads.filter((d) => !same(d));
        if (r.op === 'clear') st.downloads = st.downloads.filter((d) => d.status !== 'Finished');
        window.__nic = st;
      };
    })(),
    iptv: (() => {
      const M3U = '#EXTM3U\n' + ['TRT 1|Ulusal', 'TRT Haber|Haber', 'TRT Spor|Spor', 'NTV|Haber', 'Show TV|Ulusal', 'TV8|Ulusal', 'Bloomberg HT|Ekonomi', 'TRT Belgesel|Belgesel', 'DMAX|Belgesel', 'A Spor|Spor', 'Kanal D|Ulusal', 'Star TV|Ulusal']
        .map((x, i) => { const [n, g] = x.split('|'); return `#EXTINF:-1 tvg-id="c${i}" tvg-logo="" group-title="${g}",${n}\nhttps://example.com/live/${i}.m3u8`; }).join('\n');
      const st = { playlists: [{ id: 'p1', name: 'Turkey (iptv-org)', url: 'https://iptv-org.github.io/iptv/countries/tr.m3u', added_at: Date.now() / 1000 - 86400, updated_at: Date.now() / 1000 - 3600 }], favorites: [], recent: [] };
      return {
        state: async () => structuredClone(st), save: async (f, r, n) => { st.favorites = f; st.recent = r; st.names = n; }, listText: async () => M3U,
        add: async (name, url) => { const p = { id: 'p' + Date.now(), name, url, added_at: Date.now() / 1000, updated_at: Date.now() / 1000 }; st.playlists.push(p); return p; },
        importFile: async (name) => ({ id: 'f' + Date.now(), name, url: '', added_at: Date.now() / 1000, updated_at: Date.now() / 1000 }),
        refresh: async (id) => st.playlists.find((p) => p.id === id), rename: async () => {}, remove: async () => {}, removeStream: async () => {}, external: async () => 'mpv'
      };
    })(),
    link: (() => {
      const t = Date.now() / 1000;
      const lib = { categories: [{ id: 'general', name: 'General', color: '#2f93d6' }, { id: 'later', name: 'Read later', color: '#ff5b37' }, { id: 'game', name: 'Game design', color: '#7e3ff2' }],
        pages: [
          { id: 'a1', title: 'Fearless Concurrency — The Rust Programming Language', url: 'https://doc.rust-lang.org/book/ch16-00-concurrency.html', category: 'general', favorite: true, note: 'Mutex and Arc part', saved_at: t - 300, opened_at: t - 100, size: 842000 },
          { id: 'a2', title: 'Level design notes', url: 'https://www.gamedeveloper.com/design/level-design', category: 'game', favorite: false, note: '', saved_at: t - 86400 * 2, opened_at: 0, size: 2400000 },
          { id: 'a3', title: 'Example Domain', url: 'https://example.com/', category: null, favorite: false, note: '', saved_at: t - 86400 * 20, opened_at: 0, size: 3100 }] };
      const vault = { exists: false, unlocked: false, pages: [] };
      const find = (id) => lib.pages.find((p) => p.id === id) || vault.pages.find((p) => p.id === id);
      return {
        library: async () => structuredClone(lib), vaultStatus: async () => ({ exists: vault.exists, unlocked: vault.unlocked }), vaultPages: async () => structuredClone(vault.pages),
        vaultSetup: async (pw) => { vault.exists = vault.unlocked = true; vault.pw = pw; return []; },
        vaultUnlock: async (pw) => { if (pw !== vault.pw) throw 'Wrong password'; vault.unlocked = true; return structuredClone(vault.pages); },
        vaultLock: async () => { vault.unlocked = false; }, vaultChangePassword: async () => {},
        vaultMoveIn: async (id) => { const p = lib.pages.find((x) => x.id === id); lib.pages = lib.pages.filter((x) => x !== p); p.category = 'secret'; vault.pages.unshift(p); return { ...p }; },
        vaultMoveOut: async (id) => { const p = vault.pages.find((x) => x.id === id); vault.pages = vault.pages.filter((x) => x !== p); p.category = null; lib.pages.unshift(p); return { ...p }; },
        update: async (id, patch) => { const p = find(id); if (patch.favorite != null) p.favorite = patch.favorite; if (patch.title) p.title = patch.title; if (patch.note != null) p.note = patch.note; if (patch.category != null && p.category !== 'secret') p.category = patch.category || null; return { ...p }; },
        save: async (url, category) => { await new Promise((r) => setTimeout(r, 1500)); const p = { id: 'n' + Date.now(), title: url.replace(/^https?:\/\//, ''), url: /^https?:/.test(url) ? url : 'https://' + url, category, favorite: false, note: '', saved_at: Date.now() / 1000, opened_at: 0, size: 120000 }; (category === 'secret' ? vault.pages : lib.pages).unshift(p); return { ...p }; },
        delete: async (id) => { lib.pages = lib.pages.filter((x) => x.id !== id); vault.pages = vault.pages.filter((x) => x.id !== id); },
        saveCategory: async (id, name, color) => { const c = id ? Object.assign(lib.categories.find((x) => x.id === id), { name, color }) : { id: 'c' + Date.now(), name, color }; if (!id) lib.categories.push(c); return c; },
        deleteCategory: async (id) => { lib.categories = lib.categories.filter((x) => x.id !== id); },
        refresh: async (id) => find(id), importFile: async () => { throw 'Not in preview'; }, openFolder: async () => {}, openPrivate: async () => 'system', openBrowser: async () => {}, openSurf: async () => {}
      };
    })()
  };
})();
