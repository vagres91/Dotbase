// "npx cap add ios" / "cap sync" sonrası: Info.plist ve AppDelegate'e iPhone'a özel ayarları ekler (tekrar çalıştırılabilir).
const fs = require('fs');
const path = require('path');

const APP = path.resolve(__dirname, '..', 'ios', 'App', 'App');
const plistPath = path.join(APP, 'Info.plist');
const delegatePath = path.join(APP, 'AppDelegate.swift');

if (!fs.existsSync(plistPath)) {
  console.error('ios/ klasörü yok. Önce şunu çalıştır:  npx cap add ios   (veya npm run ios:add)');
  process.exit(1);
}

// ---------- Info.plist ----------
let plist = fs.readFileSync(plistPath, 'utf8');
const has = (k) => plist.includes(`<key>${k}</key>`);
const add = (snippet) => {
  const i = plist.lastIndexOf('</dict>');
  plist = plist.slice(0, i) + snippet + '\n' + plist.slice(i);
};

const entries = [
  // Files uygulamasında "iPhone'umda > DotBase" klasörü görünsün (müzik/film/fotoğraf buraya kopyalanır)
  ['UIFileSharingEnabled', '\t<key>UIFileSharingEnabled</key>\n\t<true/>'],
  ['LSSupportsOpeningDocumentsInPlace', '\t<key>LSSupportsOpeningDocumentsInPlace</key>\n\t<true/>'],
  // Ekran kilitliyken / arka planda müzik
  ['UIBackgroundModes', '\t<key>UIBackgroundModes</key>\n\t<array>\n\t\t<string>audio</string>\n\t</array>'],
  ['NSMicrophoneUsageDescription', '\t<key>NSMicrophoneUsageDescription</key>\n\t<string>DotBase sesli yazma (Voice Manager) için mikrofonu kullanır.</string>'],
  ['NSSpeechRecognitionUsageDescription', '\t<key>NSSpeechRecognitionUsageDescription</key>\n\t<string>DotBase konuşmanızı metne çevirmek için konuşma tanımayı kullanır.</string>'],
  ['ITSAppUsesNonExemptEncryption', '\t<key>ITSAppUsesNonExemptEncryption</key>\n\t<false/>']
];
for (const [key, snippet] of entries) if (!has(key)) { add(snippet); console.log('  + Info.plist:', key); }

if (has('UIBackgroundModes')) {
  const m = /<key>UIBackgroundModes<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(plist);
  if (m && !m[1].includes('<string>audio</string>')) {
    plist = plist.replace(m[0], () => m[0].replace('</array>', '\t<string>audio</string>\n\t</array>'));
    console.log('  + Info.plist: UIBackgroundModes → audio');
  }
}
fs.writeFileSync(plistPath, plist);

// ---------- AppDelegate.swift: ses oturumu = playback (sessiz modda ve arka planda çalsın) ----------
if (fs.existsSync(delegatePath)) {
  let sw = fs.readFileSync(delegatePath, 'utf8');
  if (!sw.includes('AVAudioSession')) {
    if (!sw.includes('import AVFoundation')) sw = sw.replace(/import Capacitor\s*\n/, 'import Capacitor\nimport AVFoundation\n');
    const i = sw.indexOf('return true');
    if (i > -1) {
      const inject = 'try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default, options: [])\n        try? AVAudioSession.sharedInstance().setActive(true)\n        ';
      sw = sw.slice(0, i) + inject + sw.slice(i);
      fs.writeFileSync(delegatePath, sw);
      console.log('  + AppDelegate.swift: AVAudioSession(.playback)');
    } else console.warn('  ⚠ AppDelegate.swift içinde "return true" bulunamadı — ses oturumunu elle ekle (README)');
  }
} else console.warn('  ⚠ AppDelegate.swift bulunamadı');

console.log('iOS yamaları tamam.');
