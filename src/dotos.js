// ================= DotOS Server (Settings) =================
// The home server (the Android phone running DotOS Server) keeps DotBase's shared library:
// Edu's YouTube lists, Link's pages and the IPTV lists. dotos.rs syncs on its own every
// 90 seconds; this card turns it on or off, sets the address and shows the last sync.
const DotOS = (() => {
  const tr = () => document.documentElement.lang === 'tr';
  const T = (en, trText) => (tr() ? trText : en);
  const available = () => !!(window.dotbase && window.dotbase.dotosStatus);

  function html() {
    if (!available()) return '';
    const s = S.settings;
    const on = s.dotosOn !== false;
    return `<div class="st-section">${icon('cloud')}DotOS Server</div>
      <div class="field" id="dosBox"><div class="st-row"><div><b>${T('Sync with DotOS Server', 'DotOS Server ile eşitle')}</b>
        <span>${T('Edu YouTube lists and flashcards, Link pages, IPTV lists, music favorites and playlists, where each film or episode was left, map pins, Wiki favorites and shared settings (theme, city, subtitles, equalizer…) are kept on the home server, so every DotBase has the same ones. Secret pages, folders and this device\'s volume never go there.',
                  'Edu YouTube listeleri ve kartları, Link sayfaları, IPTV listeleri, müzik favorileri ve çalma listeleri, film ve bölümlerde kalınan yer, harita pinleri, Wiki favorileri ve ortak ayarlar (tema, şehir, altyazı, ekolayzer…) evdeki sunucuda tutulur, böylece her DotBase\'de aynıları olur. Gizli sayfalar, klasörler ve bu cihazın ses seviyesi oraya hiç gitmez.')}</span></div>
        <button class="switch ${on ? 'on' : ''}" id="dosOn" type="button"><i></i></button></div>
        <div id="dosMore" ${on ? '' : 'hidden'}>
          <div class="row" style="margin-top:10px"><input id="dosUrl" value="${esc(s.dotosUrl || '')}" placeholder="192.168.1.62:8080" autocomplete="off" spellcheck="false">
            <button class="btn" id="dosNow" type="button" style="white-space:nowrap">${icon('refresh')}${T('Sync now', 'Şimdi eşitle')}</button></div>
          <div class="hint">${T('Empty means the phone at home (192.168.1.62:8080). Away from home, its Tailscale address works the same way.',
                                'Boş bırakırsan evdeki telefon kullanılır (192.168.1.62:8080). Ev dışında telefonun Tailscale adresi de aynı şekilde çalışır.')}</div>
          <div class="st-status" id="dosStatus"></div>
        </div></div>`;
  }

  const part = (name, r) => (r ? `${name} ${r.in}↓ ${r.out}↑` : '');
  function statusText(last) {
    if (!last) return ['', T('Not synced yet in this window.', 'Bu pencerede henüz eşitlenmedi.')];
    const at = new Date(last.at).toLocaleTimeString(tr() ? 'tr-TR' : undefined, { hour: '2-digit', minute: '2-digit' });
    if (last.error) return ['warn', `${at} · ${last.error}`];
    const sum = (...rs) => rs.filter(Boolean).reduce((a, r) => (a ? { in: a.in + r.in, out: a.out + r.out } : { ...r }), null);
    const parts = [part('YouTube', last.youtube), part('Link', last.link), part('IPTV', last.iptv),
      part(T('Music', 'Müzik'), sum(last.music_fav, last.music_playlist)), part(T('Watching', 'İzleme'), last.progress),
      part(T('Map', 'Harita'), last.places), part('Wiki', sum(last.wiki_bookmarks, last.wiki_history)), part(T('Settings', 'Ayarlar'), last.settings)].filter(Boolean).join(' · ');
    const errs = Object.entries(last.errors || {}).map(([k, v]) => `${k}: ${v}`).join(' · ');
    return [errs ? 'warn' : 'ok', `${T('Synced', 'Eşitlendi')} ${at}${parts ? ' · ' + parts : ''}${errs ? ' · ' + errs : ''}`];
  }

  // Returns what Save keeps (dotosOn, dotosUrl).
  function bind(bg) {
    const box = $('#dosBox', bg);
    if (!box) return () => ({});
    let on = S.settings.dotosOn !== false;
    const urlIn = $('#dosUrl', box), stEl = $('#dosStatus', box);
    const paint = (last, running) => {
      if (!stEl.isConnected) return;
      const [cls, txt] = running ? ['', T('Syncing…', 'Eşitleniyor…')] : statusText(last);
      stEl.className = 'st-status ' + cls; stEl.textContent = txt;
    };
    const values = () => ({ dotosOn: on, dotosUrl: urlIn.value.trim() });
    $('#dosOn', box).onclick = () => { on = !on; $('#dosOn', box).classList.toggle('on', on); $('#dosMore', box).hidden = !on; };
    $('#dosNow', box).onclick = async () => {
      const btn = $('#dosNow', box);
      btn.disabled = true; paint(null, true);
      try {
        if (urlIn.value.trim()) await window.dotbase.dotosCheck(urlIn.value.trim());
        S.settings = await api.saveSettings(values());
        paint(await window.dotbase.dotosSyncNow());
      } catch (e) { stEl.className = 'st-status warn'; stEl.textContent = String(e); }
      btn.disabled = false;
    };
    window.dotbase.dotosStatus().then((st) => paint(st.last, st.running)).catch(() => {});
    return values;
  }

  // Lists that came in from the server show up without reopening the page.
  if (available() && window.dotbase.onEvent) {
    window.dotbase.onEvent('iptv-changed', async () => {
      if (typeof IptvView === 'undefined' || !IptvView.reload) return;
      await IptvView.reload();
      if (S.view === 'tv' || S.view === 'home' || S.view === 'iptv') render();
    });
    // Music favorites, playlists, where each video was left and shared settings came in.
    window.dotbase.onEvent('dotos-state', (d) => {
      if (!d || typeof S === 'undefined') return;
      const theme = S.settings.theme;
      if (d.settings) Object.assign(S.settings, d.settings);
      if (Array.isArray(d.playlists)) S.playlists = d.playlists;
      if (d.progress && typeof d.progress === 'object') S.progress = d.progress;
      if (S.settings.theme !== theme && typeof applyTheme === 'function') applyTheme(S.settings.theme);
      if (S.view === 'settings') return;   // don't pull the form out from under the person
      const main = document.querySelector('#main'), st = main ? main.scrollTop : 0;
      if (S.view !== 'home' && !S.detail) render(); else if (typeof renderSidebar === 'function') renderSidebar();
      if (main) main.scrollTop = st;
    });
  }

  return { html, bind };
})();
