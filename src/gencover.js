// Rastgele kapak: kapağı olmayan her şarkıya şekillerden oluşan, farklı renk karışımında bir kapak.
// Şarkının yoluyla tohumlanır: aynı şarkı hep aynı kapağı alır, ama her şarkınınki farklıdır.
// Kapağı olan şarkılara hiç dokunulmaz. (iPhone'da aynısı: ios Core/GenCover.swift)
const GenCover = (() => {
  const seedOf = (s) => { let h = 2166136261; for (const c of String(s)) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
  const rng = (a) => () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

  // Renk karışımı: tek renk tonları değil, uyumlu ama farklı tonlar (yakın, tamamlayıcı, üçlü, bölünmüş).
  function palette(r) {
    const h = r() * 360;
    const schemes = [[0, 30, -30, 60], [0, 180, 150, 30], [0, 120, 240, 60], [0, 150, 210, -20], [0, 90, 180, 270], [0, 40, 200, 160]];
    const sc = schemes[Math.floor(r() * schemes.length)];
    const cols = sc.map((d) => ({ h: (h + d + (r() * 16 - 8) + 360) % 360, s: 55 + r() * 35, l: 42 + r() * 26 }));
    const bg = [{ h: cols[0].h, s: 45 + r() * 30, l: 12 + r() * 12 }, { h: cols[1].h, s: 45 + r() * 30, l: 20 + r() * 14 }];
    return { cols, bg };
  }
  const hsl = (c, a = 1) => `hsla(${c.h.toFixed(0)},${c.s.toFixed(0)}%,${c.l.toFixed(0)}%,${a})`;

  // Shape styles; each picks 4–9 shapes in the palette.
  function shapes(r, cols) {
    const pick = () => cols[Math.floor(r() * cols.length)];
    const op = () => (0.55 + r() * 0.4).toFixed(2);
    const n = (x) => x.toFixed(1);
    const out = [];
    const style = Math.floor(r() * 5);
    if (style === 0) { // bubbles
      const k = 5 + Math.floor(r() * 5);
      for (let i = 0; i < k; i++) out.push(`<circle cx="${n(r() * 100)}" cy="${n(r() * 100)}" r="${n(10 + r() * 32)}" fill="${hsl(pick())}" opacity="${op()}"/>`);
    } else if (style === 1) { // rings
      const cx = 20 + r() * 60, cy = 20 + r() * 60, k = 4 + Math.floor(r() * 4), w = 4 + r() * 6;
      for (let i = k; i > 0; i--) out.push(`<circle cx="${n(cx)}" cy="${n(cy)}" r="${n(i * (w + 4))}" fill="none" stroke="${hsl(pick())}" stroke-width="${n(w)}" opacity="${op()}"/>`);
      out.push(`<circle cx="${n(r() * 100)}" cy="${n(r() * 100)}" r="${n(6 + r() * 10)}" fill="${hsl(pick())}"/>`);
    } else if (style === 2) { // stripes
      const a = Math.floor(r() * 4) * 45 + (r() < .5 ? 0 : 22.5), k = 4 + Math.floor(r() * 4);
      let g = '';
      for (let i = 0; i < k; i++) g += `<rect x="-60" y="${n(-60 + i * (220 / k) + r() * 8)}" width="220" height="${n(8 + r() * (180 / k))}" fill="${hsl(pick())}" opacity="${op()}"/>`;
      out.push(`<g transform="rotate(${a} 50 50)">${g}</g>`);
      out.push(`<circle cx="${n(25 + r() * 50)}" cy="${n(25 + r() * 50)}" r="${n(10 + r() * 16)}" fill="${hsl(pick())}"/>`);
    } else if (style === 3) { // geometric: squares and triangles
      const k = 4 + Math.floor(r() * 5);
      for (let i = 0; i < k; i++) {
        const x = r() * 100, y = r() * 100, s = 14 + r() * 36, rot = r() * 90;
        if (r() < .5) out.push(`<rect x="${n(x - s / 2)}" y="${n(y - s / 2)}" width="${n(s)}" height="${n(s)}" rx="${n(r() < .3 ? s / 6 : 0)}" fill="${hsl(pick())}" opacity="${op()}" transform="rotate(${n(rot)} ${n(x)} ${n(y)})"/>`);
        else out.push(`<polygon points="${n(x)},${n(y - s / 1.6)} ${n(x + s / 1.8)},${n(y + s / 2.6)} ${n(x - s / 1.8)},${n(y + s / 2.6)}" fill="${hsl(pick())}" opacity="${op()}" transform="rotate(${n(rot)} ${n(x)} ${n(y)})"/>`);
      }
    } else { // mix: a big half circle, arcs and dots
      const c = pick();
      out.push(`<circle cx="${n(r() < .5 ? 0 : 100)}" cy="${n(r() < .5 ? 0 : 100)}" r="${n(55 + r() * 25)}" fill="${hsl(c)}" opacity="${op()}"/>`);
      const k = 2 + Math.floor(r() * 3);
      for (let i = 0; i < k; i++) {
        const cx = r() * 100, cy = r() * 100, rr = 14 + r() * 26, a0 = r() * Math.PI * 2, a1 = a0 + Math.PI * (0.6 + r());
        out.push(`<path d="M${n(cx + rr * Math.cos(a0))},${n(cy + rr * Math.sin(a0))} A${n(rr)},${n(rr)} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${n(cx + rr * Math.cos(a1))},${n(cy + rr * Math.sin(a1))}" fill="none" stroke="${hsl(pick())}" stroke-width="${n(5 + r() * 7)}" stroke-linecap="round" opacity="${op()}"/>`);
      }
      const d = 3 + Math.floor(r() * 5);
      for (let i = 0; i < d; i++) out.push(`<circle cx="${n(r() * 100)}" cy="${n(r() * 100)}" r="${n(3 + r() * 7)}" fill="${hsl(pick())}"/>`);
    }
    return out.join('');
  }

  const cache = new Map();
  function make(key) {
    key = String(key || 'DotBase');
    const r = rng(seedOf(key));
    const { cols, bg } = palette(r);
    const ga = Math.floor(r() * 4);
    const g = [['0', '0', '1', '1'], ['1', '0', '0', '1'], ['0', '0', '0', '1'], ['0', '0', '1', '0']][ga];
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" preserveAspectRatio="xMidYMid slice"><defs><linearGradient id="b" x1="${g[0]}" y1="${g[1]}" x2="${g[2]}" y2="${g[3]}"><stop offset="0" stop-color="${hsl(bg[0])}"/><stop offset="1" stop-color="${hsl(bg[1])}"/></linearGradient></defs><rect width="100" height="100" fill="url(#b)"/>${shapes(r, cols)}</svg>`;
    return { svg, cols: [hsl(cols[0]), hsl(cols[1]), hsl(cols[2]), hsl(cols[3])] };
  }
  function get(key) {
    key = String(key || 'DotBase');
    let v = cache.get(key);
    if (!v) { v = make(key); v.url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(v.svg); cache.set(key, v); }
    return v;
  }
  // The key a song's cover is made from: its file, so every song gets its own.
  const keyOf = (item) => (item && (item.path || item.album || item.artist || item.name)) || 'DotBase';
  return { get, keyOf, url: (item) => get(keyOf(item)).url, colors: (item) => get(keyOf(item)).cols };
})();
