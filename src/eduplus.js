// ================= DotBase · Edu+ =================
// Videoya zaman damgalı notlar, çalışma süresi (otomatik + Pomodoro), haftalık grafik ve
// aralıklı tekrarlı flashcard'lar. Veriler ayarlar dosyasında durur (yedeklemeye de girer).

const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const eduSave = (() => { const t = {}; return (key, ms = 1200) => { clearTimeout(t[key]); t[key] = setTimeout(() => api.saveSettings({ [key]: S.settings[key] }), ms); }; })();

// ---------- Zaman damgalı notlar ----------
const notesOf = (p) => ((S.settings.eduNotes || {})[p] || []);
function notesCount(p) { const n = notesOf(p).length; return n ? ` · ${n} note${n > 1 ? 's' : ''}` : ''; }
function notesInit(v, item, ov) {
  const aside = $('.vnotes', ov), btn = $('[data-notes]', ov); if (!aside || !btn) return () => { };
  let wasPlaying = false;
  const list = () => notesOf(item.path).slice().sort((a, b) => a.t - b.t);
  const count = () => { const n = notesOf(item.path).length; $('[data-nb-count]', ov).textContent = n || ''; };
  const persist = (arr) => {
    const all = { ...(S.settings.eduNotes || {}) };
    if (arr.length) all[item.path] = arr; else delete all[item.path];
    S.settings.eduNotes = all; eduSave('eduNotes', 500); count();
  };
  const paint = () => {
    const L = list();
    aside.innerHTML = `<div class="vn-head"><b>${icon('notebook')}Notes</b><span>${L.length || ''}</span>${L.length ? `<button class="icon-btn" data-vn-copy title="Copy all notes">${icon('copy')}</button>` : ''}<button class="icon-btn" data-vn-x title="Hide (N)">${icon('x')}</button></div>
      <div class="vn-new"><div class="vn-at">${icon('clock')}<span data-vn-time>${fmtTime(v.currentTime)}</span></div><textarea placeholder="Write a note… Enter saves it at this moment, Shift+Enter for a new line" rows="3"></textarea></div>
      <div class="vn-list">${L.length ? L.map((n, i) => `<div class="vn-item" data-vn-seek="${n.t}"><button class="vn-t">${fmtTime(n.t)}</button><p>${esc(n.text).replace(/\n/g, '<br>')}</p><button class="vn-del" data-vn-del="${n.at}" title="Delete">${icon('trash')}</button></div>`).join('')
      : '<div class="vn-empty">Notes you write here are pinned to the video time. Click a note to jump back to that moment.</div>'}</div>`;
    const ta = $('textarea', aside);
    ta.onfocus = () => { wasPlaying = !v.paused; if (wasPlaying && S.settings.notesPause !== false) v.pause(); };
    ta.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        const text = ta.value.trim(); if (!text) return;
        persist([...notesOf(item.path), { t: Math.max(0, v.currentTime - 2), text, at: Date.now() }]);
        paint(); if (wasPlaying) v.play();
      }
      if (e.key === 'Escape') { ta.blur(); if (wasPlaying) v.play(); }
    };
  };
  aside.addEventListener('click', (e) => {
    const del = e.target.closest('[data-vn-del]');
    if (del) { e.stopPropagation(); persist(notesOf(item.path).filter(n => String(n.at) !== del.dataset.vnDel)); paint(); return; }
    if (e.target.closest('[data-vn-x]')) { toggle(false); return; }
    if (e.target.closest('[data-vn-copy]')) {
      const txt = `${prettyName(item.name)}\n` + list().map(n => `[${fmtTime(n.t)}] ${n.text}`).join('\n');
      navigator.clipboard.writeText(txt).then(() => toast('edu', 'Notes copied', `${list().length} notes`), () => { });
      return;
    }
    const it = e.target.closest('[data-vn-seek]');
    if (it) { v.currentTime = +it.dataset.vnSeek; v.play(); }
  });
  const tick = () => { const el = $('[data-vn-time]', aside); if (el) el.textContent = fmtTime(v.currentTime); };
  v.addEventListener('timeupdate', tick);
  const toggle = (force) => {
    const show = force === undefined ? aside.hidden : force;
    aside.hidden = !show; btn.classList.toggle('on', show);
    S.settings.notesOpen = show; eduSave('notesOpen');
    if (show) { paint(); setTimeout(() => { const ta = $('textarea', aside); if (ta && force === undefined) ta.focus(); }, 30); }
  };
  btn.onclick = () => toggle();
  const key = (e) => {
    if (!ov.isConnected) return;
    if (['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;
    if (e.key === 'n' || e.key === 'N') { e.preventDefault(); toggle(); }
  };
  document.addEventListener('keydown', key);
  count();
  if (S.settings.notesOpen || notesOf(item.path).length) toggle(true);
  return () => document.removeEventListener('keydown', key);
}

// ---------- Çalışma süresi ----------
function studyAdd(course, minutes) {
  if (!(minutes > 0)) return;
  const log = S.settings.studyLog || (S.settings.studyLog = {});
  const k = dayKey(), d = log[k] || (log[k] = { m: 0, c: {} });
  d.m = Math.round((d.m + minutes) * 100) / 100;
  d.c[course] = Math.round(((d.c[course] || 0) + minutes) * 100) / 100;
  const keys = Object.keys(log).sort();                         // ~4 aydan eskisini at
  while (keys.length > 130) delete log[keys.shift()];
  eduSave('studyLog', 4000);
}
// Edu videosu izlenirken geçen süre (sararak atlama sayılmaz)
function studyTrack(v, item) {
  let last = v.currentTime, acc = 0;
  const course = item.sub || 'Edu';
  const tick = () => {
    const d = v.currentTime - last; last = v.currentTime;
    if (v.paused || d <= 0 || d > 2) return;
    acc += d / Math.max(0.25, v.playbackRate || 1);
    if (acc >= 30) { studyAdd(course, acc / 60); acc = 0; }
  };
  v.addEventListener('timeupdate', tick);
  return () => { v.removeEventListener('timeupdate', tick); if (acc > 5) studyAdd(course, acc / 60); };
}
function weekData() {
  const log = S.settings.studyLog || {}, out = [];
  const now = new Date(), dow = (now.getDay() + 6) % 7;            // Pazartesi = 0
  for (let i = 0; i < 7; i++) { const d = new Date(now); d.setDate(now.getDate() - dow + i); const e = log[dayKey(d)]; out.push({ d, m: e ? e.m : 0, today: i === dow, future: i > dow }); }
  return out;
}
function streakDays() {
  const log = S.settings.studyLog || {}; let n = 0; const d = new Date();
  if (!(log[dayKey(d)] && log[dayKey(d)].m >= 1)) d.setDate(d.getDate() - 1);   // bugün henüz çalışılmadıysa seri dünden sayılır
  while (log[dayKey(d)] && log[dayKey(d)].m >= 1) { n++; d.setDate(d.getDate() - 1); }
  return n;
}
const fmtMin = (m) => { m = Math.round(m); return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60 ? (m % 60) + ' min' : ''}`.trim() : `${m} min`; };
function eduStudyCard() {
  const goal = +S.settings.studyGoal || 0;
  const w = weekData(), total = w.reduce((a, x) => a + x.m, 0), max = Math.max(30, goal * 1.15, ...w.map(x => x.m)), streak = streakDays();
  const due = flashDue().length;
  return `<div class="study-row">
    <div class="study-card"><div class="sc-top"><div><div class="eyebrow">This week</div><h3>${total ? fmtMin(total) : 'No study time yet'}</h3><p>${streak ? `🔥 ${streak} day streak · ` : ''}${goal ? `Goal ${goal} min a day` : 'Lessons you watch and focus sessions count here'}</p></div>
      <button class="btn" data-act="pomo">${icon('timer')}${POMO.on ? 'Focus timer' : 'Start focus'}</button></div>
      <div class="week-bars">${w.map(x => `<div class="wb ${x.today ? 'today' : ''} ${x.future ? 'future' : ''}" title="${x.d.toLocaleDateString('en-GB', { weekday: 'long' })}: ${fmtMin(x.m)}"><div class="wb-bar"><i style="height:${Math.max(x.m ? 4 : 0, x.m / max * 100)}%"></i>${goal ? `<em style="bottom:${Math.min(100, goal / max * 100)}%"></em>` : ''}</div><span>${x.d.toLocaleDateString('en-GB', { weekday: 'narrow' })}</span></div>`).join('')}</div></div>
    <div class="study-card flash-mini" data-tab="flash"><div class="eyebrow">Flashcards</div><h3>${due ? `${due} card${due > 1 ? 's' : ''} to review` : flashAll().length ? 'All caught up' : 'Make your first deck'}</h3>
      <p>${flashAll().length ? `${flashDecks().length} deck${flashDecks().length > 1 ? 's' : ''} · ${flashAll().length} cards` : 'Words, formulas, dates — DotBase asks again right before you forget.'}</p>
      <button class="btn ${due ? 'primary' : ''}" ${due ? 'data-flash-study="*"' : 'data-tab="flash"'}>${icon('cards')}${due ? 'Review now' : 'Open'}</button></div></div>`;
}

// ---------- Pomodoro ----------
const POMO = { on: false, phase: 'focus', end: 0, left: 0, paused: false, round: 0, timer: null, course: 'General', focus: 25, brk: 5, long: 15, logged: 0 };
function pomoStartModal() {
  const s = S.settings.pomo || {};
  const courses = ['General', ...eduCourses()];
  const curCourse = S.view === 'edu' && S.tab.edu.startsWith('c:') ? S.tab.edu.slice(2) : (s.course && courses.includes(s.course) ? s.course : 'General');
  const presets = [[25, 5, 15], [50, 10, 20], [90, 15, 30]];
  const bg = exModal(`<h2>Focus timer</h2><div class="sub">Work in focused blocks with short breaks. Focus minutes count toward your study time.</div>
    <div class="field"><label>Rhythm</label><div class="seg" id="pmSeg">${presets.map((p, i) => `<button data-i="${i}" class="${(s.focus || 25) === p[0] ? 'on' : ''}">${p[0]} / ${p[1]}</button>`).join('')}</div></div>
    <div class="field"><label>Studying</label><select class="sel" id="pmCourse">${courses.map(c => `<option ${c === curCourse ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></div>
    <div class="field"><label>Daily goal (minutes, optional)</label><input id="pmGoal" value="${S.settings.studyGoal || ''}" placeholder="e.g. 90" inputmode="numeric"></div>
    <div class="actions">${POMO.on ? '<button class="btn spacer" data-stop>Stop timer</button>' : ''}<button class="btn" data-c>Cancel</button><button class="btn primary" data-ok>${icon('play')}Start</button></div>`);
  let pick = presets.find(p => p[0] === (s.focus || 25)) || presets[0];
  $$('#pmSeg button', bg).forEach(b => b.onclick = () => { pick = presets[+b.dataset.i]; $$('#pmSeg button', bg).forEach(x => x.classList.toggle('on', x === b)); });
  $('[data-c]', bg).onclick = () => bg.remove();
  const st = $('[data-stop]', bg); if (st) st.onclick = () => { pomoStop(); bg.remove(); };
  $('[data-ok]', bg).onclick = () => {
    const goal = parseInt($('#pmGoal', bg).value, 10);
    S.settings.studyGoal = goal > 0 ? goal : 0; api.saveSettings({ studyGoal: S.settings.studyGoal });
    S.settings.pomo = { focus: pick[0], brk: pick[1], long: pick[2], course: $('#pmCourse', bg).value }; api.saveSettings({ pomo: S.settings.pomo });
    bg.remove(); pomoStart();
  };
}
function pomoStart() {
  const s = S.settings.pomo || {};
  Object.assign(POMO, { on: true, phase: 'focus', round: 0, focus: s.focus || 25, brk: s.brk || 5, long: s.long || 15, course: s.course || 'General', paused: false });
  pomoPhase('focus');
  clearInterval(POMO.timer); POMO.timer = setInterval(pomoTick, 500);
  pomoRender(); if (S.view === 'edu') render(true);
}
function pomoPhase(ph) {
  POMO.phase = ph; POMO.logged = 0;
  const min = ph === 'focus' ? POMO.focus : ph === 'long' ? POMO.long : POMO.brk;
  POMO.end = Date.now() + min * 60000; POMO.left = min * 60000;
}
function pomoStop() {
  if (POMO.on && POMO.phase === 'focus') pomoLog();
  clearInterval(POMO.timer); POMO.on = false; const w = $('#pomo'); if (w) w.remove();
  if (S.view === 'edu') render(true);
}
// Odak süresini dakika dakika çalışma kaydına ekle
function pomoLog() {
  const total = POMO.focus * 60000, done = total - Math.max(0, POMO.paused ? POMO.left : POMO.end - Date.now());
  const add = done / 60000 - POMO.logged;
  if (add > 0.05) { studyAdd(POMO.course, add); POMO.logged += add; }
}
function beep(times = 2) {
  try {
    const C = window.AudioContext || window.webkitAudioContext; const ctx = new C();
    for (let i = 0; i < times; i++) {
      const o = ctx.createOscillator(), g = ctx.createGain(); o.type = 'sine'; o.frequency.value = i % 2 ? 660 : 880;
      const t = ctx.currentTime + i * 0.35; g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.25, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
      o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + 0.32);
    }
    setTimeout(() => ctx.close(), times * 400 + 200);
  } catch (_) { }
}
function pomoTick() {
  if (!POMO.on || POMO.paused) return;
  const left = POMO.end - Date.now();
  if (POMO.phase === 'focus' && Math.floor((POMO.focus * 60000 - left) / 60000) > Math.floor(POMO.logged)) pomoLog();
  if (left <= 0) {
    if (POMO.phase === 'focus') {
      pomoLog(); POMO.round++;
      const long = POMO.round % 4 === 0;
      beep(3); toast('edu', 'Focus block done', `${POMO.focus} min of ${POMO.course}. Time for a ${long ? POMO.long : POMO.brk}-minute break.`);
      pomoPhase(long ? 'long' : 'break');
    } else { beep(2); toast('edu', 'Break over', 'Back to focus.'); pomoPhase('focus'); }
    if (S.view === 'edu' && S.tab.edu === 'home' && !$('.overlay')) { const st = $('#main').scrollTop; render(true); $('#main').scrollTop = st; }
  }
  pomoRender();
}
function pomoRender() {
  if (!POMO.on) return;
  let w = $('#pomo');
  if (!w) {
    w = document.createElement('div'); w.id = 'pomo'; document.body.appendChild(w);
    w.onclick = (e) => {
      const b = e.target.closest('[data-pm]'); if (!b) return;
      const k = b.dataset.pm;
      if (k === 'pause') { if (POMO.paused) { POMO.end = Date.now() + POMO.left; POMO.paused = false; } else { POMO.left = POMO.end - Date.now(); POMO.paused = true; } }
      if (k === 'skip') { if (POMO.phase === 'focus') pomoLog(); pomoPhase(POMO.phase === 'focus' ? 'break' : 'focus'); }
      if (k === 'stop') { pomoStop(); return; }
      if (k === 'open') pomoStartModal();
      pomoRender();
    };
  }
  const left = Math.max(0, POMO.paused ? POMO.left : POMO.end - Date.now());
  const total = (POMO.phase === 'focus' ? POMO.focus : POMO.phase === 'long' ? POMO.long : POMO.brk) * 60000;
  const mm = Math.floor(left / 60000), ss = Math.floor(left % 60000 / 1000);
  w.className = `pomo ${POMO.phase} ${POMO.paused ? 'paused' : ''} ${$('#player.hidden') ? '' : 'lift'}`;
  w.innerHTML = `<svg class="pm-ring" viewBox="0 0 36 36"><circle cx="18" cy="18" r="15.5"/><circle cx="18" cy="18" r="15.5" style="stroke-dashoffset:${(left / total) * 97.4}"/></svg>
    <div class="pm-txt" data-pm="open" title="Focus timer settings"><b>${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}</b><span>${POMO.phase === 'focus' ? 'Focus · ' + esc(POMO.course) : POMO.phase === 'long' ? 'Long break' : 'Break'}</span></div>
    <button data-pm="pause" title="${POMO.paused ? 'Resume' : 'Pause'}">${icon(POMO.paused ? 'play' : 'pause')}</button><button data-pm="skip" title="Skip">${icon('next')}</button><button data-pm="stop" title="Stop">${icon('x')}</button>`;
  document.title = POMO.phase === 'focus' && !POMO.paused ? `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')} · Focus — DotBase` : 'DotBase';
}

// ---------- Flashcards (aralıklı tekrar, SM-2 benzeri) ----------
const DAY_MS = 864e5;
const flashDecks = () => ((S.settings.flash || {}).decks || []);
const flashAll = () => flashDecks().flatMap(d => d.cards.map(c => ({ ...c, deck: d.id })));
function flashSave() { S.settings.flash = { decks: flashDecks() }; eduSave('flash', 400); }
function flashDue(deckId) {
  const now = Date.now(), newLimit = +S.settings.flashNewPerDay || 20;
  const today = dayKey(), seenNew = ((S.settings.flashNewSeen || {})[today]) || 0;
  let newLeft = Math.max(0, newLimit - seenNew);
  const out = [];
  for (const d of flashDecks()) {
    if (deckId && deckId !== '*' && d.id !== deckId) continue;
    for (const c of d.cards) {
      if (!c.reps && !c.lapses && !c.seen) { if (newLeft > 0) { out.push({ c, d }); newLeft--; } }
      else if ((c.due || 0) <= now) out.push({ c, d });
    }
  }
  return out;
}
// Bir sonraki aralık (gün); "Again" dakika cinsinden tekrar sorar
function flashNext(c, grade) {
  const ef = c.ef || 2.5, ivl = c.ivl || 0, isNew = !c.reps;
  if (grade === 1) return { ivl: isNew ? 0 : Math.max(1, Math.round(ivl * 0.5)), ef: Math.max(1.3, ef - 0.2), dueIn: 60 * 1000 * (isNew ? 1 : 10), again: true };
  if (isNew) return { ivl: grade === 2 ? 1 : grade === 3 ? 1 : 4, ef: grade === 4 ? ef + 0.15 : ef, dueIn: (grade === 4 ? 4 : 1) * DAY_MS };
  const n = grade === 2 ? Math.max(ivl + 1, Math.round(ivl * 1.2)) : grade === 3 ? Math.max(ivl + 1, Math.round(ivl * ef)) : Math.max(ivl + 2, Math.round(ivl * ef * 1.3));
  return { ivl: n, ef: Math.max(1.3, ef + (grade === 2 ? -0.15 : grade === 4 ? 0.15 : 0)), dueIn: n * DAY_MS };
}
const ivlLabel = (r) => r.again ? (r.dueIn < 3600e3 ? Math.round(r.dueIn / 60000) + 'm' : '') : r.ivl < 30 ? r.ivl + 'd' : r.ivl < 365 ? Math.round(r.ivl / 30) + 'mo' : (r.ivl / 365).toFixed(1) + 'y';

function renderFlash() {
  const decks = flashDecks();
  const sel = S.flashDeck && decks.find(d => d.id === S.flashDeck);
  if (sel) return renderDeck(sel);
  const due = flashDue();
  const head = `<div class="page-head"><div><div class="eyebrow">Edu</div><h1>Flashcards</h1><div class="sub">${flashAll().length} cards · ${due.length} to review today</div></div>
    <div class="btn-row"><button class="btn" data-flash="import">${icon('upload')}Import</button><button class="btn" data-flash="new-deck">${icon('plus')}New deck</button>${due.length ? `<button class="btn primary" data-flash-study="*">${icon('play')}Review all (${due.length})</button>` : ''}</div></div>`;
  if (!decks.length) return head + `<div class="empty"><div class="big">${icon('cards')}</div><h3>No decks yet</h3><p>Make a deck per topic — SAT words, formulas, TOEFL phrases. DotBase shows each card again right before you'd forget it.</p>
    <div class="btn-row"><button class="btn primary" data-flash="new-deck">${icon('plus')}New deck</button><button class="btn" data-flash="import">${icon('upload')}Import a list</button></div></div>`;
  return head + `<div class="decks">${decks.map((d, i) => {
    const dd = flashDue(d.id).length, col = d.color || COURSE_COLORS[i % COURSE_COLORS.length];
    const learned = d.cards.filter(c => (c.ivl || 0) >= 21).length;
    return `<div class="deck" data-flash-open="${esc(d.id)}" style="--dc:${col}"><div class="dk-ic">${icon('cards')}</div><h4>${esc(d.name)}</h4>
      <p>${d.cards.length} cards · ${learned} learned</p><div class="mini"><i style="width:${d.cards.length ? learned / d.cards.length * 100 : 0}%;background:${col}"></i></div>
      ${dd ? `<button class="btn primary sm" data-flash-study="${esc(d.id)}">${dd} due</button>` : '<span class="dk-ok">✓ Up to date</span>'}</div>`;
  }).join('')}</div>`;
}
function renderDeck(d) {
  const q = S.query.trim().toLocaleLowerCase('tr');
  const cards = d.cards.filter(c => !q || c.f.toLocaleLowerCase('tr').includes(q) || c.b.toLocaleLowerCase('tr').includes(q));
  const dd = flashDue(d.id).length;
  const when = (c) => !c.reps && !c.seen ? 'New' : (c.due || 0) <= Date.now() ? 'Due' : `in ${Math.max(1, Math.round(((c.due || 0) - Date.now()) / DAY_MS))}d`;
  return `<button class="btn" data-flash="back" style="margin-bottom:20px">${icon('left')}All decks</button>
    <div class="page-head"><div><div class="eyebrow">Deck</div><h1>${esc(d.name)}</h1><div class="sub">${d.cards.length} cards · ${dd} due</div></div>
    <div class="btn-row"><button class="btn" data-flash="rename">${icon('pencil')}Rename</button><button class="btn" data-flash="import">${icon('upload')}Import</button><button class="btn" data-flash="delete-deck">${icon('trash')}Delete</button>${dd ? `<button class="btn primary" data-flash-study="${esc(d.id)}">${icon('play')}Study (${dd})</button>` : ''}</div></div>
    <div class="card-add"><textarea id="fcF" rows="2" placeholder="Front — e.g. ubiquitous"></textarea><textarea id="fcB" rows="2" placeholder="Back — e.g. found everywhere; her yerde bulunan"></textarea><button class="btn primary" data-flash="add">${icon('plus')}Add card</button></div>
    <div class="hint" style="margin:-6px 0 18px;font-size:12px;color:var(--dim)">Ctrl+Enter adds the card. Tip: import many at once with one card per line, front and back separated by a tab, “ ; ” or “ - ”.</div>
    <div class="fc-list">${cards.map(c => `<div class="fc-row"><div class="fc-f">${esc(c.f)}</div><div class="fc-b">${esc(c.b)}</div><span class="fc-when ${when(c) === 'Due' ? 'due' : ''}">${when(c)}</span><button class="icon-btn" data-fc-edit="${esc(c.id)}" title="Edit">${icon('pencil')}</button><button class="icon-btn" data-fc-del="${esc(c.id)}" title="Delete">${icon('trash')}</button></div>`).join('') || '<div class="empty" style="padding:30px"><p>No cards yet — add the first one above.</p></div>'}</div>`;
}
function flashImportModal() {
  const decks = flashDecks();
  const bg = exModal(`<h2>Import cards</h2><div class="sub">One card per line. Front and back separated by a tab (copy from a spreadsheet), “ ; ”, “ = ” or “ - ”.</div>
    <div class="field"><label>Deck</label><select class="sel" id="fiDeck"><option value="">+ New deck…</option>${decks.map(d => `<option value="${esc(d.id)}" ${S.flashDeck === d.id ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select></div>
    <div class="field" id="fiNameF" ${S.flashDeck ? 'hidden' : ''}><label>New deck name</label><input id="fiName" placeholder="e.g. SAT Vocabulary"></div>
    <div class="field"><label>Cards</label><textarea id="fiText" rows="9" class="ta" placeholder="ubiquitous ; found everywhere\nephemeral ; lasting a very short time\nmitigate ; to make less severe"></textarea><div class="hint" id="fiHint"></div></div>
    <div class="actions"><button class="btn" data-c>Cancel</button><button class="btn primary" data-ok>Import</button></div>`, 'wide');
  const parse = () => $('#fiText', bg).value.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => {
    const m = l.split('\t'); if (m.length >= 2) return [m[0].trim(), m.slice(1).join(' ').trim()];
    const sep = [' ; ', ';', ' = ', ' - ', ' — ', ' : '].find(x => l.includes(x));
    if (!sep) return null; const i = l.indexOf(sep); return [l.slice(0, i).trim(), l.slice(i + sep.length).trim()];
  }).filter(x => x && x[0] && x[1]);
  $('#fiText', bg).oninput = () => { $('#fiHint', bg).textContent = `${parse().length} cards found`; };
  $('#fiDeck', bg).onchange = (e) => { $('#fiNameF', bg).hidden = !!e.target.value; };
  $('[data-c]', bg).onclick = () => bg.remove();
  $('[data-ok]', bg).onclick = () => {
    const rows = parse(); if (!rows.length) { $('#fiHint', bg).textContent = 'No cards found — check the separators.'; return; }
    let d = flashDecks().find(x => x.id === $('#fiDeck', bg).value);
    if (!d) { d = { id: 'dk' + Date.now().toString(36), name: $('#fiName', bg).value.trim() || 'Imported', cards: [] }; flashDecks().push(d); if (!S.settings.flash) S.settings.flash = { decks: [d] }; }
    const have = new Set(d.cards.map(c => c.f.toLowerCase()));
    let n = 0; for (const [f, b] of rows) { if (have.has(f.toLowerCase())) continue; d.cards.push({ id: 'c' + Date.now().toString(36) + (n++), f, b }); have.add(f.toLowerCase()); }
    flashSave(); bg.remove(); S.flashDeck = d.id; render(); toast('edu', 'Cards imported', `${n} new cards in ${d.name}`);
  };
}
async function flashAct(k) {
  const decks = flashDecks(), d = decks.find(x => x.id === S.flashDeck);
  if (k === 'back') { S.flashDeck = null; render(); }
  if (k === 'import') flashImportModal();
  if (k === 'new-deck') {
    const name = await promptModal('New deck', 'e.g. SAT Vocabulary'); if (!name) return;
    const nd = { id: 'dk' + Date.now().toString(36), name, cards: [] };
    S.settings.flash = { decks: [...decks, nd] }; flashSave(); S.flashDeck = nd.id; render();
  }
  if (!d) return;
  if (k === 'rename') { const n = await promptModal('Rename deck', 'Deck name', 'Save', d.name); if (n) { d.name = n; flashSave(); render(); } }
  if (k === 'delete-deck' && await api.confirm(`Delete the deck “${d.name}” and its ${d.cards.length} cards?`)) { S.settings.flash = { decks: decks.filter(x => x !== d) }; flashSave(); S.flashDeck = null; render(); }
  if (k === 'add') {
    const f = $('#fcF').value.trim(), b = $('#fcB').value.trim(); if (!f || !b) { (f ? $('#fcB') : $('#fcF')).focus(); return; }
    d.cards.push({ id: 'c' + Date.now().toString(36), f, b }); flashSave(); render(); $('#fcF').focus();
  }
}
function flashEdit(id) {
  const d = flashDecks().find(x => x.id === S.flashDeck), c = d && d.cards.find(x => x.id === id); if (!c) return;
  const bg = exModal(`<h2>Edit card</h2><div class="sub">Changing the text keeps the review schedule.</div>
    <div class="field"><label>Front</label><textarea class="ta" id="ceF" rows="3">${esc(c.f)}</textarea></div><div class="field"><label>Back</label><textarea class="ta" id="ceB" rows="3">${esc(c.b)}</textarea></div>
    <div class="actions"><button class="btn spacer" data-reset>Reset progress</button><button class="btn" data-c>Cancel</button><button class="btn primary" data-ok>Save</button></div>`);
  $('[data-c]', bg).onclick = () => bg.remove();
  $('[data-reset]', bg).onclick = () => { delete c.reps; delete c.ivl; delete c.ef; delete c.due; delete c.lapses; delete c.seen; flashSave(); bg.remove(); render(); };
  $('[data-ok]', bg).onclick = () => { const f = $('#ceF', bg).value.trim(), b = $('#ceB', bg).value.trim(); if (f && b) { c.f = f; c.b = b; flashSave(); } bg.remove(); render(); };
}
function flashStudy(deckId) {
  let queue = flashDue(deckId).sort(() => Math.random() - 0.5);
  if (!queue.length) { toast('edu', 'Nothing to review', 'All caught up — come back tomorrow.'); return; }
  closeOverlays();
  const ov = document.createElement('div'); ov.className = 'overlay flash-ov';
  document.body.appendChild(ov);
  let shown = false, done = 0, again = 0;
  const total = queue.length;
  const close = () => { ov.remove(); document.removeEventListener('keydown', key, true); render(); };
  ov._close = close;
  const paint = () => {
    const cur = queue[0];
    if (!cur) {
      ov.innerHTML = `<header><button class="icon-btn" data-x>${icon('x')}</button><h3>Review</h3></header><div class="stage"><div class="fc-done"><div class="big">🎉</div><h2>Session complete</h2><p>${done} cards reviewed${again ? ` · ${again} to see again soon` : ''}.</p><button class="btn primary" data-x>Done</button></div></div>`;
      $$('[data-x]', ov).forEach(b => b.onclick = close); return;
    }
    const c = cur.c, opts = [1, 2, 3, 4].map(g => flashNext(c, g));
    ov.innerHTML = `<header><button class="icon-btn" data-x>${icon('left')}</button><h3>${esc(deckId === '*' ? 'All decks' : cur.d.name)}<small>${done} / ${total}</small></h3><div class="fc-prog"><i style="width:${done / total * 100}%"></i></div><button class="icon-btn" data-x>${icon('x')}</button></header>
      <div class="stage"><div class="fc-card ${shown ? 'flip' : ''}" data-flip><div class="fc-face front"><span>${esc(cur.d.name)}</span><p>${esc(c.f).replace(/\n/g, '<br>')}</p></div>
        <div class="fc-face back"><span>${esc(c.f)}</span><p>${esc(c.b).replace(/\n/g, '<br>')}</p></div></div>
        <div class="fc-actions">${shown ? [['Again', 1], ['Hard', 2], ['Good', 3], ['Easy', 4]].map(([l, g], i) => `<button class="fc-g g${g}" data-g="${g}"><b>${l}</b><span>${ivlLabel(opts[i]) || '&nbsp;'}</span><kbd>${g}</kbd></button>`).join('')
        : `<button class="btn primary fc-show" data-flip>Show answer <kbd>Space</kbd></button>`}</div></div>`;
    $$('[data-x]', ov).forEach(b => b.onclick = close);
    $$('[data-flip]', ov).forEach(b => b.onclick = () => { if (!shown) { shown = true; paint(); } });
    $$('[data-g]', ov).forEach(b => b.onclick = () => grade(+b.dataset.g));
  };
  const grade = (g) => {
    const cur = queue.shift(); if (!cur) return;
    const c = cur.c, r = flashNext(c, g);
    if (!c.reps && !c.seen) { const ns = S.settings.flashNewSeen || (S.settings.flashNewSeen = {}); const k = dayKey(); for (const x of Object.keys(ns)) if (x !== k) delete ns[x]; ns[k] = (ns[k] || 0) + 1; eduSave('flashNewSeen'); }
    c.seen = 1; c.ef = r.ef; c.ivl = r.ivl; c.due = Date.now() + r.dueIn;
    if (g === 1) { c.lapses = (c.lapses || 0) + (c.reps ? 1 : 0); again++; queue.splice(Math.min(queue.length, 3), 0, cur); } else { c.reps = (c.reps || 0) + 1; done++; }
    flashSave(); shown = false; paint();
  };
  const key = (e) => {
    if (!ov.isConnected) return;
    if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
    if (e.code === 'Space') { e.preventDefault(); e.stopPropagation(); if (!shown && queue[0]) { shown = true; paint(); } else if (shown) grade(3); return; }
    if (shown && /^[1-4]$/.test(e.key)) { e.stopPropagation(); grade(+e.key); }
  };
  document.addEventListener('keydown', key, true);
  paint();
}
document.addEventListener('click', (e) => {
  const st = e.target.closest('[data-flash-study]'); if (st) { e.stopPropagation(); flashStudy(st.dataset.flashStudy); return; }
  const op = e.target.closest('[data-flash-open]'); if (op) { S.flashDeck = op.dataset.flashOpen; render(); $('#main').scrollTop = 0; return; }
  const a = e.target.closest('[data-flash]'); if (a) { flashAct(a.dataset.flash); return; }
  const ed = e.target.closest('[data-fc-edit]'); if (ed) { flashEdit(ed.dataset.fcEdit); return; }
  const del = e.target.closest('[data-fc-del]');
  if (del) { const d = flashDecks().find(x => x.id === S.flashDeck); if (d) { d.cards = d.cards.filter(c => c.id !== del.dataset.fcDel); flashSave(); const st2 = $('#main').scrollTop; render(); $('#main').scrollTop = st2; } }
});
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && ['fcF', 'fcB'].includes(document.activeElement.id)) { e.preventDefault(); flashAct('add'); }
});
