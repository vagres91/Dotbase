// DotBase — Voice Manager (ana süreç): Whisper ile çevrimdışı Türkçe + İngilizce dikte
// Model ilk kullanımda indirilir (Hugging Face), sonra internet gerekmez.
const path = require('path');

const MODELS = {
  tiny: 'Xenova/whisper-tiny',   // ~40 MB, çok hızlı, Türkçede zayıf
  base: 'Xenova/whisper-base',   // ~80 MB, dengeli (varsayılan)
  small: 'Xenova/whisper-small'  // ~250 MB, Türkçede en iyisi, yavaş CPU'da daha ağır
};
const LANGS = { tr: 'turkish', en: 'english' };

let asr = null, asrModel = null, loading = null, chain = Promise.resolve();

function register(ipcMain, getWin, getSettings, userData) {
  const send = (d) => { const w = getWin(); if (w && !w.isDestroyed()) w.webContents.send('voice-progress', d); };

  async function getASR() {
    const key = MODELS[getSettings().voiceModel] ? getSettings().voiceModel : 'base';
    if (asr && asrModel === key) return asr;
    if (loading) return loading;
    loading = (async () => {
      let tf;
      try { tf = await import('@huggingface/transformers'); }
      catch (e) { const err = new Error('not-installed'); err.code = 'not-installed'; throw err; }
      tf.env.cacheDir = path.join(userData, 'models');
      const files = {};
      send({ status: 'loading', pct: 0 });
      const pipe = await tf.pipeline('automatic-speech-recognition', MODELS[key], {
        dtype: 'q8',
        progress_callback: (p) => {
          if (p.status === 'progress' && p.total) {
            files[p.file] = { l: p.loaded, t: p.total };
            const L = Object.values(files).reduce((a, f) => a + f.l, 0), T = Object.values(files).reduce((a, f) => a + f.t, 0);
            send({ status: 'downloading', pct: Math.round((L / T) * 100) });
          }
        }
      });
      asr = pipe; asrModel = key;
      send({ status: 'ready' });
      return pipe;
    })().finally(() => { loading = null; });
    return loading;
  }

  function toFloat32(a) {
    if (a instanceof Float32Array) return a;
    if (a && a.buffer) return new Float32Array(a.buffer.slice(a.byteOffset, a.byteOffset + a.byteLength));
    return new Float32Array(a);
  }

  ipcMain.handle('voice-warmup', async () => {
    try { await getASR(); return { ok: true }; }
    catch (e) { return { error: e.code || String(e.message || e) }; }
  });

  ipcMain.handle('voice-transcribe', (_e, audio, lang) => {
    // istekleri sıraya al (aynı anda tek ONNX oturumu)
    const job = chain.then(async () => {
      try {
        const a = await getASR();
        const opts = { task: 'transcribe', chunk_length_s: 30, return_timestamps: false };
        if (LANGS[lang]) opts.language = LANGS[lang];          // 'auto' => Whisper dili kendisi seçer
        const out = await a(toFloat32(audio), opts);
        return { text: String((out && out.text) || '').trim() };
      } catch (e) {
        return { error: e.code || String(e.message || e) };
      }
    });
    chain = job.catch(() => {});
    return job;
  });
}

module.exports = { register };
