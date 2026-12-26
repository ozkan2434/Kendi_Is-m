import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate, openDb, type Db } from '../../../packages/core/db.ts';
import { hmac } from '../../../packages/core/crypto.ts';
import { backup, restore } from '../../../packages/core/backup.ts';
import { migrations } from '../src/schema.ts';
import { readConfig, type Config } from '../src/config.ts';
import { createApp } from '../src/app.ts';
import { marginBps, parseNum, reprice, totals, type Item } from '../src/money.ts';
import { parseTcmb, refreshRates } from '../src/services/rates.ts';
import { parseLines } from '../src/services/draft.ts';
import { expireQuotes, recheckMargins } from '../src/services/quotes.ts';
import { flushMail } from '../src/services/mail.ts';
import { purgeDemos } from '../src/services/demo.ts';

const U = 'http://localhost:4100';
let db: Db, cfg: Config, app: ReturnType<typeof createApp>;
// TEST_DATABASE_URL verilirse aynı testler gerçek PostgreSQL üzerinde çalışır.
before(async () => {
  db = await openDb({ url: process.env.TEST_DATABASE_URL }); await migrate(db, migrations);
  cfg = { ...readConfig({}), internalToken: 'ic-anahtar', trustProxy: true, bank: { iban: 'TR00 TEST', name: 'Test', holder: 'Test Ltd' }, paddle: { clientToken: 'x', webhookSecret: 'gizli', env: 'sandbox', prices: { ekip_monthly: 'pri_ekip', firma_monthly: 'pri_firma' } } };
  app = createApp(db, cfg);
});
after(() => db.close());

let ips = 0;
class Client {
  ip = `10.0.0.${++ips}`;
  jar = new Map<string, string>();
  async req(path: string, init: RequestInit = {}) {
    const h = new Headers(init.headers); if (this.jar.size) h.set('cookie', [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ')); if (init.method === 'POST' && !h.has('origin')) h.set('origin', U); h.set('user-agent', 'test'); h.set('x-forwarded-for', this.ip);
    const r = await app.request(U + path, { ...init, headers: h, redirect: 'manual' });
    for (const c of r.headers.getSetCookie()) { const [k, v] = c.split(';')[0]!.split('='); /max-age=0/i.test(c) ? this.jar.delete(k!) : this.jar.set(k!, v!); }
    return r;
  }
  post(path: string, f: Record<string, string> = {}, h: Record<string, string> = {}) { return this.req(path, { method: 'POST', body: new URLSearchParams(f), headers: { 'content-type': 'application/x-www-form-urlencoded', ...h } }); }
  async text(path: string) { return (await this.req(path)).text(); }
}
let n = 0;
async function account() { const c = new Client(), email = `k${++n}-${Date.now()}@ornek.test`; const r = await c.post('/kayit', { name: 'Ada', company: `Firma ${n}`, email, password: 'uzun-bir-sifre-1', kosul: '1' }); assert.equal(r.status, 303); assert.equal(r.headers.get('location'), '/panel'); const org = (await db.one('SELECT m.org_id AS id, u.id AS uid FROM memberships m JOIN users u ON u.id=m.user_id WHERE u.email=$1', [email]))!; return { c, email, org: org.id as string, uid: org.uid as string }; }
const item = (o: object = {}) => ({ name: 'Kamera', unit: 'adet', qty: 2, price: 1000, cost: 18, cc: 'USD', vat: 20, ...o });
const day = (d: number) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);
async function quote(a: Awaited<ReturnType<typeof account>>, o: Record<string, string> = {}, items: object[] = [item()]) { const r = await a.c.post('/panel/teklif/yeni', { newName: 'Müşteri <b>', newPhone: '0555 000 00 00', title: 'İş', currency: 'TRY', validUntil: day(5), discount: '0', lang: 'tr', items: JSON.stringify(items), ...o }); assert.equal(r.status, 303); return r.headers.get('location')!.split('/').at(-1)!; }
const tok = async (id: string) => (await db.one('SELECT public_token AS t FROM quotes WHERE id=$1', [id]))!.t as string;
const st = async (id: string) => (await db.one('SELECT status AS s FROM quotes WHERE id=$1', [id]))!.s as string;

test('para: Türkçe ve İngilizce sayı biçimleri', () => { for (const [a, b] of [['1.234,56', 1234.56], ['1,234.56', 1234.56], ['1.500', 1500], ['1.5', 1.5], ['12,5', 12.5], ['', 0], ['₺ 99', 99]] as const) assert.equal(parseNum(a), b, a); assert.ok(Number.isNaN(parseNum('12abc'))); });
test('para: toplam, KDV ve indirim kuruş hassasiyetinde', () => { const i: Item[] = [{ name: 'a', unit: 'adet', qty: 3, price: 3333, cost: 0, cost_currency: 'TRY', vat_rate: 20 }, { name: 'b', unit: 'm', qty: 1.5, price: 1001, cost: 0, cost_currency: 'TRY', vat_rate: 10 }]; assert.deepEqual(totals(i, 1000), { subtotal: 11501, discount: 1150, vat: 1935, total: 12286 }); });
test('marj: kur artınca düşer, yeniden fiyatlama eski oranı korur', () => { const i: Item[] = [{ name: 'a', unit: 'adet', qty: 1, price: 10000000, cost: 180000, cost_currency: 'USD', vat_rate: 20 }]; assert.equal(marginBps(i, 0, 'TRY', { USD: 40 }), 2800); assert.equal(marginBps(i, 0, 'TRY', { USD: 44 }), 2080); const r = reprice(i, 'TRY', { USD: 40 }, { USD: 44 }); assert.equal(r[0]!.price, 11000000); assert.equal(marginBps(r, 0, 'TRY', { USD: 44 }), 2800); assert.equal(marginBps(i, 0, 'TRY', {}), null); });
const XML = `<?xml version="1.0"?><Tarih_Date Tarih="25.12.2026" Date="12/25/2026"><Currency CrossOrder="0" Kod="USD" CurrencyCode="USD"><Unit>1</Unit><ForexBuying>40.1</ForexBuying><ForexSelling>40.2000</ForexSelling></Currency><Currency CrossOrder="9" Kod="EUR" CurrencyCode="EUR"><Unit>1</Unit><ForexSelling>47.5</ForexSelling></Currency><Currency Kod="JPY" CurrencyCode="JPY"><Unit>100</Unit><ForexSelling>27</ForexSelling></Currency></Tarih_Date>`;
test('kur: TCMB biçimi okunur, bozuk yanıt reddedilir', async () => { assert.deepEqual(parseTcmb(XML), { day: '2026-12-25', rates: { USD: 40.2, EUR: 47.5 } }); assert.throws(() => parseTcmb('<html>bakım</html>')); await refreshRates(db, (async () => new Response(XML)) as any); assert.equal((await db.one(`SELECT rate FROM rates WHERE currency='USD'`))!.rate, 40.2); await assert.rejects(refreshRates(db, (async () => new Response('', { status: 503 })) as any)); });
test('ayıklama: miktar, birim ve katalog eşleşmesi', () => { const p = [{ id: '1', code: 'KMR-4', name: '4 MP IP kamera' }, { id: '2', code: '', name: 'CAT6 kablo' }]; const r = parseLines('24 adet IP kamera\n900 metre CAT6 kablo\nkayıt cihazı: 2 adet\n- KMR-4 3 adet', p); assert.deepEqual(r.map((x) => [x.qty, x.unit, x.productId]), [[24, 'adet', '1'], [900, 'metre', '2'], [2, 'adet', null], [3, 'adet', '1']]); });

test('üyelik: giriş, hatalı şifre, kilitlenme, çıkış', async () => {
  const a = await account(), c = new Client();
  assert.equal((await c.post('/giris', { email: a.email, password: 'yanlis-sifre-1' })).status, 400);
  assert.equal((await c.post('/giris', { email: a.email, password: 'uzun-bir-sifre-1' })).status, 303);
  assert.equal((await c.req('/panel')).status, 200); await c.post('/cikis'); assert.equal((await c.req('/panel')).headers.get('location'), '/giris');
  await db.q(`UPDATE users SET locked_until=now()+interval '5 minutes' WHERE id=$1`, [a.uid]); assert.equal((await c.post('/giris', { email: a.email, password: 'uzun-bir-sifre-1' })).status, 400);
  assert.equal((await new Client().post('/kayit', { name: 'x', company: 'y', email: a.email, password: 'uzun-bir-sifre-1', kosul: '1' })).status, 409);
  assert.equal((await new Client().post('/kayit', { name: 'x', company: 'y', email: 'yeni@ornek.test', password: 'kisa', kosul: '1' })).status, 400);
});
test('güvenlik: başka kaynaktan gelen yazma isteği reddedilir, başlıklar yerinde', async () => { const a = await account(); assert.equal((await a.c.post('/panel/musteriler', { name: 'x' }, { origin: 'https://kotu.example' })).status, 403); const r = await a.c.req('/'); assert.match(r.headers.get('content-security-policy')!, /script-src 'self'/); assert.equal(r.headers.get('x-frame-options'), 'DENY'); });

test('akış: hazırla → gönder → görüntüle → onayla', async () => {
  const a = await account(); await a.c.post('/panel/ayarlar/kur', { r_USD: '40' }); const id = await quote(a);
  assert.equal((await new Client().req(`/t/${await tok(id)}`)).status, 404, 'taslak dışarıya kapalı');
  await a.c.post(`/panel/teklif/${id}/gonder?k=baglanti`); assert.equal(await st(id), 'sent');
  const t = await tok(id), m = new Client(), page = await m.text(`/t/${t}`);
  assert.match(page, /Müşteri &lt;b&gt;/); assert.ok(!page.includes('<b>\n') && !/maliyet|marj/i.test(page), 'maliyet müşteriye sızmaz'); assert.equal(await st(id), 'sent', 'sayfa isteği tek başına görüntüleme sayılmaz');
  await a.c.post(`/t/${t}/goruldu`); assert.equal(await st(id), 'sent', 'kendi bakışı sayılmaz'); await m.post(`/t/${t}/goruldu`); assert.equal(await st(id), 'viewed');
  await m.post(`/t/${t}/yanit`, { d: 'kabul', name: 'Eda' }); assert.equal(await st(id), 'viewed', 'onay kutusu zorunlu');
  await a.c.post(`/t/${t}/yanit`, { d: 'kabul', name: 'Ada Kendi', agreed: '1' }); assert.equal(await st(id), 'viewed', 'satıcı kendi adına onaylayamaz');
  await m.post(`/t/${t}/yanit`, { d: 'kabul', name: 'Eda Test', agreed: '1' }); assert.equal(await st(id), 'accepted');
  const e = (await db.one('SELECT evidence AS e FROM quotes WHERE id=$1', [id]))!.e; assert.equal(e.name, 'Eda Test'); assert.match(e.hash, /^[0-9a-f]{64}$/);
  await m.post(`/t/${t}/yanit`, { d: 'ret' }); assert.equal(await st(id), 'accepted', 'karar değiştirilemez');
  const pdf = await m.req(`/t/${t}/pdf`); assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');
  assert.match(await a.c.text(`/panel/teklif/${id}`), /Onay kaydı/);
});
test('kur uyarısı: marj düşünce uyarır, güncel kurla yenilenir, eski bağlantı yenisine yönlendirir', async () => {
  const a = await account(); await a.c.post('/panel/ayarlar/kur', { r_USD: '40' }); const id = await quote(a); await a.c.post(`/panel/teklif/${id}/gonder?k=baglanti`);
  assert.equal((await db.one('SELECT sent_margin_bps AS m FROM quotes WHERE id=$1', [id]))!.m, 2800);
  await a.c.post('/panel/ayarlar/kur', { r_USD: '44' }); const q = (await db.one('SELECT now_margin_bps AS m, margin_alert AS a FROM quotes WHERE id=$1', [id]))!; assert.deepEqual([q.m, q.a], [2080, true]);
  assert.match(await a.c.text('/panel'), /Güncel kurla yenile/); assert.equal((await recheckMargins(db, a.org)).length, 0, 'aynı uyarı tekrarlanmaz');
  const r = (await a.c.post(`/panel/teklif/${id}/revize`, { mode: 'kur' })).headers.get('location')!.split('/').at(-1)!; assert.equal((await db.one('SELECT price FROM quote_items WHERE quote_id=$1', [r]))!.price, 110000);
  await a.c.post(`/panel/teklif/${r}/gonder?k=baglanti`); assert.equal(await st(id), 'superseded'); assert.match(await new Client().text(`/t/${await tok(id)}`), new RegExp(await tok(r)));
  await new Client().post(`/t/${await tok(id)}/yanit`, { d: 'kabul', name: 'Eda Test', agreed: '1' }); assert.equal(await st(id), 'superseded', 'eski fiyat onaylanamaz');
});
test('süre: geçerliliği dolan teklif kapanır ve onaylanamaz', async () => { const a = await account(), id = await quote(a, {}, [item({ cost: 0 })]); await a.c.post(`/panel/teklif/${id}/gonder?k=baglanti`); await db.q('UPDATE quotes SET valid_until=$2 WHERE id=$1', [id, day(-3)]); await new Client().post(`/t/${await tok(id)}/yanit`, { d: 'kabul', name: 'Eda Test', agreed: '1' }); assert.equal(await st(id), 'sent'); await expireQuotes(db); assert.equal(await st(id), 'expired'); });
test('kiracı ayrımı: başka firmanın kaydına ne okuma ne yazma', async () => {
  const a = await account(), b = await account(), id = await quote(a), cust = (await db.one('SELECT customer_id AS c FROM quotes WHERE id=$1', [id]))!.c;
  assert.equal((await b.c.req(`/panel/teklif/${id}`)).status, 404); assert.equal((await b.c.req(`/panel/teklif/${id}/pdf`)).status, 404);
  for (const p of ['sil', 'gonder?k=baglanti', 'revize', 'kopyala', 'ertele']) await b.c.post(`/panel/teklif/${id}/${p}`); assert.equal(await st(id), 'draft'); assert.equal((await db.one('SELECT snooze_until AS s FROM quotes WHERE id=$1', [id]))!.s, null);
  await b.c.post('/panel/musteriler', { id: cust, name: 'Ele geçirildi' }); assert.notEqual((await db.one('SELECT name FROM customers WHERE id=$1', [cust]))!.name, 'Ele geçirildi');
  const r = await b.c.post('/panel/teklif/yeni', { customerId: cust, currency: 'TRY', validUntil: day(5), discount: '0', items: JSON.stringify([item()]) }); assert.equal(r.headers.get('location'), '/panel');
});
test('roller: izleyici yazamaz, satışçı ayar değiştiremez', async () => { const a = await account(), id = await quote(a); await db.q(`UPDATE memberships SET role='viewer' WHERE user_id=$1`, [a.uid]); await a.c.post(`/panel/teklif/${id}/sil`); assert.equal(await st(id), 'draft'); await db.q(`UPDATE memberships SET role='sales' WHERE user_id=$1`, [a.uid]); await a.c.post('/panel/ayarlar', { name: 'Yeni ad' }); assert.notEqual((await db.one('SELECT name FROM orgs WHERE id=$1', [a.org]))!.name, 'Yeni ad'); });
test('ekip: davet bağlantısı tek kullanımlık, koltuk sınırı uygulanır', async () => { const a = await account(), h = await (await a.c.post('/panel/ekip', { email: `uye${Date.now()}@ornek.test`, role: 'sales' })).text(), t = /davet\?t=([\w-]+)/.exec(h)![1]!; const m = new Client(); assert.equal((await m.post('/davet', { t, name: 'Üye', password: 'uzun-bir-sifre-2' })).status, 303); assert.equal((await m.req('/panel')).status, 200); assert.equal((await new Client().post('/davet', { t, name: 'X', password: 'uzun-bir-sifre-2' })).status, 400); await db.q(`UPDATE orgs SET plan='tek' WHERE id=$1`, [a.org]); await a.c.post('/panel/ekip', { email: 'fazla@ornek.test', role: 'sales' }); assert.equal((await db.one(`SELECT count(*)::int AS n FROM tokens WHERE email='fazla@ornek.test'`))!.n, 0); });

test('abonelik: deneme bitince yazma durur, okuma sürer; havale onayı açar ve iki kez işlenmez', async () => {
  const a = await account(), id = await quote(a); await db.q(`UPDATE orgs SET trial_ends_at=now()-interval '1 day' WHERE id=$1`, [a.org]);
  await a.c.post(`/panel/teklif/${id}/gonder?k=baglanti`); assert.equal(await st(id), 'draft'); assert.equal((await a.c.req(`/panel/teklif/${id}`)).status, 200);
  await a.c.post('/panel/paket/havale', { plan: 'ekip', period: 'yearly' }); const o = (await db.one(`SELECT * FROM orders WHERE org_id=$1`, [a.org]))!; assert.equal(o.total, 1188000); assert.match(await a.c.text('/panel/paket'), new RegExp(o.ref));
  const x = new Client(); assert.equal((await x.req(`/internal/orders/${o.id}/confirm`, { method: 'POST' })).status, 401);
  const h = { authorization: 'Bearer ic-anahtar' }; assert.equal((await x.req(`/internal/orders/${o.id}/confirm`, { method: 'POST', headers: h })).status, 200); const e1 = (await db.one('SELECT period_end AS e FROM orgs WHERE id=$1', [a.org]))!.e;
  assert.equal((await x.req(`/internal/orders/${o.id}/confirm`, { method: 'POST', headers: h })).status, 409); assert.equal(+(await db.one('SELECT period_end AS e FROM orgs WHERE id=$1', [a.org]))!.e, +e1);
  const m: any = await (await x.req('/internal/metrics', { headers: h })).json(); assert.equal(m.revenue.mrr, 82500); assert.equal(m.customers.subs, 1);
  await a.c.post(`/panel/teklif/${id}/gonder?k=baglanti`); assert.equal(await st(id), 'sent');
});
test('Paddle: imza doğrulanır, olay bir kez işlenir', async () => {
  const a = await account(), send = (ev: object, bad = false) => { const raw = JSON.stringify(ev), ts = Math.floor(Date.now() / 1000); return app.request(U + '/kanca/paddle', { method: 'POST', body: raw, headers: { 'paddle-signature': `ts=${ts};h1=${hmac(bad ? 'yanlis' : 'gizli', `${ts}:${raw}`)}` } }); };
  const sub = { event_id: `evt_${a.org}`, event_type: 'subscription.activated', data: { id: 'sub_1', status: 'active', custom_data: { org_id: a.org }, items: [{ price: { id: 'pri_firma' } }], current_billing_period: { ends_at: new Date(Date.now() + 30 * 864e5).toISOString() } } };
  assert.equal((await send(sub, true)).status, 401); assert.deepEqual(await (await send(sub)).json(), { sonuc: 'işlendi' }); assert.deepEqual(await (await send(sub)).json(), { sonuc: 'tekrar' });
  const o = (await db.one('SELECT plan,plan_status FROM orgs WHERE id=$1', [a.org]))!; assert.deepEqual([o.plan, o.plan_status], ['firma', 'active']);
  await send({ event_id: `evt2_${a.org}`, event_type: 'transaction.completed', data: { id: `txn_${a.org}`, custom_data: { org_id: a.org }, currency_code: 'TRY', items: [{ price: { id: 'pri_firma' } }], details: { totals: { total: '238800', tax: '39800' } } } }); assert.equal((await db.one(`SELECT net FROM orders WHERE provider_ref=$1`, [`txn_${a.org}`]))!.net, 199000);
});
test('API: anahtar gerekli, oluşturma ve okuma çalışır, iptal edilen anahtar kapanır', async () => {
  const a = await account(); await db.q(`UPDATE orgs SET plan='firma' WHERE id=$1`, [a.org]); const key = /data-copy="(tk_[\w-]+)"/.exec(await (await a.c.post('/panel/api', { name: 'ERP' })).text())![1]!, h = { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, x = new Client();
  assert.equal((await x.req('/api/v1/quotes')).status, 401); const cu: any = await (await x.req('/api/v1/customers', { method: 'POST', headers: h, body: JSON.stringify({ name: 'API müşterisi' }) })).json();
  const r = await x.req('/api/v1/quotes', { method: 'POST', headers: h, body: JSON.stringify({ customer_id: cu.id, valid_until: day(3), items: [{ name: 'A', qty: 2, price: 5000 }] }) }), q: any = await r.json(); assert.equal(r.status, 201); assert.equal(q.total, 12000);
  assert.equal((await x.req('/api/v1/quotes', { method: 'POST', headers: h, body: '{bozuk' })).status, 400); await db.q('UPDATE api_keys SET revoked_at=now() WHERE org_id=$1', [a.org]); assert.equal((await x.req('/api/v1/quotes', { headers: h })).status, 401);
});
test('demo: tek tıkla dolu alan açar, ölçülere girmez, süresi dolunca silinir', async () => { const c = new Client(), before: any = await (await c.req('/internal/metrics', { headers: { authorization: 'Bearer ic-anahtar' } })).json(); assert.equal((await c.post('/demo')).status, 303); const h = await c.text('/panel'); assert.match(h, /Deneme alanındasınız/); assert.match(h, /Güncel kurla yenile/); const m: any = await (await c.req('/internal/metrics', { headers: { authorization: 'Bearer ic-anahtar' } })).json(); assert.equal(m.customers.orgs, before.customers.orgs); await db.q(`UPDATE orgs SET created_at=now()-interval '2 days' WHERE is_demo`); assert.ok(await purgeDemos(db)); assert.equal((await db.one('SELECT count(*)::int AS n FROM orgs WHERE is_demo'))!.n, 0); });
test('e-posta: SMTP yokken hiçbir ileti gönderilmiş sayılmaz', async () => { assert.equal(await flushMail(db, cfg), 0); assert.equal((await db.one(`SELECT count(*)::int AS n FROM emails WHERE status='sent'`))!.n, 0); });
test('site: sayfalar açılır, site haritası ve SEO alanları eksiksiz', async () => { const c = new Client(), map = await c.text('/sitemap.xml'), urls = [...map.matchAll(/<loc>([^<]+)/g)].map((m) => m[1]!); assert.ok(urls.length >= 10); for (const u of urls) { const r = await c.req(u.slice(U.length) || '/'), h = await r.text(); assert.equal(r.status, 200, u); assert.equal((h.match(/<h1/g) ?? []).length, 1, `tek h1: ${u}`); assert.match(h, /<meta name="description" content="[^"]{40,}/, u); assert.match(h, /rel="canonical"/, u); assert.ok(!/undefined|\[object/.test(h), u); } });
test('panel: tüm sayfalar iki dilde açılır', async () => { const a = await account(), id = await quote(a); for (const l of ['tr', 'en']) { await db.q('UPDATE users SET locale=$2 WHERE id=$1', [a.uid, l]); for (const p of ['', '/teklifler', '/teklif/yeni', `/teklif/${id}`, `/teklif/${id}/duzenle`, '/musteriler', '/urunler', '/ayarlar', '/paket', '/destek', '/disa-aktar/teklifler.csv']) { const r = await a.c.req('/panel' + p), h = await r.text(); assert.equal(r.status, 200, l + p); assert.ok(!/undefined|\[object|NaN/.test(h), l + p); } } });
test('CSV: formül enjeksiyonu etkisizleştirilir', async () => { const a = await account(); await a.c.post('/panel/musteriler', { name: '=HYPERLINK("http://x")' }); assert.match(await a.c.text('/panel/disa-aktar/musteriler.csv'), /"'=HYPERLINK/); });
test('yedek: alınır, boş veritabanına eksiksiz döner, dolu olana yazmaz', { skip: !!process.env.TEST_DATABASE_URL }, async () => { const { file } = await backup(db, mkdtempSync(join(tmpdir(), 'yedek-')), 'teklifkur'); const d2 = await openDb({}); await migrate(d2, migrations); await restore(d2, file); for (const t of ['orgs', 'users', 'quotes', 'quote_items', 'quote_events', 'orders', 'audit_logs']) assert.deepEqual((await d2.one(`SELECT count(*)::int AS n FROM ${t}`))!.n, (await db.one(`SELECT count(*)::int AS n FROM ${t}`))!.n, t); await d2.q(`INSERT INTO audit_logs(action) VALUES('sonra')`); await assert.rejects(restore(d2, file), /dolu/); await d2.close(); });
