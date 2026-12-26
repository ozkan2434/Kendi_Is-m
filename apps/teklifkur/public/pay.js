const C = JSON.parse(document.querySelector('#paycfg').textContent);
if (C.env === 'sandbox') Paddle.Environment.set('sandbox');
Paddle.Initialize({ token: C.token });
for (const b of document.querySelectorAll('[data-pay]')) b.addEventListener('click', () => {
  const p = C.prices[b.dataset.pay + '_monthly']; if (!p) { b.textContent = 'Fiyat tanımlı değil'; return; }
  Paddle.Checkout.open({ items: [{ priceId: p, quantity: 1 }], customer: { email: C.email }, customData: { org_id: C.org }, settings: { successUrl: C.back, locale: document.documentElement.lang } });
});
