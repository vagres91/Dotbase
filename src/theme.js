// Applied before the stylesheet so the light theme does not flash dark.
try { if (localStorage.getItem('db.theme') === 'light') document.documentElement.dataset.theme = 'light'; } catch (e) {}
