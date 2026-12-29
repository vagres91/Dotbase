// ================= DB Reminders =================
// DotBase's face for the reminders app you already have: the .NET "mext-reminders" web API
// that runs on the computer. DotBase keeps no reminders of its own; every call goes to that
// app (on the computer through reminders.rs, on the iPhone through the computer, with the
// same profile you signed in with).
const RemindersView = (() => {
  const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const SUBJECTS = ['Math', 'Chemistry', 'Biology', 'Japanese', 'English', 'MEXT'];
  const R = { today: null, week: null, all: null, error: '', loading: false, at: 0 };
  let C = null;            // context from app.js: { api, icon, esc, toast, render, settings, saveSettings, ios }

  const esc = (s) => C.esc(s);
  const ic = (n) => C.icon(n);
  const call = (method, path, body) => window.dotbase.reminders(method, path, body ?? null);
  const hm = (t) => String(t || '').slice(0, 5);                        // "19:00:00" → "19:00"
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const dayName = (s) => new Date(s + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' });
  const fail = (e) => C.toast('reminders', 'Reminders', String(e && e.message || e));

  /* ---------- data ---------- */
  async function load(force) {
    if (R.loading || (!force && R.at && Date.now() - R.at < 20000)) return;
    R.loading = true;
    try {
      const [today, week, all] = await Promise.all([call('GET', '/api/today'), call('GET', '/api/week'), call('GET', '/api/reminders')]);
      Object.assign(R, { today, week, all, error: '', at: Date.now() });
    } catch (e) {
      R.error = String(e && e.message || e);
      R.at = Date.now();
    }
    R.loading = false;
  }
  const doneToday = () => (R.today || []).filter((o) => o.done).length;

  /* ---------- pieces ---------- */
  function row(o, showDate) {
    const subj = o.subject ? `<span class="rm-subj">${esc(o.subject)}</span>` : '';
    return `<div class="rm-row ${o.done ? 'done' : ''}">
      <button class="rm-check" data-rm="done" data-id="${o.id}" data-date="${esc(o.date)}" ${o.done ? 'disabled' : ''} title="${o.done ? 'Done' : 'Mark done'}">${o.done ? ic('check') : ''}</button>
      <div class="rm-time">${hm(o.time)}</div>
      <div class="rm-body"><b>${esc(o.title)}</b><span>${subj}${o.minutes ? `${o.minutes} min` : ''}${showDate ? ` · ${esc(dayName(o.date))}` : ''}${o.note ? ` · ${esc(o.note)}` : ''}</span></div>
    </div>`;
  }
  function head(eyebrow, title, sub, btns = '') {
    return `<div class="page-head"><div><div class="eyebrow">${eyebrow}</div><h1>${esc(title)}</h1>${sub ? `<div class="sub">${sub}</div>` : ''}</div>${btns}</div>`;
  }
  function problem() {
    const onPhone = C.ios;
    return `<div class="empty rm-empty"><div class="big">${ic('clock')}</div>
      <h3>${onPhone ? 'Can\'t reach your reminders' : 'The reminders app isn\'t answering'}</h3>
      <p>${esc(R.error)}</p>
      <p>${onPhone ? 'Reminders come from the computer you signed in to. Sign in with the computer button at the top, and keep the reminders app running there.'
        : 'DotBase starts the reminders app by itself; it needs the .NET 10 SDK on this computer. Using your own copy? Set its folder and Secret in <b>Settings</b>.'}</p>
      <div class="btn-row" style="justify-content:center">${onPhone ? '' : `<button class="btn primary" data-rm="tab" data-tab="settings">${ic('settings')}Settings</button>`}
        <button class="btn" data-rm="reload">${ic('refresh')}Try again</button></div></div>`;
  }

  /* ---------- pages ---------- */
  function today() {
    const list = R.today || [];
    const sub = list.length ? `${doneToday()} of ${list.length} done · ${dayName(iso(new Date()))}` : dayName(iso(new Date()));
    return head('Reminders', 'Today', sub, `<button class="btn" data-rm="reload">${ic('refresh')}Refresh</button>`) +
      (list.length ? `<div class="rm-progress"><i style="width:${Math.round(doneToday() / list.length * 100)}%"></i></div><div class="rm-list">${list.map((o) => row(o)).join('')}</div>`
        : `<div class="empty"><div class="big">${ic('check')}</div><h3>Nothing for today</h3><p>Add one under <b>All reminders</b>.</p></div>`);
  }
  function week() {
    const list = R.week || [];
    const byDay = new Map();
    for (const o of list) { if (!byDay.has(o.date)) byDay.set(o.date, []); byDay.get(o.date).push(o); }
    const done = list.filter((o) => o.done).length;
    const todayIso = iso(new Date());
    return head('Reminders', 'This week', list.length ? `${done} of ${list.length} done, Monday to Sunday` : '') +
      ([...byDay].map(([d, rows]) => `<div class="rm-day ${d === todayIso ? 'now' : ''}"><h4>${esc(dayName(d))}${d === todayIso ? ' <em>today</em>' : ''}</h4>
        <div class="rm-list">${rows.map((o) => row(o)).join('')}</div></div>`).join('') || '<div class="empty"><h3>No reminders this week</h3></div>');
  }
  function rule(r) {
    const when = r.repeat === 'Daily' ? 'Every day' : r.repeat === 'Weekly' ? `Every ${r.day || ''}` : (r.date ? dayName(r.date) : 'Once');
    return `<div class="rm-row rule">
      <div class="rm-time">${hm(r.time)}</div>
      <div class="rm-body"><b>${esc(r.title)}</b><span>${when}${r.subject ? ` · ${esc(r.subject)}` : ''}${r.minutes ? ` · ${r.minutes} min` : ''}${r.note ? ` · ${esc(r.note)}` : ''}</span></div>
      <button class="icon-btn rm-del" data-rm="delete" data-id="${r.id}" title="Delete">${ic('trash')}</button>
    </div>`;
  }
  function all() {
    const list = R.all || [];
    return head('Reminders', 'All reminders', `${list.length} reminder${list.length === 1 ? '' : 's'}`) + `
      <form class="rm-add" data-rm-form>
        <input name="title" placeholder="New reminder, e.g. Khan Academy: Algebra 1" required maxlength="120">
        <div class="rm-add-row">
          <select class="sel" name="repeat"><option value="Weekly">Weekly</option><option value="Daily">Daily</option><option value="None">Once</option></select>
          <select class="sel" name="day">${DAYS.map((d) => `<option>${d}</option>`).join('')}</select>
          <input type="date" name="date" value="${iso(new Date())}" hidden>
          <input type="time" name="time" value="19:00" required>
          <select class="sel" name="subject"><option value="">No subject</option>${SUBJECTS.map((s) => `<option>${s}</option>`).join('')}</select>
          <input type="number" name="minutes" value="45" min="0" max="600" title="Minutes">
          <button class="btn primary" type="submit">${ic('plus')}Add</button>
        </div>
      </form>
      <div class="rm-list">${list.map(rule).join('') || '<div class="empty"><h3>No reminders yet</h3></div>'}</div>`;
  }
  function settings() {
    const s = C.settings || {};
    return head('Reminders', 'Settings', 'DotBase runs your .NET reminders app for you. Change these only to use your own copy.') + `
      <div class="rm-settings">
        <div class="field"><label>Address</label><input class="rm-url" value="${esc(s.remindersUrl || 'http://127.0.0.1:5086')}" spellcheck="false"></div>
        <div class="field"><label>Secret (the app's API key)</label><input class="rm-key" type="password" value="${esc(s.remindersKey || '')}" placeholder="Made by DotBase on first use"></div>
        <div class="field"><label>Your own copy's folder (empty: the copy that comes with DotBase)</label><input class="rm-dir" value="${esc(s.remindersDir || '')}" placeholder="e.g. C:\\Users\\you\\mext-reminders" spellcheck="false"></div>
        <p class="rm-hint">Your iPhone reaches the same reminders through this computer, with the profile you sign in with. Nothing else to set up there.</p>
        <div class="btn-row"><button class="btn primary" data-rm="save">${ic('check')}Save</button><button class="btn" data-rm="reload">${ic('refresh')}Test</button></div>
      </div>`;
  }

  /* ---------- public ---------- */
  function tabs() {
    const t = [['today', 'Today', 'clock'], ['week', 'This week', 'calendar'], ['all', 'All reminders', 'layers']];
    if (!C || !C.ios) t.push(['settings', 'Settings', 'settings']);
    return t;
  }
  function counts() { return { today: R.today ? (R.today.length - doneToday()) || null : null, all: R.all ? R.all.length : null }; }
  function homeCount() {
    if (!R.today) return 'Today\'s list';
    const left = R.today.length - doneToday();
    return left ? `${left} left today` : 'All done today';
  }

  async function render(tab, root, ctx) {
    C = ctx;
    const draw = () => {
      if (!root.isConnected) return;
      if (tab === 'settings') root.innerHTML = settings();
      else if (R.error && !R.today) root.innerHTML = head('Reminders', tabs().find((t) => t[0] === tab)?.[1] || 'Reminders', '') + problem();
      else if (!R.today) root.innerHTML = head('Reminders', 'Loading…', '');
      else root.innerHTML = tab === 'week' ? week() : tab === 'all' ? all() : today();
      bind(root, tab);
    };
    draw();
    if (tab !== 'settings') { await load(); draw(); }
  }

  function bind(root, tab) {
    root.querySelectorAll('[data-rm]').forEach((b) => b.onclick = async (e) => {
      e.preventDefault();
      const a = b.dataset.rm;
      try {
        if (a === 'reload') { await load(true); C.render(); }
        else if (a === 'tab') C.setTab(b.dataset.tab);
        else if (a === 'done') {
          b.disabled = true;
          await call('POST', `/api/reminders/${+b.dataset.id}/done?date=${encodeURIComponent(b.dataset.date)}`);
          await load(true); C.render();
        } else if (a === 'delete') {
          if (!confirm('Delete this reminder and its history?')) return;
          await call('DELETE', `/api/reminders/${+b.dataset.id}`);
          await load(true); C.render();
        } else if (a === 'save') {
          await C.saveSettings({
            remindersUrl: root.querySelector('.rm-url').value.trim() || 'http://127.0.0.1:5086',
            remindersKey: root.querySelector('.rm-key').value,
            remindersDir: root.querySelector('.rm-dir').value.trim()
          });
          C.toast('reminders', 'Saved', 'DotBase uses these from now on.');
          await load(true);
          if (!R.error) C.toast('reminders', 'Connected', `${(R.all || []).length} reminders found.`);
          else fail(R.error);
        }
      } catch (err) { fail(err); C.render(); }
    });
    const form = root.querySelector('[data-rm-form]');
    if (form) {
      const f = (n) => form.elements.namedItem(n);   // not form.title: that is the form's own title
      const sync = () => {
        const rep = f('repeat').value;
        f('day').hidden = rep !== 'Weekly';
        f('date').hidden = rep !== 'None';
      };
      f('repeat').onchange = sync; sync();
      form.onsubmit = async (e) => {
        e.preventDefault();
        const rep = f('repeat').value;
        const body = {
          title: f('title').value.trim(), subject: f('subject').value || null, note: null, repeat: rep,
          day: rep === 'Weekly' ? f('day').value : null, date: rep === 'None' ? f('date').value : null,
          time: (f('time').value || '19:00').slice(0, 5) + ':00', minutes: Math.max(0, +f('minutes').value || 0)
        };
        if (!body.title) return;
        try { await call('POST', '/api/reminders', body); await load(true); C.render(); C.toast('reminders', 'Added', body.title); }
        catch (err) { fail(err); }
      };
    }
  }

  return { tabs, counts, homeCount, render, load, setContext: (ctx) => { C = ctx; } };
})();
