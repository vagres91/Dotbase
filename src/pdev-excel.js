// ================= DotBase Pdev: Excel editor =================
// Edits cells of an .xlsx or .csv. SheetJS reads the file; on save only the changed cells are written into the
// original sheet XML, so colours, column widths, charts and everything else stay as they were.
const PdevExcel = (() => {
  const X = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const ROW = 27;
  const MODERN = /(^|[^\w.])(IFS|SWITCH|CONCAT|TEXTJOIN|XLOOKUP|XMATCH|MAXIFS|MINIFS|IFNA|DAYS|XOR|NUMBERVALUE|ISOWEEKNUM|STDEV\.[SP]|VAR\.[SP]|RANK\.(?:EQ|AVG)|PERCENTILE\.(?:INC|EXC)|QUARTILE\.(?:INC|EXC)|MODE\.SNGL)(?=\()/gi;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const colName = (i) => XLSX.utils.encode_col(i), addr = (r, c) => colName(c) + (r + 1);
  const parseXml = (t) => { const d = new DOMParser().parseFromString(t, 'application/xml'); if (d.getElementsByTagName('parsererror').length) throw new Error('This spreadsheet is damaged'); return d; };
  const xmlText = (d) => { const s = new XMLSerializer().serializeToString(d); return s.startsWith('<?xml') ? s : '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + s; };
  const decimal = (() => { try { return (1.5).toLocaleString().includes(',') ? ',' : '.'; } catch (e) { return '.'; } })();
  // SheetJS does not accept dd.mm.yyyy unless the dots are escaped.
  const dotted = /([dmy])\.(?=[dmy])/gi, format = (z, v) => { try { return XLSX.SSF.format(String(z).replace(dotted, '$1\\.'), v); } catch (e) { return String(v); } };
  // Quotes keep their text: only what is outside "…" and '…' is changed.
  const outside = (f, fn) => f.split(/("(?:[^"]|"")*"|'(?:[^']|'')*')/).map((p, i) => (i % 2 ? p : fn(p))).join('');

  // ---------- CSV ----------
  function parseCsv(text) {
    const head = text.slice(0, 5000).split(/\r?\n/)[0], n = (ch) => outside(head, (p) => p.replace(new RegExp(`[^${ch}]`, 'g'), '')).replace(/"[^"]*"/g, '').length;
    const sep = [',', ';', '\t'].sort((a, b) => n(b) - n(a))[0], rows = [[]]; let v = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c !== '"') v += c; else if (text[i + 1] === '"') { v += '"'; i++; } else q = false; }
      else if (c === '"' && !v) q = true;
      else if (c === sep) { rows[rows.length - 1].push(v); v = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; rows[rows.length - 1].push(v); v = ''; rows.push([]); }
      else v += c;
    }
    const tail = rows[rows.length - 1], ended = !v && !tail.length; if (ended) rows.pop(); else tail.push(v);
    return { sep, rows, eol: /\r\n/.test(text) ? '\r\n' : '\n', ended };
  }

  // ---------- formulas ----------
  function engine(wb) {
    const FP = window.FormulaParser, FE = FP && FP.FormulaError;
    if (!FP) return null;
    const sheetOf = (n) => wb.SheetNames.find((x) => x.toLowerCase() === String(n).toLowerCase());
    const used = (ws) => XLSX.utils.decode_range(ws['!ref'] || 'A1');
    const value = (c) => { if (!c || c.v === undefined || c.v === null || c.t === 'z') return null; if (c.t === 'e') return new FE(c.w || '#VALUE!'); return c.v; };
    const flat = (a) => (Array.isArray(a) ? a.reduce((o, x) => o.concat(flat(x)), []) : [a]);
    const numsOf = (args) => flat(args.map((a) => { const v = a && typeof a === 'object' && 'value' in a ? a.value : a; return a && a.isRangeRef || a && a.isArray || a && a.isCellRef ? flat(v).filter((x) => typeof x === 'number' || x instanceof FE) : typeof v === 'boolean' ? +v : v; })).map((x) => { if (x instanceof FE) throw x; return x === null ? null : +x; }).filter((x) => x !== null && !Number.isNaN(x));
    const raw = (a) => (a && typeof a === 'object' && 'value' in a ? a.value : a);
    const one = (a) => { const v = flat([raw(a)])[0]; if (v instanceof FE) throw v; return v; };
    const test = (crit) => {
      if (crit === null) crit = '';
      const m = /^(<>|<=|>=|=|<|>)?([^]*)$/.exec(String(crit)), op = m[1] || '=', num = m[2] !== '' && !Number.isNaN(+m[2]) ? +m[2] : null;
      const re = new RegExp('^' + m[2].replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^]*').replace(/\?/g, '.') + '$', 'i');
      return (v) => {
        if (op === '=' || op === '<>') { const eq = num !== null ? (typeof v === 'number' ? v : v === null || v === '' ? NaN : +v) === num : re.test(v == null ? '' : typeof v === 'boolean' ? String(v).toUpperCase() : String(v)); return op === '=' ? eq : !eq; }
        const a = num !== null ? (typeof v === 'number' ? v : NaN) : typeof v === 'string' ? v.toLowerCase() : NaN, b = num !== null ? num : m[2].toLowerCase();
        return op === '<' ? a < b : op === '>' ? a > b : op === '<=' ? a <= b : a >= b;
      };
    };
    const matching = (pairs) => { const t = []; for (let i = 0; i < pairs.length; i += 2) t.push([flat([raw(pairs[i])]), test(one(pairs[i + 1]))]); if (!t.length || t.some((x) => x[0].length !== t[0][0].length)) throw FE.VALUE; return t[0][0].map((_, i) => t.every(([vals, ok]) => ok(vals[i]))); };
    const pickIfs = (args) => { const vals = flat([raw(args[0])]), ok = matching(args.slice(1)); if (vals.length !== ok.length) throw FE.VALUE; return vals.filter((v, i) => ok[i] && typeof v === 'number'); };
    const sorted = (a) => numsOf([a]).sort((x, y) => x - y);
    const variance = (args, less) => { const n = numsOf(args); if (n.length <= less) throw FE.DIV0; const m = n.reduce((a, b) => a + b, 0) / n.length; return n.reduce((s, x) => s + (x - m) ** 2, 0) / (n.length - less); };
    const quant = (a, k) => { const n = sorted(a); if (!n.length || k < 0 || k > 1) throw FE.NUM; const p = (n.length - 1) * k, i = Math.floor(p); return n[i] + (p - i) * ((n[i + 1] === undefined ? n[i] : n[i + 1]) - n[i]); };
    const same = (a, b) => (typeof a === 'string' && typeof b === 'string' ? a.toLowerCase() === b.toLowerCase() : a === b);
    const rank = (v, a, asc) => { const n = numsOf([a]), x = one(v); if (!n.includes(x)) throw FE.NA; return 1 + n.filter((y) => (asc && one(asc) ? y < x : y > x)).length; };
    const functions = {
      MAX: (...a) => { const n = numsOf(a); return n.length ? n.reduce((x, y) => Math.max(x, y)) : 0; },
      MIN: (...a) => { const n = numsOf(a); return n.length ? n.reduce((x, y) => Math.min(x, y)) : 0; },
      COUNTA: (...a) => flat(a.map(raw)).filter((x) => x !== null).length,
      COUNTBLANK: (a) => flat([raw(a)]).filter((x) => x === null || x === '').length,
      MEDIAN: (...a) => { const n = numsOf(a).sort((x, y) => x - y), h = n.length >> 1; if (!n.length) throw FE.NUM; return n.length % 2 ? n[h] : (n[h - 1] + n[h]) / 2; },
      LARGE: (a, k) => { const n = sorted(a), i = one(k); if (i < 1 || i > n.length) throw FE.NUM; return n[n.length - i]; },
      SMALL: (a, k) => { const n = sorted(a), i = one(k); if (i < 1 || i > n.length) throw FE.NUM; return n[i - 1]; },
      STDEV: (...a) => Math.sqrt(variance(a, 1)), 'STDEV.S': (...a) => Math.sqrt(variance(a, 1)), STDEVP: (...a) => Math.sqrt(variance(a, 0)), 'STDEV.P': (...a) => Math.sqrt(variance(a, 0)),
      VAR: (...a) => variance(a, 1), 'VAR.S': (...a) => variance(a, 1), VARP: (...a) => variance(a, 0), 'VAR.P': (...a) => variance(a, 0),
      PERCENTILE: (a, k) => quant(a, one(k)), 'PERCENTILE.INC': (a, k) => quant(a, one(k)), QUARTILE: (a, k) => quant(a, one(k) / 4), 'QUARTILE.INC': (a, k) => quant(a, one(k) / 4),
      RANK: rank, 'RANK.EQ': rank,
      SUMIFS: (...a) => pickIfs(a).reduce((x, y) => x + y, 0),
      COUNTIFS: (...a) => matching(a).filter(Boolean).length,
      AVERAGEIFS: (...a) => { const n = pickIfs(a); if (!n.length) throw FE.DIV0; return n.reduce((x, y) => x + y, 0) / n.length; },
      MAXIFS: (...a) => pickIfs(a).reduce((x, y) => Math.max(x, y), -Infinity) || 0,
      MINIFS: (...a) => { const n = pickIfs(a); return n.length ? Math.min(...n) : 0; },
      MATCH: (v, a, t) => {
        const x = one(v), list = flat([raw(a)]), mode = t === undefined || raw(t) === null ? 1 : one(t); let i = -1;
        if (!mode) i = typeof x === 'string' && /[*?]/.test(x) ? list.findIndex((y) => typeof y === 'string' && test('=' + x)(y)) : list.findIndex((y) => same(y, x));
        else list.forEach((y, k) => { if (typeof y === typeof x && (mode > 0 ? y <= x : y >= x)) i = k; });
        if (i < 0) throw FE.NA; return i + 1;
      },
      XLOOKUP: (v, a, b, other) => { const i = flat([raw(a)]).findIndex((y) => same(y, one(v))); if (i >= 0) return flat([raw(b)])[i]; if (other === undefined || raw(other) === null) throw FE.NA; return one(other); },
      TEXTJOIN: (sep, skip, ...a) => flat(a.map(raw)).filter((x) => !one(skip) || (x !== null && x !== '')).map((x) => (x === null ? '' : String(x))).join(one(sep) || ''),
      SUBSTITUTE: (t, a, b, k) => { const s = String(one(t) == null ? '' : one(t)), x = String(one(a)), y = String(one(b) == null ? '' : one(b)); if (!x) return s; if (k === undefined || raw(k) === null) return s.split(x).join(y); let n = 0; return s.split(x).reduce((o, p) => o + (++n === one(k) ? y : x) + p); },
      UPPER: (t) => String(one(t) == null ? '' : one(t)).toUpperCase(),
      VALUE: (t) => { const v = one(t); if (v === null || v === '' || Number.isNaN(+v)) throw FE.VALUE; return +v; },
    };
    const names = {};
    for (const n of (wb.Workbook && wb.Workbook.Names) || []) {
      const m = /^(?:'((?:[^']|'')+)'|([^'!]+))!\$?([A-Z]+)\$?(\d+)(?::\$?([A-Z]+)\$?(\d+))?$/.exec(n.Ref || ''); if (!m) continue;
      const sheet = (m[1] || m[2]).replace(/''/g, "'"), a = { row: +m[4], col: XLSX.utils.decode_col(m[3]) + 1 };
      names[n.Name.toLowerCase()] = m[5] ? { sheet, from: a, to: { row: +m[6], col: XLSX.utils.decode_col(m[5]) + 1 } } : { sheet, ...a };
    }
    const onVariable = (n) => names[String(n).toLowerCase()];
    const ws = (n) => { const s = sheetOf(n); if (!s) throw FE.REF; return wb.Sheets[s]; };
    const parser = new FP({
      functions, onVariable,
      onCell: ({ sheet, row, col }) => value(ws(sheet)[addr(row - 1, col - 1)]),
      onRange: ({ sheet, from, to }) => {
        const w = ws(sheet), u = used(w), out = [];
        for (let r = from.row; r <= Math.min(to.row, Math.max(u.e.r + 1, from.row)); r++) { const line = []; for (let c = from.col; c <= Math.min(to.col, Math.max(u.e.c + 1, from.col)); c++) line.push(value(w[addr(r - 1, c - 1)])); out.push(line); }
        return out;
      },
    });
    const deps = new FP.DepParser({ onVariable });
    const clean = (f) => f.replace(/^=/, '').replace(/_xlfn\.|_xlws\./g, '');
    const serial = (d) => (d - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 864e5 + Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5) + 25569;
    let list = null, single, ranges;
    const key = (s, a) => s + '\u0000' + a;
    function index() {
      list = new Map(); single = new Map(); ranges = [];
      for (const s of wb.SheetNames) for (const a in wb.Sheets[s]) {
        const c = wb.Sheets[s][a]; if (a[0] === '!' || !c.f) continue;
        const p = XLSX.utils.decode_cell(a), k = key(s, a); list.set(k, { s, a, c: p.c, r: p.r });
        let refs = []; try { refs = deps.parse(clean(c.f), { sheet: s, row: p.r + 1, col: p.c + 1 }) || []; } catch (e) { /* not understood: the old value stays */ }
        for (const d of refs) {
          const t = sheetOf(d.sheet); if (!t) continue;
          if (d.from) ranges.push([t, d.from.row - 1, d.from.col - 1, d.to.row - 1, d.to.col - 1, k]);
          else { const x = key(t, addr(d.row - 1, d.col - 1)); if (!single.has(x)) single.set(x, []); single.get(x).push(k); }
        }
      }
    }
    const dependents = (s, a) => { const p = XLSX.utils.decode_cell(a); return (single.get(key(s, a)) || []).concat(ranges.filter((g) => g[0] === s && p.r >= g[1] && p.r <= g[3] && p.c >= g[2] && p.c <= g[4]).map((g) => g[5])); };
    // Works out every formula that depends on the changed cells, in order. Returns what it changed.
    function recalc(changed, formulasMoved, onSet) {
      if (!list || formulasMoved) index();
      const edges = new Map(), waiting = new Map(), queue = [];
      const visit = (s, a) => { const k = key(s, a); if (edges.has(k)) return; const d = [...new Set(dependents(s, a))]; edges.set(k, d); d.forEach((x) => { waiting.set(x, (waiting.get(x) || 0) + 1); queue.push(x); }); };
      changed.forEach(([s, a]) => visit(s, a));
      while (queue.length) { const f = list.get(queue.pop()); visit(f.s, f.a); }
      const ready = changed.map(([s, a]) => key(s, a)).filter((k) => !waiting.get(k)), done = new Set();
      while (ready.length) {
        const k = ready.pop(); if (done.has(k)) continue; done.add(k);
        const f = list.get(k);
        if (f) {
          const cell = wb.Sheets[f.s][f.a]; let v, bad = false;
          try { v = parser.parse(clean(cell.f), { sheet: f.s, row: f.r + 1, col: f.c + 1 }); } catch (e) { bad = true; }
          if (v instanceof Date) v = serial(v);
          if (v instanceof FE && /NAME|ERROR/.test(v.toString())) bad = true;
          if (Array.isArray(v)) v = flat(v)[0];
          onSet(f.s, f.a, bad ? { stale: true } : v instanceof FE ? { t: 'e', v: v.toString() } : v === null || v === undefined ? { t: 'n', v: 0 } : typeof v === 'number' && !Number.isFinite(v) ? { t: 'e', v: '#NUM!' } : { t: typeof v === 'number' ? 'n' : typeof v === 'boolean' ? 'b' : 's', v });
        }
        (edges.get(k) || []).forEach((x) => { waiting.set(x, waiting.get(x) - 1); if (!waiting.get(x)) ready.push(x); });
      }
      return [...waiting.keys()].filter((k) => !done.has(k)).map((k) => list.get(k));      // formulas that point at themselves
    }
    return { recalc };
  }

  // ---------- open ----------
  async function open(bytes, opts = {}) {
    const csv = opts.csv !== undefined ? parseCsv(opts.csv) : null;
    let wb, zip = null;
    if (csv) {
      const ws = {}; let w = 1;
      csv.rows.forEach((r, i) => { w = Math.max(w, r.length); r.forEach((v, c) => { if (v !== '') ws[addr(i, c)] = { t: 's', v, w: v }; }); });
      ws['!ref'] = `A1:${addr(Math.max(0, csv.rows.length - 1), w - 1)}`;
      wb = { SheetNames: ['CSV'], Sheets: { CSV: ws } };
    } else {
      try { zip = await JSZip.loadAsync(bytes); } catch (e) { throw new Error('This spreadsheet is damaged or has a password'); }
      wb = XLSX.read(bytes, { type: 'array', cellNF: true, cellStyles: true, cellDates: false });
    }
    const hidden = (n) => { const i = wb.SheetNames.indexOf(n), m = wb.Workbook && wb.Workbook.Sheets && wb.Workbook.Sheets[i]; return !!(m && m.Hidden) || ['chart', 'macro', 'dialog'].includes(wb.Sheets[n]['!type']); };
    const sheets = wb.SheetNames.filter((n) => !hidden(n)); if (!sheets.length) sheets.push(wb.SheetNames[0]);
    const calc = csv ? null : engine(wb);
    const touched = {};                                        // sheet → { address: 'edit' | 'value' }
    const touch = (s, a, how) => { const t = touched[s] || (touched[s] = {}); if (t[a] !== 'edit') t[a] = how; };
    const grow = (ws, r, c) => { const u = XLSX.utils.decode_range(ws['!ref'] || 'A1'); u.e.r = Math.max(u.e.r, r); u.e.c = Math.max(u.e.c, c); u.s.r = Math.min(u.s.r, r); u.s.c = Math.min(u.s.c, c); ws['!ref'] = XLSX.utils.encode_range(u); };
    function show(cell) {
      if (cell.t === 'n') cell.w = format(cell.fmt || cell.z || 'General', cell.v);
      else cell.w = cell.t === 'b' ? String(cell.v).toUpperCase() : String(cell.v == null ? '' : cell.v);
      return cell;
    }

    // ---------- what the user types ----------
    const isDate = (z) => !!z && z !== 'General' && XLSX.SSF.is_date(z);
    function toCell(text, old) {
      const keep = {}; ['z', 'fmt', 's'].forEach((k) => { if (old && old[k] !== undefined) keep[k] = old[k]; });
      const z = keep.fmt || keep.z || '', t = text.trim();
      if (text === '') return Object.keys(keep).length ? { ...keep, t: 'z' } : null;
      if (csv) return { t: 's', v: text, w: text };
      if (text[0] === "'") return show({ ...keep, t: 's', v: text.slice(1) });
      if (z === '@') return show({ ...keep, t: 's', v: text });
      if (/^=./.test(t)) return { ...keep, t: 'n', v: 0, f: outside(t.slice(1), (p) => p.replace(/;/g, ',').replace(/\b[a-z][a-z.]*(?=\()/gi, (m) => m.toUpperCase()).replace(/(^|[^\w.])(\$?[a-z]{1,3}\$?\d+)(?![\w.(!])/gi, (m, a, ref) => a + ref.toUpperCase()).replace(/_XLFN\.|_xlfn\./g, '').replace(MODERN, '$1_xlfn.$2')) };
      if (/^(true|false)$/i.test(t)) return show({ ...keep, t: 'b', v: /^true$/i.test(t) });
      const num = (s) => {
        const o = decimal === ',' ? '.' : ',';
        if (new RegExp(`^[-+]?\\d{1,3}(\\${o}\\d{3})+(\\${decimal}\\d+)?$`).test(s)) s = s.split(o).join('');
        s = s.replace(/^([-+]?\d*),(\d+)$/, '$1.$2');
        return /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(s) && !/^[-+]?0\d/.test(s) && s.replace(/\D/g, '').length <= 15 ? +s : null;
      };
      const pc = /^(.+?)\s*%$/.exec(t), n = num(pc ? pc[1] : t);
      if (n !== null && !isDate(z)) {
        const v = pc || /%/.test(z) ? +(n / 100).toPrecision(15) : n;
        if (pc && !/%/.test(z)) keep.fmt = Number.isInteger(n) ? '0%' : '0.00%';
        return show({ ...keep, t: 'n', v });
      }
      const d = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t), e = /^(\d{1,2})([./])(\d{1,2})\2(\d{4}|\d{2})$/.exec(t);
      if (d || e) {
        const us = e && e[2] === '/' && /^(\[[^\]]*\])?m/i.test(z), y = d ? +d[1] : +e[4] + (e[4].length === 2 ? 2000 : 0), m = d ? +d[2] : +(us ? e[1] : e[3]), day = d ? +d[3] : +(us ? e[3] : e[1]);
        const u = new Date(Date.UTC(y, m - 1, day));
        if (y >= 1901 && u.getUTCMonth() === m - 1 && u.getUTCDate() === day) {
          if (!isDate(z)) keep.fmt = d ? 'yyyy-mm-dd' : e[2] === '.' ? 'dd\\.mm\\.yyyy' : 'dd/mm/yyyy';
          return show({ ...keep, t: 'n', v: u.getTime() / 864e5 + 25569 - (wb.Workbook && wb.Workbook.WBProps && wb.Workbook.WBProps.date1904 ? 1462 : 0) });
        }
      }
      if (n !== null) return show({ ...keep, t: 'n', v: n });
      return show({ ...keep, t: 's', v: text });
    }
    function toText(c) {                                       // what the cell shows while it is edited
      if (!c || c.t === 'z' || c.v === undefined && !c.f) return '';
      if (c.f) return '=' + c.f.replace(/_xlfn\.|_xlws\./g, '');
      const z = c.fmt || c.z;
      if (c.t === 'n' && isDate(z)) return Number.isInteger(c.v) ? format(/^(\[[^\]]*\])?m/i.test(z) ? 'mm/dd/yyyy' : 'dd.mm.yyyy', c.v) : c.w || String(c.v);
      if (c.t === 'n' && /%/.test(z || '')) return String(+(c.v * 100).toPrecision(14)).replace('.', decimal) + '%';
      if (c.t === 'n') return String(c.v).replace('.', decimal);
      if (c.t === 's' && !csv && /^[=']/.test(c.v)) return "'" + c.v;
      return c.t === 'b' ? String(c.v).toUpperCase() : c.t === 'e' ? c.w || '' : String(c.v);
    }

    const bare = [];                                           // some programs save formulas without their results
    for (const n of wb.SheetNames) for (const a in wb.Sheets[n]) {
      const c = wb.Sheets[n][a]; if (a[0] === '!') continue;
      if (c.f && (c.v === undefined || c.t === 'z')) bare.push([n, a]); else if (c.t === 'n' && new RegExp(dotted.source, 'i').test(c.z || '')) show(c);
    }

    // ---------- editor state ----------
    const el = document.createElement('div'); el.className = 'pd-ed';
    const ic = opts.icon || (() => '');
    el.innerHTML = `<div class="pd-etools"><button class="icon-btn" data-x="undo" title="Undo (Ctrl+Z)">${ic('undo')}</button><button class="icon-btn" data-x="redo" title="Redo (Ctrl+Y)">${ic('redo')}</button><i></i>
        <b class="pd-cell">A1</b><input class="pd-in pd-fx" spellcheck="false" placeholder="${csv ? 'Text' : 'Text, number or =formula'}"></div>
      <div class="pd-sheets">${sheets.length > 1 ? sheets.map((n) => `<button class="pd-stab" data-name="${esc(n)}">${esc(n)}</button>`).join('') : ''}</div>
      <div class="pd-grid-wrap edit"><textarea class="pd-sink" spellcheck="false" aria-label="Cells"></textarea><table class="pd-grid"></table></div>`;
    const wrap = el.querySelector('.pd-grid-wrap'), table = el.querySelector('table'), sink = el.querySelector('.pd-sink'), fx = el.querySelector('.pd-fx'), cellBox = el.querySelector('.pd-cell');
    const st = {}; let cur = sheets[0], editor = null;
    const view = () => st[cur] || (st[cur] = { r: 0, c: 0, r2: 0, c2: 0, top: 0, left: 0 });
    const ws = () => wb.Sheets[cur];
    const cellAt = (r, c) => ws()[addr(r, c)];
    const ed = { el, dirty: false, wb, get sheet() { return cur; } };
    const hist = [], redo = [];

    function size() { const u = XLSX.utils.decode_range(ws()['!ref'] || 'A1'), v = view(); return { rows: Math.min(1048576, Math.max(u.e.r + 1, v.r + 1, v.r2 + 1) + 30), cols: Math.min(16384, Math.max(u.e.c + 1, v.c + 1, v.c2 + 1, 8) + 4) }; }
    const width = (c) => { const i = (ws()['!cols'] || [])[c]; return i && i.hidden ? 0 : Math.round(Math.max(34, Math.min(420, (i && i.wpx) || 96))); };
    let geo = null;
    function layout() { const s = size(), x = [Math.max(48, String(s.rows).length * 8 + 22)]; for (let c = 0; c < s.cols; c++) x.push(x[c] + width(c)); geo = { ...s, x }; }
    function draw() {
      if (!geo) layout();
      const v = view(), h = wrap.clientHeight || 500, a = Math.max(0, Math.floor(wrap.scrollTop / ROW) - 8), b = Math.min(geo.rows, a + Math.ceil(h / ROW) + 18);
      const w = wrap.clientWidth || 1000; let c0 = 0; while (c0 < geo.cols - 1 && geo.x[c0 + 1] < wrap.scrollLeft - 200) c0++;
      let c1 = c0; while (c1 < geo.cols && geo.x[c1] < wrap.scrollLeft + w + 200) c1++;
      const cols = []; for (let c = c0; c < c1; c++) if (width(c)) cols.push(c);
      const [ra, rb] = [Math.min(v.r, v.r2), Math.max(v.r, v.r2)], [ca, cb] = [Math.min(v.c, v.c2), Math.max(v.c, v.c2)];
      const left = geo.x[c0] - geo.x[0], right = geo.x[geo.cols] - geo.x[c1], pad = (n, tag = 'td') => (n > 0 ? `<${tag} class="gap"></${tag}>` : '');
      let html = `<colgroup><col style="width:${geo.x[0]}px">${left > 0 ? `<col style="width:${left}px">` : ''}${cols.map((c) => `<col style="width:${width(c)}px">`).join('')}${right > 0 ? `<col style="width:${right}px">` : ''}</colgroup>
        <thead><tr><th></th>${pad(left, 'th')}${cols.map((c) => `<th class="${c >= ca && c <= cb ? 'on' : ''}">${colName(c)}</th>`).join('')}${pad(right, 'th')}</tr></thead><tbody>`;
      if (a) html += `<tr style="height:${a * ROW}px"></tr>`;
      for (let r = a; r < b; r++) {
        html += `<tr><th class="${r >= ra && r <= rb ? 'on' : ''}">${r + 1}</th>${pad(left)}`;
        for (const c of cols) {
          const x = cellAt(r, c), t = x && x.t !== 'z' ? (x.stale ? toText(x) : x.w !== undefined ? x.w : x.v) : '';
          const k = [x && (x.t === 'n' || x.t === 'e') && !x.stale ? 'n' : '', x && x.stale ? 'stale' : '', r >= ra && r <= rb && c >= ca && c <= cb ? 'sel' : '', r === v.r && c === v.c ? 'act' : ''].filter(Boolean).join(' ');
          html += `<td data-r="${r}" data-c="${c}"${k ? ` class="${k}"` : ''}${x && x.stale ? ' title="This formula is worked out when the file is opened in Excel or LibreOffice"' : ''}>${esc(t)}</td>`;
        }
        html += pad(right) + '</tr>';
      }
      if (b < geo.rows) html += `<tr style="height:${(geo.rows - b) * ROW}px"></tr>`;
      table.style.width = geo.x[geo.cols] + 'px'; table.innerHTML = html + '</tbody>';
    }
    function bar() {
      const v = view();
      cellBox.textContent = addr(v.r, v.c); if (document.activeElement !== fx) fx.value = toText(cellAt(v.r, v.c));
      el.querySelector('[data-x="undo"]').disabled = !hist.length; el.querySelector('[data-x="redo"]').disabled = !redo.length;
      el.querySelectorAll('.pd-stab').forEach((b) => b.classList.toggle('on', b.dataset.name === cur));
    }
    function reveal() {
      const v = view(), y = v.r2 * ROW, x0 = geo.x[v.c2] - geo.x[0], x1 = geo.x[v.c2 + 1] - geo.x[0], h = wrap.clientHeight - ROW - 16, w = wrap.clientWidth - geo.x[0] - 16;
      if (y < wrap.scrollTop) wrap.scrollTop = y; else if (y + ROW > wrap.scrollTop + h) wrap.scrollTop = y + ROW - h;
      if (x0 < wrap.scrollLeft) wrap.scrollLeft = x0; else if (x1 > wrap.scrollLeft + w) wrap.scrollLeft = Math.min(x0, x1 - w);
    }
    function focus() { sink.value = ' '; sink.focus({ preventScroll: true }); sink.select(); }
    function go(r, c, extend) {
      const v = view(); r = Math.max(0, Math.min(1048575, r)); c = Math.max(0, Math.min(16383, c));
      if (extend) { v.r2 = r; v.c2 = c; } else { v.r = v.r2 = r; v.c = v.c2 = c; }
      layout(); reveal(); draw(); bar(); focus();
    }

    // ---------- changing cells ----------
    function work(start, moved, set) {                         // bring the formulas up to date
      const put = (sh, a, res) => {
        const c = wb.Sheets[sh][a], n = { ...c }; delete n.stale;
        if (res.stale) n.stale = true; else { delete n.v; delete n.w; n.t = res.t; n.v = res.v; show(n); }
        if (n.stale !== c.stale || n.v !== c.v || n.t !== c.t || n.w !== c.w) set(sh, a, n, 'value');
      };
      const loops = calc.recalc(start, moved, put);
      loops.forEach((f) => put(f.s, f.a, { stale: true }));
      if (loops.length && opts.say) opts.say('Check the formula', `${loops[0].a} points back at itself`);
    }
    function apply(list) {                                     // list: [row, column, text]
      const step = [], s = cur; let moved = false;
      const set = (sh, a, next, how) => { const w = wb.Sheets[sh], p = XLSX.utils.decode_cell(a); step.push({ s: sh, a, before: w[a], after: next || undefined, how }); if (next) w[a] = next; else delete w[a]; if (next && next.t !== 'z') grow(w, p.r, p.c); touch(sh, a, how); };
      for (const [r, c, text] of list) {
        const a = addr(r, c), old = ws()[a]; if (toText(old) === text) continue;
        const next = toCell(text, old);
        if ((old && old.f) || (next && next.f)) moved = true;
        set(s, a, next, 'edit');
      }
      if (!step.length) return;
      if (calc) work(step.map((x) => [x.s, x.a]), moved, set);
      hist.push({ moved, step }); redo.length = 0; if (hist.length > 300) hist.shift();
      done();
    }
    function done() { ed.dirty = true; geo = null; layout(); draw(); bar(); if (ed.onchange) ed.onchange(); }
    function travel(from, to, side) {
      const h = from.pop(); if (!h) return;
      const order = side === 'before' ? [...h.step].reverse() : h.step;
      for (const x of order) { if (x[side]) wb.Sheets[x.s][x.a] = x[side]; else delete wb.Sheets[x.s][x.a]; }
      if (h.moved && calc) calc.recalc([], true, () => {});
      to.push(h); const f = h.step[0]; if (sheets.includes(f.s)) cur = f.s; const p = XLSX.utils.decode_cell(f.a);
      done(); go(p.r, p.c);
    }
    const undo = () => travel(hist, redo, 'before'), redoIt = () => travel(redo, hist, 'after');

    function edit(text) {
      if (editor) return;
      const v = view(); v.r2 = v.r; v.c2 = v.c; reveal(); draw();
      const td = table.querySelector(`td[data-r="${v.r}"][data-c="${v.c}"]`); if (!td) return;
      const inp = document.createElement('input'); inp.className = 'pd-cin'; inp.spellcheck = false; inp.value = text !== undefined ? text : toText(cellAt(v.r, v.c));
      td.textContent = ''; td.classList.add('editing'); td.appendChild(inp); editor = { inp, r: v.r, c: v.c, s: cur, typed: text !== undefined };
      inp.focus({ preventScroll: true }); inp.setSelectionRange(inp.value.length, inp.value.length); fx.value = inp.value;
      inp.oninput = () => { fx.value = inp.value; };
      inp.onblur = () => commit();
    }
    function commit(dr, dc) {
      if (!editor) return; const e = editor; editor = null;
      const val = e.inp.value; e.inp.onblur = null; if (e.s === cur) apply([[e.r, e.c, val]]);
      if (dr !== undefined) go(e.r + dr, e.c + dc); else { draw(); bar(); }
    }
    function cancel() { if (!editor) return; editor.inp.onblur = null; editor = null; draw(); bar(); focus(); }
    const block = () => { const v = view(); return [Math.min(v.r, v.r2), Math.min(v.c, v.c2), Math.max(v.r, v.r2), Math.max(v.c, v.c2)]; };
    function clear() { const [a, b, c, d] = block(), l = []; for (let r = a; r <= Math.min(c, geo.rows); r++) for (let k = b; k <= Math.min(d, geo.cols); k++) l.push([r, k, '']); apply(l); }
    const tsv = () => { const [a, b, c, d] = block(), out = []; for (let r = a; r <= c; r++) { const line = []; for (let k = b; k <= d; k++) { const x = cellAt(r, k), t = !x || x.t === 'z' ? '' : String(x.w !== undefined ? x.w : x.v); line.push(/[\t\n"]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t); } out.push(line.join('\t')); } return out.join('\n'); };
    function pasteText(text) {
      const v = view(), [a, b, c, d] = block(); text = text.replace(/\r\n?/g, '\n').replace(/\n$/, '');
      const grid = []; let line = [], x = '', q = false;
      for (let i = 0; i < text.length; i++) { const ch = text[i]; if (q) { if (ch !== '"') x += ch; else if (text[i + 1] === '"') { x += '"'; i++; } else q = false; } else if (ch === '"' && !x) q = true; else if (ch === '\t') { line.push(x); x = ''; } else if (ch === '\n') { line.push(x); grid.push(line); line = []; x = ''; } else x += ch; }
      line.push(x); grid.push(line);
      const l = [];
      if (grid.length === 1 && grid[0].length === 1) for (let r = a; r <= c; r++) for (let k = b; k <= d; k++) l.push([r, k, grid[0][0]]);
      else { grid.forEach((row, r) => row.forEach((t, k) => l.push([a + r, b + k, t]))); v.r = a; v.c = b; v.r2 = a + grid.length - 1; v.c2 = b + Math.max(...grid.map((g) => g.length)) - 1; }
      apply(l); layout(); draw(); bar(); focus();
    }

    if (calc && bare.length) work(bare, true, (sh, a, n) => { wb.Sheets[sh][a] = n; touch(sh, a, 'value'); });

    // ---------- events ----------
    let painting = false, frame = 0;
    wrap.addEventListener('mousedown', (e) => {
      const td = e.target.closest('td[data-r]'); if (!td || e.target.tagName === 'INPUT') return;
      e.preventDefault(); if (editor) commit();
      const v = view(), again = e.detail > 1 && v.r === +td.dataset.r && v.c === +td.dataset.c;   // the grid is redrawn on the first click, so no dblclick comes
      painting = !again; go(+td.dataset.r, +td.dataset.c, e.shiftKey); if (again) edit();
    });
    wrap.addEventListener('mousemove', (e) => { if (!painting) return; if (!e.buttons) { painting = false; return; } const td = e.target.closest('td[data-r]'), v = view(); if (td && (+td.dataset.r !== v.r2 || +td.dataset.c !== v.c2)) go(+td.dataset.r, +td.dataset.c, true); });
    wrap.addEventListener('mouseup', () => { painting = false; });
    wrap.addEventListener('scroll', () => { const v = view(); v.top = wrap.scrollTop; v.left = wrap.scrollLeft; if (!frame) frame = requestAnimationFrame(() => { frame = 0; if (!el.isConnected) return; if (editor) { const t = editor.inp.getBoundingClientRect(), w = wrap.getBoundingClientRect(); if (t.bottom > w.top && t.top < w.bottom) return; commit(); } draw(); }); });
    sink.addEventListener('input', (e) => { if (e.isComposing) return; const t = sink.value.replace(/^ /, ''); sink.value = ' '; if (t && !/^\s+$/.test(t)) edit(t); });
    sink.addEventListener('compositionend', () => { const t = sink.value.trim(); sink.value = ' '; if (t) edit(t); });
    sink.addEventListener('copy', (e) => { e.preventDefault(); e.clipboardData.setData('text/plain', tsv()); });
    sink.addEventListener('cut', (e) => { e.preventDefault(); e.clipboardData.setData('text/plain', tsv()); clear(); });
    sink.addEventListener('paste', (e) => { e.preventDefault(); const t = e.clipboardData.getData('text/plain'); if (t) pasteText(t); });
    fx.addEventListener('focus', () => { if (editor) commit(); });
    const fxCommit = () => { const v = view(); apply([[v.r, v.c, fx.value]]); };
    fx.addEventListener('blur', () => { fxCommit(); bar(); });
    el.addEventListener('keydown', (e) => {
      const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase(), v = view();
      if (mod && k === 'k') return;
      e.stopPropagation();
      if (mod && k === 's') { e.preventDefault(); if (editor) commit(0, 0); else if (e.target === fx) { fxCommit(); focus(); } if (ed.onsave) ed.onsave(e.shiftKey); return; }
      if (e.target === fx) { if (e.key === 'Enter') { e.preventDefault(); fxCommit(); go(v.r + 1, v.c); } else if (e.key === 'Escape') { fx.value = toText(cellAt(v.r, v.c)); focus(); } return; }
      if (editor) {
        if (e.isComposing) return;
        if (e.key === 'Enter') { e.preventDefault(); commit(e.shiftKey ? -1 : 1, 0); } else if (e.key === 'Tab') { e.preventDefault(); commit(0, e.shiftKey ? -1 : 1); }
        else if (e.key === 'Escape') { e.preventDefault(); cancel(); }
        else if (editor.typed && /^Arrow(Up|Down)$/.test(e.key)) { e.preventDefault(); commit(e.key === 'ArrowUp' ? -1 : 1, 0); }
        return;
      }
      if (e.target !== sink) return;
      if (mod && k === 'z') { e.preventDefault(); return e.shiftKey ? redoIt() : undo(); }
      if (mod && k === 'y') { e.preventDefault(); return redoIt(); }
      if (mod && k === 'a') { e.preventDefault(); const u = XLSX.utils.decode_range(ws()['!ref'] || 'A1'); Object.assign(v, { r: 0, c: 0, r2: u.e.r, c2: u.e.c }); draw(); bar(); return; }
      const u = () => XLSX.utils.decode_range(ws()['!ref'] || 'A1').e, [r, c] = e.shiftKey ? [v.r2, v.c2] : [v.r, v.c], page = Math.max(1, Math.floor(wrap.clientHeight / ROW) - 2);
      const jump = { ArrowUp: [mod ? 0 : r - 1, c], ArrowDown: [mod ? Math.max(u().r, 0) : r + 1, c], ArrowLeft: [r, mod ? 0 : c - 1], ArrowRight: [r, mod ? u().c : c + 1], PageUp: [r - page, c], PageDown: [r + page, c], Home: [mod ? 0 : r, 0], End: [mod ? u().r : r, u().c] }[e.key];
      if (jump) { e.preventDefault(); return go(jump[0], jump[1], e.shiftKey); }
      if (e.key === 'Enter') { e.preventDefault(); return go(v.r + (e.shiftKey ? -1 : 1), v.c); }
      if (e.key === 'Tab') { e.preventDefault(); return go(v.r, v.c + (e.shiftKey ? -1 : 1)); }
      if (e.key === 'F2') { e.preventDefault(); return edit(); }
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); return clear(); }
      if (e.key === 'Escape') { e.preventDefault(); v.r2 = v.r; v.c2 = v.c; draw(); }
    });
    el.querySelector('[data-x="undo"]').onclick = undo; el.querySelector('[data-x="redo"]').onclick = redoIt;
    el.querySelectorAll('.pd-stab').forEach((b) => b.onclick = () => { if (editor) commit(); cur = b.dataset.name; geo = null; layout(); draw(); wrap.scrollTop = view().top; wrap.scrollLeft = view().left; draw(); bar(); focus(); if (ed.onsheet) ed.onsheet(); });

    // ---------- save ----------
    function csvBytes() {
      const u = XLSX.utils.decode_range(ws()['!ref'] || 'A1'), out = [], q = (t) => (t.includes(csv.sep) || /["\r\n]/.test(t) || /^\s|\s$/.test(t) ? `"${t.replace(/"/g, '""')}"` : t);
      for (let r = 0; r <= u.e.r; r++) {
        const own = csv.rows[r] ? csv.rows[r].length : 0, line = []; let last = own - 1;
        for (let c = 0; c <= u.e.c; c++) { const x = cellAt(r, c), t = x && x.t !== 'z' ? String(x.v) : ''; if (t) last = Math.max(last, c); line.push(q(t)); }
        out.push(line.slice(0, Math.max(1, last + 1)).join(csv.sep));
      }
      const text = out.join(csv.eol) + (csv.ended ? csv.eol : '');
      return new TextEncoder().encode((opts.bom || (/[^\x00-\x7f]/.test(text) && opts.bom !== false) ? '\ufeff' : '') + text);
    }
    async function save() {
      if (editor) commit();
      if (csv) return csvBytes();
      const z = await JSZip.loadAsync(bytes), o = { compression: 'DEFLATE' };
      const read = async (p) => parseXml(await z.file(p).async('string'));
      const relsOf = async (part) => { const p = part.replace(/([^/]*)$/, '_rels/$1.rels'), dir = part.replace(/[^/]*$/, ''), out = {}; if (z.file(p)) for (const r of (await read(p)).getElementsByTagName('Relationship')) { const t = r.getAttribute('Target'); let f = t.startsWith('/') ? t.slice(1) : dir + t; while (/[^/]+\/\.\.\//.test(f)) f = f.replace(/[^/]+\/\.\.\//, ''); out[r.getAttribute('Id')] = { type: r.getAttribute('Type'), path: f }; } return out; };
      const main = Object.values(await relsOf('')).find((r) => /\/officeDocument$/.test(r.type)), wbPath = main ? main.path : 'xl/workbook.xml';
      const wbDoc = await read(wbPath), rels = await relsOf(wbPath), ns = wbDoc.documentElement.namespaceURI || X;
      const mk = (d, n) => { const p = d.documentElement.prefix; return d.createElementNS(ns, p ? p + ':' + n : n); };
      const kids = (n, name) => [...n.children].filter((c) => c.localName === name);
      const paths = {}; for (const s of wbDoc.getElementsByTagNameNS(ns, 'sheet')) { const id = [...s.attributes].find((a) => a.localName === 'id' && a.prefix); if (id && rels[id.value]) paths[s.getAttribute('name')] = rels[id.value].path; }
      let stylesPath = null, stylesDoc = null; const made = {};
      async function styleFor(base, fmt) {                     // the cell's look plus a new number format
        const k = base + '|' + fmt; if (made[k]) return made[k];
        if (!stylesDoc) { const r = Object.values(rels).find((x) => /\/styles$/.test(x.type)); if (!r) return base; stylesPath = r.path; stylesDoc = await read(stylesPath); }
        const top = stylesDoc.documentElement, xfs = kids(top, 'cellXfs')[0]; if (!xfs) return base;
        let nf = kids(top, 'numFmts')[0]; if (!nf) { nf = mk(stylesDoc, 'numFmts'); top.insertBefore(nf, top.firstElementChild); }
        let f = kids(nf, 'numFmt').find((x) => x.getAttribute('formatCode') === fmt);
        if (!f) { f = mk(stylesDoc, 'numFmt'); f.setAttribute('numFmtId', String(Math.max(163, ...kids(nf, 'numFmt').map((x) => +x.getAttribute('numFmtId'))) + 1)); f.setAttribute('formatCode', fmt); nf.appendChild(f); nf.setAttribute('count', String(nf.children.length)); }
        const xf = (xfs.children[+base || 0] || xfs.children[0]).cloneNode(true); xf.setAttribute('numFmtId', f.getAttribute('numFmtId')); xf.setAttribute('applyNumberFormat', '1');
        xfs.appendChild(xf); xfs.setAttribute('count', String(xfs.children.length));
        return (made[k] = String(xfs.children.length - 1));
      }
      for (const name in touched) {
        const path = paths[name]; if (!path || !z.file(path)) throw new Error(`The sheet ${name} could not be saved`);
        const doc = await read(path), top = doc.documentElement, data = kids(top, 'sheetData')[0], sheet = wb.Sheets[name];
        const rows = new Map(), at = new Map(); let nr = 0;
        for (const row of kids(data, 'row')) {
          nr = +row.getAttribute('r') || nr + 1; row.setAttribute('r', String(nr)); rows.set(nr, row); let nc = -1;
          for (const c of kids(row, 'c')) { const a = c.getAttribute('r'); nc = a ? XLSX.utils.decode_cell(a).c : nc + 1; const k = addr(nr - 1, nc); c.setAttribute('r', k); at.set(k, c); }
        }
        const sorted = [...rows.keys()].sort((a, b) => a - b), colStyle = (c) => { const cols = kids(top, 'cols')[0], x = cols && kids(cols, 'col').find((k) => +k.getAttribute('min') <= c + 1 && +k.getAttribute('max') >= c + 1); return x && x.getAttribute('style'); };
        // An edited cell may be the one that holds a shared formula: give the others their own copy first.
        for (const a in touched[name]) {
          const c = touched[name][a] === 'edit' && at.get(a), f = c && kids(c, 'f')[0];
          if (!f || f.getAttribute('t') !== 'shared' || !f.getAttribute('ref')) continue;
          for (const [k, x] of at) { const g = kids(x, 'f')[0]; if (!g || g.getAttribute('t') !== 'shared' || g.getAttribute('si') !== f.getAttribute('si') || !(sheet[k] && sheet[k].f)) continue; ['t', 'si', 'ref'].forEach((n) => g.removeAttribute(n)); g.textContent = sheet[k].f; }
        }
        const heads = {};                                      // table headings must match the table's own list of columns
        for (const r of Object.values(await relsOf(path))) if (/\/table$/.test(r.type) && z.file(r.path)) { const d = await read(r.path); if (d.documentElement.getAttribute('headerRowCount') !== '0') { const g = XLSX.utils.decode_range(d.documentElement.getAttribute('ref')); kids(kids(d.documentElement, 'tableColumns')[0], 'tableColumn').forEach((col, i, all) => { heads[addr(g.s.r, g.s.c + i)] = { d, col, all, path: r.path }; }); } }
        for (const a in touched[name]) {
          const cell = sheet[a], p = XLSX.utils.decode_cell(a), empty = !cell || cell.t === 'z' || (cell.v === undefined && !cell.f); let c = at.get(a), h = heads[a];
          let text = cell && !empty ? (h ? cell.w : cell.v) : '';
          if (h) {
            text = String(text || 'Column'); const others = h.all.filter((x) => x !== h.col).map((x) => x.getAttribute('name').toLowerCase()); let n = 2, t = text; while (others.includes(t.toLowerCase())) t = text + n++; text = t;
            h.col.setAttribute('name', text.replace(/\n/g, '_x000a_')); z.file(h.path, xmlText(h.d), o);
          }
          if (!c) {
            if (empty && !h) continue;
            let row = rows.get(p.r + 1);
            if (!row) { row = mk(doc, 'row'); row.setAttribute('r', String(p.r + 1)); const next = sorted.find((x) => x > p.r + 1); data.insertBefore(row, next ? rows.get(next) : null); rows.set(p.r + 1, row); sorted.push(p.r + 1); sorted.sort((x, y) => x - y); }
            c = mk(doc, 'c'); c.setAttribute('r', a); const look = row.getAttribute('customFormat') === '1' ? row.getAttribute('s') : colStyle(p.c); if (look && look !== '0') c.setAttribute('s', look);
            const next = kids(row, 'c').find((x) => XLSX.utils.decode_cell(x.getAttribute('r')).c > p.c); row.insertBefore(c, next || null); row.removeAttribute('spans'); at.set(a, c);
          }
          const oldF = kids(c, 'f')[0], keepF = touched[name][a] === 'value' && oldF;
          [...c.children].forEach((x) => { if (x !== keepF) x.remove(); }); c.removeAttribute('t'); c.removeAttribute('cm'); c.removeAttribute('vm');
          if (cell && cell.fmt) c.setAttribute('s', await styleFor(c.getAttribute('s') || '0', cell.fmt));
          if (empty && !h) { if (!c.getAttribute('s')) c.remove(); continue; }
          const val = (v) => { const n = mk(doc, 'v'); n.textContent = String(v); c.appendChild(n); };
          if (!h && cell.f) {
            if (!keepF) { const f = mk(doc, 'f'); f.textContent = cell.f; c.appendChild(f); }
            if (cell.stale) continue;
            if (cell.t === 's') c.setAttribute('t', 'str'); else if (cell.t !== 'n') c.setAttribute('t', cell.t);
            val(cell.t === 'b' ? +cell.v : cell.t === 'e' ? cell.w : cell.v);
          } else if (!h && cell.t === 'n') val(cell.v);
          else if (!h && cell.t === 'b') { c.setAttribute('t', 'b'); val(+cell.v); }
          else { c.setAttribute('t', 'inlineStr'); const is = mk(doc, 'is'), t = mk(doc, 't'); t.textContent = String(text).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, ''); t.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve'); is.appendChild(t); c.appendChild(is); }
        }
        const dim = kids(top, 'dimension')[0]; if (dim) dim.setAttribute('ref', sheet['!ref'] || 'A1');
        z.file(path, xmlText(doc), o);
      }
      if (stylesDoc) z.file(stylesPath, xmlText(stylesDoc), o);
      if (Object.keys(touched).length) {                       // ask Excel to work out every formula once more
        let pr = kids(wbDoc.documentElement, 'calcPr')[0];
        if (!pr) { pr = mk(wbDoc, 'calcPr'); const before = ['sheets', 'functionGroups', 'externalReferences', 'definedNames'].map((n) => kids(wbDoc.documentElement, n)[0]).filter(Boolean).pop(); before.after(pr); }
        pr.setAttribute('fullCalcOnLoad', '1'); z.file(wbPath, xmlText(wbDoc), o);
        const chain = Object.values(rels).find((r) => /\/calcChain$/.test(r.type));
        if (chain && z.file(chain.path)) {
          z.remove(chain.path);
          const rp = wbPath.replace(/([^/]*)$/, '_rels/$1.rels'), rd = await read(rp); [...rd.getElementsByTagName('Relationship')].filter((r) => /\/calcChain$/.test(r.getAttribute('Type'))).forEach((r) => r.remove()); z.file(rp, xmlText(rd), o);
          const ct = await read('[Content_Types].xml'); [...ct.getElementsByTagName('Override')].filter((r) => r.getAttribute('PartName') === '/' + chain.path).forEach((r) => r.remove()); z.file('[Content_Types].xml', xmlText(ct), o);
        }
      }
      return z.generateAsync({ type: 'uint8array' });
    }
    ed.save = save; ed.saved = () => { ed.dirty = false; };
    ed.commit = () => { if (editor) commit(); else if (document.activeElement === fx) fxCommit(); };
    ed.rows = () => { const u = XLSX.utils.decode_range(ws()['!ref'] || 'A1'); return `${u.e.r + 1} rows · ${u.e.c + 1} columns`; };
    ed.attached = () => { geo = null; draw(); const v = view(); wrap.scrollTop = v.top; wrap.scrollLeft = v.left; draw(); bar(); };
    ed.focus = focus;
    ed.close = () => {};
    return ed;
  }
  return { open };
})();
