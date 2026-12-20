// DotBase mini player: shows what the main window is playing and sends commands back.
(() => {
  const T = window.__TAURI__;
  const $ = (id) => document.getElementById(id);
  const emit = (name, payload) => { if (T) T.event.emit(name, payload); };
  const play = '<svg viewBox="0 0 24 24"><polygon points="6 4 20 12 6 20 6 4" style="fill:currentColor"/></svg>';
  const pause = '<svg viewBox="0 0 24 24"><rect x="6" y="4" width="4" height="16" style="fill:currentColor"/><rect x="14" y="4" width="4" height="16" style="fill:currentColor"/></svg>';
  let st = { empty: true };
  const paint = () => {
    $('pp').innerHTML = st.playing ? pause : play;
    $('title').textContent = st.empty ? 'Nothing playing' : st.title;
    $('artist').textContent = st.empty ? 'Play something in DotBase' : (st.artist || 'Unknown artist');
    $('cv').style.backgroundImage = st.cover ? `url("${st.cover}")` : '';
    $('fill').style.width = st.duration ? (st.position / st.duration * 100) + '%' : '0';
    if (st.color) document.documentElement.style.setProperty('--c', st.color);
  };
  paint();
  if (T) {
    T.event.listen('mini-state', (e) => { st = e.payload || { empty: true }; paint(); });
    emit('mini-hello', null);
  }
  $('pp').onclick = () => emit('mini-cmd', 'toggle');
  $('next').onclick = () => emit('mini-cmd', 'next');
  $('prev').onclick = () => emit('mini-cmd', 'prev');
  $('show').onclick = () => emit('mini-cmd', 'show');
  $('bar').onclick = (e) => { const r = e.currentTarget.getBoundingClientRect(); emit('mini-cmd', 'seekpct:' + ((e.clientX - r.left) / r.width).toFixed(4)); };
  $('close').onclick = () => { emit('mini-closed', null); if (T) T.core.invoke('mini_close'); };
  window.addEventListener('beforeunload', () => emit('mini-closed', null));
  document.addEventListener('keydown', (e) => { if (e.code === 'Space') { e.preventDefault(); emit('mini-cmd', 'toggle'); } if (e.key === 'Escape') $('close').click(); });
})();
