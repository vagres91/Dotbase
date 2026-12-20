// Açılış animasyonu: büyük yuvarlak küçülür → noktalar fırlar → çember çizilir → logo açılır.
(function () {
  const el = document.getElementById('splash');
  if (!el) return;
  // Yuvarlak ilk anda ekranın tamamını kaplasın
  const S = Math.min(Math.min(innerWidth, innerHeight) * .46, 420);
  el.style.setProperty('--big', Math.ceil(Math.hypot(innerWidth, innerHeight) / (S * .1276)) + 1);

  for (let i = 0; i < 12; i++) {
    const d = document.createElement('div');
    d.className = 'sp-dot';
    d.style.setProperty('--a', (i * 30) + 'deg');
    d.style.setProperty('--d', (i % 2 ? 30 : 0) + 'ms');
    el.appendChild(d);
  }

  let closed = false;
  const close = () => {
    if (closed) return; closed = true;
    el.classList.add('done');
    setTimeout(() => el.remove(), 350);
  };
  // Animasyon ~1.45 sn; sonra uygulama hazır olunca kapanır
  const minTime = new Promise(r => setTimeout(r, 1550));
  const loaded = new Promise(r => document.readyState === 'complete' ? r() : addEventListener('load', r));
  Promise.all([minTime, loaded]).then(close);
  el.addEventListener('click', close);   // tıklayınca atla
})();
