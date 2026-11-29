// ../src (masaüstü arayüzü) -> mobile/www  (+ iOS köprüsü, mobil CSS, yamalar)
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.resolve(ROOT, '..', 'src');
const OUT = path.join(ROOT, 'www');
const SKIP = new Set(['dev-mock.js', 'voice.js']); // iOS'ta köprü + voice-ios kullanılır

let warnings = 0;
const warn = (m) => { warnings++; console.warn('  ⚠ ' + m); };

function patch(file, steps) {
  let s = fs.readFileSync(file, 'utf8');
  for (const [label, from, to] of steps) {
    const hit = from instanceof RegExp ? from.test(s) : s.includes(from);
    if (!hit) { warn(`yama uygulanamadı (${path.basename(file)}): ${label} — src/ değişmiş olabilir`); continue; }
    s = s.replace(from, () => to);
  }
  fs.writeFileSync(file, s);
}

console.log('→ www temizleniyor, src kopyalanıyor');
fs.rmSync(OUT, { recursive: true, force: true });
fs.cpSync(SRC, OUT, { recursive: true, filter: (p) => !SKIP.has(path.basename(p)) });

console.log('→ astronomy-engine kopyalanıyor');
const astro = path.join(ROOT, 'node_modules', 'astronomy-engine', 'astronomy.browser.min.js');
if (fs.existsSync(astro)) fs.copyFileSync(astro, path.join(OUT, 'astronomy.browser.min.js'));
else warn('astronomy-engine yok — önce "npm install" çalıştır (Star sekmesi için gerekli)');

console.log('→ iOS köprüsü paketleniyor (esbuild)');
try {
  require('esbuild').buildSync({
    entryPoints: [path.join(ROOT, 'bridge', 'index.js')],
    outfile: path.join(OUT, 'bridge.js'),
    bundle: true, format: 'iife', platform: 'browser', target: ['safari16'],
    minify: true, legalComments: 'none', logLevel: 'warning'
  });
} catch (e) { console.error('esbuild hatası:', e.message); process.exit(1); }
fs.copyFileSync(path.join(ROOT, 'bridge', 'mobile.css'), path.join(OUT, 'mobile.css'));

console.log('→ index.html yamalanıyor');
patch(path.join(OUT, 'index.html'), [
  ['viewport', '<meta charset="UTF-8">', '<meta charset="UTF-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover">'],
  ['CSP', /default-src 'self' file:/, "default-src 'self' capacitor: file:"],
  ['mobile.css', '<link rel="stylesheet" href="star.css">', '<link rel="stylesheet" href="star.css">\n  <link rel="stylesheet" href="mobile.css">'],
  ['dev-mock -> bridge', /<script>if \(!window\.dotbase\)[^\n]*<\/script>/, '<script src="bridge.js"></script>'],
  ['astronomy yolu', '../node_modules/astronomy-engine/astronomy.browser.min.js', 'astronomy.browser.min.js'],
  ['voice.js', '<script src="voice.js"></script>', '']
]);

console.log('→ app.js yamalanıyor (iPhone için küçük düzeltmeler)');
patch(path.join(OUT, 'app.js'), [
  // iOS Safari'de küçük resim için video verisi yüklenmeden seek çalışmaz
  ['video thumbnail', "v.muted = true; v.preload = 'metadata'; v.src = url(it.path);", "v.muted = true; v.playsInline = true; v.setAttribute('playsinline', ''); v.preload = 'auto'; v.src = url(it.path);"],
  ['video hata mesajı', "'Could not convert this video.'", "'This format can\\u2019t be played on iPhone \\u2014 convert it to MP4 (H.264 / AAC).'"],
  ['foto hata mesajı', 'This photo format needs ffmpeg — run “npm install” once.', 'This photo format isn’t supported on iPhone.']
]);

console.log(warnings ? `\nBitti (${warnings} uyarı).` : '\nBitti: www/ hazır → npx cap sync ios');
