// ================= Voice Manager =================
// Küçük, yüzen bir "sesli yazma" hapı. Mikrofonu dinler, konuşma aralarında (sessizlikte)
// ses parçalarını ana sürece gönderir (Whisper, Türkçe + İngilizce) ve gelen metni
// son odaklanılan metin kutusuna (varsayılan: arama çubuğu) yazar.
//
// Linux: WebKitGTK sayfaya mikrofon vermediği için kayıt Rust tarafında (parec / arecord) yapılır
// ve 16 kHz PCM parçaları olay olarak gelir; aşağıdaki konuşma algılama (VAD) ikisinde de aynıdır.
// whisper-cli yoksa uygulama onay alıp whisper.cpp'yi kendisi derler.
const VoiceManager = (() => {
  const RATE = 16000;
  const LANGS = ['auto', 'tr', 'en'];
  const NATIVE_GAIN = 3;        // ham mikrofon sesi sessiz kalabilir; tarayıcının otomatik kazancı yerine
  const HALLU = /^\s*(\[.*\]|\(.*\)|♪.*|thanks for watching.*|thank you\.?|altyazı.*|izlediğiniz için teşekkürler.*|abone ol.*)\s*$/i;

  let api, toastFn, iconFn;
  let el = null, stream = null, ctx = null, proc = null, src = null;
  let active = false, pending = 0, lastField = null;
  let lang = 'auto';
  let seg = [], segSamples = 0, pre = [], speaking = false, silenceMs = 0, speechMs = 0, noise = 0.01;
  let ready = false, warming = null;
  let native = false, canBuild = false, curRate = RATE;

  const $ = (s) => el.querySelector(s);
  const isField = (n) => n && ((n.tagName === 'INPUT' && !['range', 'checkbox', 'radio', 'button', 'color', 'file'].includes(n.type)) || n.tagName === 'TEXTAREA') && !n.readOnly && !n.disabled;

  function init(opts) {
    api = opts.api; toastFn = opts.toast; iconFn = opts.icon;
    try { const l = localStorage.getItem('db.voiceLang'); if (LANGS.includes(l)) lang = l; } catch {}
    document.addEventListener('focusin', (e) => { if (isField(e.target) && !e.target.closest('.vm')) lastField = e.target; });
    if (api.onVoiceProgress) api.onVoiceProgress(onProgress);
    if (api.appInfo) api.appInfo().then((i) => { native = !!(i && i.os === 'linux' && api.micStart); canBuild = !!(i && i.os === 'linux' && api.voiceInstall); }).catch(() => {});
    if (api.onMicData) api.onMicData((b64) => { if (active && native && ready) process(decodePcm(b64), RATE); });
    if (api.onMicEnded) api.onMicEnded(() => { if (active && native) fail('The microphone stopped. Check your input device in the system sound settings.'); });
    build();
  }

  function build() {
    el = document.createElement('div');
    el.className = 'vm';
    el.innerHTML = `<i class="lv"></i><span class="st">…</span><button data-l title="Language: Auto / Türkçe / English"></button><button data-x title="Stop (Esc)">${iconFn('x')}</button>`;
    document.body.appendChild(el);
    $('[data-l]').onclick = () => { lang = LANGS[(LANGS.indexOf(lang) + 1) % LANGS.length]; try { localStorage.setItem('db.voiceLang', lang); } catch {} paintLang(); };
    $('[data-x]').onclick = stop;
    paintLang();
  }
  const paintLang = () => { $('[data-l]').textContent = { auto: 'TR+EN', tr: 'TR', en: 'EN' }[lang]; };
  const status = (t, cls = '') => { el.className = 'vm show ' + cls; $('.st').textContent = t; };

  function onProgress(d) {
    if (!el || !el.classList.contains('show')) return;
    if (d.status === 'downloading') status(`Downloading model… ${d.pct}%`, 'load');
    else if (d.status === 'building') status(d.step || 'Building the speech engine…', 'load');
    else if (d.status === 'loading') status('Loading model…', 'load');
    else if (d.status === 'ready') status('Listening…');
  }

  async function warmup() {
    if (ready) return true;
    if (!warming) warming = api.voiceWarmup().then(r => { warming = null; if (r && r.error) throw new Error(r.error); ready = true; return true; }, e => { warming = null; throw e; });
    return warming;
  }

  function fail(msg) {
    toastFn('star', 'Voice Manager', msg);
    stop();
  }

  // Konuşma motoru + model hazır olsun. whisper-cli yoksa (Linux) onay alıp derler.
  async function ensureEngine() {
    status(ready ? 'Listening…' : 'Loading model…', ready ? '' : 'load');
    try { await warmup(); return; } catch (e) { if (e.message !== 'not-installed' || !canBuild) throw e; }
    const ok = await api.confirm('Voice typing needs a small speech engine (whisper.cpp). DotBase can build it for you now. It takes a few minutes and only happens once.\n\nIt needs git, cmake and g++ (sudo apt install git cmake build-essential).\n\nBuild it now?');
    if (!ok || !active) throw new Error('declined');
    status('Building the speech engine…', 'load');
    const r = await api.voiceInstall();
    if (r && r.error) throw Object.assign(new Error(r.error), { phase: 'install' });
    await warmup();
  }
  function engineError(e) {
    const m = String((e && e.message) || e);
    if (m === 'declined') return 'Voice typing needs the speech engine. Click the mic again whenever you want to set it up.';
    if (m.startsWith('missing-tools:')) return `Missing build tools: ${m.slice(14).replace(/,/g, ', ')}. Run: sudo apt install git cmake build-essential`;
    if (e && e.phase === 'install') return 'Could not build the speech engine. ' + m;
    if (m === 'not-installed') return 'Voice typing needs whisper.cpp (the whisper-cli command).';
    return 'Could not load the speech model — check your internet connection for the first download.';
  }

  async function start() {
    if (active) return;
    if (!api.voiceTranscribe) return toastFn('star', 'Voice Manager', 'Voice typing is not available in this build.');
    active = true;
    const keep = document.activeElement;
    if (isField(keep) && !keep.closest('.vm')) lastField = keep;
    if (native) return startNative();
    status('Starting microphone…', 'load');
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
    } catch (e) { return fail('Microphone is blocked or missing. (' + (e.name || 'error') + ')'); }
    if (!active) { stream.getTracks().forEach(t => t.stop()); return; }
    try {
      ctx = new AudioContext({ sampleRate: RATE });
    } catch { ctx = new AudioContext(); }
    curRate = ctx.sampleRate;
    try { await ctx.resume(); } catch {}
    src = ctx.createMediaStreamSource(stream);
    proc = ctx.createScriptProcessor(4096, 1, 1);
    const gain = ctx.createGain(); gain.gain.value = 0;     // sesi hoparlöre verme
    src.connect(proc); proc.connect(gain); gain.connect(ctx.destination);
    proc.onaudioprocess = onAudio;
    status(ready ? 'Listening…' : 'Loading model…', ready ? '' : 'load');
    try { await ensureEngine(); } catch (e) { return fail(engineError(e)); }
    if (active) status('Listening…');
  }

  async function startNative() {
    try { await ensureEngine(); } catch (e) { return fail(engineError(e)); }     // önce motor + model: dakikalar sürebilir
    if (!active) return;
    status('Starting microphone…', 'load');
    let r;
    try { r = await api.micStart(); } catch (e) { r = { error: String(e) }; }
    if (!active) { try { api.micStop(); } catch {} return; }
    if (r && r.error) return fail(r.error === 'no-recorder' ? 'Linux voice typing needs the "parec" or "arecord" command. Run: sudo apt install pulseaudio-utils' : 'Could not start the microphone: ' + r.error);
    curRate = RATE;
    status('Listening…');
  }

  function stop() {
    const wasActive = active;
    active = false;
    if (speaking && seg.length) flush(true);
    if (native) { try { api.micStop(); } catch {} }
    try { proc && (proc.onaudioprocess = null, proc.disconnect()); src && src.disconnect(); } catch {}
    try { ctx && ctx.close(); } catch {}
    try { stream && stream.getTracks().forEach(t => t.stop()); } catch {}
    proc = src = ctx = stream = null; seg = []; segSamples = 0; pre = []; speaking = false; silenceMs = speechMs = 0; curRate = RATE;
    const mic = document.getElementById('btnMic'); if (mic) mic.classList.remove('listening');
    if (pending > 0 && wasActive) status('Finishing…', 'busy'); else el.className = 'vm';
  }

  function toggle() { active ? stop() : start(); document.getElementById('btnMic').classList.toggle('listening', active); }

  // ---- ses parçalama (basit VAD: sessizlikte kes) ----
  function onAudio(e) {
    if (!active || !ready) return;
    process(new Float32Array(e.inputBuffer.getChannelData(0)), ctx.sampleRate);
  }

  // Rust'tan gelen 16-bit little-endian PCM (base64) → Float32
  function decodePcm(b64) {
    const bin = atob(b64), n = bin.length >> 1, out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let v = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8);
      if (v & 0x8000) v -= 0x10000;
      out[i] = Math.max(-1, Math.min(1, (v / 32768) * NATIVE_GAIN));
    }
    return out;
  }

  function process(chunk, rate) {
    let sum = 0; for (let i = 0; i < chunk.length; i++) sum += chunk[i] * chunk[i];
    const rms = Math.sqrt(sum / chunk.length);
    const ms = (chunk.length / rate) * 1000;
    el.style.setProperty('--s', String(1 + Math.min(1.6, rms * 14)));
    if (!speaking) noise = noise * 0.95 + Math.min(rms, 0.03) * 0.05;          // ortam gürültüsü tahmini
    const thr = Math.max(0.012, Math.min(0.05, noise * 3));
    if (rms > thr) {
      if (!speaking) { speaking = true; seg = pre.slice(); segSamples = seg.reduce((n, c) => n + c.length, 0); speechMs = 0; }
      silenceMs = 0; speechMs += ms; seg.push(chunk); segSamples += chunk.length;
    } else if (speaking) {
      silenceMs += ms; seg.push(chunk); segSamples += chunk.length;
      if (silenceMs > 850) flush(false);
    } else {
      pre.push(chunk); if (pre.length > 3) pre.shift();                         // ~0.7 sn ön tampon
    }
    if (speaking && segSamples / rate > 24) flush(false);                        // çok uzun cümleyi zorla kes
  }

  function flush(final) {
    const parts = seg; const rate = curRate;
    seg = []; segSamples = 0; speaking = false; const sp = speechMs; silenceMs = 0; speechMs = 0;
    if (sp < 350) return;                                                        // çok kısa: gürültü say
    let n = 0; for (const p of parts) n += p.length;
    let audio = new Float32Array(n), o = 0; for (const p of parts) { audio.set(p, o); o += p.length; }
    if (rate !== RATE) audio = resample(audio, rate, RATE);
    pending++;
    if (active) status('Transcribing…', 'busy');
    api.voiceTranscribe(audio, lang).then(r => {
      if (r && r.error) { toastFn('star', 'Voice Manager', r.error === 'not-installed' ? 'Voice typing needs whisper.cpp (the whisper-cli command).' : 'Transcription failed: ' + r.error); return; }
      const t = (r && r.text || '').trim();
      if (t && !HALLU.test(t)) insert(t);
    }).catch(() => {}).finally(() => {
      pending--;
      if (active) status('Listening…');
      else if (pending <= 0) el.className = 'vm';
    });
  }

  function resample(a, from, to) {
    const ratio = from / to, len = Math.floor(a.length / ratio), out = new Float32Array(len);
    for (let i = 0; i < len; i++) { const p = i * ratio, i0 = Math.floor(p), i1 = Math.min(a.length - 1, i0 + 1), f = p - i0; out[i] = a[i0] * (1 - f) + a[i1] * f; }
    return out;
  }

  function insert(text) {
    let f = lastField && document.contains(lastField) && isField(lastField) ? lastField : document.getElementById('search');
    f.focus();
    const s = f.selectionStart ?? f.value.length, e = f.selectionEnd ?? s;
    const before = f.value.slice(0, s);
    const sep = before && !/\s$/.test(before) ? ' ' : '';
    f.setRangeText(sep + text, s, e, 'end');
    f.dispatchEvent(new Event('input', { bubbles: true }));
  }

  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && active) { stop(); } }, true);

  return { init, toggle, start, stop, _insert: insert, _onAudio: onAudio };
})();
