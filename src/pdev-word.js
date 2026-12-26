// ================= DotBase Pdev: Word editor =================
// Edits a .docx in place. The page shows the paragraphs of word/document.xml; on save only the paragraphs
// that changed are written again, so headers, styles, pictures, comments and fields stay as they were.
const PdevWord = (() => {
  const XML_NS = 'http://www.w3.org/XML/1998/namespace';
  const R_NS = /officeDocument.*relationships$/;
  const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
  const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  // Word is strict about the order of these children.
  const RPR = ['rStyle', 'rFonts', 'b', 'bCs', 'i', 'iCs', 'caps', 'smallCaps', 'strike', 'dstrike', 'outline', 'shadow', 'emboss', 'imprint', 'noProof', 'snapToGrid', 'vanish', 'webHidden', 'color', 'spacing', 'w', 'kern', 'position', 'sz', 'szCs', 'highlight', 'u', 'effect', 'bdr', 'shd', 'fitText', 'vertAlign', 'rtl', 'cs', 'em', 'lang', 'eastAsianLayout', 'specVanish', 'oMath'];
  const PPR = ['pStyle', 'keepNext', 'keepLines', 'pageBreakBefore', 'framePr', 'widowControl', 'numPr', 'suppressLineNumbers', 'pBdr', 'shd', 'tabs', 'suppressAutoHyphens', 'kinsoku', 'wordWrap', 'overflowPunct', 'topLinePunct', 'autoSpaceDE', 'autoSpaceDN', 'bidi', 'adjustRightInd', 'snapToGrid', 'spacing', 'ind', 'contextualSpacing', 'mirrorIndents', 'suppressOverlap', 'jc', 'textDirection', 'textAlignment', 'textboxTightWrap', 'outlineLvl', 'divId', 'cnfStyle', 'rPr', 'sectPr', 'pPrChange'];

  function parseXml(text, what) {
    const d = new DOMParser().parseFromString(text, 'application/xml');
    if (d.getElementsByTagName('parsererror').length) throw new Error(`${what} in this file is damaged`);
    return d;
  }
  function xmlText(doc) {
    const s = new XMLSerializer().serializeToString(doc);
    return s.startsWith('<?xml') ? s : '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + s;
  }

  async function open(bytes, opts = {}) {
    let zip;
    try { zip = await JSZip.loadAsync(bytes); }
    catch (e) { throw new Error('This Word file is damaged or has a password'); }
    const rootRels = zip.file('_rels/.rels') ? parseXml(await zip.file('_rels/.rels').async('string'), 'The index') : null;
    const mainRel = rootRels && [...rootRels.getElementsByTagName('Relationship')].find((r) => /\/officeDocument$/.test(r.getAttribute('Type')));
    const docPath = (mainRel ? mainRel.getAttribute('Target') : 'word/document.xml').replace(/^\//, '');
    if (!zip.file(docPath)) throw new Error('This is not a Word document');
    const dir = docPath.replace(/[^/]*$/, '');
    const relPath = `${dir}_rels/${docPath.slice(dir.length)}.rels`;
    const relDoc = parseXml(zip.file(relPath) ? await zip.file(relPath).async('string') : `<Relationships xmlns="${REL}"/>`, 'The index');
    const rels = {};
    for (const r of relDoc.getElementsByTagName('Relationship')) rels[r.getAttribute('Id')] = { type: r.getAttribute('Type'), target: r.getAttribute('Target'), ext: r.getAttribute('TargetMode') === 'External' };
    const abs = (t) => (t.startsWith('/') ? t.slice(1) : (dir + t).replace(/[^/]+\/\.\.\//g, ''));
    const partPath = (kind) => { const r = Object.values(rels).find((x) => x.type.endsWith('/' + kind)); return r ? abs(r.target) : null; };
    const xml = parseXml(await zip.file(docPath).async('string'), 'The text');
    const W = xml.documentElement.namespaceURI;
    const body = [...xml.documentElement.children].find((n) => n.localName === 'body');
    if (!body) throw new Error('This is not a Word document');

    const kid = (n, name) => { if (n) for (const c of n.children) if (c.localName === name && c.namespaceURI === W) return c; return null; };
    const kids = (n, name) => (n ? [...n.children].filter((c) => c.localName === name && c.namespaceURI === W) : []);
    const at = (n, name) => (n ? n.getAttributeNS(W, name) || n.getAttribute('w:' + name) : null);
    const val = (n) => at(n, 'val');
    const on = (n) => !['0', 'false', 'off', 'none'].includes(val(n) || '1');
    const mk = (name, attrs = {}, d = xml) => { const e = d.createElementNS(W, 'w:' + name); for (const k in attrs) e.setAttributeNS(W, 'w:' + k, attrs[k]); return e; };
    function put(parent, node, order) {           // insert (or replace) a property in schema order
      const old = kid(parent, node.localName); if (old) old.remove();
      const pos = order.indexOf(node.localName);
      const next = [...parent.children].find((c) => order.indexOf(c.localName) > pos);
      parent.insertBefore(node, next || null);
    }

    // ---------- styles ----------
    const themeFonts = {}, themePath = partPath('theme');
    if (themePath && zip.file(themePath)) {
      const all = [...parseXml(await zip.file(themePath).async('string'), 'The theme').getElementsByTagName('*')];
      for (const k of ['major', 'minor']) { const f = all.find((n) => n.localName === k + 'Font'), l = f && [...f.children].find((n) => n.localName === 'latin'); if (l) themeFonts[k] = l.getAttribute('typeface'); }
    }
    const stylesPath = partPath('styles');
    const stylesDoc = stylesPath && zip.file(stylesPath) ? parseXml(await zip.file(stylesPath).async('string'), 'The style list') : null;
    const styles = {}; let normalId = null, stylesDirty = false;
    function runProps(r) {
      const o = {}; if (!r) return o;
      for (const c of r.children) switch (c.localName) {
        case 'b': o.b = on(c); break; case 'i': o.i = on(c); break;
        case 'u': o.u = on(c); break; case 'strike': o.strike = on(c); break;
        case 'caps': o.caps = on(c); break; case 'vanish': o.hidden = on(c); break;
        case 'sz': o.sz = +val(c) / 2; break;
        case 'color': o.color = /^[0-9a-f]{6}$/i.test(val(c) || '') ? '#' + val(c) : null; break;
        case 'rFonts': { const th = at(c, 'asciiTheme') || at(c, 'hAnsiTheme'), f = (th && themeFonts[th.slice(0, 5)]) || at(c, 'ascii') || at(c, 'hAnsi'); if (f) o.font = f; break; }
        case 'highlight': o.hl = val(c); break;
        case 'shd': if (/^[0-9a-f]{6}$/i.test(at(c, 'fill') || '')) o.bg = '#' + at(c, 'fill'); break;
        case 'vertAlign': o.va = val(c); break;
      }
      return o;
    }
    function parProps(p) {
      const o = {}; if (!p) return o;
      const jc = kid(p, 'jc'), sp = kid(p, 'spacing'), ind = kid(p, 'ind'), num = kid(p, 'numPr');
      if (jc) o.jc = val(jc);
      if (sp) {
        if (at(sp, 'before') != null) o.before = +at(sp, 'before') / 20;
        if (at(sp, 'after') != null) o.after = +at(sp, 'after') / 20;
        if (at(sp, 'line')) { const rule = at(sp, 'lineRule'); o.line = rule === 'exact' || rule === 'atLeast' ? +at(sp, 'line') / 20 + 'pt' : (+at(sp, 'line') / 240 * 1.2).toFixed(2); }
      }
      if (ind) {
        const l = at(ind, 'left') || at(ind, 'start'); if (l != null) o.left = +l / 20;
        if (at(ind, 'hanging')) o.first = -at(ind, 'hanging') / 20; else if (at(ind, 'firstLine')) o.first = +at(ind, 'firstLine') / 20;
      }
      if (num) { if (kid(num, 'numId')) o.num = val(kid(num, 'numId')); if (kid(num, 'ilvl')) o.lvl = +val(kid(num, 'ilvl')); }
      return o;
    }
    let base = { r: { sz: 10 }, p: {} };
    function readStyles() {
      for (const k in styles) delete styles[k];
      if (!stylesDoc) return;
      const dd = kid(stylesDoc.documentElement, 'docDefaults');
      if (dd) base = { r: { sz: 10, ...runProps(kid(kid(dd, 'rPrDefault'), 'rPr')) }, p: parProps(kid(kid(dd, 'pPrDefault'), 'pPr')) };
      for (const s of kids(stylesDoc.documentElement, 'style')) {
        const id = at(s, 'styleId');
        styles[id] = { id, name: (val(kid(s, 'name')) || id).toLowerCase(), type: at(s, 'type'), on: val(kid(s, 'basedOn')), r: runProps(kid(s, 'rPr')), p: parProps(kid(s, 'pPr')) };
        if (at(s, 'type') === 'paragraph' && ['1', 'true'].includes(at(s, 'default'))) normalId = id;
      }
    }
    readStyles();
    function resolve(id, seen = new Set()) {
      const s = styles[id]; if (!s || seen.has(id)) return { r: {}, p: {} };
      seen.add(id);
      const up = s.on ? resolve(s.on, seen) : { r: {}, p: {} };
      return { r: { ...up.r, ...s.r }, p: { ...up.p, ...s.p } };
    }
    const styleOf = (p) => { const s = kid(kid(p, 'pPr'), 'pStyle'); return (s && styles[val(s)] ? val(s) : normalId); };
    const kindOf = (id) => { const m = /^heading ([1-3])$/.exec((styles[id] || {}).name || ''); return m ? 'h' + m[1] : id === normalId || !id ? 'text' : ''; };
    const HL = { yellow: '#ff0', green: '#0f0', cyan: '#0ff', magenta: '#f0f', red: '#f00', blue: '#00f', darkYellow: '#808000', lightGray: '#c0c0c0', darkGray: '#808080' };
    function css(o, inPar) {
      let s = '';
      if (o.b !== undefined || inPar) s += `font-weight:${o.b ? 700 : 400};`;
      if (o.i !== undefined || inPar) s += `font-style:${o.i ? 'italic' : 'normal'};`;
      if (o.u || o.strike) s += `text-decoration:${[o.u && 'underline', o.strike && 'line-through'].filter(Boolean).join(' ')};`;
      if (o.sz) s += `font-size:${o.sz}pt;`;
      if (o.color) s += `color:${o.color};`;
      if (o.font) s += `font-family:'${o.font.replace(/['"\\;<>&]/g, '')}',${/cambria|times|georgia|garamond|roman|serif|palatino|bookman/i.test(o.font) && !/sans/i.test(o.font) ? 'Caladea,PdSerif,serif' : /courier|mono|consolas/i.test(o.font) ? 'monospace' : "Carlito,Calibri,'DM Sans',sans-serif"};`;
      if (o.hl && HL[o.hl]) s += `background:${HL[o.hl]};`; else if (o.bg) s += `background:${o.bg};`;
      if (o.caps) s += 'text-transform:uppercase;';
      if (o.va === 'superscript') s += 'vertical-align:super;font-size:.7em;'; else if (o.va === 'subscript') s += 'vertical-align:sub;font-size:.7em;';
      if (o.hidden) s += 'display:none;';
      return s;
    }
    const parCss = (o) => {
      const jc = { center: 'center', right: 'right', end: 'right', both: 'justify' }[o.jc] || 'left';
      return `text-align:${jc};margin:${o.before || 0}pt 0 ${o.after || 0}pt ${o.left || 0}pt;text-indent:${o.first || 0}pt;${o.line ? `line-height:${o.line};` : ''}`;
    };

    // ---------- lists ----------
    let numPath = partPath('numbering');
    let numDoc = numPath && zip.file(numPath) ? parseXml(await zip.file(numPath).async('string'), 'The list settings') : null, numDirty = false;
    const nums = {};
    function readNums() {
      if (!numDoc) return;
      const abstracts = {};
      for (const a of kids(numDoc.documentElement, 'abstractNum')) abstracts[at(a, 'abstractNumId')] = kids(a, 'lvl').map((l) => ({ fmt: val(kid(l, 'numFmt')) || 'decimal', text: val(kid(l, 'lvlText')) || '', start: +(val(kid(l, 'start')) || 1), p: parProps(kid(l, 'pPr')) }));
      for (const n of kids(numDoc.documentElement, 'num')) nums[at(n, 'numId')] = abstracts[val(kid(n, 'abstractNumId'))] || [];
    }
    readNums();
    const alpha = (n) => { let s = ''; while (n > 0) { s = String.fromCharCode(97 + (n - 1) % 26) + s; n = Math.floor((n - 1) / 26); } return s; };
    const roman = (n) => [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']].reduce((s, [v, t]) => { while (n >= v) { s += t; n -= v; } return s; }, '');
    const numText = (fmt, n) => ({ lowerLetter: alpha(n), upperLetter: alpha(n).toUpperCase(), lowerRoman: roman(n), upperRoman: roman(n).toUpperCase() }[fmt] || String(n));
    function markers() {                         // numbers and bullets, counted from what is on the page now
      const count = {};
      root.querySelectorAll('p[data-num]').forEach((p) => {
        const lv = nums[p.dataset.num], l = +p.dataset.lvl || 0; if (!lv || !lv[l]) return;
        const c = count[p.dataset.num] || (count[p.dataset.num] = []);
        c[l] = (c[l] === undefined ? lv[l].start : c[l] + 1); c.length = l + 1;
        const m = lv[l].fmt === 'bullet' ? (/[\u2022o\u25aa\u25e6\u2013-]/.test(lv[l].text) ? lv[l].text : '•') : lv[l].fmt === 'none' ? '' : lv[l].text.replace(/%(\d)/g, (_, d) => numText(lv[d - 1] ? lv[d - 1].fmt : 'decimal', c[d - 1] || (lv[d - 1] || {}).start || 1));
        if (p.dataset.m !== m) p.dataset.m = m;
      });
    }

    // ---------- XML → page ----------
    const paras = [], runs = [], conts = [], atoms = [], blocks = [], cells = new Map(), rows = new Map(), urls = [];
    const pics = {};
    const media = [...new Set([...xml.getElementsByTagName('*')].filter((n) => n.localName === 'blip' || n.localName === 'imagedata').map(relId))].filter((id) => id && rels[id] && !rels[id].ext);
    function relId(n) { for (const a of n.attributes) if (R_NS.test(a.namespaceURI || '') && (a.localName === 'embed' || a.localName === 'id')) return a.value; return null; }
    for (const id of media) {
      const f = zip.file(abs(rels[id].target)), ext = rels[id].target.split('.').pop().toLowerCase();
      const type = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', svg: 'image/svg+xml', webp: 'image/webp' }[ext];
      if (!f || !type) continue;
      pics[id] = URL.createObjectURL(new Blob([await f.async('uint8array')], { type })); urls.push(pics[id]);
    }
    const fieldMove = (n) => { let d = 0; for (const f of n.getElementsByTagNameNS(W, 'fldChar')) { const t = at(f, 'fldCharType'); d += t === 'begin' ? 1 : t === 'end' ? -1 : 0; } return d; };
    const atomHtml = (nodes, inner, cls = '') => `<span class="pd-atom ${cls}" contenteditable="false" data-a="${atoms.push(nodes) - 1}">${inner}</span>`;
    function objectHtml(n) {
      const blip = [...n.getElementsByTagName('*')].find((x) => x.localName === 'blip' || x.localName === 'imagedata');
      const id = blip && relId(blip);
      if (id && pics[id]) {
        const ex = [...n.getElementsByTagName('*')].find((x) => x.localName === 'extent' && x.getAttribute('cx'));
        return `<img src="${pics[id]}" draggable="false" ${ex ? `style="width:${Math.round(ex.getAttribute('cx') / 9525)}px"` : ''}>`;
      }
      return `<i class="pd-chip">${{ object: 'Object', drawing: 'Drawing', pict: 'Picture', AlternateContent: 'Shape' }[n.localName] || 'Item'}</i>`;
    }
    function runHtml(run, par) {
      const rPr = kid(run, 'rPr'), rs = kid(rPr, 'rStyle');
      const eff = { ...par.r, ...(rs ? resolve(val(rs)).r : {}), ...runProps(rPr) };
      const idx = runs.push({ rPr, base: { b: !!eff.b, i: !!eff.i, u: !!eff.u } }) - 1, style = css(eff, true);
      let out = '', text = '';
      const flush = () => { if (text) out += `<span data-r="${idx}" style="${esc(style)}">${text}</span>`; text = ''; };
      for (const c of run.children) switch (c.localName) {
        case 'rPr': case 'lastRenderedPageBreak': break;
        case 't': text += esc(c.textContent.replace(/[\t\n\r]/g, ' ')); break;
        case 'tab': text += '\t'; break;
        case 'noBreakHyphen': text += '\u2011'; break;
        case 'softHyphen': text += '\u00ad'; break;
        case 'cr': text += '<br data-b="1">'; break;
        case 'br': if (!at(c, 'type') || at(c, 'type') === 'textWrapping') { text += '<br data-b="1">'; break; } // falls through
        default: {
          flush();
          const r = run.cloneNode(false); if (rPr) r.appendChild(rPr.cloneNode(true)); r.appendChild(c.cloneNode(true));
          const n = c.localName;
          out += atomHtml([r], n === 'br' ? '<i class="pd-chip">Page break</i>' : /noteReference$/.test(n) ? `<sup>${esc(at(c, 'id') || '')}</sup>` : /^(drawing|pict|object|AlternateContent)$/.test(n) ? objectHtml(c) : n === 'commentReference' ? '<i class="pd-chip">Comment</i>' : esc(c.textContent || ''));
        }
      }
      flush();
      return out;
    }
    function inlineHtml(parent, par) {
      let out = '';
      const list = [...parent.children];
      for (let k = 0; k < list.length; k++) {
        const n = list[k];
        if (n.localName === 'r' && fieldMove(n) > 0) {          // a field (page number, reference …) moves as one piece
          const part = []; let d = 0, show = false, text = '';
          for (; k < list.length; k++) {
            part.push(list[k].cloneNode(true)); d += fieldMove(list[k]);
            for (const f of list[k].getElementsByTagNameNS(W, '*')) { if (f.localName === 'fldChar') show = at(f, 'fldCharType') === 'separate'; else if (f.localName === 't' && show) text += f.textContent; }
            if (d <= 0) break;
          }
          out += atomHtml(part, `<span style="${esc(css(par.r))}">${esc(text)}</span>`, 'fld');
          continue;
        }
        switch (n.localName) {
          case 'r': out += runHtml(n, par); break;
          case 'hyperlink': case 'ins': case 'moveTo': case 'smartTag': case 'customXml': case 'sdt': {
            const sdt = n.localName === 'sdt', inner = sdt ? kid(n, 'sdtContent') : n; if (!inner) break;
            const keep = [...inner.children].filter((c) => /Pr$/.test(c.localName) && c.localName !== 'r');
            const c = conts.push((children) => {
              const w = inner.cloneNode(false); keep.forEach((x) => w.appendChild(x.cloneNode(true))); children.forEach((x) => w.appendChild(x));
              if (!sdt) return w;
              const s = n.cloneNode(false); for (const x of n.children) s.appendChild(x === inner ? w : x.cloneNode(true)); return s;
            }) - 1;
            out += `<span data-c="${c}" class="${n.localName === 'hyperlink' ? 'pd-lnk' : ''}">${inlineHtml(inner, par)}</span>`; break;
          }
          case 'pPr': case 'proofErr': case 'sdtPr': case 'smartTagPr': case 'customXmlPr': break;
          case 'del': case 'moveFrom': out += atomHtml([n.cloneNode(true)], `<s>${esc(n.textContent)}</s>`, 'del'); break;
          default: if (!/(Start|End)$/.test(n.localName)) out += atomHtml([n.cloneNode(true)], esc(n.textContent) || '<i class="pd-chip">Item</i>');
        }
      }
      return out;
    }
    function parHtml(p, locked) {
      const pPr = kid(p, 'pPr'), sid = styleOf(p), st = resolve(sid), own = parProps(pPr);
      const listed = own.num !== undefined ? own : st.p, num = listed.num && listed.num !== '0' && nums[listed.num] ? listed.num : null, lvl = own.lvl || st.p.lvl || 0;
      const lp = num && nums[num][lvl] ? nums[num][lvl].p : {};
      const pp = { ...base.p, ...st.p, ...lp, ...own }, par = { r: { ...base.r, ...st.r } };
      const inner = inlineHtml(p, par);
      const k = locked ? -1 : paras.push({ node: p, html: null }) - 1;
      return `<p ${locked ? '' : `data-k="${k}"`} data-kind="${kindOf(sid)}" data-jc="${pp.jc || 'left'}" ${num ? `data-num="${esc(num)}" data-lvl="${lvl}"` : ''} style="${esc(css(par.r, true) + parCss(pp))}">${inner || '<br>'}</p>`;
    }
    const hiddenBlock = (n) => !['p', 'tbl', 'sdt'].includes(n.localName);
    function blocksHtml(parent) {
      let out = '';
      const list = [...parent.children];
      for (let k = 0; k < list.length; k++) {
        const n = list[k];
        if (hiddenBlock(n)) continue;
        if (n.localName === 'p' && fieldMove(n) > 0) {         // a table of contents spans paragraphs: keep it whole
          let e = k, d = 0; while (e < list.length) { d += fieldMove(list[e]); if (d <= 0) break; e++; }
          if (e >= list.length) e = k;
          const part = list.slice(k, e + 1).filter((x) => x.localName !== 'sectPr');
          out += `<div class="pd-keep" contenteditable="false" data-g="${blocks.push({ nodes: part }) - 1}">${part.map((x) => (x.localName === 'p' ? parHtml(x, true) : '')).join('')}</div>`;
          k = e; continue;
        }
        if (n.localName === 'p') out += parHtml(n);
        else if (n.localName === 'sdt') { const c = kid(n, 'sdtContent'); if (c && [...c.children].some((x) => !hiddenBlock(x))) out += `<div data-s="${blocks.push({ node: n }) - 1}">${blocksHtml(c)}</div>`; else out += `<div class="pd-keep" contenteditable="false" data-g="${blocks.push({ nodes: [n] }) - 1}">${esc(n.textContent)}</div>`; }
        else out += tableHtml(n);
      }
      return out;
    }
    function tableHtml(t) {
      const id = blocks.push({ node: t }) - 1;
      const tr = kids(t, 'tr').map((r) => {
        const rid = rows.size; rows.set(r, rid);
        return `<tr data-tr="${rid}">${kids(r, 'tc').map((c) => {
          const cid = cells.size, pr = kid(c, 'tcPr'); cells.set(c, cid);
          const span = val(kid(pr, 'gridSpan')), w = kid(pr, 'tcW'), shd = at(kid(pr, 'shd'), 'fill'), vm = kid(pr, 'vMerge');
          const st = `${w && at(w, 'type') === 'dxa' ? `width:${at(w, 'w') / 20}pt;` : ''}${/^[0-9a-f]{6}$/i.test(shd || '') ? `background:#${shd};` : ''}${vm && val(vm) !== 'restart' ? 'border-top-color:transparent;' : ''}`;
          return `<td data-tc="${cid}" ${span ? `colspan="${+span}"` : ''} style="${st}">${blocksHtml(c)}</td>`;
        }).join('')}</tr>`;
      }).join('');
      return `<table data-t="${id}"><tbody>${tr}</tbody></table>`;
    }

    // ---------- page → XML ----------
    const strip = (h) => h.replace(/ data-m="[^"]*"/g, '');
    function decorated(node, stop) { for (let n = node; n && n !== stop.parentNode; n = n.parentElement) if (/underline/.test(getComputedStyle(n).textDecorationLine || getComputedStyle(n).textDecoration)) return true; return false; }
    function toRuns(p, pPr) {
      const mark = kid(pPr, 'rPr');
      const pr = resolve(val(kid(pPr, 'pStyle')) || normalId).r;
      const fallback = { rPr: null, base: { b: !!pr.b, i: !!pr.i, u: !!pr.u } };
      if (mark) { const o = { ...pr, ...runProps(mark) }; fallback.rPr = mark; fallback.base = { b: !!o.b, i: !!o.i, u: !!o.u }; }
      let last = null, prev = null;
      const leaves = document.createTreeWalker(p, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT); let end = null, n;
      while ((n = leaves.nextNode())) if (n.nodeType === 3 ? n.data : n.tagName === 'BR' || n.dataset.a) end = n;
      const first = p.querySelector('[data-r]'); if (first) last = runs[first.dataset.r];
      function add(out, el, fmt, src) {
        const key = `${runs.indexOf(src)}|${fmt.b}|${fmt.i}|${fmt.u}`;
        if (prev && prev.key === key && prev.out === out) { prev.run.appendChild(el); return; }
        const run = mk('r'), rPr = src.rPr ? src.rPr.cloneNode(true) : mk('rPr');
        const clean = mk('rPr'); for (const c of [...rPr.children]) if (RPR.includes(c.localName)) clean.appendChild(c); else if (c.namespaceURI !== W) clean.appendChild(c);
        for (const t of ['b', 'i', 'u']) if (fmt[t] !== src.base[t]) {
          put(clean, t === 'u' ? mk('u', { val: fmt.u ? 'single' : 'none' }) : fmt[t] ? mk(t) : mk(t, { val: '0' }), RPR);
          if (t !== 'u') { const cs = kid(clean, t + 'Cs'); if (cs) cs.remove(); }
        }
        if (clean.childNodes.length) run.appendChild(clean);
        run.appendChild(el); out.push(run); prev = { key, out, run };
      }
      function walk(node, out, src) {
        for (const c of node.childNodes) {
          if (c.nodeType === 3) {
            if (!c.data) continue;
            const s = src || last || fallback, cs = getComputedStyle(node);
            const fmt = { b: parseInt(cs.fontWeight, 10) >= 600, i: /italic|oblique/.test(cs.fontStyle), u: decorated(node, p) };
            c.data.replace(/\u200b/g, '').split(/(\t|\n)/).forEach((part) => {
              if (!part) return;
              if (part === '\t') return add(out, mk('tab'), fmt, s);
              if (part === '\n') return add(out, mk('br'), fmt, s);
              const t = mk('t'); t.textContent = part.replace(/\u00a0/g, (m, o, all) => (/\u00a0| /.test((all[o - 1] || ' ') + (all[o + 1] || ' ')) ? ' ' : m)).replace(/[\x00-\x08\x0b-\x1f\ufffe\uffff]/g, '');
              t.setAttributeNS(XML_NS, 'xml:space', 'preserve'); add(out, t, fmt, s);
            });
            if (src) last = src;
          } else if (c.nodeType === 1) {
            if (c.dataset.a !== undefined) { atoms[c.dataset.a].forEach((x) => out.push(x.cloneNode(true))); prev = null; }
            else if (c.tagName === 'BR') { if (c !== end || c.dataset.b) { const s = src || last || fallback; add(out, mk('br'), s.base, s); } }
            else if (c.dataset.c !== undefined) { const inner = []; prev = null; walk(c, inner, src); prev = null; if (inner.length) out.push(conts[c.dataset.c](inner)); }
            else walk(c, out, c.dataset.r !== undefined ? runs[c.dataset.r] : src);
          }
        }
      }
      const out = []; walk(p, out, null);
      return out;
    }
    // A fresh <w:p> from a paragraph on the page. `keepMarks`: bookmarks and comment ranges go with the first piece.
    function toPar(p, node, keepMarks, keepSect) {
      const src = node && kid(node, 'pPr'), out = node ? node.cloneNode(false) : mk('p');
      if (!keepMarks) for (const a of [...out.attributes]) if (/paraId|textId/.test(a.localName)) out.removeAttributeNode(a);
      const pPr = src ? src.cloneNode(true) : null;
      if (pPr) { if (!keepSect) { const s = kid(pPr, 'sectPr'); if (s) s.remove(); } if (pPr.children.length) out.appendChild(pPr); }
      const marks = keepMarks && node ? [...node.children].filter((c) => /(Start|End)$/.test(c.localName)) : [];
      marks.filter((m) => /Start$/.test(m.localName)).forEach((m) => out.appendChild(m.cloneNode(true)));
      toRuns(p, src).forEach((r) => out.appendChild(r));
      marks.filter((m) => /End$/.test(m.localName)).forEach((m) => out.appendChild(m.cloneNode(true)));
      return out;
    }
    function build(orig, el, target, seen, lastOf) {
      const out = [], used = new Map(); let lastK = null;
      const emit = (node, from) => { out.push(node); if (from) used.set(from, node); };
      let loose = null;                                     // text that lost its paragraph
      const flush = () => { if (loose) { if (loose.textContent.trim()) { el.appendChild(loose); emit(toPar(loose, lastK != null ? paras[lastK].node : null, false, false)); loose.remove(); } loose = null; } };
      for (const c of [...el.childNodes]) {
        const d = c.dataset || {};
        if (c.nodeType === 1 && d.t !== undefined) { flush(); emit(buildTable(blocks[d.t].node, c, seen, lastOf), blocks[d.t].node); }
        else if (c.nodeType === 1 && d.s !== undefined) {
          flush(); const n = blocks[d.s].node, inner = kid(n, 'sdtContent'), s = n.cloneNode(false);
          for (const x of n.children) s.appendChild(x === inner ? build(inner, c, inner.cloneNode(false), seen, lastOf) : x.cloneNode(true));
          if (kid(s, 'sdtContent').children.length) emit(s, n);
        } else if (c.nodeType === 1 && d.g !== undefined) { flush(); blocks[d.g].nodes.forEach((n) => emit(n.cloneNode(true), n)); }
        else if (c.nodeType === 1 && (c.tagName === 'P' || c.tagName === 'DIV')) {
          flush();
          const k = d.k !== undefined ? +d.k : lastK, info = k != null ? paras[k] : null, first = k != null && !seen.has(k);
          if (d.k !== undefined) lastK = k;
          if (first) seen.add(k);
          const same = first && info && lastOf.get(k) === c && strip(c.outerHTML) === info.html;
          emit(same ? info.node.cloneNode(true) : toPar(c, info && info.node, first, k != null && (lastOf.get(k) === c || !lastOf.has(k))), first && info ? info.orig || info.node : null);
        } else if (c.nodeType === 3 || c.nodeType === 1) { loose = loose || document.createElement('p'); loose.appendChild(c.cloneNode(true)); }
      }
      flush();
      out.forEach((n) => target.appendChild(n));
      let prev = null;                                       // bookmarks, section settings … between the blocks
      for (const n of orig.children) {
        if (!hiddenBlock(n)) { if (used.has(n)) prev = used.get(n); continue; }
        const copy = n.cloneNode(true);
        if (n.localName === 'sectPr') target.appendChild(copy);
        else { target.insertBefore(copy, prev ? prev.nextSibling : target.firstChild); prev = copy; }
      }
      return target;
    }
    function buildTable(t, el, seen, lastOf) {
      const out = t.cloneNode(false), own = (sel) => [...el.querySelectorAll(sel)].filter((x) => x.closest('table') === el);
      const trs = new Map(own('tr').map((x) => [+x.dataset.tr, x])), tds = new Map(own('td').map((x) => [+x.dataset.tc, x]));
      for (const r of t.children) {
        if (r.localName !== 'tr') { out.appendChild(r.cloneNode(true)); continue; }
        if (!trs.has(rows.get(r))) continue;
        const nr = r.cloneNode(false); out.appendChild(nr);
        for (const c of r.children) {
          if (c.localName !== 'tc') { nr.appendChild(c.cloneNode(true)); continue; }
          const td = tds.get(cells.get(c)), nc = c.cloneNode(false);
          if (td) build(c, td, nc, seen, lastOf); else if (kid(c, 'tcPr')) nc.appendChild(kid(c, 'tcPr').cloneNode(true));
          if (!nc.lastElementChild || nc.lastElementChild.localName !== 'p') nc.appendChild(mk('p'));
          nr.appendChild(nc);
        }
      }
      return out;
    }
    async function save() {
      const out = xml.cloneNode(true), b = [...out.documentElement.children].find((n) => n.localName === 'body');
      const lastOf = new Map(); root.querySelectorAll('p[data-k]').forEach((p) => lastOf.set(+p.dataset.k, p));
      const fresh = build(body, root, body.cloneNode(false), new Set(), lastOf);
      b.replaceWith(out.importNode(fresh, true));
      for (const kind of ['bookmark', 'commentRange']) {      // a range that lost one of its ends is not valid
        const st = [...out.getElementsByTagNameNS(W, kind + 'Start')], en = [...out.getElementsByTagNameNS(W, kind + 'End')];
        const si = new Set(st.map((x) => at(x, 'id'))), ei = new Set(en.map((x) => at(x, 'id')));
        st.forEach((x) => { if (!ei.has(at(x, 'id'))) x.remove(); }); en.forEach((x) => { if (!si.has(at(x, 'id'))) x.remove(); });
      }
      const z = await JSZip.loadAsync(bytes), o = { compression: 'DEFLATE' };
      z.file(docPath, xmlText(out), o);
      if (stylesDirty) z.file(stylesPath, xmlText(stylesDoc), o);
      if (numDirty) {
        z.file(numPath, xmlText(numDoc), o); z.file(relPath, xmlText(relDoc), o);
        const ct = parseXml(await z.file('[Content_Types].xml').async('string'), 'The index');
        if (![...ct.getElementsByTagName('Override')].some((x) => x.getAttribute('PartName') === '/' + numPath)) {
          const e = ct.createElementNS(CT, 'Override'); e.setAttribute('PartName', '/' + numPath);
          e.setAttribute('ContentType', 'application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml'); ct.documentElement.appendChild(e);
          z.file('[Content_Types].xml', xmlText(ct), o);
        }
      }
      return z.generateAsync({ type: 'uint8array', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
    }

    // ---------- the editor ----------
    const el = document.createElement('div'); el.className = 'pd-ed';
    const ic = opts.icon || (() => '');
    const tb = (cmd, icon, title, label = '') => `<button class="${label ? 'btn' : 'icon-btn'}" data-w="${cmd}" title="${title}">${icon ? ic(icon) : ''}${label}</button>`;
    el.innerHTML = `<div class="pd-etools">${tb('undo', 'undo', 'Undo (Ctrl+Z)')}${tb('redo', 'redo', 'Redo (Ctrl+Y)')}<i></i>
      <div class="pd-seg">${tb('text', '', 'Normal text', 'Text')}${tb('h1', '', 'Heading 1', 'H1')}${tb('h2', '', 'Heading 2', 'H2')}${tb('h3', '', 'Heading 3', 'H3')}</div><i></i>
      ${tb('bold', 'bold', 'Bold (Ctrl+B)')}${tb('italic', 'italic', 'Italic (Ctrl+I)')}${tb('underline', 'underline', 'Underline (Ctrl+U)')}<i></i>
      ${tb('left', 'alignLeft', 'Align left')}${tb('center', 'alignCenter', 'Center')}${tb('right', 'alignRight', 'Align right')}<i></i>
      ${tb('bullet', 'list', 'Bullet list')}${tb('decimal', 'listNumbers', 'Numbered list')}</div>
      <div class="pd-paper"><div class="pd-doc" contenteditable="true" spellcheck="false"></div></div>`;
    const root = el.querySelector('.pd-doc');
    const sect = kid(body, 'sectPr'), pg = kid(sect, 'pgSz'), mar = kid(sect, 'pgMar');
    if (pg && +at(pg, 'w')) root.style.width = `min(${at(pg, 'w') / 20}pt, 100%)`;
    if (mar) root.style.padding = `48px ${Math.max(16, Math.min(110, at(mar, 'right') / 15))}px 56px ${Math.max(16, Math.min(110, at(mar, 'left') / 15))}px`;
    root.innerHTML = blocksHtml(body);
    const note = () => root.querySelectorAll('p[data-k]').forEach((p) => { const i = paras[p.dataset.k]; if (i.html === null) i.html = strip(p.outerHTML); });
    note(); markers();
    try { document.execCommand('defaultParagraphSeparator', false, 'p'); } catch (e) { /* not everywhere */ }

    const ed = { el, dirty: false, words: () => [...root.querySelectorAll('p')].reduce((n, p) => n + (p.textContent.match(/\S+/g) || []).length, 0) };
    const hist = [], redo = []; let lastPush = 0, saved = null, caret = '';
    const caretNow = () => { const s = getSelection(); return s.rangeCount && s.isCollapsed ? JSON.stringify(pathOf(s.anchorNode, s.anchorOffset)) : ''; };
    const pathOf = (n, o) => { const p = []; while (n && n !== root) { p.unshift([...n.parentNode.childNodes].indexOf(n)); n = n.parentNode; } return n ? [p, o] : null; };
    const nodeAt = ([p, o]) => { let n = root; for (const i of p) { if (!n.childNodes[i]) break; n = n.childNodes[i]; } return [n, Math.min(o, n.nodeType === 3 ? n.length : n.childNodes.length)]; };
    function snap() {
      const s = getSelection(), r = s.rangeCount && root.contains(s.anchorNode) ? s.getRangeAt(0) : null;
      return { html: root.innerHTML, a: r && pathOf(r.startContainer, r.startOffset), b: r && pathOf(r.endContainer, r.endOffset) };
    }
    function push() {
      hist.push(snap()); redo.length = 0; lastPush = Date.now();
      let size = 0; for (let k = hist.length - 1; k >= 0; k--) { size += hist[k].html.length; if (size > 4e7 || hist.length - k > 100) { hist.splice(0, k); break; } }
    }
    function restore(s) {
      root.innerHTML = s.html;
      if (s.a && s.b) select(nodeAt(s.a), nodeAt(s.b));
    }
    function select(a, b) { const r = document.createRange(); r.setStart(a[0], a[1]); r.setEnd(b[0], b[1]); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
    function changed() {
      if (!root.querySelector('p, table')) {                 // everything was deleted
        const t = root.textContent, k = paras.findIndex((p) => p.node.parentNode === body);
        root.innerHTML = parHtml(k >= 0 ? stripRuns(paras[k].node) : mk('p')); note();
        const p = root.querySelector('p'); if (t) p.textContent = t; select([p, p.childNodes.length && t ? 1 : 0], [p, p.childNodes.length && t ? 1 : 0]);
      }
      markers(); ed.dirty = true; state(); if (ed.onchange) ed.onchange();
    }
    const stripRuns = (p) => { const n = p.cloneNode(false), pr = kid(p, 'pPr'); if (pr) { const c = pr.cloneNode(true), s = kid(c, 'sectPr'); if (s) s.remove(); n.appendChild(c); } return n; };
    function travel(from, to) {
      if (!from.length) return;
      to.push(snap()); restore(from.pop()); lastPush = 0; markers();
      ed.dirty = strip(root.innerHTML) !== saved; state(); if (ed.onchange) ed.onchange();
    }
    const range = () => { const s = getSelection(); return s.rangeCount && root.contains(s.getRangeAt(0).commonAncestorContainer) ? s.getRangeAt(0) : null; };
    const selected = () => { const r = range(); return r ? [...root.querySelectorAll('p[data-k]')].filter((p) => r.intersectsNode(p)) : []; };

    // Style, alignment and lists: write the paragraph to XML, change its settings, show it again.
    function reshape(list, change) {
      if (!list.length) return;
      const r = range(), off = r && list.length ? [offsetIn(r.startContainer, r.startOffset), offsetIn(r.endContainer, r.endOffset)] : null;
      const fresh = list.map((p) => {
        const was = paras[p.dataset.k], same = root.querySelectorAll(`p[data-k="${p.dataset.k}"]`);
        const node = toPar(p, was.node, same[0] === p, same[same.length - 1] === p);
        let pPr = kid(node, 'pPr'); if (!pPr) { pPr = mk('pPr'); node.insertBefore(pPr, node.firstChild); }
        change(pPr, p);
        const t = document.createElement('div'); t.innerHTML = parHtml(node);
        const n = t.firstChild; if (same[0] === p) paras[n.dataset.k].orig = was.orig || was.node;
        p.replaceWith(n); return n;
      });
      if (off && off[0] && off[1]) {
        const ps = [...root.querySelectorAll('p[data-k]')];
        const find = ([i, o]) => { const p = ps[i]; let left = o; const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) { if (left <= n.length) return [n, left]; left -= n.length; } return [p, 0]; };
        select(find(off[0]), find(off[1]));
      }
      return fresh;
    }
    function offsetIn(node, o) {
      const ps = [...root.querySelectorAll('p[data-k]')], p = (node.nodeType === 1 ? node : node.parentElement).closest('p[data-k]'); if (!p) return null;
      const r = document.createRange(); r.setStart(p, 0); r.setEnd(node, o); return [ps.indexOf(p), r.toString().length];
    }
    function headingId(kind) {
      if (kind === 'text') return normalId;
      const n = +kind[1], found = Object.values(styles).find((s) => s.type === 'paragraph' && s.name === 'heading ' + n);
      if (found) return found.id;
      if (!stylesDoc) return null;
      const id = 'Heading' + n, s = mk('style', { type: 'paragraph', styleId: id }, stylesDoc), add = (p, name, a) => p.appendChild(mk(name, a, stylesDoc));
      add(s, 'name', { val: 'heading ' + n }); if (normalId) { add(s, 'basedOn', { val: normalId }); add(s, 'next', { val: normalId }); }
      add(s, 'uiPriority', { val: '9' }); add(s, 'qFormat', {});
      const p = add(s, 'pPr', {}); add(p, 'keepNext', {}); add(p, 'spacing', { before: '240', after: '80' }); add(p, 'outlineLvl', { val: String(n - 1) });
      const r = add(s, 'rPr', {}); add(r, 'b', {}); add(r, 'sz', { val: String([32, 26, 24][n - 1]) });
      stylesDoc.documentElement.appendChild(s); stylesDirty = true; readStyles();
      return id;
    }
    function newList(fmt) {
      if (!numDoc) {
        numPath = dir + 'numbering.xml';
        numDoc = parseXml(`<w:numbering xmlns:w="${W}"/>`, 'The list settings');
        const r = relDoc.createElementNS(REL, 'Relationship'); let n = 1; while (rels['rIdPdev' + n]) n++;
        r.setAttribute('Id', 'rIdPdev' + n); r.setAttribute('Type', 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering'); r.setAttribute('Target', 'numbering.xml');
        relDoc.documentElement.appendChild(r);
      }
      const top = numDoc.documentElement, id = (name, a) => String(1 + kids(top, name).reduce((m, x) => Math.max(m, +at(x, a) || 0), 0)), add = (p, name, a) => p.appendChild(mk(name, a, numDoc));
      const aid = id('abstractNum', 'abstractNumId'), nid = id('num', 'numId');
      const a = mk('abstractNum', { abstractNumId: aid }, numDoc); add(a, 'multiLevelType', { val: 'hybridMultilevel' });
      for (let l = 0; l < 9; l++) {
        const v = add(a, 'lvl', { ilvl: String(l) }); add(v, 'start', { val: '1' }); add(v, 'numFmt', { val: fmt });
        add(v, 'lvlText', { val: fmt === 'bullet' ? '•' : `%${l + 1}.` }); add(v, 'lvlJc', { val: 'left' });
        add(add(v, 'pPr', {}), 'ind', { left: String(720 * (l + 1)), hanging: '360' });
      }
      top.insertBefore(a, kid(top, 'num')); const n = mk('num', { numId: nid }, numDoc); add(n, 'abstractNumId', { val: aid });
      const lastNum = kids(top, 'num').pop(); top.insertBefore(n, lastNum ? lastNum.nextSibling : a.nextSibling);
      numDirty = true; readNums(); return nid;
    }
    function command(cmd) {
      if (cmd === 'undo') return travel(hist, redo);
      if (cmd === 'redo') return travel(redo, hist);
      root.focus({ preventScroll: true });
      const list = selected(); if (!list.length) return;
      push();
      if (['bold', 'italic', 'underline'].includes(cmd)) { document.execCommand('styleWithCSS', false, true); document.execCommand(cmd); }
      else if (/^(text|h[1-3])$/.test(cmd)) { const id = headingId(cmd); reshape(list, (pPr) => { if (id && cmd !== 'text') put(pPr, mk('pStyle', { val: id }), PPR); else { const s = kid(pPr, 'pStyle'); if (s) s.remove(); } }); }
      else if (['left', 'center', 'right'].includes(cmd)) reshape(list, (pPr) => put(pPr, mk('jc', { val: cmd }), PPR));
      else if (cmd === 'bullet' || cmd === 'decimal') {
        const is = (p) => p && p.dataset.num && nums[p.dataset.num] && (nums[p.dataset.num][+p.dataset.lvl || 0] || {}).fmt;
        if (list.every((p) => is(p) === cmd)) unlist(list);
        else { const before = list[0].previousElementSibling, id = before && is(before) === cmd ? before.dataset.num : newList(cmd); reshape(list, (pPr) => { const n = mk('numPr'); n.appendChild(mk('ilvl', { val: '0' })); n.appendChild(mk('numId', { val: id })); put(pPr, n, PPR); const i = kid(pPr, 'ind'); if (i) i.remove(); }); }
      }
      changed();
    }
    const unlist = (list) => reshape(list, (pPr) => { const n = mk('numPr'); n.appendChild(mk('ilvl', { val: '0' })); n.appendChild(mk('numId', { val: '0' })); put(pPr, n, PPR); const i = kid(pPr, 'ind'); if (i) i.remove(); });

    function state() {
      const p = selected()[0], q = (c) => { try { return document.queryCommandState(c); } catch (e) { return false; } };
      el.querySelectorAll('[data-w]').forEach((b) => {
        const c = b.dataset.w; let a = false;
        if (c === 'undo') b.disabled = !hist.length; else if (c === 'redo') b.disabled = !redo.length;
        else if (p) a = ['bold', 'italic', 'underline'].includes(c) ? q(c) : p.dataset.kind === c || (p.dataset.jc === c || (c === 'left' && !['center', 'right'].includes(p.dataset.jc))) && ['left', 'center', 'right'].includes(c) || (p.dataset.num && (nums[p.dataset.num][+p.dataset.lvl || 0] || {}).fmt === c);
        b.classList.toggle('on', !!a);
      });
    }
    el.querySelectorAll('[data-w]').forEach((b) => { b.onmousedown = (e) => e.preventDefault(); b.onclick = () => command(b.dataset.w); });
    root.addEventListener('beforeinput', (e) => {
      const t = e.inputType;
      if (t === 'historyUndo' || t === 'historyRedo') { e.preventDefault(); return command(t === 'historyUndo' ? 'undo' : 'redo'); }
      if (/^format(Bold|Italic|Underline)$/.test(t)) { e.preventDefault(); return command(t.slice(6).toLowerCase()); }
      if (/^format/.test(t)) { e.preventDefault(); return; }
      if (t === 'insertParagraph') {
        const p = selected()[0];
        if (p && p.dataset.num && !p.textContent.trim()) { e.preventDefault(); push(); unlist([p]); return changed(); }
      }
      if (Date.now() - lastPush > 900 || caretNow() !== caret || !/^(insertText|insertCompositionText|deleteContent)/.test(t)) push();
    });
    root.addEventListener('input', (e) => {
      if (e.inputType === 'insertParagraph') {                // after a heading comes normal text
        const p = selected()[0]; if (p && /^h[1-3]$/.test(p.dataset.kind) && !p.textContent.trim()) { const id = p.dataset.k; if (root.querySelectorAll(`p[data-k="${id}"]`).length > 1) reshape([p], (pPr) => { const s = kid(pPr, 'pStyle'); if (s) s.remove(); }); }
      }
      changed(); caret = caretNow();
    });
    root.addEventListener('paste', (e) => {
      e.preventDefault(); const text = (e.clipboardData.getData('text/plain') || '').replace(/\r\n?/g, '\n'); if (!text) return;
      push(); const steps = hist.length;                      // one step back undoes the whole paste
      text.split('\n').forEach((line, i) => { if (i) document.execCommand('insertParagraph'); if (line) document.execCommand('insertText', false, line); });
      hist.length = steps; lastPush = 0; changed();
    });
    root.addEventListener('drop', (e) => e.preventDefault());
    root.addEventListener('dragstart', (e) => e.preventDefault());
    root.addEventListener('keydown', (e) => {
      const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
      if (mod && k === 'k') return;                           // the app's search
      e.stopPropagation();                                    // Space and arrows must not reach the music player
      if (mod && k === 's') { e.preventDefault(); if (ed.onsave) ed.onsave(e.shiftKey); }
      else if (mod && k === 'z') { e.preventDefault(); command(e.shiftKey ? 'redo' : 'undo'); }
      else if (mod && k === 'y') { e.preventDefault(); command('redo'); }
      else if (mod && ['b', 'i', 'u'].includes(k)) { e.preventDefault(); command({ b: 'bold', i: 'italic', u: 'underline' }[k]); }
      else if (e.key === 'Tab') { e.preventDefault(); push(); document.execCommand('insertText', false, '\t'); }
    });
    const onsel = () => { if (el.isConnected && range()) state(); };
    document.addEventListener('selectionchange', onsel);
    saved = strip(root.innerHTML); state();
    let place = null;                                        // the caret comes back after saving
    ed.save = () => { place = snap(); return save(); };
    ed.focus = () => { root.focus({ preventScroll: true }); if (place && place.a && place.b) select(nodeAt(place.a), nodeAt(place.b)); };
    ed.saved = () => { ed.dirty = false; saved = strip(root.innerHTML); };
    ed.close = () => { document.removeEventListener('selectionchange', onsel); urls.forEach((u) => URL.revokeObjectURL(u)); };
    return ed;
  }
  return { open };
})();
