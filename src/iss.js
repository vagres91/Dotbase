// ================= DotBase · Star · ISS =================
// Uluslararası Uzay İstasyonu'nun bulunduğun yerden görünür geçişleri.
// Yörünge verisi (TLE) CelesTrak'tan gelir, hesap satellite.js (SGP4) ile çevrimdışı yapılır.

const ISS = { tle: null, err: null, loading: false, showAll: false, reminders: new Map() };
const toRad = (d) => d * Math.PI / 180, toDeg = (r) => r * 180 / Math.PI;
const dir8 = (az) => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(((az % 360) + 360) % 360 / 45) % 8];

async function issLoadTle(force) {
  const saved = S.settings.issTle;
  if (!force && saved && saved.l1 && Date.now() - saved.at < 12 * 3600e3) { ISS.tle = saved; return; }
  ISS.loading = true;
  try {
    if (!api.fetchText) throw new Error('offline');
    const txt = await api.fetchText('https://celestrak.org/NORAD/elements/gp.php?CATNR=25544&FORMAT=TLE');
    const lines = txt.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const l1 = lines.find(l => l.startsWith('1 ')), l2 = lines.find(l => l.startsWith('2 '));
    if (!l1 || !l2) throw new Error('bad data');
    ISS.tle = { l1, l2, at: Date.now() }; ISS.err = null;
    S.settings.issTle = ISS.tle; api.saveSettings({ issTle: ISS.tle });
  } catch (e) {
    ISS.err = String(e.message || e);
    if (saved && saved.l1) ISS.tle = saved;           // eski veriyle devam (birkaç gün doğru kalır)
  }
  ISS.loading = false;
}

function issObserver() { return { latitude: toRad(+S.settings.lat), longitude: toRad(+S.settings.lon), height: 0.05 }; }
function issSunlit(eci, date) {
  // Silindirik gölge: istasyon güneşe dönük taraftaysa ya da Dünya'nın gölge silindiri dışındaysa ışık alır.
  const A = window.Astronomy; if (!A) return true;
  const s = A.GeoVector('Sun', date, true), n = Math.hypot(s.x, s.y, s.z), u = [s.x / n, s.y / n, s.z / n];
  const r = [eci.x, eci.y, eci.z], proj = r[0] * u[0] + r[1] * u[1] + r[2] * u[2];
  if (proj > 0) return true;
  const perp = Math.hypot(r[0] - proj * u[0], r[1] - proj * u[1], r[2] - proj * u[2]);
  return perp > 6371;
}
function issSunAlt(date) {
  const A = window.Astronomy; if (!A) return -90;
  const obs = new A.Observer(+S.settings.lat, +S.settings.lon, 0);
  const eq = A.Equator('Sun', date, obs, true, true);
  return A.Horizon(date, obs, eq.ra, eq.dec, 'normal').altitude;
}
function issLook(satrec, date, obs) {
  const pv = satellite.propagate(satrec, date);
  if (!pv || !pv.position) return null;
  const gmst = satellite.gstime(date);
  const look = satellite.ecfToLookAngles(obs, satellite.eciToEcf(pv.position, gmst));
  return { el: toDeg(look.elevation), az: toDeg(look.azimuth), eci: pv.position, gmst };
}
function issPasses(days = 7) {
  if (!window.satellite || !ISS.tle) return [];
  const satrec = satellite.twoline2satrec(ISS.tle.l1, ISS.tle.l2), obs = issObserver();
  const out = []; let cur = null;
  const start = Date.now(), end = start + days * 864e5, step = 20e3;
  for (let t = start; t < end; t += step) {
    const d = new Date(t), l = issLook(satrec, d, obs); if (!l) continue;
    if (l.el > 0) {
      if (!cur) cur = { start: d, startAz: l.az, max: l.el, maxAt: d, maxAz: l.az, visible: false, visStart: null, visEnd: null };
      if (l.el > cur.max) { cur.max = l.el; cur.maxAt = d; cur.maxAz = l.az; }
      // Görünür: gökyüzü yeterince karanlık ve istasyon güneş ışığında
      if (l.el > 8 && issSunAlt(d) < -6 && issSunlit(l.eci, d)) { cur.visible = true; cur.visStart = cur.visStart || d; cur.visEnd = d; cur.visStartAz = cur.visStartAz ?? l.az; cur.visEndAz = l.az; }
      cur.end = d; cur.endAz = l.az;
    } else if (cur) { if (cur.max >= 10) out.push(cur); cur = null; }
  }
  return out;
}
function issNow() {
  if (!window.satellite || !ISS.tle) return null;
  const satrec = satellite.twoline2satrec(ISS.tle.l1, ISS.tle.l2), d = new Date();
  const pv = satellite.propagate(satrec, d); if (!pv || !pv.position) return null;
  const g = satellite.eciToGeodetic(pv.position, satellite.gstime(d));
  const v = pv.velocity, speed = Math.hypot(v.x, v.y, v.z) * 3600;
  const look = issLook(satrec, d, issObserver());
  return { lat: toDeg(g.latitude), lon: toDeg(g.longitude), alt: g.height, speed, el: look ? look.el : -90, sunlit: issSunlit(pv.position, d) };
}

function renderISS() {
  const head = `<div class="page-head"><div><div class="eyebrow">Star</div><h1>Space Station</h1><div class="sub">When the ISS flies over ${esc(S.settings.city || 'you')} — it looks like a bright, steady star crossing the sky in a few minutes.</div></div>
    <button class="btn" data-iss="refresh">${icon('refresh')}Refresh</button></div>`;
  if (!window.satellite) return head + `<div class="empty"><h3>Satellite library missing</h3><p>Run <code>npm install</code> once, then start DotBase again.</p></div>`;
  if (!ISS.tle) {
    if (!ISS.loading && !ISS.err) issLoadTle().then(() => { if (S.view === 'star' && S.tab.star === 'iss') render(true); });
    return head + (ISS.err ? `<div class="empty"><h3>Could not load the orbit data</h3><p>Check your internet connection. (${esc(ISS.err)})</p><button class="btn" data-iss="refresh">Try again</button></div>` : `<div class="star-loading">${icon('satellite')}<span>Loading the orbit…</span></div>`);
  }
  const all = issPasses(10), vis = all.filter(p => p.visible), list = ISS.showAll ? all : vis;
  const now = issNow();
  const fmtT = (d) => d.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
  const fmtD = (d) => { const t = new Date(); t.setHours(0, 0, 0, 0); const k = Math.floor((d - t) / 864e5); return k === 0 ? 'Tonight' : k === 1 ? 'Tomorrow' : d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }); };
  const brightness = (m) => m >= 60 ? 'Very bright' : m >= 35 ? 'Bright' : m >= 20 ? 'Good' : 'Low';
  const next = vis[0];
  const nowCard = now ? `<div class="iss-now"><div><span>Right now</span><b>${now.lat >= 0 ? now.lat.toFixed(1) + '° N' : (-now.lat).toFixed(1) + '° S'}, ${now.lon >= 0 ? now.lon.toFixed(1) + '° E' : (-now.lon).toFixed(1) + '° W'}</b></div>
    <div><span>Altitude</span><b>${Math.round(now.alt)} km</b></div><div><span>Speed</span><b>${Math.round(now.speed).toLocaleString('tr-TR')} km/h</b></div>
    <div><span>From you</span><b>${now.el > 0 ? `Above the horizon (${Math.round(now.el)}°)` : 'Below the horizon'}</b></div></div>` : '';
  const hero = next ? `<div class="iss-hero"><div class="ih-ic">${icon('satellite')}</div><div class="ih-txt"><div class="eyebrow">Next visible pass</div>
      <h2>${fmtD(next.visStart)} at ${fmtT(next.visStart)}</h2><p>Look <b>${dir8(next.visStartAz)}</b> · rises to <b>${Math.round(next.max)}°</b> · sets <b>${dir8(next.visEndAz)}</b> · about ${Math.max(1, Math.round((next.visEnd - next.visStart) / 60000))} min · ${brightness(next.max)}</p></div>
      <button class="btn ${ISS.reminders.has(+next.visStart) ? '' : 'primary'}" data-iss-remind="${+next.visStart}">${icon('clock')}${ISS.reminders.has(+next.visStart) ? 'Reminder set' : 'Remind me'}</button></div>`
    : `<div class="iss-hero none"><div class="ih-ic">${icon('satellite')}</div><div class="ih-txt"><h2>No visible passes in the next 10 days</h2><p>The ISS is up there, but passes now happen in daylight or while it's in Earth's shadow. This changes every few weeks.</p></div></div>`;
  return head + hero + nowCard +
    `<div class="section-title">${ISS.showAll ? 'All passes' : 'Visible passes'}<small>${list.length} in 10 days</small><div class="seg"><button data-iss="vis" class="${ISS.showAll ? '' : 'on'}">Visible</button><button data-iss="all" class="${ISS.showAll ? 'on' : ''}">All</button></div></div>
    <div class="iss-list">${list.map(p => {
      const s = p.visible ? p.visStart : p.start, e = p.visible ? p.visEnd : p.end;
      return `<div class="iss-row ${p.visible ? 'vis' : ''}"><div class="ir-d"><b>${fmtD(s)}</b><span>${fmtT(s)} – ${fmtT(e)}</span></div>
        <div class="ir-path"><span>${dir8(p.visible ? p.visStartAz : p.startAz)}</span><i style="--h:${Math.min(100, p.max / 90 * 100)}%"></i><span>${dir8(p.visible ? p.visEndAz : p.endAz)}</span></div>
        <div class="ir-max"><b>${Math.round(p.max)}°</b><span>max height</span></div><div class="ir-tag">${p.visible ? brightness(p.max) : 'Not visible'}</div></div>`;
    }).join('') || '<div class="empty" style="padding:24px"><p>Nothing to show.</p></div>'}</div>
    <div class="credits">Orbit data: CelesTrak (updated ${new Date(ISS.tle.at).toLocaleString('tr-TR')}). Times are for ${esc(S.settings.city || 'your location')} (${(+S.settings.lat).toFixed(2)}, ${(+S.settings.lon).toFixed(2)}). Heights are degrees above the horizon: 90° is straight overhead.</div>`;
}
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-iss]');
  if (b) {
    const k = b.dataset.iss;
    if (k === 'refresh') { ISS.tle = null; ISS.err = null; render(true); await issLoadTle(true); }
    if (k === 'all') ISS.showAll = true; if (k === 'vis') ISS.showAll = false;
    render(true); return;
  }
  const r = e.target.closest('[data-iss-remind]');
  if (r) {
    const at = +r.dataset.issRemind;
    if (ISS.reminders.has(at)) return;
    const wait = at - 5 * 60e3 - Date.now();
    ISS.reminders.set(at, setTimeout(() => { beep(3); toast('star', 'ISS in 5 minutes', 'Head outside and look up!'); ISS.reminders.delete(at); }, Math.max(1000, wait)));
    toast('star', 'Reminder set', 'DotBase will remind you 5 minutes before (keep it open or in the tray).');
    render(true);
  }
});
