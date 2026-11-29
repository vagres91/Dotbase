// DotBase iOS köprüsü — preload.js'in (window.dotbase) iPhone karşılığı.
// Electron'daki main.js işlerini (tarama, ayar kaydı, küçük resim, harici API, klasör açma) Capacitor eklentileriyle yapar.
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Browser } from '@capacitor/browser';
import { App as CapApp } from '@capacitor/app';
import { AppLauncher } from '@capacitor/app-launcher';
import { Share } from '@capacitor/share';
import { parseBuffer } from 'music-metadata';

// ---------- Sabitler (main.js ile aynı) ----------
const CATEGORIES = {
  music: { dir: 'Music', subs: [] },
  tv: { dir: 'TV', subs: ['Movies', 'Series', 'TV Shows'] },
  photos: { dir: 'Media', subs: [] },
  edu: { dir: 'Edu', subs: ['SAT Math', 'IELTS', 'Programming'] }
};
const EXT = {
  audio: ['.mp3', '.m4a', '.flac', '.wav', '.ogg', '.oga', '.aac', '.opus', '.weba'],
  video: ['.mp4', '.m4v', '.mkv', '.webm', '.mov', '.avi', '.mpg', '.mpeg', '.mpe', '.mpg2', '.m2v', '.mp2v', '.mts', '.m2ts', '.ts', '.tp', '.trp',
    '.vob', '.3gp', '.3g2', '.3gpp', '.flv', '.f4v', '.wmv', '.asf', '.ogv', '.ogm', '.divx', '.xvid', '.rm', '.rmvb', '.mxf', '.mod', '.tod', '.dv', '.qt', '.hevc', '.h264', '.265'],
  image: ['.jpg', '.jpeg', '.jpe', '.jfif', '.pjpeg', '.pjp', '.png', '.apng', '.gif', '.webp', '.bmp', '.dib', '.ico', '.cur', '.svg', '.avif',
    '.heic', '.heif', '.tif', '.tiff', '.jxl', '.dng', '.cr2', '.cr3', '.nef', '.arw', '.orf', '.rw2', '.raf', '.pef', '.srw'],
  doc: ['.pdf', '.txt', '.md', '.html', '.htm']
};
// iPhone'un (WebKit / AVFoundation) kendi başına oynattığı, ama masaüstü listesinde "dönüştür" diye geçen formatlar
const IOS_VIDEO_OK = new Set(['.3gp', '.3g2', '.3gpp', '.mov', '.qt', '.m4v', '.mp4']);
const IOS_IMAGE_OK = new Set(['.heic', '.heif', '.tif', '.tiff', '.jxl']);
const MIME = { '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.flac': 'audio/flac', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.aac': 'audio/aac', '.opus': 'audio/ogg', '.weba': 'audio/webm' };
const ALLOWED_HOSTS = ['api.open-meteo.com', 'www.7timer.info', 'api.spaceflightnewsapi.net', 'www.lightpollutionmap.info', 'api.nasa.gov', 'www.youtube.com'];

const extOf = (n) => { const i = n.lastIndexOf('.'); return i > 0 ? n.slice(i).toLowerCase() : ''; };
const baseName = (n) => { const i = n.lastIndexOf('.'); return i > 0 ? n.slice(0, i) : n; };
function typeOf(name) {
  const e = extOf(name);
  for (const [t, list] of Object.entries(EXT)) if (list.includes(e)) return t;
  return null;
}
// hızlı, deterministik 2x32-bit hash (md5 yerine; önbellek anahtarı için yeterli)
function hash(str) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) { const c = str.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}
function toBase64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}

// ---------- Yol modeli ----------
// Kütüphane dosyaları: Documents'a göre göreli yol ("Music/a.mp3")  -> Files › iPhone'umda › DotBase altında görünür
// Uygulama verisi:     "@data/…" (Library/…)  — küçük resimler, kapaklar, profil/playlist görselleri
const bases = { doc: '', data: '' };
function split(p) {
  const s = String(p);
  if (s.startsWith('@data/')) return ['data', s.slice(6)];
  return ['doc', s];
}
const encPath = (rel) => rel.split('/').map(encodeURIComponent).join('/');
function absUri(p) { const [k, rel] = split(p); return bases[k] + '/' + encPath(rel); }
function fileUrl(p) {
  if (!p) return '';
  const s = String(p);
  if (/^(data:|blob:|https?:|capacitor:)/.test(s)) return s;
  return Capacitor.convertFileSrc(absUri(s));
}
const dirOf = (k) => (k === 'data' ? Directory.Data : Directory.Documents);
async function mkdir(p) { const [k, rel] = split(p); try { await Filesystem.mkdir({ path: rel, directory: dirOf(k), recursive: true }); } catch (_) { /* var */ } }
async function exists(p) { const [k, rel] = split(p); try { await Filesystem.stat({ path: rel, directory: dirOf(k) }); return true; } catch (_) { return false; } }
async function writeB64(p, b64) { const [k, rel] = split(p); await Filesystem.writeFile({ path: rel, directory: dirOf(k), data: b64, recursive: true }); }
async function readText(p) { const [k, rel] = split(p); const r = await Filesystem.readFile({ path: rel, directory: dirOf(k), encoding: Encoding.UTF8 }); return typeof r.data === 'string' ? r.data : await r.data.text(); }
async function writeText(p, txt) { const [k, rel] = split(p); await Filesystem.writeFile({ path: rel, directory: dirOf(k), data: txt, encoding: Encoding.UTF8, recursive: true }); }
async function listDir(p) { const [k, rel] = split(p); const r = await Filesystem.readdir({ path: rel, directory: dirOf(k) }); return r.files || []; }
async function remove(p) { const [k, rel] = split(p); try { await Filesystem.deleteFile({ path: rel, directory: dirOf(k) }); } catch (_) {} }

const stripTail = (uri, tail) => { let u = String(uri).replace(/\/+$/, ''); if (u.endsWith('/' + tail)) u = u.slice(0, -(tail.length + 1)); return u; };

// ---------- Kalıcı veri (main.js ile aynı şekil) ----------
const DATA_FILE = '@data/dotbase-data.json';
const META_FILE = '@data/meta-cache.json';
const ROOT_LABEL = 'Files › On My iPhone › DotBase';
let data = {
  settings: { rootPath: ROOT_LABEL, lat: 40.1885, lon: 29.0610, city: 'Bursa', lpKey: '', volume: 0.8, theme: 'dark', voiceModel: 'base', courseStyle: {} },
  progress: {}, playlists: [], recent: [],
  profile: { name: '', email: '', avatar: '', pw: null },
  yt: []
};
let saveTimer = null;
function saveData() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { writeText(DATA_FILE, JSON.stringify(data)).catch(() => {}); }, 400);
}
async function loadData() {
  try {
    const raw = JSON.parse(await readText(DATA_FILE));
    data = { ...data, ...raw, settings: { ...data.settings, ...(raw.settings || {}), rootPath: ROOT_LABEL } };
  } catch (_) { /* ilk açılış */ }
}
const publicProfile = () => { const { pw, ...rest } = data.profile || {}; return { name: '', email: '', avatar: '', ...rest, hasPassword: !!pw }; };

// ---------- Başlatma ----------
let metaCache = {};      // "path|mtime" -> { title, artist, album, year, track, duration, cover:'@data/covers/x.jpg' }
let metaSaveTimer = null;
const thumbIndex = new Set();
const coverIndex = new Set();

async function initStorage() {
  for (const c of Object.values(CATEGORIES)) {                 // kök = uygulamanın Documents klasörü (Files'ta "DotBase")
    await mkdir(c.dir);
    for (const s of c.subs) await mkdir(`${c.dir}/${s}`);
  }
  for (const d of ['thumbs', 'covers', 'images']) await mkdir('@data/' + d);
  const d1 = await Filesystem.getUri({ path: 'Music', directory: Directory.Documents });
  bases.doc = stripTail(d1.uri, 'Music');
  const d2 = await Filesystem.getUri({ path: 'thumbs', directory: Directory.Data });
  bases.data = stripTail(d2.uri, 'thumbs');
  await loadData();
  try { metaCache = JSON.parse(await readText(META_FILE)); } catch (_) { metaCache = {}; }
  try { for (const f of await listDir('@data/thumbs')) thumbIndex.add(f.name); } catch (_) {}
  try { for (const f of await listDir('@data/covers')) coverIndex.add(f.name); } catch (_) {}
  saveData();
}
const ready = initStorage();

// ---------- Tarama ----------
async function walk(baseRel) {
  const files = [], names = new Map(); // dir -> Map(lowerName -> name)
  const queue = [baseRel]; let active = 0;
  await new Promise((resolve) => {
    const pump = () => {
      while (active < 6 && queue.length) {
        const d = queue.shift(); active++;
        listDir(d).then((list) => {
          const m = new Map();
          for (const f of list) {
            if (!f.name || f.name.startsWith('.')) continue;
            m.set(f.name.toLowerCase(), f.name);
            if (f.type === 'directory') queue.push(d + '/' + f.name);
            else files.push({ rel: d + '/' + f.name, dir: d, name: f.name, size: f.size || 0, mtime: f.mtime || 0 });
          }
          names.set(d, m);
        }).catch(() => {}).finally(() => { active--; (!queue.length && !active) ? resolve() : pump(); });
      }
      if (!queue.length && !active) resolve();
    };
    pump();
  });
  return { files, names };
}

const accept = (cat, type) => !!type && (
  cat === 'music' ? type === 'audio' :
  cat === 'tv' ? type === 'video' :
  cat === 'photos' ? ['image', 'video'].includes(type) :
  cat === 'edu' ? ['video', 'doc', 'audio'].includes(type) : false);

const snapshots = {};     // cat -> Map(path -> mtime)  (değişiklik algısı için)
async function scanCategory(cat) {
  await ready;
  const c = CATEGORIES[cat];
  if (!c) return [];
  const base = c.dir;
  const { files, names } = await walk(base);
  const items = [];
  for (const f of files) {
    const type = typeOf(f.name);
    if (!accept(cat, type)) continue;
    const parts = f.rel.slice(base.length + 1).split('/');
    const name = baseName(f.name);
    const item = {
      path: f.rel, name, ext: extOf(f.name), type, size: f.size, mtime: f.mtime,
      parts: parts.slice(0, -1),
      sub: parts.length > 1 ? parts[0] : '',
      folder: parts.length > 2 ? parts[parts.length - 2] : (parts.length > 1 ? parts[0] : '')
    };
    if (cat === 'tv') {
      const sib = names.get(f.dir);
      for (const cand of [name + '.jpg', name + '.png', 'poster.jpg', 'poster.png']) {
        const real = sib && sib.get(cand.toLowerCase());
        if (real) { item.poster = f.dir + '/' + real; break; }
      }
    }
    if (cat === 'music') { const m = metaCache[f.rel + '|' + f.mtime]; if (m) applyMeta(item, m); }
    items.push(item);
  }
  items.sort((a, b) => b.mtime - a.mtime);
  snapshots[cat] = new Map(items.map(i => [i.path, i.mtime]));
  if (cat === 'music') parseInBackground(items);
  return items;
}
function applyMeta(item, m) {
  item.title = m.title; item.artist = m.artist; item.album = m.album; item.year = m.year; item.track = m.track; item.duration = m.duration;
  item.cover = m.cover ? fileUrl(m.cover) : null;
}

// ---------- Müzik etiketleri (music-metadata, WebView içinde) ----------
async function readHead(url, n) {
  const res = await fetch(url, { headers: { Range: `bytes=0-${n - 1}` } });
  if (res.status === 206) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader(); const chunks = []; let got = 0;      // sunucu Range'i yok saydıysa ilk n baytı oku, kalanı bırak
  while (got < n) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); got += value.length; }
  try { await reader.cancel(); } catch (_) {}
  const out = new Uint8Array(Math.min(got, n)); let o = 0;
  for (const ch of chunks) { const take = Math.min(ch.length, out.length - o); out.set(ch.subarray(0, take), o); o += take; if (o >= out.length) break; }
  return out;
}
const covHash = (d) => { let h = d.length; for (let i = 0; i < d.length; i += Math.max(1, d.length >> 6)) h = (Math.imul(h, 31) + d[i]) | 0; return (h >>> 0).toString(16) + d.length.toString(16); };

async function parseTrack(item) {
  const url = fileUrl(item.path);
  const fi = { mimeType: MIME[item.ext], size: item.size };
  let m = null;
  try { m = await parseBuffer(await readHead(url, 1.5 * 1024 * 1024), fi, { duration: true }); } catch (_) {}
  if ((!m || !m.format || !m.format.duration) && item.size <= 80 * 1024 * 1024) {       // m4a'da 'moov' sonda olabilir -> tüm dosya
    try { m = await parseBuffer(new Uint8Array(await (await fetch(url)).arrayBuffer()), fi, { duration: true }); } catch (_) {}
  }
  if (!m) return {};
  const pic = m.common.picture && m.common.picture[0];
  let cover = null;
  if (pic && pic.data && pic.data.length) {
    const ext = /png/i.test(pic.format) ? 'png' : 'jpg';
    const fname = covHash(pic.data) + '.' + ext;
    cover = '@data/covers/' + fname;
    if (!coverIndex.has(fname)) { try { await writeB64(cover, toBase64(pic.data)); coverIndex.add(fname); } catch (_) { cover = null; } }
  }
  return { title: m.common.title, artist: m.common.artist, album: m.common.album, year: m.common.year, track: m.common.track && m.common.track.no, duration: m.format && m.format.duration, cover };
}

let parsing = false;
async function parseInBackground(items) {
  const todo = items.filter(i => !metaCache[i.path + '|' + i.mtime]);
  if (!todo.length || parsing) return;
  parsing = true;
  let done = 0, sinceNotify = 0;
  const notify = () => { sinceNotify = 0; metaDirtySave(); fire('music', []); };
  const worker = async () => {
    while (todo.length) {
      const it = todo.shift();
      let m = {}; try { m = await parseTrack(it); } catch (_) {}
      metaCache[it.path + '|' + it.mtime] = m;
      done++; if (++sinceNotify >= 60) notify();
    }
  };
  try { await Promise.all([worker(), worker(), worker()]); } finally { parsing = false; if (done) notify(); }
}
function metaDirtySave() {
  clearTimeout(metaSaveTimer);
  metaSaveTimer = setTimeout(() => { writeText(META_FILE, JSON.stringify(metaCache)).catch(() => {}); }, 800);
}

// ---------- Canlı izleme yerine: öne gelince + periyodik yoklama ----------
let libraryCb = null;
let fireTimer = {};
function fire(category, added) {
  clearTimeout(fireTimer[category]);
  fireTimer[category] = setTimeout(() => { if (libraryCb) libraryCb({ category, added }); }, 600);
}
let polling = false;
async function pollLibrary() {
  if (polling || !libraryCb) return;
  polling = true;
  try {
    for (const cat of Object.keys(CATEGORIES)) {
      const old = snapshots[cat]; if (!old) continue;      // henüz ilk tarama yapılmadı
      const { files } = await walk(CATEGORIES[cat].dir);
      const cur = new Map(files.filter(f => accept(cat, typeOf(f.name))).map(f => [f.rel, f.mtime]));
      const added = [...cur.keys()].filter(p => !old.has(p));
      const removed = [...old.keys()].some(p => !cur.has(p));
      const changed = [...cur].some(([p, t]) => old.has(p) && old.get(p) !== t);
      if (added.length || removed || changed) fire(cat, added.map(p => p.split('/').pop()));
    }
  } catch (_) { /* yoksay */ } finally { polling = false; }
}
CapApp.addListener('appStateChange', ({ isActive }) => { if (isActive) pollLibrary(); });
setInterval(() => { if (document.visibilityState === 'visible') pollLibrary(); }, 30000);

// ---------- Küçük resimler ----------
const thumbName = (p, m) => hash(p + '|' + m) + '.jpg';
function videoThumb(p, mtime) {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.setAttribute('playsinline', ''); v.preload = 'auto'; v.src = fileUrl(p);
    let done = false;
    const finish = (r) => { if (done) return; done = true; v.removeAttribute('src'); v.load(); resolve(r); };
    v.onloadedmetadata = () => { v.currentTime = Math.min(v.duration * 0.12, 90) || 1; };
    v.onseeked = async () => {
      try {
        const c = document.createElement('canvas'); c.width = 480; c.height = Math.round(480 * (v.videoHeight / v.videoWidth)) || 270;
        c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
        const file = '@data/thumbs/' + thumbName(p, mtime);
        await writeB64(file, c.toDataURL('image/jpeg', 0.82).split(',')[1]);
        thumbIndex.add(thumbName(p, mtime));
        finish({ file, duration: v.duration });
      } catch (_) { finish(null); }
    };
    v.onerror = () => finish(null);
    setTimeout(() => finish(null), 10000);
  });
}

// ---------- Medya tuşları / kilit ekranı ----------
let mediaKeyCb = null;
function setupMediaSession() {
  if (!('mediaSession' in navigator)) return;
  const send = (k) => () => { if (mediaKeyCb) mediaKeyCb(k); };
  for (const [a, k] of [['play', 'toggle'], ['pause', 'toggle'], ['nexttrack', 'next'], ['previoustrack', 'prev'], ['stop', 'stop']]) {
    try { navigator.mediaSession.setActionHandler(a, send(k)); } catch (_) {}
  }
  let t = null;
  const upd = () => {
    const title = document.querySelector('#player .np .meta b'), artist = document.querySelector('#player .np .meta span'), img = document.querySelector('#player .np .c img');
    if (!title || !title.textContent) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: title.textContent.trim(), artist: artist ? artist.textContent.trim() : '',
      artwork: img && img.src ? [{ src: img.src, sizes: '512x512' }] : []
    });
  };
  new MutationObserver(() => { clearTimeout(t); t = setTimeout(upd, 150); }).observe(document.getElementById('player') || document.body, { childList: true, subtree: true, characterData: true });
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', setupMediaSession); else setupMediaSession();

// ---------- window.dotbase ----------
const cryptoHex = (buf) => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
async function pbkdf2(password, saltHex) {
  const salt = Uint8Array.from(saltHex.match(/../g).map(h => parseInt(h, 16)));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  return cryptoHex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 120000 }, key, 256));
}

export function install() {
  const api = {
    // --- durum / ayarlar ---
    getState: async () => { await ready; return { settings: data.settings, playlists: data.playlists, progress: data.progress, recent: data.recent, yt: data.yt || [], profile: publicProfile() }; },
    saveSettings: async (s) => { await ready; const { rootPath, ...rest } = s || {}; data.settings = { ...data.settings, ...rest, rootPath: ROOT_LABEL }; saveData(); return data.settings; },
    chooseRoot: async () => null, // iOS'ta klasör sabit: Files › iPhone'umda › DotBase
    setProgress: async (p, info) => { await ready; if (info === null) delete data.progress[p]; else data.progress[p] = { ...info, at: Date.now() }; saveData(); },
    addRecent: async (item) => { await ready; data.recent = [item, ...data.recent.filter(r => r.path !== item.path)].slice(0, 30); saveData(); },
    savePlaylists: async (pls) => { await ready; data.playlists = pls; saveData(); return pls; },
    saveYT: async (list) => { await ready; data.yt = Array.isArray(list) ? list : []; saveData(); return data.yt; },
    saveProfile: async (p) => {
      await ready;
      const cur = data.profile || {};
      const next = { name: String(p.name || '').slice(0, 80), email: String(p.email || '').slice(0, 120), avatar: p.avatar !== undefined ? p.avatar : (cur.avatar || ''), pw: cur.pw || null };
      if (p.password) { const salt = cryptoHex(crypto.getRandomValues(new Uint8Array(16))); next.pw = 'pbkdf2:' + salt + ':' + await pbkdf2(String(p.password), salt); }
      data.profile = next; saveData(); return publicProfile();
    },
    saveImage: async (name, dataUrl) => {
      await ready;
      const safe = String(name).replace(/[^\w-]/g, '_').slice(0, 60);
      const file = `@data/images/${safe}-${Date.now()}.jpg`;
      await writeB64(file, String(dataUrl).split(',')[1] || '');
      try { for (const f of await listDir('@data/images')) if (f.name.startsWith(safe + '-') && '@data/images/' + f.name !== file) await remove('@data/images/' + f.name); } catch (_) {}
      return file;
    },

    // --- kütüphane ---
    scan: (cat) => scanCategory(cat),
    scanAll: async () => { const out = {}; for (const k of Object.keys(CATEGORIES)) out[k] = await scanCategory(k); return out; },
    fileUrl,
    openFolder: async (cat) => {
      await ready;
      const sub = cat && CATEGORIES[cat] ? '/' + CATEGORIES[cat].dir : '';
      try { await AppLauncher.openUrl({ url: (bases.doc + sub).replace(/^file:\/\//, 'shareddocuments://') }); } catch (_) {}
    },
    showInFolder: async (p) => { try { await Share.share({ url: absUri(p) }); } catch (_) {} }, // iOS'ta "Klasörde göster" yok -> paylaş / Dosyalar'a kaydet

    // --- küçük resim / dönüştürme ---
    thumbGet: async (p, m) => { await ready; const n = thumbName(p, m); return thumbIndex.has(n) ? '@data/thumbs/' + n : null; },
    thumbSave: async (p, m, d) => { await ready; const n = thumbName(p, m); await writeB64('@data/thumbs/' + n, String(d).split(',')[1] || ''); thumbIndex.add(n); return '@data/thumbs/' + n; },
    thumbFF: async (p, m) => { await ready; return IOS_VIDEO_OK.has(extOf(p)) ? videoThumb(p, m) : null; },       // ffmpeg yok; iPhone'un oynattığı formatlar için WebView ile üret
    videoPrepare: async (p) => IOS_VIDEO_OK.has(extOf(p)) ? { ok: true, file: p } : { ok: false, error: 'unsupported' },
    imagePrepare: async (p) => IOS_IMAGE_OK.has(extOf(p)) ? p : null,                                           // WebKit HEIC/TIFF/JXL'i doğrudan gösterir

    // --- ağ / dış bağlantılar ---
    fetchJSON: async (url) => {
      const u = new URL(url);
      if (!ALLOWED_HOSTS.includes(u.hostname)) throw new Error('Host izinli değil: ' + u.hostname);
      const r = await CapacitorHttp.get({ url, headers: { 'User-Agent': 'DotBase/1.0' }, connectTimeout: 15000, readTimeout: 20000 });
      if (typeof r.data === 'string') { try { return JSON.parse(r.data); } catch (_) { return { raw: r.data }; } }
      return r.data;
    },
    openExternal: async (url) => { if (/^https?:\/\//.test(url)) await Browser.open({ url }); },
    openPlanetarium: async () => { await ready; await Browser.open({ url: `https://stellarium-web.org/?lat=${data.settings.lat}&lng=${data.settings.lon}` }); },

    // --- ses (Voice Manager iOS'ta voice-ios.js ile yerel konuşma tanıma kullanır) ---
    voiceTranscribe: async () => ({ error: 'unsupported' }),
    voiceWarmup: async () => ({ ok: true }),

    // --- olaylar ---
    onTranscodeProgress: () => {},
    onVoiceProgress: () => {},
    onMediaKey: (cb) => { mediaKeyCb = cb; },
    onLibraryChanged: (cb) => { libraryCb = cb; }
  };
  window.dotbase = api;
  return api;
}
