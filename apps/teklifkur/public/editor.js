// Teklif düzenleyici. Buradaki toplamlar önizlemedir; kesin hesap sunucuda yapılır.
const F = document.querySelector('#qf'), D = JSON.parse(document.querySelector('#qd').textContent), body = document.querySelector('#rows'), T = D.t, loc = D.loc === 'tr' ? 'tr-TR' : 'en-GB';
const SYM = { TRY: '₺', USD: '$', EUR: '€', GBP: '£' };
const num = (s) => { s = String(s).trim().replace(/\s/g, ''); if (!s) return 0; const c = s.lastIndexOf(','), d = s.lastIndexOf('.'); if (c >= 0 && d >= 0) s = c > d ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, ''); else if (c >= 0) s = s.replace(',', '.'); else if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, ''); return Number(s); };
const show = (n, d = 2) => n.toLocaleString(loc, { minimumFractionDigits: d, maximumFractionDigits: Math.max(d, 4) }), money = (n, c) => SYM[c] + n.toLocaleString(loc, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const rate = (c) => (c === 'TRY' ? 1 : D.rates[c]), conv = (n, a, b) => (a === b ? n : rate(a) && rate(b) ? (n * rate(a)) / rate(b) : null);
const cur = () => F.currency.value, el = (t, p = {}, ...k) => { const e = Object.assign(document.createElement(t), p); e.append(...k); return e; };
const sel = (name, opts, v) => { const s = el('select', { name }); for (const [a, b] of opts) s.append(el('option', { value: a, textContent: b, selected: a == v })); s.setAttribute('aria-label', T[name] ?? name); return s; };
function add(i = {}) {
  const inp = (name, v, p = {}) => { const e = el('input', { name, value: v, autocomplete: 'off', ...p }); e.setAttribute('aria-label', T[name]); return e; }, dec = { inputMode: 'decimal', className: 'num' };
  const name = inp('name', i.name ?? '', { required: true, maxLength: 300, placeholder: T.namePh }); name.setAttribute('list', 'plist');
  const del = el('button', { type: 'button', className: 'iconbtn', innerHTML: D.trash }); del.setAttribute('aria-label', T.del);
  const td = (c, l, ...k) => { const x = el('td', { className: c }, ...k); if (l) x.dataset.l = l; return x; };
  const tr = el('tr', {}, td('c-name', T.name, name), td('c-n', T.qty, inp('qty', show(i.qty ?? 1, 0), dec)), td('c-n', T.unit, inp('unit', i.unit ?? 'adet', { maxLength: 20 })),
    td('c-cost', T.cost, el('div', { className: 'costcell' }, inp('cost', i.cost ? show(i.cost) : '', { ...dec, placeholder: '0,00' }), sel('cc', ['TRY', 'USD', 'EUR', 'GBP'].map((c) => [c, c]), i.cc ?? 'TRY'))),
    td('c-p', T.price, inp('price', i.price != null ? show(i.price) : '', { ...dec, required: true, placeholder: '0,00' })), td('c-s', T.vat, sel('vat', [[20, '%20'], [10, '%10'], [1, '%1'], [0, '%0']], i.vat ?? 20)), td('r num lt', T.sum, el('span', { textContent: '' })), td('', '', del));
  del.addEventListener('click', () => { tr.remove(); if (!body.children.length) add(); calc(); });
  name.addEventListener('change', () => { const p = D.products.find((x) => x.name === name.value); if (p) fill(tr, p); });
  body.append(tr); return tr;
}
const g = (tr, n) => tr.querySelector(`[name=${n}]`);
function fill(tr, p) { g(tr, 'unit').value = p.unit; g(tr, 'cost').value = show(p.cost); g(tr, 'cc').value = p.cc; g(tr, 'vat').value = p.vat; const c = conv(p.cost, p.cc, cur()); if (c != null) g(tr, 'price').value = show(Math.round(c * (1 + p.markup) * 100) / 100); calc(); }
const read = () => [...body.children].map((tr) => ({ name: g(tr, 'name').value, unit: g(tr, 'unit').value, qty: num(g(tr, 'qty').value), price: num(g(tr, 'price').value), cost: num(g(tr, 'cost').value), cc: g(tr, 'cc').value, vat: +g(tr, 'vat').value, tr }));
function calc() {
  const c = cur(), disc = num(F.discount.value) / 100; let sub = 0, vat = 0, cost = 0, has = false, miss = false;
  for (const i of read()) { const l = i.qty * i.price || 0; i.tr.querySelector('.lt span').textContent = money(l, c); sub += l; vat += (l * (1 - disc) * i.vat) / 100; if (i.cost) { has = true; const x = conv(i.cost * i.qty, i.cc, c); x == null ? (miss = true) : (cost += x); } }
  const net = sub * (1 - disc), set = (k, v) => (document.querySelector(`[data-s=${k}]`).textContent = v);
  set('sub', money(sub, c)); set('disc', disc ? '-' + money(sub * disc, c) : money(0, c)); set('vat', money(vat, c)); set('tot', money(net + vat, c));
  const m = document.querySelector('#mb'), p = net ? ((net - cost) / net) * 100 : 0; m.className = 'mbar' + (!has || miss ? '' : p < 0 ? ' low' : p < 10 ? ' warn' : '');
  m.textContent = miss ? T.noRate : !has ? T.noCost : `${T.margin}: ${D.loc === 'tr' ? '%' : ''}${p.toFixed(1).replace('.', D.loc === 'tr' ? ',' : '.')}${D.loc === 'tr' ? '' : '%'} (${money(net - cost, c)})`;
}
for (const p of D.products) document.querySelector('#plist').append(el('option', { value: p.name, label: p.code }));
(D.items.length ? D.items : [{}]).forEach(add); calc();
const nd = document.querySelector('#newcust'), sync = () => (nd.open = !F.customerId.value); F.customerId.addEventListener('change', sync); sync();
F.addEventListener('input', calc); document.querySelector('#addrow').addEventListener('click', () => g(add(), 'name').focus());
F.addEventListener('submit', () => { F.items.value = JSON.stringify(read().map(({ tr, ...i }) => i)); });
const pb = document.querySelector('#parse'), out = document.querySelector('#parsed');
pb?.addEventListener('click', async () => {
  const ta = document.querySelector('#reqtext'); if (!ta.value.trim()) return ta.focus();
  pb.disabled = true; out.textContent = T.working;
  try {
    const r = await fetch('/panel/teklif/ayikla', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: ta.value }) }), j = await r.json();
    if (!r.ok) throw new Error(j.error);
    if (!j.lines.length) { out.textContent = T.none; return; }
    for (const tr of [...body.children]) if (!g(tr, 'name').value.trim()) tr.remove();
    for (const l of j.lines) { const p = D.products.find((x) => x.id === l.productId), tr = add({ name: p ? p.name : l.name, qty: l.qty, unit: l.unit }); if (p) { fill(tr, p); g(tr, 'unit').value = l.unit; } }
    calc(); const u = j.lines.filter((l) => !l.productId).length; out.textContent = T.added.replace('{n}', j.lines.length) + (u ? ' ' + T.unmatched.replace('{u}', u) : '');
  } catch (e) { out.textContent = e.message; } finally { pb.disabled = false; }
});
