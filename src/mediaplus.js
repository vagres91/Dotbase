// ================= DotBase · Media+ =================
// Çekim tarihine göre zaman çizelgesi, harita (Places), "Bu gün, X yıl önce" ve kopya bulucu.
// Tarih ve konum fotoğrafın EXIF bilgisinden gelir (Rust library.rs); yoksa dosya tarihi kullanılır.

const photoTime = (x) => { if (x.taken) { const t = Date.parse(x.taken); if (!isNaN(t)) return t; } return x.mtime; };
const photoDate = (x) => new Date(photoTime(x));
const byTaken = (a, b) => photoTime(b) - photoTime(a);

// ---------- Bu gün, X yıl önce ----------
function memories() {
  const now = new Date(), y = now.getFullYear();
  const pick = (range) => S.lib.photos.filter(x => x.type === 'image').filter(x => {
    const d = photoDate(x); if (d.getFullYear() >= y) return false;
    const same = new Date(y, d.getMonth(), d.getDate());
    return Math.abs(same - new Date(y, now.getMonth(), now.getDate())) <= range * 864e5;
  });
  let list = pick(0), label = 'On this day';
  if (!list.length) { list = pick(3); label = 'This week, years ago'; }
  return { label, groups: [...groupBy(list.sort(byTaken), x => photoDate(x).getFullYear())] };
}
function memoriesHTML() {
  const m = memories(); if (!m.groups.length) return '';
  const all = m.groups.flatMap(([, l]) => l);
  S._memList = all;
  let i = 0;
  return `<div class="section-title">${m.label}<small>${all.length} photos</small></div><div class="mem-row">${m.groups.map(([yr, l]) => {
    const yrs = new Date().getFullYear() - yr, start = i; i += l.length;
    const it = l[0];
    return `<div class="mem" data-mem="${start}"><div class="mem-pic" ${NON_NATIVE_IMG.has(it.ext) ? `data-conv="${esc(it.path)}"` : `style="background-image:url('${it.thumb || url(it.path)}')"`}></div>
      <div class="mem-txt"><b>${yrs} year${yrs > 1 ? 's' : ''} ago</b><span>${yr} · ${l.length} photo${l.length > 1 ? 's' : ''}</span></div></div>`;
  }).join('')}</div>`;
}
document.addEventListener('click', (e) => {
  const m = e.target.closest('[data-mem]'); if (!m) return;
  S._photoList = S._memList; openLightbox(+m.dataset.mem);
});

// Yıl atlama çubuğu (All media / Photos / Videos)
function yearJumpHTML(list) {
  const years = [...new Set(list.map(x => photoDate(x).getFullYear()))];
  if (years.length < 2) return '';
  return `<div class="year-jump">${years.map(y => `<button data-year="${y}">${y}</button>`).join('')}</div>`;
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-year]'); if (!b) return;
  const el = document.querySelector(`.month[data-y="${b.dataset.year}"]`);
  if (el) $('#main').scrollTo({ top: el.offsetTop - 70, behavior: 'smooth' });
});

// ---------- Harita ----------
const MAP = { map: null, layer: null, items: [] };
function renderPlaces() {
  const geo = S.lib.photos.filter(x => x.lat != null && x.lon != null);
  const head = `<div class="page-head"><div><div class="eyebrow">Media</div><h1>Places</h1><div class="sub">${geo.length} of ${S.lib.photos.filter(x => x.type === 'image').length} photos have a location</div></div></div>`;
  if (!window.L) return head + `<div class="empty"><h3>Map is not available</h3><p>Run <code>npm install</code> once, then start DotBase again.</p></div>`;
  if (!geo.length) return head + `<div class="empty"><div class="big">${icon('map')}</div><h3>No photos with a location yet</h3><p>Phone photos usually carry GPS data when location is on in the camera app. They appear here automatically.</p></div>`;
  MAP.items = geo;
  setTimeout(mountMap, 0);
  return head + `<div class="map-wrap"><div id="photoMap"></div></div>`;
}
function mountMap() {
  const el = document.getElementById('photoMap'); if (!el || !window.L) return;
  if (MAP.map) { try { MAP.map.remove(); } catch (_) { } MAP.map = null; }
  const light = document.documentElement.dataset.theme === 'light';
  const map = L.map(el, { zoomControl: true, attributionControl: true, worldCopyJump: true, preferCanvas: true });
  L.tileLayer(`https://{s}.basemaps.cartocdn.com/${light ? 'light_all' : 'dark_all'}/{z}/{x}/{y}{r}.png`, {
    maxZoom: 19, subdomains: 'abcd', attribution: '&copy; OpenStreetMap contributors &copy; CARTO'
  }).addTo(map);
  MAP.map = map; MAP.layer = L.layerGroup().addTo(map);
  const b = L.latLngBounds(MAP.items.map(x => [x.lat, x.lon]));
  map.fitBounds(b.pad(0.15), { maxZoom: 13 });
  map.on('zoomend moveend', drawClusters);
  drawClusters();
}
// Basit ızgara kümeleme: ekranda birbirine yakın fotoğraflar tek balonda toplanır
function drawClusters() {
  const map = MAP.map; if (!map || !MAP.layer) return;
  MAP.layer.clearLayers();
  const cells = new Map(), size = 64, bounds = map.getBounds().pad(0.3);
  for (const it of MAP.items) {
    if (!bounds.contains([it.lat, it.lon])) continue;
    const p = map.latLngToLayerPoint([it.lat, it.lon]);
    const k = Math.floor(p.x / size) + ':' + Math.floor(p.y / size);
    let c = cells.get(k); if (!c) cells.set(k, c = { items: [], lat: 0, lon: 0 });
    c.items.push(it); c.lat += it.lat; c.lon += it.lon;
  }
  for (const c of cells.values()) {
    c.items.sort(byTaken);
    const it = c.items[0], n = c.items.length;
    const src = NON_NATIVE_IMG.has(it.ext) ? '' : (it.thumb || url(it.path));
    const icn = L.divIcon({ className: 'map-pin', iconSize: [52, 52], iconAnchor: [26, 26],
      html: `<div class="mp-in" ${src ? `style="background-image:url('${src}')"` : ''}>${n > 1 ? `<b>${n}</b>` : ''}</div>` });
    const m = L.marker([c.lat / n, c.lon / n], { icon: icn }).addTo(MAP.layer);
    m.on('click', () => {
      if (n > 1 && map.getZoom() < 16) {
        const b = L.latLngBounds(c.items.map(x => [x.lat, x.lon]));
        if (b.getNorthEast().distanceTo(b.getSouthWest()) > 30) { map.fitBounds(b.pad(0.3)); return; }
      }
      S._photoList = c.items; openLightbox(0);
    });
  }
}

// ---------- Kopyalar ----------
async function dupesScan() {
  if (!api.mediaDuplicates) return;
  S._dupesBusy = true; render(true);
  try {
    const groups = await api.mediaDuplicates();
    const find = (p) => S.lib.photos.find(x => x.path === p);
    // Önerilen: en eski / en kısa yollu olan kalsın, diğerleri silinmek üzere seçili gelsin
    S._dupes = groups.map(g => g.map(find).filter(Boolean)).filter(g => g.length > 1).map(g => g.sort((a, b) => photoTime(a) - photoTime(b) || a.path.length - b.path.length));
    S._dupeSel = new Set(S._dupes.flatMap(g => g.slice(1).map(x => x.path)));
  } catch (e) { toast('photos', 'Could not scan', String(e)); }
  S._dupesBusy = false; if (S.view === 'photos') render(true);
}
function renderDupes() {
  const head = (sub, btns = '') => `<div class="page-head"><div><div class="eyebrow">Media</div><h1>Duplicates</h1><div class="sub">${sub}</div></div><div class="btn-row">${btns}</div></div>`;
  if (S._dupesBusy) return head('Comparing files…') + `<div class="empty"><div class="spin"></div><p>Files of the same size are compared byte by byte. Large libraries take a moment.</p></div>`;
  if (!S._dupes) return head('Find photos and videos that are stored more than once', `<button class="btn primary" data-act="dupes-scan">${icon('search')}Scan for duplicates</button>`) +
    `<div class="empty"><div class="big">${icon('copy')}</div><h3>Free up space</h3><p>DotBase finds exact copies (same content, any file name or folder). You choose what goes — removed files go to the ${S.os === 'windows' ? 'Recycle Bin' : 'Trash'}, so you can still get them back.</p><button class="btn primary" data-act="dupes-scan">${icon('search')}Scan now</button></div>`;
  if (!S._dupes.length) return head('Nothing found', `<button class="btn" data-act="dupes-scan">${icon('refresh')}Scan again</button>`) + `<div class="empty"><div class="big">${icon('check')}</div><h3>No duplicates</h3><p>Every file in your Media folder is unique.</p></div>`;
  const sel = S._dupeSel, size = S._dupes.flat().filter(x => sel.has(x.path)).reduce((a, x) => a + x.size, 0);
  let idx = 0; const flat = [];
  const html = S._dupes.map(g => `<div class="dupe-group"><div class="dg-head">${g.length} copies · ${fmtSize(g[0].size)} each</div><div class="dg-items">${g.map(it => {
    flat.push(it); const i = idx++, on = sel.has(it.path);
    const pic = it.type === 'image' ? (NON_NATIVE_IMG.has(it.ext) ? `data-conv="${esc(it.path)}"` : `style="background-image:url('${it.thumb || url(it.path)}')"`) : (it.thumb ? `style="background-image:url('${it.thumb}')"` : `data-thumb-bg="${esc(it.path)}"`);
    return `<div class="dg-item ${on ? 'rm' : 'keep'}"><div class="dg-pic bg" ${pic} data-dupe-open="${i}">${it.type === 'video' ? `<span class="vid">${icon('play')}</span>` : ''}</div>
      <div class="dg-meta"><b title="${esc(it.path)}">${esc(it.path.split(/[\\/]/).slice(-2).join('/'))}</b><span>${photoDate(it).toLocaleDateString('en-GB')}</span></div>
      <button class="dg-tog" data-dupe="${esc(it.path)}">${on ? icon('trash') + 'Remove' : icon('check') + 'Keep'}</button></div>`;
  }).join('')}</div></div>`).join('');
  S._dupeFlat = flat;
  return head(`${S._dupes.length} groups · ${sel.size} selected · ${fmtSize(size)} to free`,
    `<button class="btn" data-act="dupes-scan">${icon('refresh')}Scan again</button><button class="btn primary" data-dupes-trash ${sel.size ? '' : 'disabled'}>${icon('trash')}Move ${sel.size} to ${S.os === 'windows' ? 'Recycle Bin' : 'Trash'}</button>`) + html;
}
document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-dupe]');
  if (t) {
    const p = t.dataset.dupe, g = S._dupes.find(g => g.some(x => x.path === p));
    if (S._dupeSel.has(p)) S._dupeSel.delete(p);
    else if (g.filter(x => !S._dupeSel.has(x.path)).length > 1) S._dupeSel.add(p);
    else { toast('photos', 'Keep at least one', 'One copy of every file always stays.'); return; }
    const st = $('#main').scrollTop; render(true); $('#main').scrollTop = st; return;
  }
  const o = e.target.closest('[data-dupe-open]'); if (o) { S._photoList = S._dupeFlat; openLightbox(+o.dataset.dupeOpen); return; }
  if (e.target.closest('[data-dupes-trash]')) {
    const paths = [...S._dupeSel]; if (!paths.length) return;
    if (!(await api.confirm(`Move ${paths.length} files to the ${S.os === 'windows' ? 'Recycle Bin' : 'Trash'}?`))) return;
    try {
      const n = await api.trashFiles(paths);
      toast('photos', 'Cleaned up', `${n} files moved to the ${S.os === 'windows' ? 'Recycle Bin' : 'Trash'}`);
      S.lib.photos = await api.scan('photos'); S._dupes = null; S._dupeSel = new Set(); render();
    } catch (err) { toast('photos', 'Could not remove files', String(err)); }
  }
});
