// Toolbar of a DotBase Link mini browser. The page below it runs in a private
// (incognito) webview and has no access to DotBase at all.
const T = window.__TAURI__;
const invoke = T.core.invoke;
const $ = (s) => document.querySelector(s);
const url = $('#url');
const nav = (action, extra = {}) => invoke('link_browser_nav', { action, ...extra }).catch(console.error);

$('#back').innerHTML = icon('left');
$('#fwd').innerHTML = icon('right');
$('#reload').innerHTML = icon('refresh');
$('#ext').innerHTML = icon('right');
$('#privIc').innerHTML = icon('incognito');
$('#saveIc').innerHTML = icon('download');
url.value = new URLSearchParams(location.search).get('u') || '';
let loading = false;

$('#back').onclick = () => nav('back');
$('#fwd').onclick = () => nav('forward');
$('#reload').onclick = () => nav(loading ? 'stop' : 'reload');
$('#ext').onclick = () => nav('external');
$('#addr').onsubmit = (e) => { e.preventDefault(); nav('go', { url: url.value }); url.blur(); };
url.addEventListener('focus', () => setTimeout(() => url.select(), 0));

function setLoading(on) {
  loading = on;
  $('#load').classList.toggle('on', on);
  $('#reload').innerHTML = icon(on ? 'x' : 'refresh');
  $('#reload').title = on ? 'Stop' : 'Reload (F5)';
}
T.webview.getCurrentWebview().listen('browser-state', ({ payload }) => {
  if (payload.url && document.activeElement !== url) url.value = payload.url;
  if (payload.loading != null) setLoading(payload.loading);
});

const clean = (s) => String(s).replace(/[&<>"']/g, '');
async function loadCats() {
  try {
    const [lib, vs] = await Promise.all([invoke('link_library'), invoke('link_vault_status')]);
    const sel = $('#cat');
    const keep = sel.value || localStorage.getItem('db.link.cat') || '';
    sel.innerHTML = '<option value="">Unsorted</option>'
      + lib.categories.map((c) => `<option value="${clean(c.id)}">${clean(c.name)}</option>`).join('')
      + (vs.exists ? `<option value="secret">🔒 Secret${vs.unlocked ? '' : ' (locked)'}</option>` : '');
    sel.value = keep;
  } catch (e) { console.error(e); }
}
loadCats();
window.addEventListener('focus', loadCats);

const save = $('#save'), saveTx = $('#saveTx');
save.onclick = async () => {
  if (save.disabled) return;
  save.disabled = true; saveTx.textContent = 'Saving…';
  try {
    await invoke('link_browser_save', { category: $('#cat').value || null });
    save.classList.add('done'); saveTx.textContent = 'Saved';
  } catch (e) { saveTx.textContent = 'Error'; save.title = String(e); }
  setTimeout(() => { save.disabled = false; save.classList.remove('done'); saveTx.textContent = 'Save'; save.title = 'Save this page to DotBase Link (Ctrl+S)'; }, 1800);
};

document.addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if (e.ctrlKey && k === 's') { e.preventDefault(); save.click(); }
  if (e.ctrlKey && k === 'l') { e.preventDefault(); url.focus(); }
  if (e.key === 'F5') { e.preventDefault(); nav('reload'); }
  if (e.altKey && e.key === 'ArrowLeft') nav('back');
  if (e.altKey && e.key === 'ArrowRight') nav('forward');
});
