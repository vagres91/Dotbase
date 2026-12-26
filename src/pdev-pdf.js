// ================= DotBase Pdev: PDF editor =================
// Change the text of a PDF, add text, highlight, draw, cover and place pictures. pdf.js shows the pages, pdf-lib
// writes. Changed text is really taken out of the page (not just painted over); when a page is built in a way that
// does not allow it, the old text is covered instead and the user is told.
const PdevPdf = (() => {
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const COLORS = ['#1b1d24', '#e5242f', '#1f6fd6', '#168a4f', '#f2b01e', '#ffffff'];
  const HLS = ['#ffe94d', '#9df07a', '#8fd8ff', '#ffa9d0'];
  const LINE = 1.25, ASC = 0.905;
  const fontFile = (o) => `fonts/Liberation${o.serif ? 'Serif' : 'Sans'}-${o.bold && o.italic ? 'BoldItalic' : o.bold ? 'Bold' : o.italic ? 'Italic' : 'Regular'}.ttf`;
  const cssFont = (o) => `font-family:${o.serif ? 'PdSerif' : 'PdSans'};font-weight:${o.bold ? 700 : 400};font-style:${o.italic ? 'italic' : 'normal'}`;
  const files = {};
  const fontBytes = (f) => files[f] || (files[f] = fetch(f).then((r) => { if (!r.ok) throw new Error('A font of Pdev is missing'); return r.arrayBuffer(); }));
  const squash = (s) => s.replace(/\s+/g, '');

  // ---------- page content: find the commands that show text ----------
  function showOps(b) {
    const ops = [], ws = (c) => c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32, delim = (c) => '()<>[]{}/%'.includes(String.fromCharCode(c));
    let i = 0, args = []; const n = b.length;
    while (i < n) {
      const c = b[i];
      if (ws(c)) { i++; continue; }
      const s = i;
      if (c === 37) { while (i < n && b[i] !== 10 && b[i] !== 13) i++; continue; }
      if (c === 40) { let d = 0; do { if (b[i] === 92) i++; else if (b[i] === 40) d++; else if (b[i] === 41) d--; i++; } while (i < n && d > 0); args.push([s, i]); continue; }
      if (c === 60 && b[i + 1] !== 60) { while (i < n && b[i] !== 62) i++; i++; args.push([s, i]); continue; }
      if (c === 91) { i++; let d = 1; while (i < n && d > 0) { const x = b[i]; if (x === 40) { let e = 0; do { if (b[i] === 92) i++; else if (b[i] === 40) e++; else if (b[i] === 41) e--; i++; } while (i < n && e > 0); continue; } if (x === 91) d++; else if (x === 93) d--; i++; } args.push([s, i]); continue; }
      if (c === 60 || c === 62) { i += 2; args.push([s, i]); continue; }
      if (c === 123 || c === 125 || c === 41 || c === 93) { i++; continue; }
      i++; while (i < n && !ws(b[i]) && !delim(b[i])) i++;
      if (c === 47 || c === 43 || c === 45 || c === 46 || (c >= 48 && c <= 57)) { args.push([s, i]); continue; }
      const op = String.fromCharCode(...b.subarray(s, Math.min(i, s + 12)));
      if (op === 'true' || op === 'false' || op === 'null') { args.push([s, i]); continue; }
      if (op === 'ID') {                                       // a picture inside the page: jump over its bytes
        i++; while (i < n && !(b[i] === 69 && b[i + 1] === 73 && ws(b[i - 1]) && (i + 2 >= n || ws(b[i + 2])))) i++; i += 2;
      } else if ((op === 'Tj' || op === 'TJ' || op === "'") && args.length) ops.push({ s: args[args.length - 1][0], e: i, op, pre: op === "'" ? 'T* ' : '' });
      else if (op === '"' && args.length >= 3) { const t = (a) => String.fromCharCode(...b.subarray(a[0], a[1])), k = args.slice(-3); ops.push({ s: k[0][0], e: i, op, pre: `${t(k[0])} Tw ${t(k[1])} Tc T* ` }); }
      args = [];
    }
    return ops;
  }
  // The page content without some of its text commands. `fill`: { op index: text to put there instead }.
  function without(b, ops, drop, fill = {}) {
    const parts = []; let at = 0; const enc = new TextEncoder();
    ops.forEach((o, i) => { if (!drop(i)) return; parts.push(b.subarray(at, o.s), enc.encode(' ' + o.pre + (fill[i] || '') + ' ')); at = o.e; });
    parts.push(b.subarray(at));
    const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0)); let k = 0; parts.forEach((p) => { out.set(p, k); k += p.length; });
    return out;
  }
  function pageContent(page) {
    const { PDFName, PDFArray, PDFRawStream, decodePDFRawStream } = PDFLib, ctx = page.doc.context;
    const c = ctx.lookup(page.node.get(PDFName.of('Contents'))), list = c instanceof PDFArray ? c.asArray().map((x) => ctx.lookup(x)) : c ? [c] : [];
    const parts = list.map((s) => (s instanceof PDFRawStream ? decodePDFRawStream(s).decode() : s.getUnencodedContents ? s.getUnencodedContents() : new Uint8Array(0)));
    const out = new Uint8Array(parts.reduce((s, p) => s + p.length + 1, 0)); let k = 0; parts.forEach((p) => { out.set(p, k); k += p.length; out[k++] = 10; });
    return out;
  }
  const setContent = (page, bytes) => page.node.set(PDFLib.PDFName.of('Contents'), page.doc.context.register(page.doc.context.flateStream(bytes)));

  async function open(bytes, opts = {}) {
    const { PDFDocument, PDFName } = PDFLib, js = opts.pdfjs;
    let base;
    try { base = await PDFDocument.load(bytes, { ignoreEncryption: true }); } catch (e) { throw new Error('This PDF is damaged and can\'t be edited'); }
    if (base.isEncrypted) throw new Error('This PDF is locked against changes');
    const show = (data) => js.getDocument({ data: data.slice(0), isEvalSupported: false }).promise;
    const doc = await show(bytes), ic = opts.icon || (() => '');
    const pages = [];
    for (let i = 0; i < doc.numPages; i++) { const p = await doc.getPage(i + 1), vp = p.getViewport({ scale: 1 }); pages.push({ i, page: p, vp, w: vp.width, h: vp.height, rot: vp.rotation, lines: null, img: null, key: '' }); }
    let objs = [], nextId = 1, tool = 'edit', sel = null, zoom = 1, color = COLORS[0], hl = HLS[0], size = 12, bold = false, writing = null;
    const images = {}, plans = {}, hist = [], redo = [];
    const ed = { dirty: false, pages: pages.length };

    // ---------- text on the page ----------
    async function itemsOf(page, vp) {
      const tc = await page.getTextContent(), out = [];
      for (const it of tc.items) {
        if (!it.str || !it.str.trim()) continue;
        const m = js.Util.transform(vp.transform, it.transform), h = Math.hypot(m[2], m[3]), ang = Math.atan2(m[1], m[0]);
        out.push({ str: it.str, x: m[4], y: m[5], w: it.width * vp.scale, h, ang, font: it.fontName, fam: (tc.styles[it.fontName] || {}).fontFamily || '' });
      }
      return out;
    }
    async function linesOf(pg) {                               // pieces of one line, same font and colour, become one editable line
      if (pg.lines) return pg.lines;
      const out = [], items = await itemsOf(pg.page, pg.vp), rgb = (h) => [1, 3, 5].map((k) => parseInt(h.slice(k, k + 2), 16));
      const alike = (a, b) => { const x = rgb(a), y = rgb(b); return x.reduce((n, v, k) => n + Math.abs(v - y[k]), 0) < 130; };
      for (const it of items) {
        it.color = colorsAt(pg.i, it)[0];
        const l = out[out.length - 1];
        if (l && l.font === it.font && alike(l.color, it.color) && Math.abs(l.ang - it.ang) < 0.01 && Math.abs(l.h - it.h) < 0.5) {
          const dx = it.x - l.x, dy = it.y - l.y, along = dx * Math.cos(l.ang) + dy * Math.sin(l.ang), off = -dx * Math.sin(l.ang) + dy * Math.cos(l.ang), gap = along - l.w;
          if (Math.abs(off) < l.h * 0.15 && gap > -l.h * 0.3 && gap < l.h * 0.6 && !items.some((o) => o !== it && o.font !== it.font && between(l, along, o))) { l.str += (gap > l.h * 0.12 && !/\s$/.test(l.str) && !/^\s/.test(it.str) ? ' ' : '') + it.str; l.w = along + it.w; continue; }
        }
        out.push({ ...it });
      }
      return (pg.lines = out.filter((l) => l.h > 2));
    }
    // Does another piece (a letter in a different font) sit in the gap before `along`?
    const between = (l, along, o) => { const dx = o.x - l.x, dy = o.y - l.y, a = dx * Math.cos(l.ang) + dy * Math.sin(l.ang); return Math.abs(dy * Math.cos(l.ang) - dx * Math.sin(l.ang)) < l.h * 0.3 && a > l.w - l.h * 0.2 && a < along; };
    const within = (l, it) => { const dx = it.x - l.x, dy = it.y - l.y, a = dx * Math.cos(l.ang) + dy * Math.sin(l.ang), o = -dx * Math.sin(l.ang) + dy * Math.cos(l.ang); return Math.abs(it.ang - l.ang) < 0.02 && Math.abs(it.h - l.h) < 0.6 && Math.abs(o) < Math.max(0.6, l.h * 0.08) && a > -1 && a + it.w < l.w + 1.5; };

    // Which text commands draw these pieces of text? Ask pdf.js: leave commands out and see when they are gone.
    async function plan(pg, lines) {
      const target = (x) => lines.some((l) => within(l, x)), letters = (list) => [...squash(list.map((x) => x.str).join(''))].sort().join('');
      const one = await PDFDocument.create(), [cp] = await one.copyPages(base, [pg.i]); one.addPage(cp);
      const page = one.getPage(0), data = pageContent(page), ops = showOps(data); if (!ops.length) return null;
      const res = page.node.Resources(), noX = res && res.clone(one.context); if (noX) { noX.delete(PDFName.of('XObject')); page.node.set(PDFName.of('Resources'), noX); }
      page.node.delete(PDFName.of('Annots'));
      const read = async (content) => { setContent(page, content); const d = await show(await one.save({ useObjectStreams: false, updateFieldAppearances: false })); try { const p = await d.getPage(1); return await itemsOf(p, p.getViewport({ scale: 1 })); } finally { d.destroy(); } };
      const mine = (items) => squash(items.filter(target).map((x) => x.str).join('')).length;
      const memo = {}, upTo = async (m) => (memo[m] !== undefined ? memo[m] : (memo[m] = mine(await read(without(data, ops, (i) => i >= m)))));
      const before = await read(data), full = mine(before); if (!full || letters(before.filter(target)) !== letters(lines)) return null;
      const least = async (ok) => { let lo = 0, hi = ops.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (await ok(mid)) hi = mid; else lo = mid + 1; } return lo; };
      const first = await least(async (m) => (await upTo(m)) > 0) - 1, last = await least(async (m) => (await upTo(m)) >= full) - 1;
      if (first < 0 || last < first) return null;
      const ends = lines.map((l) => (l.x - lines[0].x) * Math.cos(l.ang) + (l.y - lines[0].y) * Math.sin(l.ang)), span = Math.max(...ends.map((e, k) => e + lines[k].w)) - Math.min(...ends);
      const move = `[${(-span / lines[0].h * 1000).toFixed(2)}] TJ`, rest = before.filter((x) => !target(x));
      const good = async (drop, fill) => {                     // nothing else on the page may move or disappear
        const after = await read(without(data, ops, (i) => drop.has(i), fill)); if (mine(after)) return false;
        const left = after.filter((x) => !target(x));
        if (squash(left.map((x) => x.str).join('')) !== squash(rest.map((x) => x.str).join(''))) return false;
        return left.every((x) => rest.some((y) => Math.abs(x.y - y.y) < 0.7 && x.x > y.x - 0.8 && x.x + x.w < y.x + y.w + 1.2));
      };
      const all = new Set(); for (let i = first; i <= last; i++) all.add(i);
      const tries = [[all, { [last]: move }], [all, {}]];
      for (const [d, f] of tries) if (await good(d, f)) return { drop: [...d], fill: f };
      if (last - first > 60) return null;
      const some = new Set(); for (let i = first; i <= last; i++) if ((await upTo(i + 1)) > (await upTo(i))) some.add(i);
      const end = Math.max(...some);
      for (const f of [{ [end]: move }, {}]) if (await good(some, f)) return { drop: [...some], fill: f };
      return null;
    }
    const lineKey = (pg, l) => `${pg.i}|${l.x.toFixed(1)}|${l.y.toFixed(1)}|${l.str}`;
    const edits = (i) => objs.filter((o) => o.type === 'edit' && o.page === i);
    // Pieces on the same baseline are often drawn by one command, so they are taken out together.
    const base1 = (o) => o.line.y * Math.cos(o.ang) - o.line.x * Math.sin(o.ang);
    const groupOf = (o) => edits(o.page).filter((x) => Math.abs(x.ang - o.ang) < 0.01 && Math.abs(base1(x) - base1(o)) < 1).sort((a, b) => (a.key < b.key ? -1 : 1));
    const groupKey = (o) => groupOf(o).map((x) => x.key).join('\n');
    const planOf = (o) => (plans[groupKey(o)] || []).find((p) => p.keys.includes(o.key));
    const covered = (o) => plans[groupKey(o)] !== undefined && (!planOf(o) || o.scan);
    function stripPage(page, i) {
      const ok = new Set(edits(i).map(planOf).filter(Boolean)); if (!ok.size) return;
      const data = pageContent(page), drop = new Set(), fill = {}; ok.forEach((p) => { p.drop.forEach((k) => drop.add(k)); Object.assign(fill, p.fill); });
      setContent(page, without(data, showOps(data), (k) => drop.has(k), fill));
    }

    // ---------- the editor ----------
    const el = document.createElement('div'); el.className = 'pd-ed pd-pdf'; ed.el = el;
    const T = [['edit', 'pointer', 'Change text'], ['text', 'type', 'Add text'], ['hl', 'highlighter', 'Highlight'], ['draw', 'pencil', 'Draw'], ['cover', 'eraser', 'Cover'], ['img', 'photos', 'Picture']];
    const HINT = { edit: 'Click a line of text to change it. Click something you added to move or delete it.', text: 'Click where the text should start.', hl: 'Drag over what you want to highlight.', draw: 'Draw with the mouse, for example a signature.', cover: 'Drag over an area to hide it. The covered text stays inside the file: to remove text, use Change text and empty the line.', img: '' };
    el.innerHTML = `<div class="pd-etools"><button class="icon-btn" data-p="undo" title="Undo (Ctrl+Z)">${ic('undo')}</button><button class="icon-btn" data-p="redo" title="Redo (Ctrl+Y)">${ic('redo')}</button><i></i>
        <div class="pd-seg">${T.map(([id, i, n]) => `<button class="btn" data-tool="${id}">${ic(i)}${n}</button>`).join('')}</div>
        <div class="pd-pz"><button class="icon-btn" data-p="out" title="Smaller">${ic('zoomOut')}</button><span class="pd-zoom"></span><button class="icon-btn" data-p="in" title="Bigger">${ic('zoomIn')}</button></div></div>
      <div class="pd-hint pd-dim"><div class="pd-popt"></div><span></span></div><div class="pd-viewer"></div>`;
    const box = el.querySelector('.pd-viewer'), popt = el.querySelector('.pd-popt');
    box.innerHTML = pages.map((p) => `<div class="pd-vp pd-ep" data-n="${p.i}"><canvas></canvas><svg viewBox="0 0 ${p.w} ${p.h}" preserveAspectRatio="none"><g class="tl"></g><g class="ob"></g></svg><span>${p.i + 1}</span></div>`).join('');
    const boxOf = (i) => box.children[i], find = (id) => objs.find((o) => o.id === id), scale = (i) => boxOf(i).clientWidth / pages[i].w;
    function push() { hist.push(JSON.stringify(objs)); redo.length = 0; if (hist.length > 200) hist.shift(); }
    function changed(list) { ed.dirty = true; (list || pages.map((p) => p.i)).forEach((i) => { drawObjs(i); paint(i); }); tools(); if (ed.onchange) ed.onchange(); }
    function travel(a, b) { if (writing) finish(); if (!a.length) return; b.push(JSON.stringify(objs)); objs = JSON.parse(a.pop()); sel = null; changed(); objs.filter((o) => o.type === 'edit').forEach(prepare); }

    const visible = new Set();
    let seen = null;
    function layout() {
      const widest = Math.max(...pages.map((p) => p.w)), w = (i) => Math.round(820 * zoom * pages[i].w / widest);
      pages.forEach((p) => { const b = boxOf(p.i); b.style.width = w(p.i) + 'px'; b.style.height = Math.round(w(p.i) * p.h / p.w) + 'px'; });
      el.querySelector('.pd-zoom').textContent = Math.round(zoom * 100) + '%';
      if (seen) seen.disconnect(); visible.clear();
      seen = new IntersectionObserver((es) => es.forEach((e) => { const i = +e.target.dataset.n; if (e.isIntersecting) { visible.add(i); paint(i); } else visible.delete(i); }), { root: document.getElementById('main'), rootMargin: '700px 0px' });
      [...box.children].forEach((b) => seen.observe(b));
    }
    async function paint(i) {                                  // the page, with changed lines really taken out
      const p = pages[i], b = boxOf(i); if (!visible.has(i)) return;
      const list = edits(i).filter(planOf), key = list.map((o) => o.key).sort().join('\n') + '@' + b.clientWidth;
      if (p.key === key) return; p.key = key;
      let page = p.page, temp = null;
      try {
        if (list.length) { const one = await PDFDocument.create(), [cp] = await one.copyPages(base, [i]); one.addPage(cp); stripPage(one.getPage(0), i); temp = await show(await one.save({ updateFieldAppearances: false })); page = await temp.getPage(1); }
        const vp = page.getViewport({ scale: b.clientWidth / p.w * Math.min(2, window.devicePixelRatio || 1), rotation: p.rot }), c = document.createElement('canvas');
        c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height); const g = c.getContext('2d', { willReadFrequently: true }); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
        await page.render({ canvasContext: g, viewport: vp }).promise;
        if (p.key === key) {
          b.querySelector('canvas').replaceWith(c);
          // A scan: the letters are part of a picture, so the old ones still show and must be covered.
          list.filter((o) => o.scan === undefined).forEach((o) => { o.scan = o.ink > 0 && colorsAt(i, o.line)[2] > o.ink * 0.6; if (o.scan) drawObjs(i); });
        }
      } catch (e) { console.warn(e); p.key = ''; }
      if (temp) temp.destroy();
      drawLines(i);
    }
    async function drawLines(i) {
      const g = boxOf(i).querySelector('.tl'), l = await linesOf(pages[i]).catch(() => []), gone = new Set(edits(i).map((o) => o.key));
      g.innerHTML = l.map((x, k) => (gone.has(lineKey(pages[i], x)) ? '' : `<rect data-line="${k}" x="${x.x - 1}" y="${x.y - x.h * 0.92}" width="${Math.max(4, x.w + 2)}" height="${x.h * 1.2}" transform="rotate(${x.ang * 180 / Math.PI} ${x.x} ${x.y})"/>`)).join('');
    }
    const textSvg = (o) => `<text data-id="${o.id}" transform="rotate(${(o.ang || 0) * 180 / Math.PI} ${o.x} ${o.y})" fill="${o.color}" style="${cssFont(o)};font-size:${o.size}px">${o.text.split('\n').map((t, k) => `<tspan x="${o.x}" y="${o.y + k * o.size * LINE}" xml:space="preserve">${esc(t) || ' '}</tspan>`).join('')}</text>`;
    const pathD = (pts) => pts.map((q, k) => (k ? 'L' : 'M') + q[0].toFixed(2) + ' ' + q[1].toFixed(2)).join(' ');
    function drawObjs(i) {
      const g = boxOf(i).querySelector('.ob');
      g.innerHTML = edits(i).filter(covered).map((o) => `<rect x="${o.line.x - 0.5}" y="${o.line.y - o.line.h * 0.95}" width="${o.line.w + 1}" height="${o.line.h * 1.25}" fill="${o.bg}" transform="rotate(${o.ang * 180 / Math.PI} ${o.line.x} ${o.line.y})"/>`).join('') + objs.filter((o) => o.page === i && !(writing && writing.id === o.id)).map((o) => {
        if (o.type === 'edit') return textSvg(o);
        if (o.type === 'text') return textSvg(o);
        if (o.type === 'hl') return `<rect data-id="${o.id}" x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" fill="${o.color}" style="mix-blend-mode:multiply"/>`;
        if (o.type === 'cover') return `<rect data-id="${o.id}" x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" fill="${o.color}"/>`;
        if (o.type === 'img') return `<image data-id="${o.id}" href="${images[o.img].url}" x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" preserveAspectRatio="none"/>`;
        return `<path data-id="${o.id}" d="${pathD(o.pts)}" fill="none" stroke="${o.color}" stroke-width="${o.size}" stroke-linecap="round" stroke-linejoin="round"/>`;
      }).join('');
      const o = sel && find(sel), n = o && o.page === i && g.querySelector(`[data-id="${sel}"]`);
      if (n) {
        const r = n.getBBox(), t = n.getAttribute('transform') || '', k = 5 / scale(i);
        g.insertAdjacentHTML('beforeend', `<rect class="pd-selbox" x="${r.x - 2}" y="${r.y - 2}" width="${r.width + 4}" height="${r.height + 4}" transform="${t}"/>${o.type === 'img' ? `<circle class="pd-grab" data-grab="${o.id}" cx="${o.x + o.w}" cy="${o.y + o.h}" r="${k}"/>` : ''}`);
      }
    }
    function tools() {
      el.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === tool));
      el.querySelector('[data-p="undo"]').disabled = !hist.length; el.querySelector('[data-p="redo"]').disabled = !redo.length;
      el.querySelector('.pd-hint > span').textContent = HINT[tool]; box.dataset.tool = tool;
      const o = sel && find(sel), kind = o ? o.type : tool, txt = kind === 'text' || (kind === 'edit' && o), dots = kind === 'hl' ? HLS : txt || kind === 'draw' ? COLORS : [];
      const now = o ? o.color : kind === 'hl' ? hl : color, s = o ? o.size : size;
      popt.innerHTML = `${dots.map((c) => `<button class="pd-dot ${c === now ? 'on' : ''}" data-c="${c}" style="--dot:${c}" title="Colour"></button>`).join('')}
        ${txt ? `<button class="icon-btn" data-o="less" title="Smaller text">${ic('zoomOut')}</button><span class="pd-zoom">${+s.toFixed(1)}</span><button class="icon-btn" data-o="more" title="Bigger text">${ic('zoomIn')}</button><button class="icon-btn ${(o ? o.bold : bold) ? 'on' : ''}" data-o="bold" title="Bold">${ic('bold')}</button>` : ''}
        ${o ? `<button class="btn" data-o="del">${ic('trash')}Delete</button>` : ''}`;
      popt.querySelectorAll('button').forEach((b) => { b.onmousedown = (e) => e.preventDefault(); b.onclick = () => option(b.dataset); });
    }
    function option(d) {
      const o = sel && find(sel);
      if (o) push();
      if (d.c) { if (o) o.color = d.c; if (o ? o.type === 'hl' : tool === 'hl') hl = d.c; else color = d.c; }
      if (d.o === 'less' || d.o === 'more') { const f = (x) => Math.max(5, Math.min(120, Math.round(x + (d.o === 'more' ? 1 : -1)))); if (o) o.size = f(o.size); if (!o || o.type === 'text') size = f(o ? o.size - (d.o === 'more' ? 1 : -1) : size); }
      if (d.o === 'bold') { if (o) o.bold = !o.bold; if (!o || o.type === 'text') bold = o ? o.bold : !bold; }
      if (d.o === 'del') { objs = objs.filter((x) => x !== o); sel = null; }
      if (writing) { Object.assign(writing, { color: o ? o.color : color, size: o ? o.size : size, bold: o ? o.bold : bold }); styleInput(); }
      if (o) changed([o.page]); else tools();
    }

    // ---------- writing ----------
    let input = null;
    function styleInput() {
      const k = scale(writing.page), o = writing;
      input.style.cssText = `${cssFont(o)};font-size:${o.size * k}px;line-height:${LINE};color:${o.color};left:${o.x * k}px;top:${(o.y - o.size * (ASC + (LINE - 1.117) / 2)) * k}px;background:${o.type === 'edit' ? o.bg : 'transparent'}`; fit();
    }
    function fit() { const k = scale(writing.page), w = document.createElement('canvas').getContext('2d'); w.font = `${writing.bold ? 700 : 400} ${writing.size * k}px ${writing.serif ? 'PdSerif' : 'PdSans'}`; const l = input.value.split('\n'); input.style.width = Math.max(writing.type === 'edit' ? writing.line.w * k + 8 : 60, ...l.map((t) => w.measureText(t).width + 14)) + 'px'; input.style.height = l.length * writing.size * k * LINE + 4 + 'px'; }
    function write(o, fresh) {
      if (writing) finish();
      writing = { ...o, fresh }; sel = null; drawObjs(o.page);
      input = document.createElement('textarea'); input.className = 'pd-write'; input.spellcheck = false; input.value = o.text; boxOf(o.page).appendChild(input); styleInput(); tools();
      input.focus({ preventScroll: true }); input.setSelectionRange(o.text.length, o.text.length); input.oninput = fit;
      input.onblur = () => setTimeout(() => { if (writing && input && document.activeElement !== input) finish(); }, 0);
      input.onkeydown = (e) => { if (e.key === 'Escape') { e.preventDefault(); finish(true); } else if (e.key === 'Enter' && (writing.type === 'edit' || e.ctrlKey)) { e.preventDefault(); finish(); } };
    }
    function finish(cancel) {
      if (!writing) return; const w = writing, text = input.value; input.onblur = null; input.remove(); input = null; writing = null;
      const { fresh, ...o } = w; o.text = text;
      const old = find(o.id), look = (x) => JSON.stringify([x.text, x.color, x.size, x.bold]);
      if (cancel || (fresh ? (o.type === 'text' ? !text.trim() : text === o.line.str) : look(o) === look(old))) { drawObjs(o.page); drawLines(o.page); tools(); return; }
      push();
      if (o.type === 'edit') pushAlong(o, width(o) - (fresh ? o.line.w : width(old)));
      if (fresh) objs.push(o); else if (o.type === 'text' && !text.trim()) objs = objs.filter((x) => x.id !== o.id); else Object.assign(old, o);
      changed([o.page]); drawLines(o.page); warn(text);
      if (o.type === 'edit') prepare(o);
    }
    function width(o) { const c = document.createElement('canvas').getContext('2d'); c.font = `${o.italic ? 'italic ' : ''}${o.bold ? 700 : 400} 100px ${o.serif ? 'PdSerif' : 'PdSans'}`; return Math.max(...o.text.split('\n').map((t) => c.measureText(t).width)) * o.size / 100; }
    // The rest of the same line (words in another font) moves along when a piece gets longer or shorter.
    function pushAlong(o, by) {
      if (Math.abs(by) < 0.3) return;
      const pg = pages[o.page], cos = Math.cos(o.ang), sin = Math.sin(o.ang); let end = o.line, next;
      const after = (l) => { const dx = l.x - end.x, dy = l.y - end.y, along = dx * cos + dy * sin, gap = along - end.w; return along > 0.1 && Math.abs(l.ang - o.ang) < 0.01 && Math.abs(dy * cos - dx * sin) < end.h * 0.15 && gap > -end.h * 0.3 && gap < end.h * 0.9; };
      const far = (l) => (l.x - end.x) * cos + (l.y - end.y) * sin;
      while ((next = pg.lines.filter(after).sort((a, b) => far(a) - far(b))[0])) {
        const key = lineKey(pg, next); let x = edits(o.page).find((e) => e.key === key);
        const fresh = !x; if (fresh) { x = asEdit(o.page, next); objs.push(x); }
        x.x += by * cos; x.y += by * sin; end = next;
        if (fresh) by += width(x) - next.w;                    // it is written in Pdev's own font now
      }
    }
    async function warn(text) {
      const f = fontkit.create(new Uint8Array(await fontBytes(fontFile({})))), bad = [...new Set([...text])].filter((c) => c !== '\n' && !f.hasGlyphForCodePoint(c.codePointAt(0)));
      if (bad.length && opts.say) opts.say('Some characters can\'t be written', bad.slice(0, 8).join(' '));
    }
    const jobs = new Map();
    function prepare(o) {
      const key = groupKey(o); if (jobs.has(key)) return jobs.get(key);
      const group = groupOf(o), pg = pages[o.page], one = (list) => plan(pg, list.map((x) => x.line)).catch((e) => { console.warn(e); return null; }).then((r) => r && { ...r, keys: list.map((x) => x.key) });
      const job = (async () => {
        const all = await one(group), found = all ? [all] : group.length > 1 ? (await group.reduce(async (p, x) => [...await p, await one([x])], Promise.resolve([]))).filter(Boolean) : [];
        plans[key] = found;
        if (group.some((x) => !found.some((p) => p.keys.includes(x.key))) && opts.say) opts.say('The old text is covered, not removed', 'This page is built in a way that keeps it inside the file.');
        drawObjs(o.page); await paint(o.page);
      })();
      jobs.set(key, job); return job;
    }
    const editLine = (i, k) => write(asEdit(i, pages[i].lines[k]), true);
    function asEdit(i, l) {
      const pg = pages[i]; let f = null; try { f = pg.page.commonObjs.has(l.font) ? pg.page.commonObjs.get(l.font) : null; } catch (e) { /* not loaded */ }
      const name = (f && f.name) || '', serif = /times|serif|roman|georgia|garamond|cambria|caladea|minion|book|palatino|cmr|cmbx/i.test(name) && !/sans/i.test(name) || (!name || !/arial|helvet|calibri|sans|verdana|segoe|roboto|inter/i.test(name)) && l.fam === 'serif';
      const [fg, bg, ink] = colorsAt(i, l);
      return { id: nextId++, page: i, type: 'edit', key: lineKey(pg, l), line: { x: l.x, y: l.y, w: l.w, h: l.h, ang: l.ang, str: l.str }, x: l.x, y: l.y, ang: l.ang, size: l.h, text: l.str, serif, bold: !!(f && (f.bold || f.black)) || /bold|black|heavy|semibold|cmbx/i.test(name), italic: !!(f && f.italic) || /italic|oblique/i.test(name), color: fg, bg, ink };
    }
    function colorsAt(i, l) {                                  // the colour of the letters and of the paper behind them
      const c = boxOf(i).querySelector('canvas'), k = c.width / pages[i].w; if (Math.abs(l.ang) > 0.01) return ['#000000', '#ffffff', 0];
      const d = c.getContext('2d').getImageData(Math.max(0, Math.floor(l.x * k)), Math.max(0, Math.floor((l.y - l.h * 0.8) * k)), Math.max(1, Math.ceil(l.w * k)), Math.max(1, Math.ceil(l.h * k))).data, n = {};
      for (let p = 0; p < d.length; p += 4) { const q = (d[p] << 16) | (d[p + 1] << 8) | d[p + 2]; n[q] = (n[q] || 0) + 1; }
      const rgb = (q) => [q >> 16, (q >> 8) & 255, q & 255], bg = +Object.keys(n).sort((a, b) => n[b] - n[a])[0], B = rgb(bg);
      const far = (q) => rgb(q).reduce((s, v, j) => s + (v - B[j]) ** 2, 0), keys = Object.keys(n).map(Number), max = Math.max(...keys.map(far)); let fg = keys.filter((q) => far(q) > max * 0.85).sort((a, b) => n[b] - n[a])[0], ink = keys.reduce((t, q) => t + (far(q) > 9000 ? n[q] : 0), 0) / (d.length / 4);
      if (!max || rgb(fg).every((v) => v < 28)) fg = 0;
      const hex = (q) => '#' + q.toString(16).padStart(6, '0'); return [hex(fg), hex(bg), ink];
    }

    // ---------- mouse ----------
    let drag = null;
    box.addEventListener('pointerdown', (e) => {
      if (e.button || e.target.classList.contains('pd-write')) return;
      const b = e.target.closest('.pd-ep'); if (!b) return;
      const i = +b.dataset.n, r = b.getBoundingClientRect(), k = r.width / pages[i].w, x = (e.clientX - r.left) / k, y = (e.clientY - r.top) / k;
      const was = !!writing; e.preventDefault(); if (writing) finish(); el.focus({ preventScroll: true });
      const hit = e.target.closest('[data-id]'), grab = e.target.closest('[data-grab]');
      drag = { i, k, r, x, y, x0: x, y0: y };
      if (grab) Object.assign(drag, { mode: 'size', o: find(+grab.dataset.grab), from: JSON.stringify(objs) });
      else if (tool === 'edit' || (tool === 'text' && hit)) {
        if (hit) { const o = find(+hit.dataset.id); Object.assign(drag, { mode: 'move', o, again: sel === o.id, from: JSON.stringify(objs), start: JSON.stringify(o) }); sel = o.id; drawObjs(i); tools(); }
        else { const l = e.target.closest('[data-line]'); if (sel) { const p = find(sel); sel = null; if (p) drawObjs(p.page); tools(); } drag = null; if (l) editLine(i, +l.dataset.line); }
      } else if (tool === 'text') { drag = null; if (sel) { const p = find(sel); sel = null; if (p) drawObjs(p.page); } else if (!was) write({ id: nextId++, page: i, type: 'text', x, y: y + size * 0.3, size, color, bold, italic: false, serif: false, text: '' }, true); tools(); }
      else if (tool === 'draw') { drag.mode = 'draw'; drag.o = { id: nextId++, page: i, type: 'draw', pts: [[x, y]], color, size: 1.8 }; }
      else if (tool === 'hl' || tool === 'cover') { drag.mode = 'rect'; drag.o = { id: nextId++, page: i, type: tool, x, y, w: 0, h: 0, color: tool === 'hl' ? hl : colorsAt(i, { x: x - 2, y: y + 2, w: 4, h: 4, ang: 0 })[1] }; }
      if (drag) { try { b.setPointerCapture(e.pointerId); } catch (err) { /* already released */ } }
    });
    box.addEventListener('pointermove', (e) => {
      if (!drag) return; const d = drag, p = pages[d.i], x = Math.max(0, Math.min(p.w, (e.clientX - d.r.left) / d.k)), y = Math.max(0, Math.min(p.h, (e.clientY - d.r.top) / d.k)), o = d.o;
      if (Math.hypot(x - d.x0, y - d.y0) > 2 / d.k) d.moved = true; if (!d.moved) return;
      if (d.mode === 'move') { const s = JSON.parse(d.start), dx = x - d.x0, dy = y - d.y0; if (o.pts) o.pts = s.pts.map((q) => [q[0] + dx, q[1] + dy]); else { o.x = s.x + dx; o.y = s.y + dy; } drawObjs(d.i); return; }
      if (d.mode === 'size') { const f = o.h / o.w; o.w = Math.max(8, x - o.x); o.h = o.w * f; drawObjs(d.i); return; }
      if (d.mode === 'draw') o.pts.push([x, y]); else { o.x = Math.min(x, d.x0); o.y = Math.min(y, d.y0); o.w = Math.abs(x - d.x0); o.h = Math.abs(y - d.y0); }
      objs.push(o); drawObjs(d.i); objs.pop();
    });
    const up = () => {
      if (!drag) return; const d = drag; drag = null;
      if (d.mode === 'move' || d.mode === 'size') { if (d.moved) { hist.push(d.from); redo.length = 0; changed([d.i]); } else if (d.mode === 'move' && d.again && d.o.text !== undefined) write(d.o); return; }
      if (!d.moved || (d.mode === 'rect' && (d.o.w < 2 || d.o.h < 2))) { drawObjs(d.i); return; }
      push(); objs.push(d.o); changed([d.i]);
    };
    box.addEventListener('pointerup', up); box.addEventListener('pointercancel', up);
    async function addPicture() {
      const f = opts.pickImage && await opts.pickImage(); if (!f) return;
      const png = f.bytes[0] === 0x89, url = URL.createObjectURL(new Blob([f.bytes], { type: png ? 'image/png' : 'image/jpeg' })), im = new Image();
      await new Promise((ok, no) => { im.onload = ok; im.onerror = () => no(new Error('This picture can\'t be read')); im.src = url; });
      const main = document.getElementById('main'), mid = main ? main.getBoundingClientRect().top + main.clientHeight / 2 : 300;
      const i = Math.max(0, [...box.children].findIndex((b) => b.getBoundingClientRect().bottom > mid)), p = pages[i], id = nextId++, w = Math.min(p.w * 0.4, im.naturalWidth * 0.75), h = w * im.naturalHeight / im.naturalWidth;
      images[id] = { bytes: f.bytes, png, url }; push();
      const y = Math.max(10, Math.min(p.h - h - 10, (mid - boxOf(i).getBoundingClientRect().top) / scale(i) - h / 2));
      objs.push({ id, img: id, page: i, type: 'img', x: (p.w - w) / 2, y, w, h }); sel = id; changed([i]);
    }
    el.tabIndex = -1;
    el.addEventListener('keydown', (e) => {
      const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase(); if (mod && k === 'k') return;
      const typing = e.target.classList.contains('pd-write'); if (typing || mod || sel) e.stopPropagation();
      if (mod && k === 's') { e.preventDefault(); if (writing) finish(); if (ed.onsave) ed.onsave(e.shiftKey); return; }
      if (typing) return;
      if (mod && k === 'z') { e.preventDefault(); if (e.shiftKey) travel(redo, hist); else travel(hist, redo); }
      else if (mod && k === 'y') { e.preventDefault(); travel(redo, hist); }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && sel) { e.preventDefault(); option({ o: 'del' }); }
      else if (e.key === 'Escape' && sel) { const o = find(sel); sel = null; drawObjs(o.page); tools(); }
    });
    el.querySelectorAll('[data-tool]').forEach((b) => b.onclick = () => { if (writing) finish(); const p = sel && find(sel); sel = null; if (p) drawObjs(p.page); if (b.dataset.tool === 'img') { tool = 'edit'; tools(); addPicture().catch((e) => opts.say && opts.say('Can\'t add the picture', e.message)); return; } tool = b.dataset.tool; tools(); });
    el.querySelectorAll('[data-p]').forEach((b) => b.onclick = () => {
      const c = b.dataset.p; if (c === 'undo') return travel(hist, redo); if (c === 'redo') return travel(redo, hist);
      if (writing) finish(); zoom = Math.max(0.4, Math.min(3, Math.round((zoom + (c === 'in' ? 0.2 : -0.2)) * 10) / 10)); layout(); pages.forEach((p) => drawObjs(p.i));
    });

    // ---------- save ----------
    ed.save = async () => {
      if (writing) finish();
      await Promise.all(objs.filter((o) => o.type === 'edit').map((o) => prepare(o)));
      const out = await PDFDocument.load(bytes), list = out.getPages(), fonts = {}, pics = {}; out.registerFontkit(fontkit);
      const { rgb, degrees, BlendMode, LineCapStyle } = PDFLib, col = (h) => { const n = parseInt(h.slice(1), 16); return rgb((n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255); };
      for (const p of pages) {
        const mine = objs.filter((o) => o.page === p.i); if (!mine.length) continue;
        const page = list[p.i], pt = (x, y) => { const [a, b] = p.vp.convertToPdfPoint(x, y); return { x: a, y: b }; };
        const area = (x, y, w, h) => { const a = pt(x, y), b = pt(x + w, y + h); return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) }; };
        stripPage(page, p.i);
        const unit = (() => { const a = pt(0, 0), b = pt(1, 0); return Math.hypot(a.x - b.x, a.y - b.y); })();
        for (const o of edits(p.i).filter(covered)) { const l = o.line, up = [Math.sin(l.ang), -Math.cos(l.ang)], q = pt(l.x - up[0] * l.h * 0.3, l.y - up[1] * l.h * 0.3); page.drawRectangle({ ...q, width: (l.w + 1) * unit, height: l.h * 1.25 * unit, color: col(o.bg), rotate: degrees(p.rot - l.ang * 180 / Math.PI) }); }
        for (const o of mine) {
          if (o.type === 'edit' || o.type === 'text') {
            const file = fontFile(o), font = fonts[file] || (fonts[file] = await out.embedFont(await fontBytes(file), { subset: true })), a = o.ang || 0;
            o.text.split('\n').forEach((t, k) => { if (!t.trim()) return; const d = k * o.size * LINE; page.drawText(t.replace(/\t/g, '    '), { ...pt(o.x - Math.sin(a) * d, o.y + Math.cos(a) * d), size: o.size * unit, font, color: col(o.color), rotate: degrees(p.rot - a * 180 / Math.PI) }); });
          } else if (o.type === 'hl') page.drawRectangle({ ...area(o.x, o.y, o.w, o.h), color: col(o.color), blendMode: BlendMode.Multiply });
          else if (o.type === 'cover') page.drawRectangle({ ...area(o.x, o.y, o.w, o.h), color: col(o.color) });
          else if (o.type === 'draw') page.drawSvgPath(pathD(o.pts.map((q) => { const z = pt(q[0], q[1]); return [z.x, -z.y]; })), { x: 0, y: 0, borderColor: col(o.color), borderWidth: o.size * unit, borderLineCap: LineCapStyle.Round });
          else { const im = images[o.img], x = pics[o.img] || (pics[o.img] = im.png ? await out.embedPng(im.bytes) : await out.embedJpg(im.bytes)); page.drawImage(x, { ...pt(o.x, o.y + o.h), width: o.w * unit, height: o.h * unit, rotate: degrees(p.rot) }); }
        }
      }
      return out.save({ updateFieldAppearances: false });
    };
    ed.saved = () => { ed.dirty = false; };
    ed.focus = () => el.focus({ preventScroll: true });
    ed.commit = () => { if (writing) finish(); };
    ed.attached = () => { layout(); pages.forEach((p) => drawObjs(p.i)); };
    ed.close = () => { if (seen) seen.disconnect(); Object.values(images).forEach((i) => URL.revokeObjectURL(i.url)); doc.destroy(); };
    tools();
    return ed;
  }
  return { open };
})();
