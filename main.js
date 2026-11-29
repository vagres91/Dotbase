// DotBase — main process
const { app, BrowserWindow, ipcMain, dialog, shell, session, nativeTheme, globalShortcut } = require('electron');
const { spawn, spawnSync } = require('child_process');

// Klavyedeki ileri/geri/oynat-duraklat medya tuşları: Chromium'un kendi işleyicisini kapatıp globalShortcut ile yakalıyoruz
// (aksi halde tuş ya hiç gelmez ya da iki kez tetiklenir).
app.commandLine.appendSwitch('disable-features', 'HardwareMediaKeyHandling,MediaSessionService');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const crypto = require('crypto');
const chokidar = require('chokidar');

let mm = null; // music-metadata (lazy)
let win = null;
let watcher = null;

// ---------- Kalıcı veri (ayarlar, ilerleme, playlistler) ----------
const DATA_FILE = () => path.join(app.getPath('userData'), 'dotbase-data.json');
const THUMB_DIR = () => path.join(app.getPath('userData'), 'thumbs');
const CONV_DIR = () => path.join(app.getPath('userData'), 'converted');
const IMG_DIR = () => path.join(app.getPath('userData'), 'images');

let data = {
  settings: { rootPath: '', lat: 40.1885, lon: 29.0610, city: 'Bursa', lpKey: '', volume: 0.8, theme: 'dark', voiceModel: 'base', courseStyle: {} },
  progress: {},   // { filePath: { t, d, at } }
  playlists: [],  // [{ id, name, tracks: [filePath] }]
  recent: [],     // son açılanlar
  profile: { name: '', email: '', avatar: '', pw: null }, // pw: scrypt hash (düz şifre asla saklanmaz)
  yt: []          // Edu · YouTube oynatma listeleri [{ id, kind, list, video, name, thumb, addedAt }]
};

function loadData() {
  try {
    const raw = JSON.parse(fs.readFileSync(DATA_FILE(), 'utf8'));
    data = { ...data, ...raw, settings: { ...data.settings, ...(raw.settings || {}) } };
  } catch (_) { /* ilk açılış */ }
}
let saveTimer = null;
function saveData() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.mkdirSync(path.dirname(DATA_FILE()), { recursive: true });
    fs.writeFileSync(DATA_FILE(), JSON.stringify(data, null, 2));
  }, 400);
}

// ---------- Klasör yapısı ----------
const CATEGORIES = {
  music: { dir: 'Music', subs: [] },
  tv: { dir: 'TV', subs: ['Movies', 'Series', 'TV Shows'] },
  photos: { dir: 'Media', subs: [] },   // eski adı 'Photos' (otomatik taşınır)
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
function typeOf(file) {
  const e = path.extname(file).toLowerCase();
  for (const [t, list] of Object.entries(EXT)) if (list.includes(e)) return t;
  return null;
}

function defaultRoot() {
  // Windows'ta D: sürücüsü varsa oraya, yoksa Belgeler'e
  if (process.platform === 'win32' && fs.existsSync('D:\\')) return 'D:\\DotBase';
  return path.join(app.getPath('documents'), 'DotBase');
}

function ensureFolders() {
  const root = data.settings.rootPath || defaultRoot();
  data.settings.rootPath = root;
  // Photos -> Media: eski klasör varsa ve Media yoksa yeniden adlandır
  try {
    const oldP = path.join(root, 'Photos'), newP = path.join(root, 'Media');
    if (fs.existsSync(oldP) && !fs.existsSync(newP)) fs.renameSync(oldP, newP);
  } catch (_) { /* taşınamazsa yeni boş Media oluşur, eski klasöre dokunulmaz */ }
  for (const c of Object.values(CATEGORIES)) {
    fs.mkdirSync(path.join(root, c.dir), { recursive: true });
    for (const s of c.subs) fs.mkdirSync(path.join(root, c.dir, s), { recursive: true });
  }
  saveData();
  return root;
}

function categoryOfPath(p) {
  const rel = path.relative(data.settings.rootPath, p);
  const top = rel.split(path.sep)[0];
  return Object.keys(CATEGORIES).find(k => CATEGORIES[k].dir === top) || null;
}

// ---------- Tarama ----------
async function walk(dir, out = []) {
  let entries = [];
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) await walk(full, out);
    else out.push(full);
  }
  return out;
}

const metaCache = new Map(); // key: path|mtime

async function audioMeta(file, stat) {
  const key = file + '|' + stat.mtimeMs;
  if (metaCache.has(key)) return metaCache.get(key);
  let meta = {};
  try {
    if (!mm) mm = require('music-metadata');
    const m = await mm.parseFile(file, { duration: true });
    const pic = m.common.picture && m.common.picture[0];
    meta = {
      title: m.common.title,
      artist: m.common.artist,
      album: m.common.album,
      year: m.common.year,
      track: m.common.track && m.common.track.no,
      duration: m.format.duration,
      cover: pic ? `data:${pic.format};base64,${Buffer.from(pic.data).toString('base64')}` : null
    };
  } catch (_) { /* etiketsiz dosya */ }
  metaCache.set(key, meta);
  return meta;
}

async function scanCategory(cat) {
  const c = CATEGORIES[cat];
  if (!c) return [];
  const base = path.join(data.settings.rootPath, c.dir);
  const files = await walk(base);
  const items = [];
  for (const f of files) {
    const type = typeOf(f);
    if (!type) continue;
    if (cat === 'music' && type !== 'audio') continue;
    if (cat === 'tv' && type !== 'video') continue;
    if (cat === 'photos' && !['image', 'video'].includes(type)) continue;
    if (cat === 'edu' && !['video', 'doc', 'audio'].includes(type)) continue;
    let stat;
    try { stat = await fsp.stat(f); } catch { continue; }
    const rel = path.relative(base, f);
    const parts = rel.split(path.sep);
    const item = {
      path: f,
      name: path.basename(f, path.extname(f)),
      ext: path.extname(f).toLowerCase(),
      type,
      size: stat.size,
      mtime: stat.mtimeMs,
      parts: parts.slice(0, -1),                          // klasör yolu (Series/Dizi/Sezon 1)
      sub: parts.length > 1 ? parts[0] : '',            // ilk alt klasör (Movies, SAT Math...)
      folder: parts.length > 2 ? parts[parts.length - 2] : (parts.length > 1 ? parts[0] : '')
    };
    // TV: aynı isimli .jpg / poster.jpg varsa afiş olarak kullan
    if (cat === 'tv') {
      const dir = path.dirname(f);
      for (const cand of [item.name + '.jpg', item.name + '.png', 'poster.jpg', 'poster.png']) {
        if (fs.existsSync(path.join(dir, cand))) { item.poster = path.join(dir, cand); break; }
      }
    }
    if (cat === 'music') Object.assign(item, await audioMeta(f, stat));
    items.push(item);
  }
  items.sort((a, b) => b.mtime - a.mtime);
  return items;
}

// ---------- Canlı izleme ----------
function startWatcher() {
  if (watcher) watcher.close();
  const root = data.settings.rootPath;
  const pending = new Map();
  watcher = chokidar.watch(root, {
    ignoreInitial: true,
    ignored: /(^|[\/\\])\../,
    awaitWriteFinish: { stabilityThreshold: 1500, pollInterval: 200 },
    depth: 8
  });
  const notify = (evt, p) => {
    const cat = categoryOfPath(p);
    if (!cat || (evt !== 'unlinkDir' && evt !== 'addDir' && !typeOf(p))) return;
    // aynı kategoride art arda gelen olayları birleştir
    const prev = pending.get(cat) || { files: [] };
    clearTimeout(prev.timer);
    if (evt === 'add') prev.files.push(path.basename(p));
    prev.timer = setTimeout(() => {
      pending.delete(cat);
      if (win && !win.isDestroyed()) win.webContents.send('library-changed', { category: cat, added: prev.files });
    }, 600);
    pending.set(cat, prev);
  };
  ['add', 'unlink', 'change', 'addDir', 'unlinkDir'].forEach(evt => watcher.on(evt, p => notify(evt, p)));
}

// ---------- Pencere ----------
function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 880,
    minWidth: 1000,
    minHeight: 640,
    backgroundColor: (data.settings.theme === 'light' || (data.settings.theme === 'system' && !nativeTheme.shouldUseDarkColors)) ? '#f4f5f9' : '#0a0b0f',
    title: 'DotBase',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      plugins: true, // PDF görüntüleyici için
      autoplayPolicy: 'no-user-gesture-required' // mikrofon/AudioContext ve YouTube autoplay için
    }
  });
  win.loadFile(path.join(__dirname, 'src', 'index.html'));
}

// ---------- IPC ----------
const ALLOWED_HOSTS = [
  'api.open-meteo.com', 'www.7timer.info', 'api.spaceflightnewsapi.net',
  'www.lightpollutionmap.info', 'api.nasa.gov', 'www.youtube.com'
];

const publicProfile = () => { const { pw, ...rest } = data.profile || {}; return { name: '', email: '', avatar: '', ...rest, hasPassword: !!pw }; };
ipcMain.handle('get-state', () => ({ settings: data.settings, playlists: data.playlists, progress: data.progress, recent: data.recent, yt: data.yt || [], profile: publicProfile() }));
ipcMain.handle('scan', (_e, cat) => scanCategory(cat));
ipcMain.handle('scan-all', async () => {
  const out = {};
  for (const k of Object.keys(CATEGORIES)) out[k] = await scanCategory(k);
  return out;
});

ipcMain.handle('save-settings', (_e, s) => {
  const rootChanged = s.rootPath && s.rootPath !== data.settings.rootPath;
  data.settings = { ...data.settings, ...s };
  saveData();
  if (rootChanged) { ensureFolders(); startWatcher(); }
  return data.settings;
});
ipcMain.handle('choose-root', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], title: 'DotBase klasörü seç' });
  if (r.canceled || !r.filePaths[0]) return null;
  const p = path.basename(r.filePaths[0]) === 'DotBase' ? r.filePaths[0] : path.join(r.filePaths[0], 'DotBase');
  return p;
});
ipcMain.handle('open-folder', (_e, cat) => {
  const p = cat && CATEGORIES[cat] ? path.join(data.settings.rootPath, CATEGORIES[cat].dir) : data.settings.rootPath;
  return shell.openPath(p);
});
ipcMain.handle('show-in-folder', (_e, p) => shell.showItemInFolder(p));
ipcMain.handle('open-external', (_e, url) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); });

ipcMain.handle('set-progress', (_e, p, info) => {
  if (info === null) delete data.progress[p];
  else data.progress[p] = { ...info, at: Date.now() };
  saveData();
});
ipcMain.handle('add-recent', (_e, item) => {
  data.recent = [item, ...data.recent.filter(r => r.path !== item.path)].slice(0, 30);
  saveData();
});
ipcMain.handle('save-playlists', (_e, pls) => { data.playlists = pls; saveData(); return pls; });
ipcMain.handle('save-yt', (_e, list) => { data.yt = Array.isArray(list) ? list : []; saveData(); return data.yt; });

// video küçük resmi cache
ipcMain.handle('thumb-get', (_e, p, mtime) => {
  const f = path.join(THUMB_DIR(), crypto.createHash('md5').update(p + mtime).digest('hex') + '.jpg');
  return fs.existsSync(f) ? f : null;
});
ipcMain.handle('thumb-save', (_e, p, mtime, dataUrl) => {
  fs.mkdirSync(THUMB_DIR(), { recursive: true });
  const f = path.join(THUMB_DIR(), crypto.createHash('md5').update(p + mtime).digest('hex') + '.jpg');
  fs.writeFileSync(f, Buffer.from(dataUrl.split(',')[1], 'base64'));
  return f;
});

// harici API istekleri ana süreçten (CORS derdi yok)
ipcMain.handle('fetch-json', async (_e, url) => {
  const u = new URL(url);
  if (!ALLOWED_HOSTS.includes(u.hostname)) throw new Error('Host izinli değil: ' + u.hostname);
  const r = await fetch(url, { headers: { 'User-Agent': 'DotBase/1.0' } });
  const text = await r.text();
  try { return JSON.parse(text); } catch { return { raw: text }; }
});

ipcMain.handle('open-planetarium', () => {
  const w = new BrowserWindow({ width: 1280, height: 800, title: 'DotBase Planetaryum', autoHideMenuBar: true, backgroundColor: '#000' });
  const { lat, lon } = data.settings;
  w.loadURL(`https://stellarium-web.org/?lat=${lat}&lng=${lon}`);
});

// YouTube gömme oynatıcısı file:// sayfalarından Referer gelmediği için "Error 153" verebiliyor.
// Sadece embed iframe isteğine bir Referer ekliyoruz.
function setupYouTubeReferer() {
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: ['https://www.youtube-nocookie.com/embed/*', 'https://www.youtube.com/embed/*'] },
    (details, cb) => {
      const h = details.requestHeaders;
      if (!h['Referer'] && !h['referer']) h['Referer'] = 'https://dotbase.local/';
      cb({ requestHeaders: h });
    }
  );
}

// ---------- ffmpeg (mpg/avi/wmv/flv… gibi Chromium'un oynatamadığı formatlar için) ----------
let ffPath;
function ffmpeg() {
  if (ffPath !== undefined) return ffPath;
  ffPath = null;
  try {
    let p = require('ffmpeg-static');
    if (p) {
      p = p.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
      if (fs.existsSync(p)) ffPath = p;
    }
  } catch (_) { /* paket yok */ }
  if (!ffPath) { // sistemde kurulu ffmpeg (PATH)
    try { if (spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status === 0) ffPath = 'ffmpeg'; } catch (_) {}
  }
  return ffPath;
}
function runFF(args, onErr) {
  return new Promise((resolve) => {
    let cp, err = '';
    try { cp = spawn(ffmpeg(), args, { windowsHide: true }); } catch (e) { return resolve({ code: -1, err: String(e) }); }
    cp.stderr.on('data', (d) => { const s = d.toString(); err = (err + s).slice(-30000); if (onErr) onErr(s, err); });
    cp.on('error', (e) => resolve({ code: -1, err: String(e) }));
    cp.on('close', (code) => resolve({ code, err }));
  });
}
const toSec = (h, m, s) => (+h) * 3600 + (+m) * 60 + parseFloat(s);
function parseDuration(txt) { const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(txt || ''); return m ? toSec(m[1], m[2], m[3]) : 0; }
const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');

const convJobs = new Map();
ipcMain.handle('video-prepare', (_e, p, mtime) => {
  if (!ffmpeg()) return { ok: false, error: 'no-ffmpeg' };
  const out = path.join(CONV_DIR(), md5(p + '|' + mtime) + '.mp4');
  if (fs.existsSync(out)) return { ok: true, file: out };
  if (convJobs.has(out)) return convJobs.get(out);
  const job = (async () => {
    fs.mkdirSync(CONV_DIR(), { recursive: true });
    const tmp = out + '.part.mp4';
    let total = 0, lastPct = -1;
    const r = await runFF(['-hide_banner', '-y', '-i', p, '-map', '0:v:0?', '-map', '0:a:0?', '-sn',
      '-vf', 'yadif=deint=interlaced,scale=trunc(iw/2)*2:trunc(ih/2)*2',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', tmp], (chunk, all) => {
      if (!total) total = parseDuration(all);
      const m = [...chunk.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)].pop();
      if (m && total) {
        const pct = Math.min(99, Math.round(toSec(m[1], m[2], m[3]) / total * 100));
        if (pct !== lastPct) { lastPct = pct; if (win && !win.isDestroyed()) win.webContents.send('transcode-progress', { path: p, pct }); }
      }
    });
    if (r.code === 0 && fs.existsSync(tmp)) { fs.renameSync(tmp, out); return { ok: true, file: out }; }
    try { fs.unlinkSync(tmp); } catch (_) {}
    return { ok: false, error: 'convert-failed' };
  })();
  convJobs.set(out, job);
  job.finally(() => convJobs.delete(out));
  return job;
});

// Oynatılamayan videolar için ffmpeg ile küçük resim + süre
ipcMain.handle('thumb-ff', async (_e, p, mtime) => {
  if (!ffmpeg()) return null;
  fs.mkdirSync(THUMB_DIR(), { recursive: true });
  const f = path.join(THUMB_DIR(), md5(p + mtime) + '.jpg');
  const probe = await runFF(['-hide_banner', '-i', p]);
  const dur = parseDuration(probe.err);
  const ss = Math.max(0, Math.min((dur || 20) * 0.12, 90));
  const r = await runFF(['-hide_banner', '-y', '-ss', String(ss), '-i', p, '-frames:v', '1', '-vf', 'scale=480:-2', '-q:v', '4', f]);
  return { file: r.code === 0 && fs.existsSync(f) ? f : null, duration: dur };
});

// Chromium'un gösteremediği fotoğraflar (tiff, heic, raw…) -> jpg
ipcMain.handle('image-prepare', async (_e, p, mtime) => {
  if (!ffmpeg()) return null;
  fs.mkdirSync(CONV_DIR(), { recursive: true });
  const out = path.join(CONV_DIR(), 'img-' + md5(p + '|' + mtime) + '.jpg');
  if (fs.existsSync(out)) return out;
  const r = await runFF(['-hide_banner', '-y', '-i', p, '-frames:v', '1', '-q:v', '2', out]);
  return r.code === 0 && fs.existsSync(out) ? out : null;
});

// Profil / kapak görselleri (renderer küçültüp dataURL gönderir)
ipcMain.handle('save-image', (_e, name, dataUrl) => {
  fs.mkdirSync(IMG_DIR(), { recursive: true });
  const safe = String(name).replace(/[^\w-]/g, '_').slice(0, 60);
  const f = path.join(IMG_DIR(), `${safe}-${Date.now()}.jpg`);
  fs.writeFileSync(f, Buffer.from(String(dataUrl).split(',')[1] || '', 'base64'));
  try { for (const x of fs.readdirSync(IMG_DIR())) if (x.startsWith(safe + '-') && x !== path.basename(f)) fs.unlinkSync(path.join(IMG_DIR(), x)); } catch (_) {}
  return f;
});
ipcMain.handle('save-profile', (_e, p) => {
  const cur = data.profile || {};
  const next = { name: String(p.name || '').slice(0, 80), email: String(p.email || '').slice(0, 120), avatar: p.avatar !== undefined ? p.avatar : (cur.avatar || ''), pw: cur.pw || null };
  if (p.password) { const salt = crypto.randomBytes(16); next.pw = salt.toString('hex') + ':' + crypto.scryptSync(String(p.password), salt, 32).toString('hex'); }
  data.profile = next; saveData();
  return publicProfile();
});

function registerMediaKeys() {
  const send = (k) => { if (win && !win.isDestroyed()) win.webContents.send('media-key', k); };
  for (const [acc, k] of [['MediaNextTrack', 'next'], ['MediaPreviousTrack', 'prev'], ['MediaPlayPause', 'toggle'], ['MediaStop', 'stop']]) {
    try { globalShortcut.register(acc, () => send(k)); } catch (_) { /* başka uygulama tuşu tutuyor olabilir */ }
  }
}
app.on('will-quit', () => globalShortcut.unregisterAll());

app.whenReady().then(() => {
  require('./voice-main').register(ipcMain, () => win, () => data.settings, app.getPath('userData'));
  setupYouTubeReferer();
  loadData();
  ensureFolders();
  createWindow();
  startWatcher();
  registerMediaKeys();
});
app.on('window-all-closed', () => { if (watcher) watcher.close(); app.quit(); });
