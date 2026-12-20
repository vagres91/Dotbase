// Applied before the stylesheet so the light theme does not flash dark.
// iPhone: data-platform="ios" switches on the phone layout (phone.css). "?ios=1" fakes it in a desktop browser.
(function () {
  var root = document.documentElement, ios = false;
  try {
    var ua = navigator.userAgent || '';
    ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
    if (/[?&]ios=1\b/.test(location.search)) { ios = true; root.dataset.fakeIos = '1'; }
  } catch (e) {}
  if (ios) root.dataset.platform = 'ios';
  try {
    var t = localStorage.getItem('db.theme');
    // On the phone the theme follows iOS until it is changed, so the status bar text always matches.
    if (ios && !localStorage.getItem('db.themeChosen') && window.matchMedia) t = window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    if (t === 'light') root.dataset.theme = 'light';
  } catch (e) {}
})();
