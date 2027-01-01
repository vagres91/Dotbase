// ================= DB Map =================
// An offline map of Turkey from DotOS Server (turkey.pmtiles, OpenStreetMap data in the
// Protomaps format), drawn with MapLibre. The file is read through DotBase's local server
// (maps.rs): the copy on this device if it was downloaded (for hikes), otherwise straight
// from the phone, at home or over Tailscale. Pins are kept in DotOS Server's `places`
// collection, so they show on every DotBase. Fonts and icons ship inside the app.
const MapView = (() => {
  const FILE = 'turkey.pmtiles';
  const OSM = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a>';
  const M = { map: null, info: null, pins: [], markers: [], protocol: false, dl: null, started: false, flyTo: null };
  let C = null, root = null;
  const A = () => window.dotbase || {};
  const tr = () => document.documentElement.lang === 'tr';
  const T = (en, t) => (tr() ? t : en);
  const fmtBytes = (n) => (!n ? '' : n > 1e9 ? (n / 1e9).toFixed(2) + ' GB' : n > 1e6 ? (n / 1e6).toFixed(0) + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' KB');
  const fmtDate = (d) => { if (!d) return ''; const x = typeof d === 'number' ? new Date(d < 1e12 ? d * 1000 : d) : new Date(d); return isNaN(x) ? String(d) : x.toLocaleDateString(tr() ? 'tr-TR' : undefined, { day: 'numeric', month: 'short', year: 'numeric' }); };
  const newId = () => 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  function start() {
    if (M.started || !A().onEvent) return;
    M.started = true;
    A().onEvent('map-progress', (d) => { M.dl = d; paintDownload(); });
    A().onEvent('map-done', async (d) => {
      M.dl = null;
      if (d && !d.ok && d.error && d.error !== 'Stopped') toast('map', T('Map download stopped', 'Harita indirmesi durdu'), d.error);
      if (d && d.ok) toast('map', T('Map downloaded', 'Harita indirildi'), T('DB Map now works without internet.', 'DB Map artık internetsiz çalışır.'));
      await refreshInfo();
      if (S.view === 'map') rerender();
    });
    A().onEvent('dotos-items', async (d) => { if (d && d.coll === 'places') { await loadPins(); if (S.view === 'map') { if (S.tab.map === 'map') drawPins(); else rerender(); } } });
    loadPins().then(() => { if (S.view === 'map') renderSidebarIf(); });
  }
  async function loadPins() { try { M.pins = (await A().dotosItems('places')).filter((p) => p.type !== 'track'); } catch { M.pins = []; } }
  async function refreshInfo() { try { M.info = await A().mapInfo(FILE); } catch (e) { M.info = { error: String(e) }; } return M.info; }
  const rerender = () => { if (root && root.isConnected) renderView(S.tab.map, root, C); };

  function tabs() { return [['map', T('Map', 'Harita'), 'map'], ['pins', T('Pins', 'İşaretler'), 'pin'], ['offline', T('Offline map', 'Çevrimdışı harita'), 'download']]; }
  function counts() { return { pins: M.pins.length || null }; }
  function homeCount() { return M.pins.length ? `${T('Turkey', 'Türkiye')} · ${M.pins.length} ${T('pins', 'işaret')}` : T('Turkey, offline', 'Türkiye, çevrimdışı'); }
  function sideFoot() {
    const i = M.info || {};
    const where = i.local ? T('On this device', 'Bu cihazda') : i.online ? T('From DotOS Server', 'DotOS Server\'dan') : T('Not reachable', 'Ulaşılamıyor');
    return `<div class="live"><span class="dot" style="${i.local || i.online ? '' : 'background:#e5484d;animation:none'}"></span><span class="path">${esc(where)}</span></div>`;
  }
  function bindSidebar() {}
  function setContext(ctx) { C = ctx; }

  function stop() { if (M.map) { try { M.map.remove(); } catch { } M.map = null; M.markers = []; } }

  async function renderView(tab, el, ctx) {
    C = ctx || C; root = el; start();
    stop();
    if (tab === 'pins') return renderPins();
    if (tab === 'offline') { el.innerHTML = `<div class="dbm-page"><h2>${T('Offline map', 'Çevrimdışı harita')}</h2><div class="dbm-card" id="dbmDl"><div class="hint">${T('Checking…', 'Bakılıyor…')}</div></div></div>`; await refreshInfo(); return paintDownload(); }
    el.innerHTML = `<div class="dbm-wrap"><div id="dbmMap" class="dbm-map"></div><div class="dbm-msg" id="dbmMsg" hidden></div></div>`;
    fit();
    const info = await refreshInfo();
    if (!root.isConnected || S.tab.map !== 'map') return;
    renderSidebarIf();
    if (!info.local && !info.online) {
      $('#dbmMsg', el).hidden = false;
      $('#dbmMsg', el).innerHTML = `<div class="big">${icon('map')}</div><h3>${T('Map unreachable', 'Haritaya ulaşılamıyor')}</h3>
        <p>${T('DotOS Server does not answer (home Wi-Fi or Tailscale), and the map is not downloaded on this device. At home, open Offline map and download it once: then it works anywhere.', 'DotOS Server cevap vermiyor (ev Wi-Fi\'ı ya da Tailscale), harita da bu cihaza indirilmemiş. Evdeyken Çevrimdışı harita\'dan bir kez indir, sonra her yerde çalışır.')}</p>
        <button class="btn" data-dbm-retry>${icon('refresh')}${T('Try again', 'Tekrar dene')}</button>`;
      $('[data-dbm-retry]', el).onclick = () => rerender();
      return;
    }
    draw();
  }

  // The map fills the space between the top bar and the player.
  function fit() {
    const w = $('.dbm-wrap', root); if (!w) return;
    // Bars fixed at the bottom (the player, the iPhone's tab bar) take their part of the screen.
    let bottom = 0;
    for (const b of document.querySelectorAll('#player, .player, #sidebar, .bottom-nav')) {
      const r = b.getBoundingClientRect(), pos = getComputedStyle(b).position;
      if (r.height && (pos === 'fixed' || pos === 'sticky') && r.top > window.innerHeight / 2) bottom = Math.max(bottom, window.innerHeight - r.top);
    }
    const h = Math.max(320, window.innerHeight - w.getBoundingClientRect().top - bottom - 24);
    w.style.height = h + 'px';
    if (M.map) M.map.resize();
  }
  window.addEventListener('resize', () => { if (S.view === 'map' && S.tab.map === 'map') fit(); });

  function style() {
    const assets = new URL('map-assets/', location.href).href;
    const layers = basemaps.layers('protomaps', basemaps.namedFlavor('dark'), { lang: tr() ? 'tr' : 'en' });
    return {
      version: 8,
      glyphs: assets + 'fonts/{fontstack}/{range}.pbf',
      sprite: assets + 'sprites/dark',
      sources: { protomaps: { type: 'vector', url: 'pmtiles://' + A().mapUrl(FILE), attribution: OSM } },
      layers
    };
  }

  function draw() {
    if (typeof maplibregl === 'undefined') { $('#dbmMap', root).innerHTML = '<div class="hint">MapLibre is missing.</div>'; return; }
    if (!M.protocol) { maplibregl.setWorkerUrl(new URL('vendor/maplibre-gl-worker.js', location.href).href); maplibregl.addProtocol('pmtiles', new pmtiles.Protocol().tile); M.protocol = true; }
    let view = null; try { view = JSON.parse(localStorage.getItem('dbm.view') || 'null'); } catch { }
    const map = new maplibregl.Map({
      container: $('#dbmMap', root), style: style(),
      center: view ? view.c : [35.2, 39.0], zoom: view ? view.z : 5.2, bearing: view ? view.b || 0 : 0,
      attributionControl: false, dragRotate: true, pitchWithRotate: false
    });
    M.map = map;
    map.addControl(new maplibregl.AttributionControl({ compact: false }), 'bottom-right');
    map.addControl(new maplibregl.NavigationControl({ showCompass: true, showZoom: true, visualizePitch: false }), 'top-right');
    map.addControl(new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: true }, trackUserLocation: true, showAccuracyCircle: true }), 'top-right');
    map.addControl(new maplibregl.ScaleControl({ maxWidth: 120, unit: 'metric' }), 'bottom-left');
    map.on('moveend', () => { const c = map.getCenter(); try { localStorage.setItem('dbm.view', JSON.stringify({ c: [c.lng, c.lat], z: map.getZoom(), b: map.getBearing() })); } catch { } });
    map.on('error', (e) => console.warn('map', e && e.error));
    bindLongPress(map);
    map.on('load', () => {
      drawPins();
      if (M.flyTo) { map.flyTo({ center: M.flyTo, zoom: Math.max(map.getZoom(), 14) }); M.flyTo = null; }
    });
    const hint = document.createElement('div'); hint.className = 'dbm-hint';
    hint.textContent = IOS ? T('Hold your finger on the map to drop a pin', 'İşaret bırakmak için haritaya basılı tut') : T('Right-click or hold to drop a pin', 'İşaret bırakmak için sağ tıkla ya da basılı tut');
    $('.dbm-wrap', root).appendChild(hint); setTimeout(() => hint.classList.add('gone'), 4000);
  }

  // A long press (or a right click) drops a pin there.
  function bindLongPress(map) {
    let timer = null, start = null;
    const cancel = () => { clearTimeout(timer); timer = null; };
    const begin = (e) => {
      if (e.originalEvent && e.originalEvent.touches && e.originalEvent.touches.length > 1) return cancel();
      start = e.point; cancel();
      timer = setTimeout(() => { timer = null; askPin(e.lngLat); }, 600);
    };
    map.on('touchstart', begin); map.on('mousedown', (e) => { if (e.originalEvent.button === 0) begin(e); });
    map.on('touchmove', (e) => { if (start && Math.hypot(e.point.x - start.x, e.point.y - start.y) > 8) cancel(); });
    map.on('mousemove', (e) => { if (timer && start && Math.hypot(e.point.x - start.x, e.point.y - start.y) > 6) cancel(); });
    ['touchend', 'touchcancel', 'mouseup', 'dragstart', 'zoomstart', 'rotatestart'].forEach((ev) => map.on(ev, cancel));
    map.on('contextmenu', (e) => { cancel(); askPin(e.lngLat); });
  }

  function askPin(ll) {
    if (!M.map) return;
    const box = document.createElement('div'); box.className = 'dbm-ask';
    box.innerHTML = `<b>${T('New pin', 'Yeni işaret')}</b><small>${ll.lat.toFixed(5)}, ${ll.lng.toFixed(5)}</small>
      <input placeholder="${T('Name (optional)', 'Ad (isteğe bağlı)')}" maxlength="80">
      <div class="row"><button class="btn" data-x>${T('Cancel', 'Vazgeç')}</button><button class="btn primary" data-ok>${icon('pin')}${T('Save', 'Kaydet')}</button></div>`;
    const pop = new maplibregl.Popup({ closeOnClick: true, maxWidth: '260px', className: 'dbm-pop' }).setLngLat(ll).setDOMContent(box).addTo(M.map);
    const inp = $('input', box); setTimeout(() => inp.focus(), 50);
    const save = async () => {
      const pin = { type: 'pin', name: inp.value.trim() || T('Pin', 'İşaret'), lat: +ll.lat.toFixed(6), lon: +ll.lng.toFixed(6), note: '' };
      pop.remove();
      try { await A().dotosPut('places', newId(), pin); await loadPins(); drawPins(); renderSidebarIf(); } catch (e) { toast('map', T('Could not save the pin', 'İşaret kaydedilemedi'), String(e)); }
    };
    $('[data-ok]', box).onclick = save; $('[data-x]', box).onclick = () => pop.remove();
    inp.onkeydown = (e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') pop.remove(); };
  }

  function drawPins() {
    if (!M.map) return;
    M.markers.forEach((m) => m.remove()); M.markers = [];
    for (const p of M.pins) {
      if (!isFinite(p.lat) || !isFinite(p.lon)) continue;
      const el = document.createElement('div'); el.className = 'dbm-pin'; el.innerHTML = icon('pin');
      const box = document.createElement('div'); box.className = 'dbm-ask';
      box.innerHTML = `<b>${esc(p.name || T('Pin', 'İşaret'))}</b><small>${(+p.lat).toFixed(5)}, ${(+p.lon).toFixed(5)}${p.at ? ' · ' + fmtDate(p.at) : ''}</small>
        <div class="row"><button class="btn" data-copy>${T('Copy', 'Kopyala')}</button><button class="btn danger" data-del>${icon('trash')}${T('Delete', 'Sil')}</button></div>`;
      const pop = new maplibregl.Popup({ offset: 22, maxWidth: '260px', className: 'dbm-pop' }).setDOMContent(box);
      $('[data-copy]', box).onclick = () => { navigator.clipboard && navigator.clipboard.writeText(`${p.lat}, ${p.lon}`); pop.remove(); };
      $('[data-del]', box).onclick = async () => { pop.remove(); await removePin(p.id); };
      M.markers.push(new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat([p.lon, p.lat]).setPopup(pop).addTo(M.map));
    }
  }
  async function removePin(id) {
    try { await A().dotosRemove('places', id); } catch (e) { return toast('map', T('Could not delete', 'Silinemedi'), String(e)); }
    await loadPins(); if (S.tab.map === 'map') drawPins(); else rerender(); renderSidebarIf();
  }

  function renderPins() {
    const list = M.pins;
    root.innerHTML = `<div class="dbm-page"><h2>${T('Pins', 'İşaretler')}</h2>
      ${list.length ? `<div class="dbm-list">${list.map((p) => `<div class="dbm-row"><span class="dbm-ic">${icon('pin')}</span>
        <div class="dbm-txt"><b>${esc(p.name || T('Pin', 'İşaret'))}</b><span>${(+p.lat).toFixed(5)}, ${(+p.lon).toFixed(5)}${p.at ? ' · ' + fmtDate(p.at) : ''}</span></div>
        <button class="btn" data-show="${esc(p.id)}">${icon('map')}${T('Show', 'Göster')}</button><button class="icon-btn" data-del="${esc(p.id)}" title="${T('Delete', 'Sil')}">${icon('trash')}</button></div>`).join('')}</div>`
        : `<div class="empty"><div class="big">${icon('pin')}</div><h3>${T('No pins yet', 'Henüz işaret yok')}</h3><p>${T('Hold your finger (or right-click) on the map to drop one. Pins are kept on DotOS Server and show on every DotBase.', 'Haritada bir yere basılı tut (ya da sağ tıkla). İşaretler DotOS Server\'da tutulur ve her DotBase\'de görünür.')}</p></div>`}</div>`;
    $$('[data-show]', root).forEach((b) => b.onclick = () => { const p = M.pins.find((x) => x.id === b.dataset.show); if (!p) return; M.flyTo = [p.lon, p.lat]; S.tab.map = 'map'; render(); });
    $$('[data-del]', root).forEach((b) => b.onclick = () => removePin(b.dataset.del));
  }

  // Offline map: the phone's copy, this device's copy, download / update / delete.
  function paintDownload() {
    const box = root && root.isConnected ? $('#dbmDl', root) : null; if (!box) return;
    const i = M.info || {}, remote = (i.remote || []).find((f) => f.name === FILE), local = i.local, dl = M.dl || i.download;
    const newer = remote && local && ((remote.size && remote.size !== local.size) || (remote.date && new Date(typeof remote.date === 'number' && remote.date < 1e12 ? remote.date * 1000 : remote.date) > new Date(local.at)));
    const pct = dl && dl.total ? Math.floor((dl.got / dl.total) * 100) : 0;
    box.innerHTML = `<div class="dbm-dl-head"><span class="dbm-ic big">${icon('map')}</span><div><b>${T('Turkey', 'Türkiye')}</b><span>OpenStreetMap · Protomaps · ${FILE}</span></div></div>
      <div class="dbm-kv"><span>${T('On DotOS Server', 'DotOS Server\'da')}</span><b>${remote ? `${fmtBytes(remote.size) || '?'}${remote.date ? ' · ' + fmtDate(remote.date) : ''}` : i.online ? T('Not ready on the phone yet', 'Telefonda henüz hazır değil') : T('Not reachable now', 'Şu an ulaşılamıyor')}</b></div>
      <div class="dbm-kv"><span>${T('On this device', 'Bu cihazda')}</span><b>${local ? `${fmtBytes(local.size)} · ${fmtDate(local.at)}` : T('Not downloaded', 'İndirilmedi')}</b></div>
      ${dl ? `<div class="dbm-bar"><i style="width:${pct}%"></i></div><div class="hint">${fmtBytes(dl.got)}${dl.total ? ' / ' + fmtBytes(dl.total) + ` · ${pct}%` : ''}</div>
        <div class="row"><button class="btn" data-stop>${icon('x')}${T('Stop', 'Durdur')}</button></div>`
      : `<div class="row">${remote ? `<button class="btn primary" data-get>${icon('download')}${local ? (newer ? T('Update', 'Güncelle') : T('Download again', 'Yeniden indir')) : T('Download', 'İndir')}${remote.size ? ` (${fmtBytes(remote.size)})` : ''}</button>` : ''}
        ${local || i.part ? `<button class="btn danger" data-del>${icon('trash')}${T('Delete from this device', 'Bu cihazdan sil')}</button>` : ''}
        <button class="btn" data-re>${icon('refresh')}${T('Check again', 'Tekrar kontrol et')}</button></div>
        ${i.part && !local ? `<div class="hint">${T('A stopped download continues where it stopped', 'Yarım kalan indirme kaldığı yerden devam eder')} (${fmtBytes(i.part)}).</div>` : ''}
        ${newer ? `<div class="hint">${T('A newer map is on the phone.', 'Telefonda daha yeni bir harita var.')}</div>` : ''}`}
      <div class="hint">${T('Downloaded, the map works with no internet and no Wi-Fi, for hikes. Without it, DB Map reads the map from DotOS Server at home or over Tailscale.', 'İndirilince harita internetsiz ve Wi-Fi\'sız çalışır, yürüyüşler için. İndirmeden de DB Map haritayı evde ya da Tailscale üzerinden DotOS Server\'dan okur.')}</div>
      <div class="hint">${OSM}</div>`;
    const b = (sel, fn) => { const x = $(sel, box); if (x) x.onclick = fn; };
    b('[data-get]', async () => {
      if (local && !(await A().confirm(T('Download the map again? The copy on this device is replaced when it finishes.', 'Harita yeniden indirilsin mi? Bitince bu cihazdaki kopyanın yerini alır.')))) return;
      try { await A().mapDownload(FILE); M.dl = { name: FILE, got: i.part || 0, total: remote.size || 0 }; paintDownload(); } catch (e) { toast('map', T('Could not download', 'İndirilemedi'), String(e)); }
    });
    b('[data-stop]', () => A().mapCancel());
    b('[data-del]', async () => {
      if (!(await A().confirm(T('Delete the map from this device? DB Map then reads it from DotOS Server.', 'Harita bu cihazdan silinsin mi? DB Map sonra onu DotOS Server\'dan okur.')))) return;
      try { await A().mapDelete(FILE); } catch (e) { toast('map', T('Could not delete', 'Silinemedi'), String(e)); }
      await refreshInfo(); paintDownload(); renderSidebarIf();
    });
    b('[data-re]', async () => { box.style.opacity = .6; await refreshInfo(); box.style.opacity = 1; paintDownload(); renderSidebarIf(); });
  }

  return { tabs, counts, homeCount, sideFoot, bindSidebar, render: renderView, setContext, stop, start };
})();
