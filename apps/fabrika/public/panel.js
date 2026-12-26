// Grafik ipucu: fare, dokunma ve klavye odağı aynı bilgiyi gösterir.
const bind = (root) => { for (const plot of root.querySelectorAll('.plot')) {
  const tip = plot.querySelector('.tip'), show = (e) => { const h = e.target.closest?.('.hit'); if (!h) return; tip.textContent = h.dataset.t; tip.hidden = false; const r = h.getBoundingClientRect(), p = plot.getBoundingClientRect(), w = tip.offsetWidth / 2; tip.style.left = Math.min(p.width - w, Math.max(w, r.left - p.left + r.width / 2)) + 'px'; };
  plot.addEventListener('pointerover', show); plot.addEventListener('focusin', show); plot.addEventListener('pointerleave', () => (tip.hidden = true)); plot.addEventListener('focusout', () => (tip.hidden = true));
} };
bind(document);
// Canlı bölümler 10 saniyede bir tazelenir; formlar ve açık ayrıntılar yerinde kalır.
const live = [...document.querySelectorAll('[data-live]')];
if (live.length) setInterval(async () => {
  if (document.visibilityState !== 'visible') return;
  try { const r = await fetch(location.href, { headers: { 'x-canli': '1' } }); if (!r.ok || r.redirected) return; const d = new DOMParser().parseFromString(await r.text(), 'text/html');
    for (const el of live) { const n = d.querySelector(`[data-live="${el.dataset.live}"]`); if (n && n.innerHTML !== el.innerHTML && !el.contains(document.activeElement)) { el.innerHTML = n.innerHTML; bind(el); } } } catch {}
}, 10_000);
