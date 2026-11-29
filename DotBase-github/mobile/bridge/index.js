// iOS giriş noktası: window.dotbase + window.VoiceManager'ı kurar, birkaç WebView/iOS ayarı yapar.
import { StatusBar, Style } from '@capacitor/status-bar';
import { install } from './ios-bridge.js';
import { VoiceManager } from './voice-ios.js';

install();
window.VoiceManager = VoiceManager;

// <video> öğeleri iPhone'da tam ekrana atlamasın (playsinline) — şablonlarla sonradan eklenenler dahil
const fixVideo = (n) => { if (n.tagName === 'VIDEO') { n.playsInline = true; n.setAttribute('playsinline', ''); n.setAttribute('webkit-playsinline', ''); } };
new MutationObserver((muts) => {
  for (const m of muts) for (const n of m.addedNodes) { if (n.nodeType !== 1) continue; fixVideo(n); n.querySelectorAll && n.querySelectorAll('video').forEach(fixVideo); }
}).observe(document.documentElement, { childList: true, subtree: true });

// Durum çubuğu yazı rengi temayı izlesin
const paintStatusBar = () => {
  const light = document.documentElement.dataset.theme === 'light';
  StatusBar.setStyle({ style: light ? Style.Light : Style.Dark }).catch(() => {});
};
new MutationObserver(paintStatusBar).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
paintStatusBar();

// Tam ekran oynatıcı (.fp) alt oynatıcı çubuğunun üstünde kalsın: çubuğun gerçek yüksekliğini CSS değişkenine yaz
window.addEventListener('DOMContentLoaded', () => {
  const p = document.getElementById('player');
  if (!p || !window.ResizeObserver) return;
  const set = () => document.documentElement.style.setProperty('--player-h', (p.classList.contains('hidden') ? 0 : p.offsetHeight) + 'px');
  new ResizeObserver(set).observe(p);
  new MutationObserver(set).observe(p, { attributes: true, attributeFilter: ['class'] });
  set();
});
