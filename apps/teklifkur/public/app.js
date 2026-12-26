const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
for (const b of $$('[data-theme-toggle]')) b.addEventListener('click', () => {
  const h = document.documentElement, dark = h.dataset.theme ? h.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme:dark)').matches;
  h.dataset.theme = dark ? 'light' : 'dark'; try { localStorage.setItem('tema', h.dataset.theme); } catch {}
});
$('[data-menu]')?.addEventListener('click', (e) => { const o = $('.side').classList.toggle('open'); e.currentTarget.setAttribute('aria-expanded', o); });
for (const b of $$('[data-copy]')) b.addEventListener('click', async () => {
  const t = b.textContent;
  try { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = b.dataset.done; } catch { prompt(t, b.dataset.copy); }
  setTimeout(() => (b.textContent = t), 1800);
});
// Yıkıcı işlemler iki tıklamayla: ilk tık düğmeyi onaya çevirir.
for (const b of $$('button[data-confirm]')) { let armed = false; const t = b.textContent; b.addEventListener('click', (e) => { if (armed) return; e.preventDefault(); armed = true; b.textContent = b.dataset.confirm; setTimeout(() => { armed = false; b.textContent = t; }, 4000); }); }
for (const f of $$('form')) f.addEventListener('submit', (e) => { if (e.defaultPrevented) return; for (const b of $$('button:not([name])', f)) setTimeout(() => (b.disabled = true)); });
addEventListener('pageshow', (e) => { if (e.persisted) for (const b of $$('button:disabled')) b.disabled = false; });
for (const s of $$('select[data-go]')) s.addEventListener('change', () => (location.href = s.value));
// WhatsApp bağlantısı açılırken teklif "gönderildi" olarak işlenir.
for (const a of $$('a[data-mark]')) a.addEventListener('click', () => { fetch(a.dataset.mark, { method: 'POST', keepalive: true }).then(() => setTimeout(() => location.reload(), 600)); });
// Açılış sayfasındaki kur denemesi
const demo = $('[data-kur]');
if (demo) {
  const loc = document.documentElement.lang === 'tr' ? 'tr-TR' : 'en-GB', r = $('input', demo), price = 100000, cost = 1800, base = 40;
  const tl = (n) => '₺' + Math.round(n).toLocaleString(loc), pc = (n) => (loc === 'tr-TR' ? '%' + n.toFixed(1).replace('.', ',') : n.toFixed(1) + '%');
  const draw = () => {
    const k = +r.value, c = cost * k, m = ((price - c) / price) * 100, m0 = ((price - cost * base) / price) * 100;
    $('[data-o=kur]', demo).textContent = '₺' + k.toLocaleString(loc, { minimumFractionDigits: 2 }); $('[data-o=cost]', demo).textContent = tl(c); $('[data-o=profit]', demo).textContent = tl(price - c);
    const b = $('[data-o=m]', demo); b.textContent = pc(m); b.classList.toggle('bad', m0 - m >= 3);
    const a = $('[data-o=alert]', demo), bad = m0 - m >= 3; a.className = 'flash ' + (bad ? 'err' : 'ok'); a.textContent = bad ? a.dataset.bad.replace('{p}', tl((price * k) / base)) : a.dataset.ok;
  };
  r.addEventListener('input', draw); draw();
}
const calc = $('[data-calc]');
if (calc) {
  const loc = document.documentElement.lang === 'tr' ? 'tr-TR' : 'en-GB';
  const n = (k) => { let s = $(`[name=${k}]`, calc).value.replace(/\s/g, ''); s = s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : /^\d{1,3}(\.\d{3})+$/.test(s) ? s.replace(/\./g, '') : s; return Number(s) || 0; };
  const go = () => {
    const c = n('cost') * n('rate'), m = Math.min(n('margin'), 99) / 100, p = c / (1 - m), nr = n('rate') * (1 + n('move') / 100), nm = p ? ((p - n('cost') * nr) / p) * 100 : 0;
    const tl = (x) => '₺' + x.toLocaleString(loc, { minimumFractionDigits: 2, maximumFractionDigits: 2 }), set = (k, v) => ($(`[data-o=${k}]`, calc).textContent = v);
    set('c', tl(c)); set('p', tl(p)); set('v', tl(p * 1.2)); set('nm', loc === 'tr-TR' ? '%' + nm.toFixed(1).replace('.', ',') : nm.toFixed(1) + '%'); set('np', tl((n('cost') * nr) / (1 - m)));
  };
  calc.addEventListener('input', go); go();
}
// Müşteri sayfası: bağlantı önizleme botları sayılmasın diye görüntüleme, sayfa 2 sn açık kalınca bildirilir.
const seen = $('[data-seen]'); if (seen) setTimeout(function f() { document.visibilityState === 'visible' ? fetch(seen.dataset.seen, { method: 'POST' }) : document.addEventListener('visibilitychange', f, { once: true }); }, 2000);
