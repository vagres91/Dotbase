// ================= DotBase Star =================
// Veri kaynakları:
//  - Open-Meteo (bulut örtüsü, nem, rüzgar)      — anahtar gerekmez
//  - 7Timer! ASTRO (seeing, transparency)         — anahtar gerekmez
//  - Spaceflight News API v4 (uzay haberleri)     — anahtar gerekmez
//  - lightpollutionmap.info QueryRaster          — ücretsiz anahtar ister (ayarlardan)
//  - astronomy-engine (gezegen/ay/yıldız konumları) — çevrimdışı hesap
const StarView = (() => {
  const A = window.Astronomy;
  let cache = { key: '', at: 0, weather: null, astro: null, news: null, lp: null, err: {} };
  let tickTimer = null;

  const BRIGHT = [
    ['Sirius', 6.752, -16.716, -1.46], ['Canopus', 6.399, -52.696, -0.74], ['Arcturus', 14.261, 19.182, -0.05], ['Vega', 18.616, 38.784, 0.03],
    ['Capella', 5.278, 45.998, 0.08], ['Rigel', 5.242, -8.202, 0.13], ['Procyon', 7.655, 5.225, 0.34], ['Betelgeuse', 5.919, 7.407, 0.5],
    ['Achernar', 1.629, -57.237, 0.46], ['Altair', 19.846, 8.868, 0.77], ['Aldebaran', 4.599, 16.509, 0.85], ['Antares', 16.49, -26.432, 1.09],
    ['Spica', 13.42, -11.161, 0.97], ['Pollux', 7.755, 28.026, 1.14], ['Fomalhaut', 22.961, -29.622, 1.16], ['Deneb', 20.69, 45.28, 1.25],
    ['Regulus', 10.14, 11.967, 1.35], ['Castor', 7.577, 31.888, 1.58], ['Bellatrix', 5.419, 6.35, 1.64], ['Elnath', 5.438, 28.608, 1.65],
    ['Alnilam', 5.604, -1.202, 1.69], ['Alnitak', 5.679, -1.943, 1.77], ['Mintaka', 5.533, -0.299, 2.23], ['Saiph', 5.796, -9.67, 2.06],
    ['Alioth', 12.9, 55.96, 1.77], ['Dubhe', 11.062, 61.751, 1.79], ['Merak', 11.031, 56.382, 2.37], ['Phecda', 11.897, 53.695, 2.44],
    ['Megrez', 12.257, 57.033, 3.31], ['Mizar', 13.399, 54.925, 2.23], ['Alkaid', 13.792, 49.313, 1.86], ['Polaris', 2.53, 89.264, 1.98],
    ['Schedar', 0.675, 56.537, 2.24], ['Caph', 0.153, 59.15, 2.28], ['Navi', 0.945, 60.717, 2.15], ['Ruchbah', 1.43, 60.235, 2.68], ['Segin', 1.907, 63.67, 3.35],
    ['Mirfak', 3.405, 49.861, 1.79], ['Algol', 3.136, 40.956, 2.1], ['Hamal', 2.12, 23.462, 2.0], ['Alpheratz', 0.14, 29.091, 2.06],
    ['Mirach', 1.162, 35.621, 2.07], ['Almach', 2.065, 42.33, 2.1], ['Markab', 23.079, 15.205, 2.49], ['Scheat', 23.063, 28.083, 2.42],
    ['Algenib', 0.221, 15.184, 2.83], ['Albireo', 19.512, 27.96, 3.05], ['Sadr', 20.37, 40.257, 2.23], ['Gienah', 20.77, 33.97, 2.48],
    ['Fawaris', 19.75, 45.131, 2.87], ['Denebola', 11.818, 14.572, 2.14], ['Algieba', 10.333, 19.842, 2.0], ['Kochab', 14.845, 74.155, 2.08]
  ];
  const LINES = [
    ['Betelgeuse', 'Bellatrix'], ['Bellatrix', 'Mintaka'], ['Mintaka', 'Alnilam'], ['Alnilam', 'Alnitak'], ['Alnitak', 'Saiph'], ['Saiph', 'Rigel'], ['Rigel', 'Mintaka'], ['Betelgeuse', 'Alnitak'],
    ['Dubhe', 'Merak'], ['Merak', 'Phecda'], ['Phecda', 'Megrez'], ['Megrez', 'Dubhe'], ['Megrez', 'Alioth'], ['Alioth', 'Mizar'], ['Mizar', 'Alkaid'],
    ['Caph', 'Schedar'], ['Schedar', 'Navi'], ['Navi', 'Ruchbah'], ['Ruchbah', 'Segin'],
    ['Deneb', 'Sadr'], ['Sadr', 'Albireo'], ['Gienah', 'Sadr'], ['Sadr', 'Fawaris'],
    ['Markab', 'Scheat'], ['Scheat', 'Alpheratz'], ['Alpheratz', 'Algenib'], ['Algenib', 'Markab'], ['Alpheratz', 'Mirach'], ['Mirach', 'Almach'],
    ['Pollux', 'Castor'], ['Regulus', 'Algieba'], ['Algieba', 'Denebola'], ['Regulus', 'Denebola']
  ];
  const PLANETS = ['Mercury', 'Venus', 'Mars', 'Jupiter', 'Saturn', 'Uranus', 'Neptune'];
  const PCOL = { Mercury: '#b9b1a6', Venus: '#fff1c4', Mars: '#ff7a59', Jupiter: '#f2d3a2', Saturn: '#e8cf8a', Uranus: '#9ee7e5', Neptune: '#7ea4ff', Moon: '#f4f1e8' };

  const hm = (d) => d ? d.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' }) : '—';
  const dshort = (d) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const cardinal = (az) => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(az / 45) % 8];

  // ---------- Veri çekme ----------
  async function load(ctx, force) {
    const s = ctx.settings, key = `${s.lat},${s.lon},${s.lpKey}`;
    if (!force && cache.key === key && Date.now() - cache.at < 30 * 60 * 1000) return;
    cache = { key, at: Date.now(), err: {} };
    const lat = (+s.lat).toFixed(3), lon = (+s.lon).toFixed(3);
    const jobs = [
      ['weather', `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&hourly=cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,relative_humidity_2m,temperature_2m,wind_speed_10m,visibility&forecast_days=3&timezone=auto`],
      ['astro', `https://www.7timer.info/bin/astro.php?lon=${lon}&lat=${lat}&ac=0&unit=metric&output=json&tzshift=0`],
      ['news', `https://api.spaceflightnewsapi.net/v4/articles/?limit=6`]
    ];
    if (s.lpKey) jobs.push(['lp', `https://www.lightpollutionmap.info/QueryRaster/?ql=wa_2015&qt=point&qd=${lon},${lat}&key=${encodeURIComponent(s.lpKey)}`]);
    await Promise.all(jobs.map(async ([k, u]) => {
      try { cache[k] = await ctx.api.fetchJSON(u); } catch (e) { cache.err[k] = e.message || String(e); }
    }));
  }

  // ---------- Hesaplar ----------
  function observer(s) { return new A.Observer(+s.lat, +s.lon, 0); }
  function horiz(date, obs, ra, dec) { return A.Horizon(date, obs, ra, dec, 'normal'); }
  function bodyPos(body, date, obs) {
    const eq = A.Equator(body, date, obs, true, true);
    const h = horiz(date, obs, eq.ra, eq.dec);
    return { ra: eq.ra, dec: eq.dec, alt: h.altitude, az: h.azimuth };
  }
  function riseSet(body, obs, from) {
    const r = A.SearchRiseSet(body, obs, +1, from, 1.2), st = A.SearchRiseSet(body, obs, -1, from, 1.2);
    return { rise: r && r.date, set: st && st.date };
  }
  function darkness(obs, now) {
    const noon = new Date(now); noon.setHours(12, 0, 0, 0);
    if (now.getHours() < 12) noon.setDate(noon.getDate() - 1);
    const dusk = A.SearchAltitude('Sun', obs, -1, noon, 1, -18);
    const dawn = dusk ? A.SearchAltitude('Sun', obs, +1, dusk.date, 1, -18) : null;
    const sunset = A.SearchRiseSet('Sun', obs, -1, noon, 1);
    const sunrise = sunset ? A.SearchRiseSet('Sun', obs, +1, sunset.date, 1) : null;
    return { dusk: dusk && dusk.date, dawn: dawn && dawn.date, sunset: sunset && sunset.date, sunrise: sunrise && sunrise.date };
  }
  function moonInfo(date, obs) {
    const angle = A.MoonPhase(date);
    const ill = A.Illumination('Moon', date);
    const names = ['New Moon', 'Waxing Crescent', 'First Quarter', 'Waxing Gibbous', 'Full Moon', 'Waning Gibbous', 'Last Quarter', 'Waning Crescent'];
    const name = names[Math.round(angle / 45) % 8];
    return { angle, frac: ill.phase_fraction, name, age: angle / 360 * 29.53, ...riseSet('Moon', obs, startOfDay(date)), pos: bodyPos('Moon', date, obs) };
  }
  const startOfDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };

  function tonightHours(dark) {
    const w = cache.weather; if (!w || !w.hourly) return [];
    const H = w.hourly, out = [];
    const off = (w.utc_offset_seconds || 0) * 1000;
    const from = new Date((dark.sunset || new Date()).getTime() - 3600e3), to = new Date((dark.sunrise || new Date(Date.now() + 12 * 3600e3)).getTime());
    H.time.forEach((t, i) => {
      const d = new Date(Date.parse(t + 'Z') - off);
      if (d >= from && d <= to) out.push({ d, c: H.cloud_cover[i], lo: H.cloud_cover_low[i], mid: H.cloud_cover_mid[i], hi: H.cloud_cover_high[i], hum: H.relative_humidity_2m[i], temp: H.temperature_2m[i], wind: H.wind_speed_10m[i] });
    });
    return out;
  }
  function astroTonight(dark) {
    const a = cache.astro; if (!a || !a.dataseries) return null;
    const y = +a.init.slice(0, 4), m = +a.init.slice(4, 6) - 1, d = +a.init.slice(6, 8), h = +a.init.slice(8, 10);
    const base = Date.UTC(y, m, d, h);
    const rows = a.dataseries.map(r => ({ ...r, d: new Date(base + r.timepoint * 3600e3) }))
      .filter(r => (!dark.dusk || r.d >= new Date(dark.dusk.getTime() - 3 * 3600e3)) && (!dark.dawn || r.d <= dark.dawn));
    if (!rows.length) return null;
    const avg = (k) => rows.reduce((s, r) => s + r[k], 0) / rows.length;
    return { seeing: avg('seeing'), transparency: avg('transparency'), rows };
  }
  const SEEING = ['', '< 0.5″', '0.5–0.75″', '0.75–1″', '1–1.25″', '1.25–1.5″', '1.5–2″', '2–2.5″', '> 2.5″'];
  const qual = (v) => v <= 2.5 ? 'Excellent' : v <= 4 ? 'Good' : v <= 5.5 ? 'Average' : 'Poor';

  function lightPollution() {
    const v = cache.lp;
    let art = typeof v === 'number' ? v : (v && v.raw != null ? parseFloat(v.raw) : NaN);
    if (!isFinite(art)) return null;
    const total = art + 0.171168465;               // mcd/m² (doğal arka plan eklenir)
    const sqm = Math.log10(total / 108000000) / -0.4; // mag/arcsec²
    const bortle = sqm >= 21.99 ? 1 : sqm >= 21.89 ? 2 : sqm >= 21.69 ? 3 : sqm >= 20.49 ? 4 : sqm >= 19.5 ? 5 : sqm >= 18.94 ? 6 : sqm >= 18.38 ? 7 : sqm >= 17.8 ? 8 : 9;
    const nelm = 7.93 - 5 * Math.log10(Math.pow(10, 4.316 - sqm / 5) + 1);
    return { art, sqm, bortle, nelm, ratio: art / 0.171168465 };
  }
  const BORTLE = ['', 'Excellent dark site', 'Truly dark site', 'Rural sky', 'Rural/suburban transition', 'Suburban sky', 'Bright suburban sky', 'Suburban/urban transition', 'City sky', 'Inner-city sky'];
  const BCOL = ['', '#0b0f2a', '#1a2257', '#20407a', '#2a7d4f', '#9bbf2a', '#e8c21e', '#f08a1c', '#e9452a', '#ffffff'];

  function score(clouds, moon, at, lp) {
    let s = 100 - clouds * 0.75;
    if (moon.pos.alt > -5) s -= moon.frac * 28; else s -= moon.frac * 8;
    if (at) s -= Math.max(0, at.seeing - 2) * 2.5;
    if (lp) s -= (lp.bortle - 1) * 2.5;
    s = Math.max(0, Math.min(100, Math.round(s)));
    return { s, label: s >= 75 ? 'Excellent' : s >= 55 ? 'Good' : s >= 35 ? 'Fair' : 'Poor' };
  }

  function moonSVG(angle, size = 120, glow = true) {
    const r = size / 2, a = angle * Math.PI / 180, k = Math.cos(a), waxing = angle < 180, rx = Math.abs(k) * r;
    const limb = waxing ? 1 : 0, term = waxing ? (k > 0 ? 0 : 1) : (k > 0 ? 1 : 0);
    const id = 'mg' + Math.round(Math.random() * 1e6);
    return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" style="overflow:visible">
      <defs><radialGradient id="${id}" cx="40%" cy="35%" r="70%"><stop offset="0" stop-color="#fffdf5"/><stop offset="1" stop-color="#d9d3c2"/></radialGradient></defs>
      ${glow ? `<circle cx="${r}" cy="${r}" r="${r * 1.25}" fill="rgba(244,241,232,${0.06 + 0.12 * (1 - k) / 2})"/>` : ''}
      <circle cx="${r}" cy="${r}" r="${r}" fill="#22252f"/>
      <path d="M ${r} 0 A ${r} ${r} 0 0 ${limb} ${r} ${size} A ${rx} ${r} 0 0 ${term} ${r} 0 Z" fill="url(#${id})"/></svg>`;
  }

  // ---------- Bileşenler ----------
  function ring(v, label) {
    const R = 54, C = 2 * Math.PI * R;
    const col = v >= 75 ? '#3ddc84' : v >= 55 ? '#5d67ee' : v >= 35 ? '#ffb020' : '#ff5470';
    return `<div class="ring"><svg viewBox="0 0 132 132"><circle cx="66" cy="66" r="${R}" stroke="rgba(255,255,255,.08)" stroke-width="10" fill="none"/>
      <circle cx="66" cy="66" r="${R}" stroke="${col}" stroke-width="10" fill="none" stroke-linecap="round" stroke-dasharray="${C}" stroke-dashoffset="${C * (1 - v / 100)}" transform="rotate(-90 66 66)"/></svg>
      <div class="rv"><b>${v}</b><span>${label}</span></div></div>`;
  }
  function cloudChart(hours, moon, obs) {
    if (!hours.length) return `<div class="chart-empty">Cloud forecast unavailable${cache.err.weather ? ' — ' + cache.err.weather : ''}</div>`;
    return `<div class="cchart">${hours.map(h => {
      const mAlt = A ? bodyPos('Moon', h.d, obs).alt : -1;
      return `<div class="col" title="${hm(h.d)} · ${h.c}% clouds"><div class="bar"><i style="height:${Math.max(3, h.c)}%;background:${h.c < 25 ? '#3ddc84' : h.c < 60 ? '#5d67ee' : '#5d6273'}"></i></div>
        <span class="mn ${mAlt > 0 ? 'up' : ''}"></span><span class="hh">${String(h.d.getHours()).padStart(2, '0')}</span></div>`; }).join('')}</div>
      <div class="legend"><span><i style="background:#3ddc84"></i>Clear</span><span><i style="background:#5d67ee"></i>Partly</span><span><i style="background:#5d6273"></i>Cloudy</span><span><i class="mdot"></i>Moon above horizon</span></div>`;
  }
  function newsList(ctx, n = 4) {
    const r = cache.news && cache.news.results;
    if (!r) return `<div class="chart-empty">News unavailable${cache.err.news ? ' — offline?' : ''}</div>`;
    return `<div class="news">${r.slice(0, n).map(a => {
      const ago = Math.max(1, Math.round((Date.now() - Date.parse(a.published_at)) / 3600e3));
      return `<a class="nitem" data-ext="${ctx.esc(a.url)}"><div class="nimg" style="${a.image_url ? `background-image:url('${ctx.esc(a.image_url)}')` : ''}">${a.image_url ? '' : ctx.icon('newspaper')}</div>
        <div><b>${ctx.esc(a.title)}</b><span>${ctx.esc(a.news_site)} · ${ago < 24 ? ago + 'h' : Math.round(ago / 24) + 'd'} ago</span></div></a>`; }).join('')}</div>`;
  }
  function lpCard(ctx, lp) {
    if (!lp) return `<div class="lp-empty">${ctx.icon('lightbulb')}<div><b>${ctx.settings.lpKey ? 'Could not load light pollution' : 'Connect light-pollution data'}</b>
      <span>${ctx.settings.lpKey ? (cache.err.lp || 'Check your key') : 'Add a free lightpollutionmap.info API key to see your Bortle class, SQM and naked-eye limit.'}</span></div>
      <button class="btn" data-star="settings">${ctx.icon('settings')}Add key</button></div>`;
    const pct = (lp.bortle - 0.5) / 9 * 100;
    return `<div class="lp">
      <div class="lp-top"><div><div class="lp-b">Bortle <b>${lp.bortle}</b></div><div class="muted">${BORTLE[lp.bortle]}</div></div>
        <div class="lp-stats"><div><b>${lp.sqm.toFixed(2)}</b><span>SQM mag/arcsec²</span></div><div><b>${lp.nelm.toFixed(1)}</b><span>Naked-eye limit</span></div><div><b>${lp.ratio.toFixed(1)}×</b><span>Above natural sky</span></div></div></div>
      <div class="bortle">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(i => `<i style="background:${BCOL[i]}" class="${i === lp.bortle ? 'on' : ''}"><span>${i}</span></i>`).join('')}<em style="left:${pct}%"></em></div>
      <div class="lp-see">${[['Milky Way', lp.bortle <= 4 ? 'Visible' : lp.bortle <= 5 ? 'Faint' : 'Not visible', lp.bortle <= 5], ['Andromeda (M31)', lp.bortle <= 6 ? 'Visible' : 'Hard', lp.bortle <= 6], ['Orion Nebula', lp.bortle <= 8 ? 'Visible' : 'Hard', lp.bortle <= 8], ['Zodiacal light', lp.bortle <= 3 ? 'Visible' : 'Not visible', lp.bortle <= 3]]
        .map(([n, v, ok]) => `<div class="${ok ? 'ok' : ''}"><span>${n}</span><b>${v}</b></div>`).join('')}</div></div>`;
  }

  function skyChart(canvas, date, obs, moon, labels = true) {
    const dpr = window.devicePixelRatio || 1, W = canvas.clientWidth, Hh = canvas.clientHeight;
    canvas.width = W * dpr; canvas.height = Hh * dpr;
    const g = canvas.getContext('2d'); g.scale(dpr, dpr);
    const cx = W / 2, cy = Hh / 2, R = Math.min(W, Hh) / 2 - 26;
    const P = (alt, az) => { const r = R * (90 - alt) / 90, a = az * Math.PI / 180; return [cx - r * Math.sin(a), cy - r * Math.cos(a)]; };
    const grd = g.createRadialGradient(cx, cy, 0, cx, cy, R);
    grd.addColorStop(0, '#141a3a'); grd.addColorStop(1, '#0a0d20');
    g.fillStyle = grd; g.beginPath(); g.arc(cx, cy, R, 0, 7); g.fill();
    g.strokeStyle = 'rgba(93,103,238,.18)'; g.setLineDash([3, 5]);
    [30, 60].forEach(a => { g.beginPath(); g.arc(cx, cy, R * (90 - a) / 90, 0, 7); g.stroke(); });
    g.setLineDash([]); g.strokeStyle = 'rgba(93,103,238,.45)'; g.lineWidth = 1.5; g.beginPath(); g.arc(cx, cy, R, 0, 7); g.stroke();
    g.fillStyle = '#5d67ee'; g.font = '700 12px DM Sans'; g.textAlign = 'center'; g.textBaseline = 'middle';
    [['N', 0], ['E', 90], ['S', 180], ['W', 270]].forEach(([t, az]) => { const a = az * Math.PI / 180; g.fillText(t, cx - (R + 14) * Math.sin(a), cy - (R + 14) * Math.cos(a)); });
    const pos = {};
    BRIGHT.forEach(([n, ra, dec, mag]) => { const h = horiz(date, obs, ra, dec); pos[n] = { alt: h.altitude, az: h.azimuth, mag }; });
    g.strokeStyle = 'rgba(93,103,238,.28)'; g.lineWidth = 1;
    LINES.forEach(([a, b]) => { const p = pos[a], q = pos[b]; if (!p || !q || p.alt < 0 || q.alt < 0) return; const [x1, y1] = P(p.alt, p.az), [x2, y2] = P(q.alt, q.az); g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke(); });
    Object.entries(pos).forEach(([n, p]) => {
      if (p.alt < 0) return; const [x, y] = P(p.alt, p.az), r = Math.max(1, 3.6 - p.mag * 0.85);
      g.fillStyle = 'rgba(255,255,255,.18)'; g.beginPath(); g.arc(x, y, r * 2.2, 0, 7); g.fill();
      g.fillStyle = '#fff'; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
      if (labels && p.mag < 1.4) { g.fillStyle = 'rgba(236,237,242,.7)'; g.font = '500 11px DM Sans'; g.textAlign = 'left'; g.fillText(n, x + r + 4, y); }
    });
    PLANETS.forEach(b => {
      const p = bodyPos(b, date, obs); if (p.alt < 0) return; const [x, y] = P(p.alt, p.az);
      g.fillStyle = PCOL[b]; g.beginPath(); g.arc(x, y, 4.2, 0, 7); g.fill();
      g.strokeStyle = PCOL[b]; g.globalAlpha = .35; g.beginPath(); g.arc(x, y, 8, 0, 7); g.stroke(); g.globalAlpha = 1;
      g.fillStyle = PCOL[b]; g.font = '700 11px DM Sans'; g.textAlign = 'left'; g.fillText(b, x + 11, y);
    });
    if (moon.pos.alt > 0) {
      const [x, y] = P(moon.pos.alt, moon.pos.az);
      g.fillStyle = 'rgba(244,241,232,.15)'; g.beginPath(); g.arc(x, y, 16, 0, 7); g.fill();
      g.fillStyle = '#f4f1e8'; g.beginPath(); g.arc(x, y, 8, 0, 7); g.fill();
      g.fillStyle = '#f4f1e8'; g.font = '700 11px DM Sans'; g.fillText('Moon', x + 14, y);
    }
  }

  // ---------- Sayfalar ----------
  function pageMain(ctx, now, obs) {
    const dark = darkness(obs, now), moon = moonInfo(now, obs), hours = tonightHours(dark), at = astroTonight(dark), lp = lightPollution();
    const darkHrs = hours.filter(h => (!dark.dusk || h.d >= dark.dusk) && (!dark.dawn || h.d <= dark.dawn));
    const cl = darkHrs.length ? Math.round(darkHrs.reduce((s, h) => s + h.c, 0) / darkHrs.length) : (hours.length ? Math.round(hours.reduce((s, h) => s + h.c, 0) / hours.length) : 50);
    const best = darkHrs.slice().sort((a, b) => a.c - b.c)[0];
    const sc = score(cl, moon, at, lp);
    const mid = hours[Math.floor(hours.length / 2)] || {};
    const visPlanets = PLANETS.map(b => ({ b, ...bodyPos(b, dark.dusk ? new Date(dark.dusk.getTime() + 3600e3) : now, obs) })).filter(p => p.alt > 10);
    return `
    <div class="sky-hero">
      <div class="sh-left">
        <div class="eyebrow">This night sky · ${ctx.esc(ctx.settings.city || '')}</div>
        <h1>${sc.label} night${sc.s >= 55 ? ' for observing' : ''}</h1>
        <p class="muted">${best ? `Clearest around <b>${hm(best.d)}</b> (${best.c}% clouds).` : ''} ${moon.name} at ${Math.round(moon.frac * 100)}%${visPlanets.length ? ` · ${visPlanets.map(p => p.b).join(', ')} up after dark` : ''}.</p>
        <div class="sh-stats">
          <div><span>${ctx.icon('cloud')}Clouds</span><b>${cl}%</b><small>avg. while dark</small></div>
          <div><span>${ctx.icon('moon')}Moon</span><b>${Math.round(moon.frac * 100)}%</b><small>rise ${hm(moon.rise)} · set ${hm(moon.set)}</small></div>
          <div><span>${ctx.icon('eye')}Seeing</span><b>${at ? qual(at.seeing) : '—'}</b><small>${at ? SEEING[Math.round(at.seeing)] : 'n/a'}</small></div>
          <div><span>${ctx.icon('sparkles')}Transparency</span><b>${at ? qual(at.transparency) : '—'}</b><small>7Timer index ${at ? at.transparency.toFixed(1) : '–'}</small></div>
          <div><span>${ctx.icon('sun')}Dark window</span><b>${hm(dark.dusk)}–${hm(dark.dawn)}</b><small>astronomical night</small></div>
          <div><span>${ctx.icon('droplet')}Humidity</span><b>${mid.hum != null ? mid.hum + '%' : '—'}</b><small>${mid.temp != null ? Math.round(mid.temp) + '°C · ' + Math.round(mid.wind) + ' km/h wind' : ''}</small></div>
        </div>
      </div>
      <div class="sh-right">${ring(sc.s, 'score')}<div class="sh-moon">${moonSVG(moon.angle, 54, false)}<div><b>${moon.name}</b><span>${moon.age.toFixed(1)} days</span></div></div></div>
      <div class="sh-chart"><div class="sh-chart-h">Tonight's cloud cover<small>${hm(dark.sunset)} sunset → ${hm(dark.sunrise)} sunrise</small></div>${cloudChart(hours, moon, obs)}</div>
    </div>
    <div class="star-grid">
      <div class="scard"><div class="sc-h">${ctx.icon('newspaper')}Last News<button class="lnk" data-star="news-more">More</button></div>${newsList(ctx, 4)}</div>
      <div class="scard"><div class="sc-h">${ctx.icon('lightbulb')}Light pollution<small>World Atlas 2015 · ${(+ctx.settings.lat).toFixed(2)}, ${(+ctx.settings.lon).toFixed(2)}</small></div>${lpCard(ctx, lp)}</div>
    </div>`;
  }

  function pageSky(ctx, now, obs) {
    const dark = darkness(obs, now), moon = moonInfo(now, obs);
    const rows = [['Moon', moon.pos, A.Illumination('Moon', now).mag], ...PLANETS.map(b => [b, bodyPos(b, now, obs), A.Illumination(b, now).mag])];
    const w = cache.weather;
    let fc = '';
    if (w && w.hourly) {
      const off = (w.utc_offset_seconds || 0) * 1000;
      const H = w.hourly, pts = H.time.map((t, i) => ({ d: new Date(Date.parse(t + 'Z') - off), lo: H.cloud_cover_low[i], mid: H.cloud_cover_mid[i], hi: H.cloud_cover_high[i] })).filter(p => p.d >= new Date(now.getTime() - 3600e3)).slice(0, 48);
      fc = `<div class="layers">${['hi', 'mid', 'lo'].map(k => `<div class="lrow"><span>${{ hi: 'High', mid: 'Mid', lo: 'Low' }[k]}</span><div class="cells">${pts.map(p => `<i title="${hm(p.d)} ${p[k]}%" style="opacity:${0.08 + p[k] / 100 * 0.92}"></i>`).join('')}</div></div>`).join('')}
        <div class="lrow axis"><span></span><div class="cells">${pts.map((p, i) => `<em>${i % 6 === 0 ? String(p.d.getHours()).padStart(2, '0') : ''}</em>`).join('')}</div></div></div>`;
    }
    return `<div class="page-head"><div><div class="eyebrow">Sky Info</div><h1>What's up tonight</h1><div class="sub">Live positions for ${ctx.esc(ctx.settings.city || '')} · updated ${hm(now)}</div></div></div>
      <div class="twilight">${[['Sunset', dark.sunset, 'sun'], ['Astro dusk', dark.dusk, 'moon'], ['Astro dawn', dark.dawn, 'sparkles'], ['Sunrise', dark.sunrise, 'sun']].map(([l, d, ic]) => `<div>${ctx.icon(ic)}<span>${l}</span><b>${hm(d)}</b></div>`).join('')}</div>
      <div class="planets">${rows.map(([b, p, mag]) => { const rs = riseSet(b, obs, startOfDay(now)); const c = A.Constellation(p.ra, p.dec);
        return `<div class="planet ${p.alt > 0 ? 'up' : ''}"><div class="pdot" style="background:${PCOL[b]};box-shadow:0 0 18px ${PCOL[b]}66"></div>
          <div class="pn"><b>${b}</b><span>${c.name}</span></div>
          <div class="pv"><b>${p.alt > 0 ? Math.round(p.alt) + '°' : 'Below'}</b><span>${p.alt > 0 ? cardinal(p.az) + ' · ' + Math.round(p.az) + '°' : 'horizon'}</span></div>
          <div class="pv"><b>${mag.toFixed(1)}</b><span>magnitude</span></div>
          <div class="pv"><b>${hm(rs.rise)}</b><span>rise</span></div><div class="pv"><b>${hm(rs.set)}</b><span>set</span></div></div>`; }).join('')}</div>
      <div class="section-title">Cloud layers · next 48 h</div><div class="scard">${fc || '<div class="chart-empty">Forecast unavailable</div>'}</div>`;
  }

  function pageStars(ctx, now, obs) {
    const moon = moonInfo(now, obs);
    const q = (ctx.query || '').toLowerCase();
    const list = BRIGHT.map(([n, ra, dec, mag]) => { const h = horiz(now, obs, ra, dec); return { n, mag, alt: h.altitude, az: h.azimuth, con: A.Constellation(ra, dec).name }; })
      .filter(s => s.alt > 0 && (!q || s.n.toLowerCase().includes(q) || s.con.toLowerCase().includes(q))).sort((a, b) => a.mag - b.mag);
    return `<div class="page-head"><div><div class="eyebrow">Star Info</div><h1>Sky chart · now</h1><div class="sub">Looking straight up — north at top, east on the left. ${list.length} bright stars above the horizon.</div></div>
      <button class="btn" data-star="planetarium">${ctx.icon('telescope')}Open planetarium</button></div>
      <div class="stars-wrap"><div class="chart-box"><canvas id="skyCanvas"></canvas><div class="chart-time">${hm(now)} · ${dshort(now)}</div></div>
      <div class="star-list">${list.map(s => `<div class="srow"><i style="width:${Math.max(4, 11 - s.mag * 2.5)}px;height:${Math.max(4, 11 - s.mag * 2.5)}px"></i><div><b>${s.n}</b><span>${s.con}</span></div>
        <div class="sv"><b>${Math.round(s.alt)}°</b><span>${cardinal(s.az)}</span></div><div class="sv"><b>${s.mag.toFixed(2)}</b><span>mag</span></div></div>`).join('')}</div></div>`;
  }

  function pageMoon(ctx, now, obs) {
    const moon = moonInfo(now, obs);
    let mq = A.SearchMoonQuarter(now); const qs = [];
    for (let i = 0; i < 4; i++) { qs.push(mq); mq = A.NextMoonQuarter(mq); }
    const qn = ['New Moon', 'First Quarter', 'Full Moon', 'Last Quarter'], qa = [0, 90, 180, 270];
    const first = new Date(now.getFullYear(), now.getMonth(), 1), days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    const pad = (first.getDay() + 6) % 7;
    const cells = [];
    for (let i = 0; i < pad; i++) cells.push('<div></div>');
    for (let d = 1; d <= days; d++) { const dt = new Date(now.getFullYear(), now.getMonth(), d, 21); const ang = A.MoonPhase(dt);
      cells.push(`<div class="mday ${d === now.getDate() ? 'today' : ''}"><span>${d}</span>${moonSVG(ang, 30, false)}<small>${Math.round(A.Illumination('Moon', dt).phase_fraction * 100)}%</small></div>`); }
    const dist = A.GeoMoon(now); const km = Math.sqrt(dist.x ** 2 + dist.y ** 2 + dist.z ** 2) * 149597870.7;
    return `<div class="page-head"><div><div class="eyebrow">Moons Info</div><h1>The Moon</h1><div class="sub">${ctx.esc(ctx.settings.city || '')} · ${now.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}</div></div></div>
      <div class="moon-hero"><div class="mh-art">${moonSVG(moon.angle, 190)}</div>
        <div class="mh-info"><h2>${moon.name}</h2><div class="mh-grid">
          <div><span>Illumination</span><b>${Math.round(moon.frac * 100)}%</b></div><div><span>Age</span><b>${moon.age.toFixed(1)} d</b></div>
          <div><span>Moonrise</span><b>${hm(moon.rise)}</b></div><div><span>Moonset</span><b>${hm(moon.set)}</b></div>
          <div><span>Altitude now</span><b>${Math.round(moon.pos.alt)}°</b></div><div><span>Distance</span><b>${Math.round(km).toLocaleString('tr-TR')} km</b></div></div></div>
        <div class="mh-next">${qs.map(q => `<div>${moonSVG(qa[q.quarter], 34, false)}<div><b>${qn[q.quarter]}</b><span>${q.time.date.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })} · ${hm(q.time.date)}</span></div></div>`).join('')}</div></div>
      <div class="section-title">${now.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}</div>
      <div class="mcal">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => `<div class="mh">${d}</div>`).join('')}${cells.join('')}</div>`;
  }

  function pageOthers(ctx) {
    const items = [
      ['telescope', 'Planetarium', 'Full interactive sky (Stellarium Web) at your location.', 'planetarium', 'Open'],
      ['lightbulb', 'Light pollution map', 'Explore VIIRS & World Atlas layers around you.', 'ext:https://www.lightpollutionmap.info/#zoom=9&lat=' + ctx.settings.lat + '&lon=' + ctx.settings.lon, 'Open map'],
      ['cloud', 'Astro weather (7Timer!)', 'Seeing, transparency and cloud forecast charts.', 'ext:https://www.7timer.info/', 'Open'],
      ['newspaper', 'Space news', 'Latest launches & missions (Spaceflight News API).', 'news-more', 'Show'],
      ['settings', 'Location & API key', 'Change city, coordinates or the light-pollution key.', 'settings', 'Edit'],
      ['refresh', 'Refresh data', 'Data is cached for 30 minutes.', 'refresh', 'Refresh']
    ];
    return `<div class="page-head"><div><div class="eyebrow">Others</div><h1>Tools & sources</h1><div class="sub">Everything Star uses, in one place.</div></div></div>
      <div class="tools">${items.map(([ic, t, d, a, b]) => `<div class="tool"><div class="ti">${ctx.icon(ic)}</div><div><b>${t}</b><span>${d}</span></div><button class="btn" data-star="${ctx.esc(a)}">${b}</button></div>`).join('')}</div>
      <div class="section-title">Data credits</div>
      <div class="credits">Weather: Open-Meteo.com (CC BY 4.0) · Seeing/transparency: 7Timer! · News: Spaceflight News API · Light pollution: Falchi et al. World Atlas 2015 via lightpollutionmap.info · Ephemeris: astronomy-engine (MIT)</div>`;
  }

  function pageNews(ctx) {
    return `<div class="page-head"><div><div class="eyebrow">Star</div><h1>Space news</h1></div><button class="btn" data-star="back-main">${ctx.icon('left')}Back</button></div><div class="scard">${newsList(ctx, 6)}</div>`;
  }

  // ---------- Render ----------
  let sub = null;
  async function render(tab, root, ctx) {
    clearInterval(tickTimer);
    if (!A) { root.innerHTML = '<div class="empty"><h3>astronomy-engine not found</h3><p>Run <code>npm run vendor</code>.</p></div>'; return; }
    const draw = () => {
      const now = new Date(), obs = observer(ctx.settings);
      let html;
      if (sub === 'news') html = pageNews(ctx);
      else if (tab === 'main') html = pageMain(ctx, now, obs);
      else if (tab === 'sky') html = pageSky(ctx, now, obs);
      else if (tab === 'stars') html = pageStars(ctx, now, obs);
      else if (tab === 'moon') html = pageMoon(ctx, now, obs);
      else html = pageOthers(ctx);
      root.innerHTML = html;
      const cv = root.querySelector('#skyCanvas');
      if (cv) skyChart(cv, now, obs, moonInfo(now, obs));
      root.querySelectorAll('[data-ext]').forEach(a => a.onclick = () => ctx.api.openExternal(a.dataset.ext));
      root.querySelectorAll('[data-star]').forEach(b => b.onclick = async () => {
        const k = b.dataset.star;
        if (k === 'settings') ctx.openSettings();
        else if (k === 'planetarium') ctx.api.openPlanetarium();
        else if (k === 'news-more') { sub = 'news'; draw(); }
        else if (k === 'back-main') { sub = null; draw(); }
        else if (k === 'refresh') { root.innerHTML = loading(ctx); await load(ctx, true); draw(); ctx.toast('star', 'Sky data refreshed', ''); }
        else if (k.startsWith('ext:')) ctx.api.openExternal(k.slice(4));
      });
    };
    sub = null;
    if (!cache.at) root.innerHTML = loading(ctx);
    await load(ctx);
    draw();
    if (tab === 'stars' || tab === 'sky') tickTimer = setInterval(() => { if (document.body.contains(root)) draw(); else clearInterval(tickTimer); }, 60000);
  }
  const loading = (ctx) => `<div class="star-loading">${ctx.icon('star')}<span>Reading the sky…</span></div>`;

  return { render, invalidate: () => { cache.at = 0; } };
})();
