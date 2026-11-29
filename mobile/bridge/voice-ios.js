// Voice Manager (iPhone): Whisper yerine iOS'un yerel konuşma tanıma motoru (SFSpeechRecognizer).
// voice.js ile aynı arayüz (init / toggle / start / stop) ve aynı "hap" arayüzü; metin son odaklanılan kutuya yazılır.
import { SpeechRecognition } from '@capgo/capacitor-speech-recognition';

export const VoiceManager = (() => {
  const LANGS = ['tr', 'en'];
  const LOCALE = { tr: 'tr-TR', en: 'en-US' };
  let toastFn, iconFn, el = null, active = false, lang = 'tr', lastField = null;
  let anchor = null;          // { field, start, len } — şu an yazılmakta olan (kısmi) metnin yeri
  let restartTimer = null, handles = [];

  const $ = (s) => el.querySelector(s);
  const isField = (n) => n && ((n.tagName === 'INPUT' && !['range', 'checkbox', 'radio', 'button', 'color', 'file'].includes(n.type)) || n.tagName === 'TEXTAREA') && !n.readOnly && !n.disabled;

  function init(opts) {
    toastFn = opts.toast; iconFn = opts.icon;
    try { const l = localStorage.getItem('db.voiceLang'); if (LANGS.includes(l)) lang = l; } catch {}
    document.addEventListener('focusin', (e) => { if (isField(e.target) && !e.target.closest('.vm')) lastField = e.target; });
    build();
  }
  function build() {
    el = document.createElement('div');
    el.className = 'vm';
    el.innerHTML = `<i class="lv"></i><span class="st">…</span><button data-l title="Language: Türkçe / English"></button><button data-x title="Stop">${iconFn('x')}</button>`;
    document.body.appendChild(el);
    $('[data-l]').onclick = async () => {
      lang = LANGS[(LANGS.indexOf(lang) + 1) % LANGS.length];
      try { localStorage.setItem('db.voiceLang', lang); } catch {}
      paintLang();
      if (active) { await halt(false); begin(); }          // dili değiştirince oturumu yeniden başlat
    };
    $('[data-x]').onclick = stop;
    paintLang();
  }
  const paintLang = () => { $('[data-l]').textContent = lang.toUpperCase(); };
  const status = (t, cls = '') => { el.className = 'vm show ' + cls; $('.st').textContent = t; };
  const fail = (msg) => { toastFn('star', 'Voice Manager', msg); stop(); };

  function resolveField() {
    return lastField && document.contains(lastField) && isField(lastField) ? lastField : document.getElementById('search');
  }
  // kısmi sonucu aynı yerde güncelleyerek yaz (ilk yazımda gerekirse başına boşluk koyar)
  function write(text) {
    if (!anchor) {
      const f = resolveField(); f.focus();
      const s = f.selectionStart ?? f.value.length;
      const before = f.value.slice(0, s);
      const sep = before && !/\s$/.test(before) ? ' ' : '';
      f.setRangeText(sep + text, s, s, 'end');
      anchor = { field: f, start: s + sep.length, len: text.length };
    } else {
      anchor.field.setRangeText(text, anchor.start, anchor.start + anchor.len, 'end');
      anchor.len = text.length;
    }
    anchor.field.dispatchEvent(new Event('input', { bubbles: true }));
  }
  const commit = () => { anchor = null; };

  async function begin() {
    try {
      await SpeechRecognition.start({ language: LOCALE[lang], maxResults: 1, partialResults: true, popup: false, addPunctuation: true });
      if (active) status('Listening…');
    } catch (e) { fail('Could not start speech recognition. (' + (e && e.message || 'error') + ')'); }
  }

  async function start() {
    if (active) return;
    active = true;
    status('Starting…', 'load');
    try {
      const av = await SpeechRecognition.available();
      if (!av.available) return fail('Speech recognition is not available on this device.');
      let perm = await SpeechRecognition.checkPermissions();
      if (perm.speechRecognition !== 'granted') perm = await SpeechRecognition.requestPermissions();
      if (perm.speechRecognition !== 'granted') return fail('Microphone / Speech Recognition permission is off. Enable it in Settings › DotBase.');
    } catch (e) { return fail('Speech recognition is not available. (' + (e && e.message || 'error') + ')'); }
    if (!active) return;

    handles.push(await SpeechRecognition.addListener('partialResults', (ev) => {
      const t = ev && ev.matches && ev.matches[0];
      if (active && t) write(t);
    }));
    handles.push(await SpeechRecognition.addListener('listeningState', (ev) => {
      if (ev && ev.status === 'stopped' && active) {        // iOS oturumu ~1 dk / sessizlikte kapatır -> yazılanı kalıcılaştır, yeniden başlat
        commit(); clearTimeout(restartTimer); restartTimer = setTimeout(() => { if (active) begin(); }, 250);
      }
    }));
    document.getElementById('btnMic')?.classList.add('listening');
    await begin();
  }

  async function halt(clearAll) {
    clearTimeout(restartTimer);
    try { await SpeechRecognition.stop(); } catch {}
    if (clearAll) {
      for (const h of handles) { try { await h.remove(); } catch {} }
      handles = [];
    }
    commit();
  }

  async function stop() {
    if (!active) { el.className = 'vm'; return; }
    active = false;
    await halt(true);
    el.className = 'vm';
    document.getElementById('btnMic')?.classList.remove('listening');
  }

  function toggle() { active ? stop() : start(); }

  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && active) stop(); }, true);

  return { init, toggle, start, stop };
})();
