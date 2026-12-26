// ================= DotBase Pdev =================
// PDF, Word and Excel tools. PDF work happens right here (pdf-lib, pdf.js). The editors are in
// pdev-pdf.js, pdev-word.js and pdev-excel.js; Office ↔ PDF conversions use LibreOffice through Rust.
// Files are only read when the user picks them, and saved where the user chooses.
const PdevView = (() => {
  const P = { cur: null, st: {}, recent: [], lo: undefined, busy: '', lastTab: null, started: false, def: null };
  let C = null, root = null;
  const A = () => window.dotbase && window.dotbase.pdev;
  const ic = (n) => C.icon(n);
  const esc = (s) => C.esc(s);
  const fmtSize = (b) => b > 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1e3)) + ' KB';
  const baseName = (n) => String(n || 'file').replace(/\.[^.]+$/, '');

  const TOOLS = [
    { id: 'view', group: 'pdf', name: 'Read a PDF', desc: 'Open a PDF and read it here, page by page.', icon: 'eye', g: ['#f2b01e', '#9a5f08'] },
    { id: 'edit', group: 'pdf', name: 'Edit a PDF', desc: 'Change text, add text, highlight, draw or sign.', icon: 'pencil', g: ['#f2b01e', '#9a5f08'] },
    { id: 'merge', group: 'pdf', name: 'Merge PDFs', desc: 'Join several PDFs into one, in the order you choose.', icon: 'layers', g: ['#e8a10f', '#7a4a05'] },
    { id: 'organize', group: 'pdf', name: 'Organize pages', desc: 'Rotate, delete, reorder or pull out pages.', icon: 'grip', g: ['#ff8a4c', '#a8361e'] },
    { id: 'split', group: 'pdf', name: 'Split PDF', desc: 'One file per page, or ranges like 1-3, 5.', icon: 'scissors', g: ['#e5484d', '#7a1a20'] },
    { id: 'images', group: 'pdf', name: 'Images to PDF', desc: 'Turn photos and scans into one PDF.', icon: 'photos', g: ['#19c0e6', '#0b5566'] },
    { id: 'numbers', group: 'pdf', name: 'Page numbers', desc: 'Add page numbers to every page.', icon: 'hash', g: ['#5d67ee', '#2b3080'] },
    { id: 'watermark', group: 'pdf', name: 'Watermark', desc: 'Stamp a text across every page.', icon: 'stamp', g: ['#8b4af0', '#3d1d75'] },
    { id: 'pdf2img', group: 'pdf', name: 'PDF to images', desc: 'Save every page as a PNG picture.', icon: 'photos', g: ['#22c58b', '#0d5c40'] },
    { id: 'pdf2word', group: 'pdf', name: 'PDF to Word', desc: 'Make an editable .docx.', icon: 'fileText', g: ['#2f93d6', '#123f60'], lo: true },
    { id: 'word', group: 'word', name: 'Edit Word', desc: 'Write, change and save a Word file.', icon: 'fileText', g: ['#2f93d6', '#123f60'] },
    { id: 'word2pdf', group: 'word', name: 'Word to PDF', desc: '.docx, .doc, .odt and .rtf to PDF.', icon: 'fileText', g: ['#3b6fd6', '#18306a'], lo: true },
    { id: 'excel', group: 'excel', name: 'Edit Excel', desc: 'Change cells and formulas, then save.', icon: 'sheet', g: ['#22a06b', '#0c4a30'] },
    { id: 'excel2pdf', group: 'excel', name: 'Excel to PDF', desc: '.xlsx, .xls and .ods to PDF.', icon: 'sheet', g: ['#2fb36f', '#125234'], lo: true },
    { id: 'csv2xlsx', group: 'excel', name: 'CSV to Excel', desc: 'Turn a .csv into a real spreadsheet.', icon: 'sheet', g: ['#6cc24a', '#2c5a1a'] },
  ];
  const GROUP = { pdf: 'PDF', word: 'Word', excel: 'Excel' };
  const tool = (id) => TOOLS.find((t) => t.id === id);
  const S = (id) => P.st[id] || (P.st[id] = {});

  // ---------- small helpers ----------
  function rerender() { if (C) C.render(); }
  async function busy(text, work) {
    P.busy = text; rerender();
    try { return await work(); }
    catch (e) { C.toast('pdev', 'Didn\'t work', String(e && e.message ? e.message : e).split('\n')[0]); return null; }
    finally { P.busy = ''; rerender(); }
  }
  async function bytesOf(f) { return new Uint8Array(await A().read(f.path)); }
  function remember(info, what) {
    if (!info) return;
    P.recent.unshift({ ...info, what, at: Date.now() });
    P.recent = P.recent.slice(0, 40);
  }
  async function saveBytes(name, bytes, what) {
    const info = await A().save(name, bytes);
    if (info) { remember(info, what); C.toast('pdev', 'Saved', info.name); }
    return info;
  }
  async function pick(kind, multiple) { return (await A().pick(kind, multiple)) || []; }
  function pdfjs() {
    if (!window.pdfjsLib) throw new Error('pdf.js is missing');
    if (!pdfjsLib.GlobalWorkerOptions.workerSrc) pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.js';
    return pdfjsLib;
  }
  async function loadPdf(bytes) { return PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true }); }
  async function thumbs(bytes, width, onPage) {
    const doc = await pdfjs().getDocument({ data: bytes.slice(0), isEvalSupported: false }).promise;
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const vp0 = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: width / vp0.width });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
      await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
      onPage(i - 1, canvas.toDataURL('image/jpeg', 0.8));
    }
    return doc.numPages;
  }
  function parseRanges(text, count) {
    const out = [];
    for (const part of String(text).split(/[,;\s]+/).filter(Boolean)) {
      const m = /^(\d+)(?:-(\d+)?)?$/.exec(part);
      if (!m) throw new Error(`"${part}" is not a page range`);
      const a = +m[1], b = m[2] ? +m[2] : part.includes('-') ? count : a;
      if (a < 1 || b > count || a > b) throw new Error(`Pages ${part} are outside 1–${count}`);
      out.push([a, b]);
    }
    if (!out.length) throw new Error('Type the pages, e.g. 1-3, 5, 8-');
    return out;
  }
  const fileRow = (f, i, n, extra = '') => `<div class="pd-file">
      <span class="pd-fi">${ic(/\.pdf$/i.test(f.name) ? 'fileText' : /\.(png|jpe?g)$/i.test(f.name) ? 'photos' : 'file')}</span>
      <div class="pd-ft"><b>${esc(f.name)}</b><span>${fmtSize(f.size || 0)}${f.pages ? ' · ' + f.pages + (f.pages === 1 ? ' page' : ' pages') : ''}${extra}</span></div>
      <button class="icon-btn" data-pa="up" data-i="${i}" ${i === 0 ? 'disabled' : ''} title="Move up">${ic('chevUp')}</button>
      <button class="icon-btn" data-pa="down" data-i="${i}" ${i === n - 1 ? 'disabled' : ''} title="Move down">${ic('chevDown')}</button>
      <button class="icon-btn" data-pa="remove" data-i="${i}" title="Remove">${ic('x')}</button></div>`;
  const resultRow = (r) => `<div class="pd-file done"><span class="pd-fi">${ic('check')}</span>
      <div class="pd-ft"><b>${esc(r.name)}</b><span>${fmtSize(r.size || 0)}${r.what ? ' · ' + esc(r.what) : ''}</span></div>
      ${r.saved ? '' : `<button class="btn" data-pa="savecopy" data-path="${esc(r.path)}">${ic('download')}Save…</button>`}
      <button class="btn" data-pa="openfile" data-path="${esc(r.path)}">${ic('external')}Open</button>
      <button class="icon-btn" data-pa="reveal" data-path="${esc(r.path)}" title="Show in folder">${ic('folder')}</button></div>`;
  function needLo() {
    return P.lo ? '' : `<div class="pd-warn">${ic('info')}<span>This tool needs LibreOffice. Install it with <code>sudo apt install libreoffice</code>, then reopen Pdev.</span></div>`;
  }
  const pickBtn = (label, act, icon = 'plus') => `<button class="btn primary" data-pa="${act}">${ic(icon)}${label}</button>`;

  // ---------- tool screens ----------
  const VIEWS = {
    view() {
      const s = S('view');
      if (!s.file) return `<div class="pd-row">${pickBtn('Open a PDF', 'open-view', 'fileText')}</div>${emptyPick('Pick a PDF to read. Tip: make Pdev the app for PDFs, then a double click opens them here.')}`;
      const w = Math.round(820 * s.zoom);
      return `<div class="pd-row pd-bar pd-vbar"><b>${esc(s.file.name)}</b><span class="pd-dim">${s.ratios.length} page${s.ratios.length === 1 ? '' : 's'} · ${fmtSize(s.file.size || 0)}</span><div class="pd-tools">
          <button class="icon-btn" data-pa="zoom:-1" title="Smaller">${ic('zoomOut')}</button><span class="pd-zoom">${Math.round(s.zoom * 100)}%</span>
          <button class="icon-btn" data-pa="zoom:1" title="Bigger">${ic('zoomIn')}</button><button class="btn" data-pa="zoom:fit">Fit width</button>
          <button class="btn primary" data-pa="edit-this">${ic('pencil')}Edit</button>
          <button class="btn" data-pa="to:organize">${ic('grip')}Organize</button><button class="btn" data-pa="to:split">${ic('scissors')}Split</button>
          <button class="btn" data-pa="openfile" data-path="${esc(s.file.path)}">${ic('external')}Other app</button>
          <button class="btn" data-pa="open-view">${ic('fileText')}Another PDF</button></div></div>
        <div class="pd-viewer" id="pdView">${s.ratios.map((r, i) => `<div class="pd-vp" data-n="${i}" style="width:${w}px;height:${Math.round(w * r)}px">${s.img[i] && s.img[i].w === w ? `<img src="${s.img[i].url}">` : '<div class="pd-spin"></div>'}<span>${i + 1}</span></div>`).join('')}</div>`;
    },
    merge() {
      const s = S('merge'); s.files = s.files || [];
      return `<div class="pd-row">${pickBtn('Add PDFs', 'add-pdfs')}${s.files.length > 1 ? `<button class="btn primary pd-go" data-pa="merge">${ic('layers')}Merge ${s.files.length} files and save</button>` : ''}</div>
        ${s.files.length ? `<div class="pd-list">${s.files.map((f, i) => fileRow(f, i, s.files.length)).join('')}</div>` : emptyPick('Pick two or more PDFs. You can put them in any order.')}`;
    },
    organize() {
      const s = S('organize');
      if (!s.file) return `<div class="pd-row">${pickBtn('Open a PDF', 'open-organize', 'fileText')}</div>${emptyPick('Open a PDF to see its pages. Click pages to select them.')}`;
      const sel = s.pages.filter((p) => p.sel).length;
      return `<div class="pd-row pd-bar"><b>${esc(s.file.name)}</b><span class="pd-dim">${s.pages.length} pages${sel ? ' · ' + sel + ' selected' : ''}</span>
          <div class="pd-tools">
            <button class="btn" data-pa="sel-all">${ic('check')}${sel === s.pages.length ? 'None' : 'All'}</button>
            <button class="btn" data-pa="rot-l" ${sel ? '' : 'disabled'}>${ic('rotate')}Left</button>
            <button class="btn" data-pa="rot-r" ${sel ? '' : 'disabled'}>${ic('rotate')}Right</button>
            <button class="btn" data-pa="move-l" ${sel ? '' : 'disabled'}>${ic('left')}Earlier</button>
            <button class="btn" data-pa="move-r" ${sel ? '' : 'disabled'}>${ic('right')}Later</button>
            <button class="btn" data-pa="del" ${sel && sel < s.pages.length ? '' : 'disabled'}>${ic('trash')}Delete</button>
            <button class="btn" data-pa="extract" ${sel ? '' : 'disabled'}>${ic('scissors')}Save selected</button>
            <button class="btn primary" data-pa="save-org">${ic('download')}Save PDF</button>
            <button class="icon-btn" data-pa="close-org" title="Close">${ic('x')}</button>
          </div></div>
        <div class="pd-pages">${s.pages.map((p, i) => `<div class="pd-page ${p.sel ? 'sel' : ''}" data-pa="pg" data-i="${i}">
            <div class="pd-thumb">${p.thumb ? `<img src="${p.thumb}" style="transform:rotate(${p.rot}deg)">` : '<div class="pd-spin"></div>'}</div>
            <span>${i + 1}${p.i !== i ? ` <em>(was ${p.i + 1})</em>` : ''}${p.rot ? ` · ${p.rot}°` : ''}</span></div>`).join('')}</div>`;
    },
    split() {
      const s = S('split'); s.mode = s.mode || 'each';
      if (!s.file) return `<div class="pd-row">${pickBtn('Open a PDF', 'open-split', 'fileText')}</div>${emptyPick('Pick the PDF to split.')}`;
      return `<div class="pd-form">${fileRow(s.file, 0, 1).replace(/<button class="icon-btn"[^]*$/, '</div>')}
        <label class="pd-opt"><input type="radio" name="spm" value="each" ${s.mode === 'each' ? 'checked' : ''}> One file per page (${s.file.pages} files)</label>
        <label class="pd-opt"><input type="radio" name="spm" value="ranges" ${s.mode === 'ranges' ? 'checked' : ''}> By ranges <input class="pd-in" id="pdRanges" placeholder="1-3, 5, 8-" value="${esc(s.ranges || '')}"></label>
        <div class="pd-row"><button class="btn primary" data-pa="split">${ic('scissors')}Split into a folder…</button><button class="btn" data-pa="open-split">${ic('fileText')}Another PDF</button></div></div>`;
    },
    images() {
      const s = S('images'); s.files = s.files || []; s.size = s.size || 'a4';
      return `<div class="pd-row">${pickBtn('Add images', 'add-images', 'photos')}
          <select class="sel" id="pdImgSize"><option value="a4" ${s.size === 'a4' ? 'selected' : ''}>A4 pages</option><option value="fit" ${s.size === 'fit' ? 'selected' : ''}>Page = picture size</option></select>
          ${s.files.length ? `<button class="btn primary pd-go" data-pa="images">${ic('fileText')}Make a PDF of ${s.files.length} pictures</button>` : ''}</div>
        ${s.files.length ? `<div class="pd-list">${s.files.map((f, i) => fileRow(f, i, s.files.length)).join('')}</div>` : emptyPick('JPG and PNG pictures, one per page.')}`;
    },
    numbers() {
      const s = S('numbers'); s.pos = s.pos || 'bc'; s.fmt = s.fmt || 'n';
      return pdfForm('numbers', s, `
        <label class="pd-opt">Where <select class="sel" id="pdNumPos"><option value="bc" ${s.pos === 'bc' ? 'selected' : ''}>Bottom center</option><option value="br" ${s.pos === 'br' ? 'selected' : ''}>Bottom right</option><option value="tr" ${s.pos === 'tr' ? 'selected' : ''}>Top right</option></select></label>
        <label class="pd-opt">Style <select class="sel" id="pdNumFmt"><option value="n" ${s.fmt === 'n' ? 'selected' : ''}>1</option><option value="nN" ${s.fmt === 'nN' ? 'selected' : ''}>1 / 12</option><option value="page" ${s.fmt === 'page' ? 'selected' : ''}>Page 1</option></select></label>
        <label class="pd-opt">Start at <input class="pd-in sm" id="pdNumStart" type="number" min="1" value="${s.start || 1}"></label>`, 'Add numbers and save', 'hash');
    },
    watermark() {
      const s = S('watermark');
      return pdfForm('watermark', s, `
        <label class="pd-opt">Text <input class="pd-in" id="pdWmText" placeholder="CONFIDENTIAL" value="${esc(s.text || '')}"></label>
        <label class="pd-opt">Strength <input type="range" id="pdWmOp" min="5" max="60" value="${s.op || 18}"></label>`, 'Stamp and save', 'stamp');
    },
    pdf2img() {
      const s = S('pdf2img');
      return pdfForm('pdf2img', s, `<label class="pd-opt">Sharpness <select class="sel" id="pdImgScale"><option value="1.5">Normal</option><option value="2" selected>Sharp</option><option value="3">Very sharp (big files)</option></select></label>`, 'Save pages as PNG into a folder…', 'photos');
    },
    pdf2word() { return convertView('pdf2word', 'pdf', 'docx', 'Pick PDFs to turn into Word files. Simple text works best; complex layouts may move around.'); },
    word2pdf() { return convertView('word2pdf', 'word', 'pdf', 'Pick Word files (.docx, .doc, .odt, .rtf).'); },
    excel2pdf() { return convertView('excel2pdf', 'excel', 'pdf', 'Pick spreadsheets (.xlsx, .xls, .ods).'); },
    edit() {
      return S('edit').ed ? editorView('edit', 'open-edit', 'Another PDF') : `<div class="pd-row">${pickBtn('Open a PDF', 'open-edit', 'fileText')}</div>${emptyPick('Pick a PDF to change its text, add notes or a signature.')}`;
    },
    word() {
      return S('word').ed ? editorView('word', 'open-word', 'Another file', `<button class="btn" data-pa="ed-pdf" ${P.lo ? '' : 'disabled'}>${ic('fileText')}Save as PDF</button>`)
        : `<div class="pd-row">${pickBtn('Open a Word file', 'open-word', 'fileText')}</div>${emptyPick('.docx files open right here. .doc, .odt and .rtf open after a quick conversion.')}`;
    },
    excel() {
      return S('excel').ed ? editorView('excel', 'open-excel', 'Another file', `<button class="btn" data-pa="xl-csv">${ic('download')}Sheet as CSV</button>
          ${/\.csv$/i.test(S('excel').file.name) ? `<button class="btn" data-pa="xl-xlsx">${ic('download')}Save as .xlsx</button>` : ''}
          <button class="btn" data-pa="ed-pdf" ${P.lo ? '' : 'disabled'}>${ic('fileText')}Save as PDF</button>`)
        : `<div class="pd-row">${pickBtn('Open a spreadsheet', 'open-excel', 'sheet')}</div>${emptyPick('.xlsx, .xls, .ods and .csv files.')}`;
    },
    csv2xlsx() {
      const s = S('csv2xlsx');
      return `<div class="pd-row">${pickBtn('Pick a CSV', 'csv-pick', 'sheet')}</div>${s.last ? `<div class="pd-list">${resultRow(s.last)}</div>` : emptyPick('Commas or semicolons, UTF-8 or Turkish (Windows-1254) text all work.')}`;
    },
  };
  // The bar above an open document. The editor itself is one lasting element (see render), so it keeps its place and undo steps.
  function editorView(id, open, another, extra = '') {
    const s = S(id);
    return `<div class="pd-row pd-bar"><b>${esc(s.file.name)}</b><span class="pd-dim" id="pdState">${stateText(id)}</span><div class="pd-tools">
          <button class="btn primary" data-pa="ed-save" ${s.ed.dirty ? '' : 'disabled'} title="Ctrl+S">${ic('save')}Save</button>
          <button class="btn" data-pa="ed-saveas">${ic('download')}Save as…</button>${extra}
          <button class="btn" data-pa="${open}">${ic(id === 'excel' ? 'sheet' : 'fileText')}${another}</button></div></div>
        ${s.warn ? `<div class="pd-warn">${ic('info')}<span>${esc(s.warn)}</span></div>` : ''}<div id="pdEditor"></div>`;
  }
  function stateText(id) {
    const s = S(id), info = id === 'word' ? s.ed.words() + ' words' : id === 'excel' ? s.ed.rows() : `${s.ed.pages} page${s.ed.pages === 1 ? '' : 's'}`;
    return `${info} · ${s.ed.dirty ? 'Not saved yet' : s.savedOnce ? 'Saved' : 'No changes'}`;
  }
  function emptyPick(text) { return `<div class="pd-empty">${ic('upload')}<span>${esc(text)}</span></div>`; }
  function pdfForm(id, s, opts, go, icon) {
    if (!s.file) return `<div class="pd-row">${pickBtn('Open a PDF', 'open-one:' + id, 'fileText')}</div>${emptyPick('Pick the PDF to work on.')}`;
    return `<div class="pd-form">${fileRow(s.file, 0, 1).replace(/<button class="icon-btn"[^]*$/, '</div>')}${opts}
      <div class="pd-row"><button class="btn primary" data-pa="run:${id}">${ic(icon)}${go}</button><button class="btn" data-pa="open-one:${id}">${ic('fileText')}Another PDF</button></div></div>`;
  }
  function convertView(id, kind, to, hint) {
    const s = S(id); s.results = s.results || [];
    return `${needLo()}<div class="pd-row">${pickBtn('Pick files', 'convert:' + id + ':' + kind + ':' + to)}</div>
      ${s.results.length ? `<div class="pd-list">${s.results.map(resultRow).join('')}</div>` : emptyPick(hint)}`;
  }

  // ---------- openers (picker, double click in the file manager) ----------
  async function openPdfView(f) {
    return busy('Opening…', async () => {
      const s = S('view');
      (s.img || []).forEach((x) => x && URL.revokeObjectURL(x.url));
      const bytes = await bytesOf(f);
      const doc = await pdfjs().getDocument({ data: bytes.slice(0), isEvalSupported: false }).promise;
      const ratios = [];
      for (let i = 1; i <= doc.numPages; i++) { const vp = (await doc.getPage(i)).getViewport({ scale: 1 }); ratios.push(vp.height / vp.width); }
      Object.assign(s, { file: f, bytes, doc, ratios, img: [], zoom: s.zoom || 1 });
      P.cur = 'view';
    });
  }
  async function renderViewPage(i, w) {
    const s = S('view'); if (!s.doc || (s.img[i] && s.img[i].w === w) || s.img['busy' + i + ':' + w]) return;
    s.img['busy' + i + ':' + w] = true;
    try {
      const page = await s.doc.getPage(i + 1), vp1 = page.getViewport({ scale: 1 });
      const scale = (w / vp1.width) * Math.min(2, window.devicePixelRatio || 1), vp = page.getViewport({ scale });
      const canvas = document.createElement('canvas'); canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
      const ctx = canvas.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.92));
      if (s.img[i]) URL.revokeObjectURL(s.img[i].url);
      s.img[i] = { w, url: URL.createObjectURL(blob) };
      const box = root && root.querySelector(`.pd-vp[data-n="${i}"]`);
      if (box && parseInt(box.style.width, 10) === w) box.innerHTML = `<img src="${s.img[i].url}"><span>${i + 1}</span>`;
    } catch (e) { console.warn(e); }
    delete s.img['busy' + i + ':' + w];
  }
  let viewObs = null;
  function setupViewer() {
    if (viewObs) viewObs.disconnect();
    const box = root.querySelector('#pdView'); if (!box) return;
    const w = Math.round(820 * S('view').zoom);
    viewObs = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) renderViewPage(+e.target.dataset.n, w); }), { root: document.getElementById('main'), rootMargin: '900px 0px' });
    box.querySelectorAll('.pd-vp').forEach((el) => viewObs.observe(el));
  }
  // ---------- editors ----------
  const EDITORS = ['edit', 'word', 'excel'];
  let unsavedNow = '';
  function edited(id) {                                      // after every change: the Save button, the status, the close warning
    const names = EDITORS.filter((k) => S(k).ed && S(k).ed.dirty).map((k) => S(k).file.name), key = names.join('\n');
    if (key !== unsavedNow) { unsavedNow = key; A().unsaved(names).catch(() => {}); }
    if (P.cur !== id || !root) return;
    const st = root.querySelector('#pdState'), b = root.querySelector('[data-pa="ed-save"]');
    if (st) st.textContent = stateText(id); if (b) b.disabled = !S(id).ed.dirty;
  }
  async function mayReplace(id) {                            // opening another file closes this one
    const s = S(id); if (!s.ed || !s.ed.dirty) return true;
    const q = `${s.file.name} has changes that are not saved. Open another file and lose them?`;
    return C.api && C.api.confirm ? C.api.confirm(q) : window.confirm(q);
  }
  function setEditor(id, file, ed, more) {
    const s = S(id); if (s.ed) s.ed.close();
    P.st[id] = { file, ed, warn: '', target: file, ...more };
    ed.onchange = () => edited(id); ed.onsave = (as) => { if (!P.busy) saveEditor(id, as); }; ed.onsheet = () => edited(id);
    P.cur = id; edited(id);
  }
  const say = (t, m) => C.toast('pdev', t, m);
  async function saveEditor(id, as) {
    const s = S(id), ed = s.ed; if (!ed) return;
    if (ed.commit) ed.commit();
    if (!as && !ed.dirty) return;
    await busy('Saving…', async () => {
      const bytes = await ed.save();
      if (!as && s.target) { const info = await A().write(s.target.path, bytes); s.file = info; remember(info, 'edited'); C.toast('pdev', 'Saved', info.name); }
      else {
        const info = await saveBytes(s.saveName || s.file.name, bytes, 'edited'); if (!info) return;
        s.file = s.target = info; s.saveName = ''; s.warn = '';
      }
      ed.saved(); s.savedOnce = true; edited(id);
    });
    if (P.cur === id && ed.el.isConnected) ed.focus();
  }
  async function editPdf(f, bytes) {
    if (!(await mayReplace('edit'))) return;
    return busy('Opening…', async () => {
      const ed = await PdevPdf.open(bytes || await bytesOf(f), { icon: ic, say, pdfjs: pdfjs(), pickImage: async () => { const [p] = await pick('image', false); return p ? { bytes: await bytesOf(p) } : null; } });
      setEditor('edit', f, ed);
    });
  }
  async function openWord(f) {
    if (!(await mayReplace('word'))) return;
    return busy('Opening…', async () => {
      let src = f; const more = {};
      if (!/\.docx$/i.test(f.name)) {
        if (!P.lo) throw new Error('Only .docx opens without LibreOffice');
        src = await A().convert(f.path, 'docx');
        Object.assign(more, { target: null, saveName: baseName(f.name) + '.docx', warn: 'Pdev saves this as a new .docx file. Your original stays as it is.' });
      }
      setEditor('word', f, await PdevWord.open(await bytesOf(src), { icon: ic }), more);
    });
  }
  async function openExcel(f) {
    if (!(await mayReplace('excel'))) return;
    return busy('Opening…', async () => {
      let bytes = await bytesOf(f); const more = {}, opts = { icon: ic, say };
      if (/\.csv$/i.test(f.name)) { opts.csv = decodeText(bytes); opts.bom = bytes[0] === 0xef && bytes[1] === 0xbb ? true : isUtf8(bytes) ? false : undefined; }
      else if (!/\.xlsx$/i.test(f.name)) {
        Object.assign(more, { target: null, saveName: baseName(f.name) + '.xlsx', warn: 'Pdev saves this as a new .xlsx file. Your original stays as it is.' });
        if (P.lo) bytes = await bytesOf(await A().convert(f.path, 'xlsx'));
        else { bytes = new Uint8Array(XLSX.write(XLSX.read(bytes, { type: 'array', cellNF: true }), { type: 'array', bookType: 'xlsx' })); more.warn += ' Without LibreOffice, colours and fonts are lost in the new file.'; }
      }
      setEditor('excel', f, await PdevExcel.open(bytes, opts), more);
    });
  }
  function openAny(f) {
    if (/\.pdf$/i.test(f.name)) return openPdfView(f);
    if (/\.(docx?|odt|rtf)$/i.test(f.name)) return openWord(f);
    if (/\.(xlsx|xls|ods|csv)$/i.test(f.name)) return openExcel(f);
    C.toast('pdev', 'Can\'t open', f.name);
  }

  // ---------- actions ----------
  async function action(a, el) {
    const [cmd, ...arg] = a.split(':');
    const s = P.cur ? S(P.cur) : {};
    const i = el && el.dataset.i != null ? +el.dataset.i : -1;
    switch (cmd) {
      case 'tool': P.cur = el.dataset.id; rerender(); document.getElementById('main').scrollTop = 0; return;
      case 'back': P.cur = null; rerender(); return;
      case 'open-view': { const [f] = await pick('pdf', false); if (f) await openPdfView(f); return; }
      case 'zoom': {
        const v = S('view'), z = arg[0];
        if (z === 'fit') { const m = document.getElementById('main'); v.zoom = Math.max(0.4, Math.min(3, ((m ? m.clientWidth : 1000) - 120) / 820)); }
        else v.zoom = Math.max(0.4, Math.min(3, Math.round((v.zoom + (+z) * 0.2) * 10) / 10));
        rerender(); return;
      }
      case 'to': {
        const v = S('view'), t = S(arg[0]), f = { ...v.file, pages: v.ratios.length };
        if (arg[0] === 'organize') Object.assign(t, { file: f, bytes: v.bytes, pages: v.ratios.map((r, n) => ({ i: n, rot: 0, sel: false, thumb: '' })) });
        else Object.assign(t, { file: f, bytes: v.bytes });
        P.cur = arg[0]; rerender();
        if (arg[0] === 'organize') thumbs(v.bytes, 150, (n, url) => { const pg = t.pages.find((x) => x.i === n); if (pg) pg.thumb = url; if (P.cur === 'organize') rerender(); }).catch(() => {});
        return;
      }
      case 'make-default': {
        try { await A().makeDefault(arg.length ? arg : ['pdf']); P.def = await A().defaultStatus(); C.toast('pdev', 'Done', 'PDFs now open with DotBase Pdev'); }
        catch (e) { C.toast('pdev', 'Didn\'t work', String(e)); }
        rerender(); return;
      }
      case 'up': if (s.files && i > 0) { [s.files[i - 1], s.files[i]] = [s.files[i], s.files[i - 1]]; rerender(); } return;
      case 'down': if (s.files && i < s.files.length - 1) { [s.files[i + 1], s.files[i]] = [s.files[i], s.files[i + 1]]; rerender(); } return;
      case 'remove': if (s.files) { s.files.splice(i, 1); rerender(); } return;
      case 'savecopy': { const r = await A().saveCopy(el.dataset.path); if (r) { remember(r, 'copy'); C.toast('pdev', 'Saved', r.name); } return; }
      case 'openfile': return A().open(el.dataset.path).catch((e) => C.toast('pdev', 'Can\'t open', String(e)));
      case 'reveal': return A().reveal(el.dataset.path);
      case 'add-pdfs': {
        const fs = await pick('pdf', true);
        await busy('Reading…', async () => { for (const f of fs) { try { f.pages = (await loadPdf(await bytesOf(f))).getPageCount(); } catch (e) { f.pages = 0; } s.files.push(f); } });
        return;
      }
      case 'merge': return busy('Merging…', async () => {
        const out = await PDFLib.PDFDocument.create();
        for (const f of s.files) {
          const src = await loadPdf(await bytesOf(f));
          (await out.copyPages(src, src.getPageIndices())).forEach((p) => out.addPage(p));
        }
        await saveBytes(baseName(s.files[0].name) + ' (merged).pdf', await out.save(), 'merged');
      });
      case 'open-organize': {
        const [f] = await pick('pdf', false); if (!f) return;
        const bytes = await bytesOf(f);
        const doc = await loadPdf(bytes).catch(() => null);
        if (!doc) return C.toast('pdev', 'Can\'t open', 'This PDF could not be read');
        Object.assign(s, { file: f, bytes, pages: doc.getPageIndices().map((n) => ({ i: n, rot: 0, sel: false, thumb: '' })) });
        rerender();
        thumbs(bytes, 150, (n, url) => { const p = s.pages.find((x) => x.i === n); if (p) p.thumb = url; if (P.cur === 'organize') { const img = root.querySelector(`.pd-page[data-i="${s.pages.indexOf(p)}"] .pd-thumb`); if (img) img.innerHTML = `<img src="${url}" style="transform:rotate(${p.rot}deg)">`; } })
          .catch(() => {});
        return;
      }
      case 'pg': s.pages[i].sel = !s.pages[i].sel; rerender(); return;
      case 'sel-all': { const all = s.pages.every((p) => p.sel); s.pages.forEach((p) => { p.sel = !all; }); rerender(); return; }
      case 'rot-l': case 'rot-r': s.pages.forEach((p) => { if (p.sel) p.rot = (p.rot + (cmd === 'rot-r' ? 90 : 270)) % 360; }); rerender(); return;
      case 'move-l': for (let k = 1; k < s.pages.length; k++) if (s.pages[k].sel && !s.pages[k - 1].sel) [s.pages[k - 1], s.pages[k]] = [s.pages[k], s.pages[k - 1]]; rerender(); return;
      case 'move-r': for (let k = s.pages.length - 2; k >= 0; k--) if (s.pages[k].sel && !s.pages[k + 1].sel) [s.pages[k + 1], s.pages[k]] = [s.pages[k], s.pages[k + 1]]; rerender(); return;
      case 'del': s.pages = s.pages.filter((p) => !p.sel); rerender(); return;
      case 'close-org': P.st.organize = {}; rerender(); return;
      case 'extract': case 'save-org': return busy('Saving…', async () => {
        const list = cmd === 'extract' ? s.pages.filter((p) => p.sel) : s.pages;
        const src = await loadPdf(s.bytes), out = await PDFLib.PDFDocument.create();
        const copied = await out.copyPages(src, list.map((p) => p.i));
        copied.forEach((pg, k) => { if (list[k].rot) pg.setRotation(PDFLib.degrees((pg.getRotation().angle + list[k].rot) % 360)); out.addPage(pg); });
        await saveBytes(baseName(s.file.name) + (cmd === 'extract' ? ' (pages).pdf' : ' (edited).pdf'), await out.save(), cmd === 'extract' ? 'pages pulled out' : 'pages edited');
      });
      case 'open-split': case 'open-one': {
        const id = cmd === 'open-split' ? 'split' : arg[0];
        const [f] = await pick('pdf', false); if (!f) return;
        await busy('Reading…', async () => { const t = S(id); t.bytes = await bytesOf(f); f.pages = (await loadPdf(t.bytes)).getPageCount(); t.file = f; });
        return;
      }
      case 'split': {
        s.mode = (root.querySelector('input[name="spm"]:checked') || {}).value || 'each';
        s.ranges = (root.querySelector('#pdRanges') || {}).value || '';
        let parts;
        try { parts = s.mode === 'each' ? Array.from({ length: s.file.pages }, (_, k) => [k + 1, k + 1]) : parseRanges(s.ranges, s.file.pages); }
        catch (e) { C.toast('pdev', 'Check the pages', e.message); return; }
        const dir = await A().pickDir(); if (!dir) return;
        return busy('Splitting…', async () => {
          const src = await loadPdf(s.bytes); let last = null;
          for (const [a, b] of parts) {
            const out = await PDFLib.PDFDocument.create();
            (await out.copyPages(src, Array.from({ length: b - a + 1 }, (_, k) => a - 1 + k))).forEach((p) => out.addPage(p));
            last = await A().writeIn(dir, `${baseName(s.file.name)} ${a === b ? 'p' + a : 'p' + a + '-' + b}.pdf`, await out.save());
          }
          remember(last, `${parts.length} files`);
          C.toast('pdev', 'Split', `${parts.length} files saved`);
          if (last) A().reveal(last.path);
        });
      }
      case 'add-images': { const fs = await pick('image', true); s.files.push(...fs); rerender(); return; }
      case 'images': return busy('Making the PDF…', async () => {
        s.size = (root.querySelector('#pdImgSize') || {}).value || s.size;
        const out = await PDFLib.PDFDocument.create();
        for (const f of s.files) {
          const b = await bytesOf(f);
          const img = /\.png$/i.test(f.name) ? await out.embedPng(b) : await out.embedJpg(b);
          if (s.size === 'fit') { const p = out.addPage([img.width, img.height]); p.drawImage(img, { x: 0, y: 0, width: img.width, height: img.height }); }
          else {
            const land = img.width > img.height, W = land ? 841.89 : 595.28, H = land ? 595.28 : 841.89, m = 28;
            const k = Math.min((W - 2 * m) / img.width, (H - 2 * m) / img.height), w = img.width * k, h = img.height * k;
            out.addPage([W, H]).drawImage(img, { x: (W - w) / 2, y: (H - h) / 2, width: w, height: h });
          }
        }
        await saveBytes(baseName(s.files[0].name) + ' (images).pdf', await out.save(), `${s.files.length} pictures`);
      });
      case 'run': return runPdfTool(arg[0], s);
      case 'convert': {
        const [id, kind, to] = arg;
        const fs = await pick(kind, true); if (!fs.length) return;
        return busy('Converting… (LibreOffice)', async () => {
          const t = S(id); t.results = t.results || [];
          for (const f of fs) {
            try { const r = await A().convert(f.path, to); r.what = `from ${f.name}`; t.results.unshift(r); remember(r, 'converted'); }
            catch (e) { C.toast('pdev', `${f.name}: didn't convert`, String(e)); }
          }
        });
      }
      case 'open-edit': { const [f] = await pick('pdf', false); if (f) await editPdf(f); return; }
      case 'edit-this': return editPdf(s.file, s.bytes);
      case 'ed-save': return saveEditor(P.cur, false);
      case 'ed-saveas': return saveEditor(P.cur, true);
      case 'ed-pdf': return busy('Converting… (LibreOffice)', async () => {
        if (s.ed.commit) s.ed.commit();
        const tmp = await A().temp(baseName(s.file.name) + (P.cur === 'word' ? '.docx' : /\.csv$/i.test(s.file.name) ? '.csv' : '.xlsx'), await s.ed.save());
        const r = await A().convert(tmp.path, 'pdf'), out = await A().saveCopy(r.path); if (out) { remember(out, 'from ' + s.file.name); C.toast('pdev', 'Saved', out.name); }
      });
      case 'open-word': { const [f] = await pick('word', false); if (f) await openWord(f); return; }
      case 'open-excel': { const [f] = await pick('excel', false); if (f) await openExcel(f); return; }
      case 'xl-csv': return busy('Saving…', async () => {
        s.ed.commit();
        const csv = XLSX.utils.sheet_to_csv(s.ed.wb.Sheets[s.ed.sheet]);
        await saveBytes(`${baseName(s.file.name)} - ${s.ed.sheet}.csv`, new TextEncoder().encode('﻿' + csv), 'CSV');
      });
      case 'xl-xlsx': return busy('Saving…', async () => {
        s.ed.commit();
        const wb = XLSX.read(decodeText(await s.ed.save()), { type: 'string' });
        await saveBytes(baseName(s.file.name) + '.xlsx', new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })), 'Excel');
      });
      case 'csv-pick': {
        const [f] = await pick('excel', false); if (!f) return;
        return busy('Converting…', async () => {
          const wb = XLSX.read(decodeText(await bytesOf(f)), { type: 'string' });
          const info = await saveBytes(baseName(f.name) + '.xlsx', new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })), 'from ' + f.name);
          if (info) S('csv2xlsx').last = { ...info, saved: true, what: 'from ' + f.name };
        });
      }
    }
  }
  // Turkish CSVs from Excel are often Windows-1254, not UTF-8.
  function decodeText(bytes) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^﻿/, ''); }
    catch (e) { return new TextDecoder('windows-1254').decode(bytes); }
  }
  function isUtf8(bytes) { try { new TextDecoder('utf-8', { fatal: true }).decode(bytes); return true; } catch (e) { return false; } }
  async function runPdfTool(id, s) {
    if (id === 'numbers') {
      s.pos = root.querySelector('#pdNumPos').value; s.fmt = root.querySelector('#pdNumFmt').value; s.start = Math.max(1, +root.querySelector('#pdNumStart').value || 1);
      return busy('Numbering…', async () => {
        const doc = await loadPdf(s.bytes), font = await doc.embedFont(PDFLib.StandardFonts.Helvetica), n = doc.getPageCount();
        doc.getPages().forEach((p, k) => {
          const num = k + s.start, text = s.fmt === 'nN' ? `${num} / ${n + s.start - 1}` : s.fmt === 'page' ? `Page ${num}` : String(num);
          const { width, height } = p.getSize(), size = 10, tw = font.widthOfTextAtSize(text, size);
          const x = s.pos === 'bc' ? (width - tw) / 2 : width - tw - 36, y = s.pos === 'tr' ? height - 30 : 22;
          p.drawText(text, { x, y, size, font, color: PDFLib.rgb(0.25, 0.25, 0.28) });
        });
        await saveBytes(baseName(s.file.name) + ' (numbered).pdf', await doc.save(), 'page numbers');
      });
    }
    if (id === 'watermark') {
      s.text = root.querySelector('#pdWmText').value.trim() || 'CONFIDENTIAL'; s.op = +root.querySelector('#pdWmOp').value;
      return busy('Stamping…', async () => {
        const doc = await loadPdf(s.bytes), font = await doc.embedFont(PDFLib.StandardFonts.HelveticaBold);
        // The built-in font has no ş/ğ/ı; those become their plain letters.
        const text = s.text.replace(/[şŞğĞıİ]/g, (c) => ({ ş: 's', Ş: 'S', ğ: 'g', Ğ: 'G', ı: 'i', İ: 'I' }[c]));
        doc.getPages().forEach((p) => {
          const { width, height } = p.getSize(), size = Math.min(width, height) / Math.max(6, text.length * 0.62);
          const tw = font.widthOfTextAtSize(text, size), ang = Math.atan2(height, width);
          p.drawText(text, { x: width / 2 - (tw / 2) * Math.cos(ang), y: height / 2 - (tw / 2) * Math.sin(ang), size, font,
            color: PDFLib.rgb(0.55, 0.55, 0.6), opacity: s.op / 100, rotate: PDFLib.degrees(ang * 180 / Math.PI) });
        });
        await saveBytes(baseName(s.file.name) + ' (watermark).pdf', await doc.save(), 'watermark');
      });
    }
    if (id === 'pdf2img') {
      const scale = +root.querySelector('#pdImgScale').value || 2;
      const dir = await A().pickDir(); if (!dir) return;
      return busy('Rendering pages…', async () => {
        const doc = await pdfjs().getDocument({ data: s.bytes.slice(0), isEvalSupported: false }).promise; let last = null;
        for (let k = 1; k <= doc.numPages; k++) {
          P.busy = `Rendering page ${k} of ${doc.numPages}…`; const b = root.querySelector('.pd-busy span'); if (b) b.textContent = P.busy;
          const page = await doc.getPage(k), vp = page.getViewport({ scale }), canvas = document.createElement('canvas');
          canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
          const ctx = canvas.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
          await page.render({ canvasContext: ctx, viewport: vp }).promise;
          const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
          last = await A().writeIn(dir, `${baseName(s.file.name)} p${k}.png`, new Uint8Array(await blob.arrayBuffer()));
        }
        remember(last, `${doc.numPages} pictures`);
        C.toast('pdev', 'Done', `${doc.numPages} pages saved as PNG`);
        if (last) A().reveal(last.path);
      });
    }
  }

  // ---------- page ----------
  function card(t) {
    return `<button class="pd-card" data-pa="tool" data-id="${t.id}" style="--g1:${t.g[0]};--g2:${t.g[1]}">
      <span class="pd-ic">${ic(t.icon)}</span><span class="pd-ct"><b>${esc(t.name)}</b><span>${esc(t.desc)}</span></span>
      ${t.lo && !P.lo ? '<span class="pd-need">needs LibreOffice</span>' : ''}</button>`;
  }
  function renderHome(tab) {
    const q = String(C.query || '').trim().toLowerCase();
    const list = TOOLS.filter((t) => (tab === 'home' || t.group === tab) && (!q || (t.name + ' ' + t.desc).toLowerCase().includes(q)));
    const groups = tab === 'home' ? ['pdf', 'word', 'excel'] : [tab];
    const hero = tab === 'home' && !q ? `<div class="pd-hero"><div><div class="eyebrow">DotBase Pdev</div><h1>PDF, Word and Excel, done here</h1>
        <p>Edit, merge, split and convert documents. Nothing leaves this computer.</p></div>
        <div class="pd-hero-ic">${ic('fileText')}</div></div>` : '';
    const def = tab === 'home' && !q && P.def && !P.def.pdf ? `<div class="pd-default">${ic('fileText')}<div><b>Open PDFs with Pdev</b><span>Double-click a PDF in the file manager and it opens here.${P.def.pdfApp ? ' Now: ' + esc(P.def.pdfApp.replace(/\.desktop$/, '')) + '.' : ''}</span></div>
        <button class="btn primary" data-pa="make-default:pdf">Use Pdev for PDFs</button><button class="btn" data-pa="make-default:pdf:word:excel">PDF, Word and Excel</button></div>` : '';
    return hero + def + groups.map((g) => {
      const items = list.filter((t) => t.group === g);
      return items.length ? `<div class="section-title">${GROUP[g]}<small>${items.length} tools</small></div><div class="pd-cards">${items.map(card).join('')}</div>` : '';
    }).join('') || `<div class="empty"><h3>No tool matches “${esc(q)}”</h3></div>`;
  }
  function renderRecent() {
    return `<div class="page-head"><div><div class="eyebrow">Pdev</div><h1>Made here</h1><div class="sub">Files Pdev saved or converted while it was open</div></div></div>
      ${P.recent.length ? `<div class="pd-list">${P.recent.map((r) => resultRow({ ...r, saved: true })).join('')}</div>` : `<div class="empty"><div class="big">${ic('clock')}</div><h3>Nothing yet</h3><p>Files you make with Pdev show up here.</p></div>`}`;
  }
  function render(tab, el, ctx) {
    C = ctx; root = el;
    if (tab !== P.lastTab) { P.cur = null; P.lastTab = tab; }
    if (!A()) { el.innerHTML = `<div class="empty"><h3>Pdev works in the desktop app</h3></div>`; return; }
    if (P.lo === undefined) { P.lo = null; A().tools().then((t) => { P.lo = t.libreoffice || ''; rerender(); }).catch(() => { P.lo = ''; }); }
    if (!P.started) {
      P.started = true;
      A().startup().then((fs) => { if (fs && fs.length) openAny(fs[0]); }).catch(() => {});
      A().defaultStatus().then((d) => { P.def = d; rerender(); }).catch(() => {});
    }
    let html;
    if (tab === 'recent') html = renderRecent();
    else if (P.cur) {
      const t = tool(P.cur);
      html = `<button class="st-back" data-pa="back">${ic('left')}${GROUP[t.group]} tools</button>
        <div class="pd-head" style="--g1:${t.g[0]};--g2:${t.g[1]}"><span class="pd-ic">${ic(t.icon)}</span><div><div class="eyebrow">${GROUP[t.group]}</div><h1>${esc(t.name)}</h1><p>${esc(t.desc)}</p></div></div>
        <div class="pd-body">${VIEWS[t.id]()}</div>`;
    } else html = renderHome(tab);
    el.innerHTML = `<div class="pd-wrap">${html}${P.busy ? `<div class="pd-busy"><div class="st-spin"></div><span>${esc(P.busy)}</span></div>` : ''}</div>`;
    el.querySelectorAll('[data-pa]').forEach((b) => b.onclick = (e) => { e.stopPropagation(); if (!P.busy) action(b.dataset.pa, b); });
    if (P.cur === 'view') setupViewer();
    const slot = el.querySelector('#pdEditor'), ed = P.cur && S(P.cur).ed;
    if (slot && ed) { slot.replaceWith(ed.el); if (ed.attached) ed.attached(); }
    const rr = el.querySelectorAll('input[name="spm"]'); rr.forEach((r) => r.onchange = () => { S('split').mode = r.value; });
    const rg = el.querySelector('#pdRanges'); if (rg) rg.onfocus = () => { const e = el.querySelector('input[value="ranges"]'); if (e) e.checked = true; S('split').mode = 'ranges'; };
  }
  function tabs() { return [['home', 'All tools', 'grip'], ['pdf', 'PDF', 'fileText'], ['word', 'Word', 'fileText'], ['excel', 'Excel', 'sheet'], ['recent', 'Made here', 'clock']]; }
  function counts() { return { home: TOOLS.length, pdf: TOOLS.filter((t) => t.group === 'pdf').length, word: 2, excel: 3, recent: P.recent.length || null }; }
  function homeCount() { return 'PDF · Word · Excel'; }
  function sideFoot() {
    return `<div class="live"><span class="dot" style="${P.lo ? '' : 'background:#f2b01e;animation:none'}"></span><span class="path">${P.lo ? 'LibreOffice ready' : P.lo === '' ? 'No LibreOffice: converting is off' : 'Checking tools…'}</span></div>`;
  }
  function bindSidebar() {}
  function setContext(ctx) { C = ctx; }
  return { tabs, counts, homeCount, sideFoot, bindSidebar, render, setContext };
})();
