import { Hono, type Context } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { bodyLimit } from 'hono/body-limit';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Db, Row } from '../../../packages/core/db.ts';
import { clientIp, log, originCheck, RateLimiter, secureHeaders } from '../../../packages/core/http.ts';
import { hmac, safeEqual, sha256, token } from '../../../packages/core/crypto.ts';
import { backup } from '../../../packages/core/backup.ts';
import { ROOT } from '../../../packages/core/env.ts';
import type { Config } from './config.ts';
import * as A from './services/auth.ts';
import * as Q from './services/quotes.ts';
import * as B from './services/billing.ts';
import * as S from './views/site.ts';
import * as V from './views/app.ts';
import { quotePage } from './views/public.ts';
import { canWrite, planOf } from './services/plans.ts';
import { currentRates } from './services/rates.ts';
import { mailReady, queueMail } from './services/mail.ts';
import { metrics } from './services/metrics.ts';
import { createDemo } from './services/demo.ts';
import { aiLines, parseLines } from './services/draft.ts';
import { fmt, parseNum, toMinor, type Item } from './money.ts';
import { fdate, quotePdf } from './pdf.ts';
import { POSTS } from './content.ts';
import type { Loc } from './views/layout.ts';

type Env = { Variables: { auth: A.Auth | null } };
type C = Context<Env>;
type Msg = { kind: 'ok' | 'err'; text: string } | null;
const { UserError } = A;
const PUB = join(dirname(fileURLToPath(import.meta.url)), '..', 'public'), FONT = join(ROOT, 'node_modules/@fontsource-variable');
const MIME: Record<string, string> = { '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const files = new Map(readdirSync(PUB).map((f) => [f, readFileSync(join(PUB, f))] as const));
const fonts = new Map<string, Buffer>(([['is-latin', 'instrument-sans/files/instrument-sans-latin-wght-normal'], ['is-ext', 'instrument-sans/files/instrument-sans-latin-ext-wght-normal'], ['bg-latin', 'bricolage-grotesque/files/bricolage-grotesque-latin-wght-normal'], ['bg-ext', 'bricolage-grotesque/files/bricolage-grotesque-latin-ext-wght-normal']] as const).map(([n, p]) => [`${n}.woff2`, readFileSync(join(FONT, `${p}.woff2`))] as const));
const s = (v: unknown, max = 200) => (typeof v === 'string' ? v : '').trim().slice(0, max);
const body = async (c: Context<any>): Promise<any> => (await c.req.json().catch(() => null)) ?? {};
const clamp = (v: unknown, lo: number, hi: number, d: number) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };

export function createApp(db: Db, cfg: Config) {
  const app = new Hono<Env>(), lim = new RateLimiter(), https = cfg.appUrl.startsWith('https://');
  const CK = https ? '__Host-tk' : 'tk', ip = (c: C) => clientIp(c, cfg.trustProxy), ua = (c: C) => c.req.header('user-agent') ?? '';
  const limit = (key: string, n: number, ms: number) => { if (!lim.check(key, n, ms)) throw new UserError('Çok fazla deneme yapıldı. Biraz bekleyip yeniden deneyin.', 'Too many attempts. Wait a little and try again.', 429); };
  const setSession = (c: C, t: string) => setCookie(c, CK, t, { httpOnly: true, secure: https, sameSite: 'Lax', path: '/', maxAge: 14 * 86400 });
  const loc = (c: C): Loc => c.get('auth') ? (c.get('auth')!.user.locale === 'en' ? 'en' : 'tr') : c.req.query('dil') === 'en' ? 'en' : 'tr';
  // İşlem sonucu iletisi imzalı kısa ömürlü çerezle taşınır; adres çubuğundan sahte ileti gösterilemez.
  const say = (c: C, to: string, text: string, kind: 'ok' | 'err' = 'ok') => { const b = Buffer.from(JSON.stringify({ kind, text })).toString('base64url'); setCookie(c, 'ileti', `${b}.${hmac(cfg.secret, b)}`, { httpOnly: true, secure: https, sameSite: 'Lax', path: '/', maxAge: 30 }); return c.redirect(to, 303); };
  const heard = (c: C): Msg => { const v = getCookie(c, 'ileti'); if (!v) return null; deleteCookie(c, 'ileti', { path: '/', secure: https }); const [b, m] = v.split('.'); return b && m && safeEqual(hmac(cfg.secret, b), m) ? JSON.parse(Buffer.from(b, 'base64url').toString()) : null; };
  const form = async (c: C) => (await c.req.parseBody()) as Record<string, string>;

  app.use(async (c, next) => { const pay = cfg.paddle && c.req.path === '/panel/paket'; return secureHeaders({ https, ...(pay ? { script: ['https://cdn.paddle.com'], frame: ['https://*.paddle.com'], connect: ['https://*.paddle.com'], style: ["'unsafe-inline'", 'https://cdn.paddle.com'] } : {}) })(c, next); });
  app.use(bodyLimit({ maxSize: 1024 * 1024 }));
  app.use(originCheck(cfg.appUrl, (p) => p.startsWith('/api/') || p.startsWith('/internal/') || p.startsWith('/kanca/')));
  app.get('/s/:f', (c) => { const f = files.get(c.req.param('f')); return f ? c.body(f as any, 200, { 'Content-Type': MIME[extname(c.req.param('f'))] ?? 'application/octet-stream', 'Cache-Control': https ? 'public, max-age=31536000, immutable' : 'no-cache' }) : c.notFound(); });
  app.get('/f/:f', (c) => { const f = fonts.get(c.req.param('f')); return f ? c.body(f as any, 200, { 'Content-Type': 'font/woff2', 'Cache-Control': 'public, max-age=31536000' }) : c.notFound(); });
  app.get('/saglik', async (c) => { await db.one('SELECT 1'); return c.json({ ok: true }); });
  app.use(async (c, next) => { c.set('auth', await A.readSession(db, getCookie(c, CK))); await next(); if (c.res.headers.get('content-type')?.startsWith('text/html')) c.res.headers.set('Cache-Control', 'no-store'); });

  // ——— Site ———
  const src = (c: C) => { const r = c.req.header('referer'); let h = s(c.req.query('utm_source'), 40); if (!h && r) try { const u = new URL(r); if (u.origin !== new URL(cfg.appUrl).origin) h = u.hostname; } catch {} return h; };
  const track = (c: C) => { if (/bot|crawl|spider|slurp|preview|headless|monitor/i.test(ua(c)) || !ua(c)) return; const v = hmac(cfg.secret, `${new Date().toISOString().slice(0, 10)}|${ip(c)}|${ua(c)}`).slice(0, 20); db.q(`INSERT INTO events(name,path,source,visitor) VALUES('page',$1,$2,$3)`, [c.req.path.slice(0, 200), src(c), v]).catch(() => {}); };
  const view = (fn: (x: any) => any, l: Loc) => (c: C) => { track(c); return c.html(fn({ cfg, loc: l, authed: !!c.get('auth') })); };
  for (const [k, f] of [['home', S.home], ['price', S.pricing], ['calc', S.calculator], ['priv', S.privacy], ['terms', S.terms]] as const) { app.get(S.U[k][0], view(f, 'tr')); app.get(S.U[k][1], view(f, 'en')); }
  for (const i of [0, 1] as const) app.get(S.U.contact[i], (c) => { track(c); return c.html(S.contact({ cfg, loc: i ? 'en' : 'tr', authed: !!c.get('auth') }, heard(c))); });
  app.get('/yazilar', view(S.blog, 'tr'));
  app.get('/yazilar/:slug', (c) => { const p = POSTS.find((x) => x.slug === c.req.param('slug')); if (!p) return c.notFound(); track(c); return c.html(S.post({ cfg, loc: 'tr', authed: !!c.get('auth') }, p)); });
  app.get('/robots.txt', (c) => c.text(`User-agent: *\nDisallow: /panel\nDisallow: /t/\nDisallow: /internal\nSitemap: ${cfg.appUrl}/sitemap.xml\n`));
  app.get('/sitemap.xml', (c) => { const keys = (Object.keys(S.U) as (keyof typeof S.U)[]).filter((k) => cfg.company.name || !['priv', 'terms'].includes(k)); return c.body(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${[...keys.flatMap((k) => S.U[k]), '/yazilar', ...POSTS.map((p) => `/yazilar/${p.slug}`)].map((p) => `<url><loc>${cfg.appUrl}${p}</loc></url>`).join('')}</urlset>`, 200, { 'Content-Type': 'application/xml' }); });
  app.post('/iletisim', async (c) => {
    limit(`iletisim:${ip(c)}`, 5, 36e5);
    const f = await form(c), l = f.dil === 'en' ? 'en' : 'tr', L = S.mkL(l), back = S.U.contact[l === 'en' ? 1 : 0], email = s(f.email).toLowerCase();
    if (f.web) return c.redirect(back, 303);
    if (!A.emailOk(email) || !s(f.subject) || !s(f.body, 4000)) return say(c, back, L('E-posta, konu ve mesaj alanlarını doldurun.', 'Fill in email, subject and message.'), 'err');
    const t = (await db.one(`INSERT INTO tickets(email,kind,subject) VALUES($1,'iletisim',$2) RETURNING id`, [email, s(f.subject, 150)]))!;
    await db.q('INSERT INTO ticket_messages(ticket_id,author,body) VALUES($1,$2,$3)', [t.id, email, s(f.body, 4000)]);
    if (cfg.supportEmail) await queueMail(db, { to: cfg.supportEmail, replyTo: email, subject: `[İletişim] ${s(f.subject, 150)}`, body: s(f.body, 4000) });
    return say(c, back, L('Mesajınızı aldık. Yazdığınız adrese dönüş yapacağız.', 'We received your message and will reply to your address.'));
  });
  app.get('/ayril', async (c) => { const e = s(c.req.query('e')).toLowerCase(); if (safeEqual(hmac(cfg.secret, 'ayril:' + e), s(c.req.query('k'), 100))) await db.q('UPDATE leads SET unsubscribed_at=now() WHERE email=$1', [e]); return c.html(V.authPage(cfg, 'tr', { kind: 'bilgi', title: 'Listeden çıkarıldınız' })); });

  // ——— Üyelik ———
  const authErr = (c: C, l: Loc, kind: 'giris' | 'kayit' | 'unuttum' | 'yenile', e: unknown, v: Record<string, string>) => { if (!(e instanceof UserError)) throw e; return c.html(V.authPage(cfg, l, { kind, v, t: v.t, msg: { kind: 'err', text: l === 'en' ? e.en : e.tr } }), e.status); };
  app.get('/giris', (c) => c.get('auth') ? c.redirect('/panel') : c.html(V.authPage(cfg, loc(c), { kind: 'giris', msg: heard(c) })));
  app.get('/kayit', (c) => c.html(V.authPage(cfg, loc(c), { kind: 'kayit', v: { source: src(c) } })));
  app.get('/sifremi-unuttum', (c) => c.html(V.authPage(cfg, loc(c), { kind: 'unuttum' })));
  app.get('/sifre-yenile', (c) => c.html(V.authPage(cfg, loc(c), { kind: 'yenile', t: s(c.req.query('t')) })));
  app.post('/kayit', async (c) => { const f = await form(c), l = f.dil === 'en' ? 'en' : 'tr';
    try { limit(`kayit:${ip(c)}`, 10, 36e5); if (!f.kosul) throw new UserError('Devam etmek için kullanım koşullarını kabul edin.', 'Accept the terms to continue.');
      const r = await A.signup(db, cfg, { name: s(f.name), company: s(f.company), email: s(f.email), password: String(f.password ?? ''), locale: l, source: s(f.source), ip: ip(c), ua: ua(c) });
      if (f.izin) await db.q(`INSERT INTO leads(email,name,source,consent_text) VALUES($1,$2,'kayit','Kullanım ipuçları ve yenilikler için e-posta alabilirim.') ON CONFLICT(email) DO NOTHING`, [s(f.email).toLowerCase(), s(f.name)]);
      setSession(c, r.session); return c.redirect('/panel', 303);
    } catch (e) { return authErr(c, l, 'kayit', e, f); } });
  app.post('/giris', async (c) => { const f = await form(c), l = f.dil === 'en' ? 'en' : 'tr';
    try { limit(`giris:${ip(c)}`, 20, 9e5); setSession(c, await A.login(db, s(f.email), String(f.password ?? ''), ip(c), ua(c))); return c.redirect('/panel', 303); } catch (e) { return authErr(c, l, 'giris', e, f); } });
  app.post('/cikis', async (c) => { const t = getCookie(c, CK); if (t) await A.logout(db, t); deleteCookie(c, CK, { path: '/', secure: https }); return c.redirect('/', 303); });
  app.post('/sifremi-unuttum', async (c) => { const f = await form(c), l = f.dil === 'en' ? 'en' : 'tr', L = S.mkL(l); try { limit(`sifre:${ip(c)}`, 5, 36e5); } catch (e) { return authErr(c, l, 'unuttum', e, f); }
    await A.requestReset(db, cfg, s(f.email)); return c.html(V.authPage(cfg, l, { kind: 'unuttum', msg: mailReady(cfg) ? { kind: 'ok', text: L('Bu adrese kayıtlı bir hesap varsa yenileme bağlantısı birazdan ulaşır.', 'If an account exists for this address, a reset link is on its way.') } : { kind: 'err', text: L('E-posta gönderimi henüz bağlı değil. İletişim sayfasından bize yazın.', 'Email is not connected yet. Please use the contact page.') } })); });
  app.post('/sifre-yenile', async (c) => { const f = await form(c), l = f.dil === 'en' ? 'en' : 'tr'; try { limit(`yenile:${ip(c)}`, 10, 36e5); await A.resetPassword(db, s(f.t), String(f.password ?? '')); return say(c, '/giris', S.mkL(l)('Şifreniz yenilendi. Giriş yapabilirsiniz.', 'Password updated. You can log in.')); } catch (e) { return authErr(c, l, 'yenile', e, f); } });
  app.get('/dogrula', async (c) => { try { await A.verifyEmail(db, s(c.req.query('t'))); return c.html(V.authPage(cfg, loc(c), { kind: 'bilgi', title: S.mkL(loc(c))('E-posta adresiniz doğrulandı', 'Email verified') })); } catch (e) { if (!(e instanceof UserError)) throw e; return c.html(V.authPage(cfg, loc(c), { kind: 'bilgi', title: S.mkL(loc(c))('Bağlantı geçersiz', 'Invalid link'), msg: { kind: 'err', text: loc(c) === 'en' ? e.en : e.tr } }), 400); } });
  const davet = async (c: C, t: string, err?: string) => { const inv = await A.peekInvite(db, t); return inv ? c.html(V.authPage(cfg, 'tr', { kind: 'davet', t, inv, msg: err ? { kind: 'err', text: err } : null })) : c.html(V.authPage(cfg, 'tr', { kind: 'bilgi', title: 'Davet geçersiz', msg: { kind: 'err', text: 'Davetin süresi dolmuş veya kullanılmış. Yöneticinizden yenisini isteyin.' } }), 400); };
  app.get('/davet', (c) => davet(c, s(c.req.query('t'))));
  app.post('/davet', async (c) => { const f = await form(c); try { limit(`davet:${ip(c)}`, 10, 36e5); setSession(c, await A.acceptInvite(db, s(f.t), s(f.name), String(f.password ?? ''), ip(c), ua(c))); return c.redirect('/panel', 303); } catch (e) { if (!(e instanceof UserError)) throw e; return davet(c, s(f.t), e.tr); } });
  app.post('/demo', async (c) => { limit(`demo:${ip(c)}`, 5, 36e5); const f = await form(c); setSession(c, await createDemo(db, f.dil === 'en' ? 'en' : 'tr', ip(c), ua(c))); await db.q(`INSERT INTO events(name,visitor) VALUES('demo',$1)`, [token(6)]); return c.redirect('/panel', 303); });

  // ——— Müşterinin gördüğü teklif ———
  const ownView = (c: C, q: Row) => c.get('auth')?.org.id === q.org_id;
  app.get('/t/:tok', async (c) => { const q = await Q.publicQuote(db, c.req.param('tok')); if (!q) return c.notFound(); return c.html(quotePage(cfg, q, await Q.getItems(db, q.id), { own: ownView(c, q), err: heard(c)?.text })); });
  app.get('/t/:tok/pdf', async (c) => { limit(`pdf:${ip(c)}`, 60, 36e5); const q = await Q.publicQuote(db, c.req.param('tok')); if (!q) return c.notFound(); return c.body(await quotePdf(q, await Q.getItems(db, q.id), q.org) as any, 200, { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${q.number}.pdf"`, 'Cache-Control': 'no-store' }); });
  app.post('/t/:tok/goruldu', async (c) => { const q = await Q.publicQuote(db, c.req.param('tok')); if (q && !ownView(c, q) && lim.check(`gor:${q.id}:${ip(c)}`, 1, 10 * 60_000)) await Q.recordView(db, c.req.param('tok')); return c.body(null, 204); });
  app.post('/t/:tok/yanit', async (c) => {
    const tok = c.req.param('tok'), f = await form(c);
    try {
      limit(`yanit:${ip(c)}`, 20, 36e5);
      const q0 = await Q.publicQuote(db, tok); if (!q0) return c.notFound();
      if (ownView(c, q0)) throw new UserError('Kendi teklifinizi müşteri adına yanıtlayamazsınız.', 'You cannot answer your own quote.', 403);
      const q = await Q.decide(db, tok, { accept: f.d === 'kabul', name: s(f.name), role: s(f.role), reason: s(f.reason, 1000), ip: ip(c), ua: ua(c), agreed: f.agreed === '1' });
      const o = await db.one('SELECT email, email_verified_at FROM users WHERE id=$1', [q.owner_id]);
      if (o?.email_verified_at && !q.org.is_demo) await queueMail(db, { orgId: q.org_id, to: o.email, subject: f.d === 'kabul' ? `${q.customer} teklifi onayladı: ${fmt(q.total, q.currency)}` : `${q.customer} teklifi reddetti`, body: `${q.number}${q.title ? ` (${q.title})` : ''}\n${f.d === 'kabul' ? `Onaylayan: ${s(f.name)}` : `Neden: ${s(f.reason, 1000) || 'yazılmadı'}`}\n\n${cfg.appUrl}/panel/teklif/${q.id}` });
      return c.redirect(`/t/${tok}`, 303);
    } catch (e) { if (!(e instanceof UserError)) throw e; return say(c, `/t/${tok}`, e.tr, 'err'); }
  });

  // ——— Panel ———
  const P = new Hono<Env>();
  P.use(async (c, next) => { if (!c.get('auth')) return c.req.method === 'GET' ? c.redirect('/giris') : c.text('Oturum gerekli', 401); await next(); });
  const me = (c: C) => c.get('auth')!, pp = (c: C): V.P => ({ cfg, a: me(c), loc: loc(c), msg: heard(c) });
  const need = (c: C, r: A.Role, write = true) => { const a = me(c); if (!A.atLeast(a.role, r)) throw new UserError('Bu işlem için yetkiniz yok.', 'You do not have permission for this.', 403); if (write && !canWrite(a.org as any)) throw new UserError('Deneme süreniz veya paketiniz sona erdi. Devam etmek için bir paket seçin.', 'Your trial or plan has ended. Choose a plan to continue.', 402); return a; };
  const noDemo = (a: A.Auth) => { if (a.org.is_demo) throw new UserError('Deneme alanında bu işlem kapalı.', 'Not available in the demo workspace.', 403); };
  const L = (c: C) => S.mkL(loc(c));

  P.get('/', async (c) => { const o = me(c).org.id;
    const k = (await db.one(`SELECT count(*) FILTER (WHERE status IN ('sent','viewed'))::int AS open_n, count(*) FILTER (WHERE margin_alert)::int AS alerts, count(*) FILTER (WHERE status='accepted' AND decided_at>now()-interval '90 days')::int AS won,
      count(*) FILTER (WHERE status IN ('accepted','declined','expired') AND COALESCE(decided_at,updated_at)>now()-interval '90 days')::int AS decided, count(*)::int AS n FROM quotes WHERE org_id=$1`, [o]))!;
    k.open_sum = await db.q(`SELECT currency, sum(total) AS s FROM quotes WHERE org_id=$1 AND status IN ('sent','viewed') GROUP BY currency ORDER BY 1`, [o]);
    return c.html(V.dashboard(pp(c), { k, fu: await Q.followups(db, o), recent: await listQ(o, '', '', 1, 8), rates: await currentRates(db, o), first: k.n === 0 })); });
  const listQ = (org: string, st: string, q: string, page: number, n: number, step = n) => db.q(`SELECT q.id,q.number,q.revision,q.title,q.status,q.total,q.currency,q.now_margin_bps,q.margin_alert,c.name AS customer FROM quotes q JOIN customers c ON c.id=q.customer_id
    WHERE q.org_id=$1 AND ($2='' OR q.status=$2) AND ($2<>'' OR q.status<>'superseded') AND ($3='' OR strpos(lower(c.name||' '||q.number||' '||q.title), lower($3))>0) ORDER BY q.created_at DESC LIMIT $4 OFFSET $5`, [org, st, q, n, (page - 1) * step]);
  P.get('/teklifler', async (c) => { const f = { s: s(c.req.query('s'), 12), q: s(c.req.query('q'), 80), page: clamp(c.req.query('p') ?? 1, 1, 1e4, 1), more: false }, r = await listQ(me(c).org.id, f.s, f.q, f.page, 31, 30); f.more = r.length > 30; return c.html(V.quoteList(pp(c), r.slice(0, 30), f)); });
  const openEditor = async (c: C, q?: Row, items: Item[] = []) => { const o = me(c).org.id; return c.html(V.editor(pp(c), { q, items, ai: cfg.ai.enabled, customerId: s(c.req.query('m')), rates: (await currentRates(db, o)).rates, customers: await db.q('SELECT id,name FROM customers WHERE org_id=$1 AND NOT archived ORDER BY name LIMIT 2000', [o]), products: await db.q('SELECT * FROM products WHERE org_id=$1 AND NOT archived ORDER BY name LIMIT 2000', [o]) })); };
  P.get('/teklif/yeni', (c) => { need(c, 'sales'); return openEditor(c); });
  P.get('/teklif/:id/duzenle', async (c) => { need(c, 'sales'); const q = await Q.getQuote(db, me(c).org.id, c.req.param('id')); return q.status === 'draft' ? openEditor(c, q, await Q.getItems(db, q.id) as Item[]) : c.redirect(`/panel/teklif/${q.id}`); });
  const save = async (c: C, id?: string) => {
    const a = need(c, 'sales'), f = await form(c); let raw: any[]; try { raw = JSON.parse(f.items || '[]'); if (!Array.isArray(raw)) throw 0; } catch { throw new UserError('Kalemler okunamadı. Tarayıcınızda JavaScript açık olmalı.', 'Could not read the lines. JavaScript must be on.'); }
    const items = raw.map((x): Item => ({ name: s(x?.name, 300), unit: s(x?.unit, 20), qty: Number(x?.qty), price: Math.round(Number(x?.price) * 100), cost: Math.round(Number(x?.cost || 0) * 100), cost_currency: s(x?.cc, 3), vat_rate: Number(x?.vat) }));
    let cid = s(f.customerId); const input = { customerId: cid, title: s(f.title), currency: s(f.currency, 3), validUntil: s(f.validUntil, 10), discountBps: Math.round(parseNum(f.discount) * 100), notes: s(f.notes, 4000), terms: s(f.terms, 8000), lang: s(f.lang, 2), items };
    if (!cid) { if (!s(f.newName)) throw new UserError('Bir müşteri seçin veya yeni müşterinin adını yazın.', 'Choose a customer or enter a new name.'); Q.validate({ ...input, customerId: '00000000-0000-4000-8000-000000000000' }); if (s(f.newEmail) && !A.emailOk(s(f.newEmail))) throw new UserError('Müşterinin e-posta adresi hatalı.', 'Invalid customer email.');
      cid = (await db.one('INSERT INTO customers(org_id,name,contact,phone,email) VALUES($1,$2,$3,$4,$5) RETURNING id', [a.org.id, s(f.newName, 150), s(f.newContact, 100), s(f.newPhone, 30), s(f.newEmail)]))!.id; }
    const qid = await Q.saveQuote(db, a.org, a.user.id, { ...input, customerId: cid }, id);
    return say(c, `/panel/teklif/${qid}`, L(c)('Teklif kaydedildi. Şimdi müşterinize gönderebilirsiniz.', 'Quote saved. You can send it now.'));
  };
  P.post('/teklif/yeni', (c) => save(c)); P.post('/teklif/:id/duzenle', (c) => save(c, c.req.param('id')));
  P.post('/teklif/ayikla', async (c) => { const a = need(c, 'sales'), b = await body(c), text = s(b.text, 5000), prods = await db.q('SELECT id,code,name,unit FROM products WHERE org_id=$1 AND NOT archived LIMIT 2000', [a.org.id]);
    if (cfg.ai.enabled && !a.org.is_demo && lim.check(`ai:${a.org.id}`, cfg.ai.dailyLimit, 864e5)) try { return c.json({ lines: await aiLines(cfg, text, prods), ai: true }); } catch (e: any) { log('warn', 'yapay zekâ ayıklaması başarısız, kural tabanlı yola geçildi', { err: e.message }); }
    return c.json({ lines: parseLines(text, prods), ai: false }); });
  P.get('/teklif/:id', async (c) => { const a = me(c), q = await Q.getQuote(db, a.org.id, c.req.param('id')); const ev = await db.q(`SELECT kind, actor, at, meta->>'n' AS n FROM quote_events WHERE quote_id=$1 ORDER BY at DESC, id DESC LIMIT 60`, [q.id]);
    const seen = ev.filter((e) => e.kind === 'viewed'), list = ev.filter((e) => e.kind !== 'viewed' || e === seen[0]).map((e) => ({ ...e, n: e.kind === 'viewed' ? q.view_count : 0 }));
    return c.html(V.quoteDetail(pp(c), q, await Q.getItems(db, q.id) as Item[], list, { mail: mailReady(cfg), draftRev: (await db.one(`SELECT id FROM quotes WHERE parent_id=$1 AND status='draft'`, [q.id]))?.id })); });
  P.get('/teklif/:id/pdf', async (c) => { const a = me(c), q = await Q.getQuote(db, a.org.id, c.req.param('id')); return c.body(await quotePdf(q, await Q.getItems(db, q.id) as Item[], a.org) as any, 200, { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${q.number}.pdf"`, 'Cache-Control': 'no-store' }); });
  P.post('/teklif/:id/gonder', async (c) => { const a = need(c, 'sales'), id = c.req.param('id'), k = s(c.req.query('k'), 12), q = await Q.getQuote(db, a.org.id, id), url = `${cfg.appUrl}/t/${q.public_token}`;
    if (k === 'eposta') { noDemo(a); if (!mailReady(cfg)) throw new UserError('E-posta sunucusu bağlı değil.', 'Email is not connected.', 409); if (!a.user.email_verified_at) throw new UserError('Önce kendi e-posta adresinizi doğrulayın.', 'Verify your own email first.', 403); if (!A.emailOk(q.customer_email)) throw new UserError('Müşterinin e-posta adresi yok.', 'The customer has no email address.'); limit(`eposta:${a.org.id}`, 100, 864e5); }
    await Q.markSent(db, a.org.id, id, a.user.name, k);
    if (k === 'eposta') await queueMail(db, { orgId: a.org.id, to: q.customer_email, replyTo: a.org.email || a.user.email, subject: q.lang === 'en' ? `${a.org.name}: quotation ${q.number}` : `${a.org.name}: ${q.number} numaralı teklifimiz`, body: q.lang === 'en' ? `Hello${q.contact ? ' ' + q.contact : ''},\n\nYou can view, download and accept our quote here:\n${url}\n\nValid until: ${fdate(q.valid_until, 'en')}\n\n${a.user.name}\n${a.org.name}` : `Merhaba${q.contact ? ' ' + q.contact : ''},\n\nTeklifimizi buradan inceleyebilir, indirebilir ve onaylayabilirsiniz:\n${url}\n\nGeçerlilik: ${fdate(q.valid_until)}\n\n${a.user.name}\n${a.org.name}` });
    await A.audit(db, { org: a.org.id, user: a.user.id, action: 'teklif.gonderildi', target: `${q.number} (${k})`, ip: ip(c) });
    return k === 'whatsapp' ? c.body(null, 204) : say(c, `/panel/teklif/${id}`, k === 'eposta' ? L(c)('Teklif e-posta kuyruğuna alındı.', 'The quote is queued for email.') : L(c)('Bağlantı hazır. Kopyalayıp müşterinize gönderin.', 'The link is ready. Copy it and send it to your customer.')); });
  P.post('/teklif/:id/revize', async (c) => { const a = need(c, 'sales'), m = (await form(c)).mode === 'kur' ? 'kur' as const : 'kopya' as const, id = await Q.revise(db, a.org, c.req.param('id'), a.user.name, m); return say(c, `/panel/teklif/${id}`, m === 'kur' ? L(c)('Dövizli kalemler bugünkü kurla yeniden fiyatlandı. Kontrol edip gönderin; müşteri eski bağlantıda yeni teklife yönlendirilir.', 'Foreign-currency lines were repriced at today’s rate. Check and send; the old link will point to the new quote.') : L(c)('Revizyon taslağı hazır.', 'Draft revision is ready.')); });
  P.post('/teklif/:id/ertele', async (c) => { const a = need(c, 'sales', false); await db.q('UPDATE quotes SET snooze_until=current_date+2 WHERE id::text=$1 AND org_id=$2', [c.req.param('id'), a.org.id]); return c.redirect('/panel', 303); });
  P.post('/teklif/:id/kopyala', async (c) => { const a = need(c, 'sales'), q = await Q.getQuote(db, a.org.id, c.req.param('id')); const id = await Q.saveQuote(db, a.org, a.user.id, { customerId: q.customer_id, title: q.title, currency: q.currency, validUntil: new Date(Date.now() + a.org.valid_days * 864e5).toISOString().slice(0, 10), discountBps: q.discount_bps, notes: q.notes, terms: q.terms, lang: q.lang, items: await Q.getItems(db, q.id) as Item[] }); return say(c, `/panel/teklif/${id}/duzenle`, L(c)('Kopya oluşturuldu.', 'Copy created.')); });
  P.post('/teklif/:id/sil', async (c) => { const a = need(c, 'sales'), r = await db.one(`DELETE FROM quotes WHERE id::text=$1 AND org_id=$2 AND status='draft' RETURNING number`, [c.req.param('id'), a.org.id]); if (!r) throw new UserError('Yalnızca taslak silinebilir.', 'Only drafts can be deleted.', 409); await A.audit(db, { org: a.org.id, user: a.user.id, action: 'teklif.silindi', target: r.number, ip: ip(c) }); return say(c, '/panel/teklifler', L(c)('Taslak silindi.', 'Draft deleted.')); });

  P.get('/musteriler', async (c) => { const o = me(c).org.id, d = s(c.req.query('d')); return c.html(V.customers(pp(c), await db.q(`SELECT c.*, count(q.id) FILTER (WHERE q.status NOT IN ('draft','superseded'))::int AS n, count(q.id) FILTER (WHERE q.status='accepted')::int AS won FROM customers c LEFT JOIN quotes q ON q.customer_id=c.id WHERE c.org_id=$1 AND NOT c.archived GROUP BY c.id ORDER BY c.name LIMIT 1000`, [o]), d ? await db.one('SELECT * FROM customers WHERE id::text=$1 AND org_id=$2', [d, o]) : undefined)); });
  P.post('/musteriler', async (c) => { const a = need(c, 'sales'), f = await form(c); if (!s(f.name)) throw new UserError('Müşteri adını yazın.', 'Enter a name.'); if (s(f.email) && !A.emailOk(s(f.email))) throw new UserError('E-posta adresi hatalı.', 'Invalid email.');
    const v = [a.org.id, s(f.name, 150), s(f.contact, 100), s(f.phone, 30), s(f.email), s(f.tax_no, 20), s(f.address, 400)];
    if (f.id) await db.q('UPDATE customers SET name=$2,contact=$3,phone=$4,email=$5,tax_no=$6,address=$7 WHERE org_id=$1 AND id::text=$8', [...v, f.id]); else await db.q('INSERT INTO customers(org_id,name,contact,phone,email,tax_no,address) VALUES($1,$2,$3,$4,$5,$6,$7)', v);
    return say(c, '/panel/musteriler', L(c)('Müşteri kaydedildi.', 'Customer saved.')); });
  P.post('/musteriler/:id/arsiv', async (c) => { const a = need(c, 'sales'); await db.q('UPDATE customers SET archived=true WHERE id::text=$1 AND org_id=$2', [c.req.param('id'), a.org.id]); return say(c, '/panel/musteriler', L(c)('Müşteri listeden kaldırıldı; teklifleri duruyor.', 'Customer removed; quotes are kept.')); });
  P.get('/urunler', async (c) => { const o = me(c).org.id, d = s(c.req.query('d')); return c.html(V.products(pp(c), await db.q('SELECT * FROM products WHERE org_id=$1 AND NOT archived ORDER BY name LIMIT 2000', [o]), d ? await db.one('SELECT * FROM products WHERE id::text=$1 AND org_id=$2', [d, o]) : undefined)); });
  const prod = (org: string, f: Record<string, string>, line = '') => { const cost = toMinor(f.cost), mk = Math.round(parseNum(f.markup) * 100), cur = s(f.cost_currency, 3).toUpperCase() || 'TRY', vat = f.vat_rate === undefined ? 20 : Number(f.vat_rate); if (!s(f.name)) throw new UserError(`${line}Ürün adını yazın.`, `${line}Enter a name.`); if (!(cost >= 0 && cost < 9e12)) throw new UserError(`${line}Maliyet hatalı.`, `${line}Invalid cost.`); if (!(mk >= 0 && mk <= 100000)) throw new UserError(`${line}Kâr yüzdesi hatalı.`, `${line}Invalid markup.`); if (!['TRY', 'USD', 'EUR', 'GBP'].includes(cur)) throw new UserError(`${line}Para birimi TRY, USD, EUR veya GBP olmalı.`, `${line}Currency must be TRY, USD, EUR or GBP.`); if (![0, 1, 10, 20].includes(vat)) throw new UserError(`${line}KDV oranı hatalı.`, `${line}Invalid VAT.`); return [org, s(f.code, 40), s(f.name), s(f.unit, 20) || 'adet', cost, cur, mk, vat]; };
  const INS = 'INSERT INTO products(org_id,code,name,unit,cost,cost_currency,markup_bps,vat_rate) VALUES($1,$2,$3,$4,$5,$6,$7,$8)';
  P.post('/urunler', async (c) => { const a = need(c, 'sales'), f = await form(c), v = prod(a.org.id, f); if (f.id) await db.q('UPDATE products SET code=$2,name=$3,unit=$4,cost=$5,cost_currency=$6,markup_bps=$7,vat_rate=$8 WHERE org_id=$1 AND id::text=$9', [...v, f.id]); else await db.q(INS, v); return say(c, '/panel/urunler', L(c)('Ürün kaydedildi.', 'Product saved.')); });
  P.post('/urunler/toplu', async (c) => { const a = need(c, 'sales'), rows = s((await form(c)).rows, 200_000).split(/\r?\n/).filter((x) => x.trim()); if (rows.length > 500) throw new UserError('Bir seferde en fazla 500 satır eklenebilir.', 'Up to 500 rows at a time.');
    const vals = rows.map((r, i) => { const p = r.split(r.includes('\t') ? '\t' : ';'); if (p.length < 4) throw new UserError(`${i + 1}. satırda en az 4 sütun olmalı.`, `Row ${i + 1} needs at least 4 columns.`); return prod(a.org.id, { code: p[0]!, name: p[1]!, unit: p[2]!, cost: p[3]!, cost_currency: (p[4] ?? 'TRY').trim(), markup: p[5] ?? '25' }, `${i + 1}. satır: `); });
    await db.tx(async (t) => { for (const v of vals) await t.q(INS, v); }); return say(c, '/panel/urunler', L(c)(`${vals.length} ürün eklendi.`, `${vals.length} products added.`)); });
  P.post('/urunler/:id/arsiv', async (c) => { const a = need(c, 'sales'); await db.q('UPDATE products SET archived=true WHERE id::text=$1 AND org_id=$2', [c.req.param('id'), a.org.id]); return say(c, '/panel/urunler', L(c)('Ürün kaldırıldı.', 'Product removed.')); });

  const setPage = async (c: C, x: { newKey?: string; inviteUrl?: string } = {}) => { const o = me(c).org.id; return c.html(V.settings(pp(c), { ...x, rates: await currentRates(db, o), members: await db.q('SELECT u.id,u.name,u.email,m.role FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.org_id=$1 ORDER BY m.created_at', [o]), keys: await db.q('SELECT * FROM api_keys WHERE org_id=$1 AND revoked_at IS NULL ORDER BY created_at', [o]), audit: await db.q('SELECT a.*, u.name FROM audit_logs a LEFT JOIN users u ON u.id=a.user_id WHERE a.org_id=$1 ORDER BY a.at DESC LIMIT 50', [o]) })); };
  P.get('/ayarlar', (c) => setPage(c));
  P.post('/ayarlar', async (c) => { const a = need(c, 'admin', false); noDemo(a); const f = await form(c); if (!s(f.name)) throw new UserError('Firma unvanı boş olamaz.', 'Company name is required.');
    await db.q('UPDATE orgs SET name=$2,email=$3,phone=$4,address=$5,tax_no=$6,tax_office=$7,iban=$8,quote_prefix=$9,valid_days=$10,followup_days=$11,margin_alert_bps=$12,default_terms=$13 WHERE id=$1', [a.org.id, s(f.name, 150), s(f.email), s(f.phone, 30), s(f.address, 400), s(f.tax_no, 20), s(f.tax_office, 60), s(f.iban, 40), s(f.quote_prefix, 8).toUpperCase().replace(/[^A-Z0-9]/g, '') || 'TKF', clamp(f.valid_days, 1, 180, 7), clamp(f.followup_days, 1, 30, 2), clamp(parseNum(f.margin_alert) * 100, 10, 5000, 300), s(f.default_terms, 8000)]);
    await A.audit(db, { org: a.org.id, user: a.user.id, action: 'ayarlar.degisti', ip: ip(c) }); await Q.recheckMargins(db, a.org.id); return say(c, '/panel/ayarlar', L(c)('Ayarlar kaydedildi.', 'Settings saved.')); });
  P.post('/ayarlar/kur', async (c) => { const a = need(c, 'sales'), f = await form(c), v = ['USD', 'EUR', 'GBP'].map((k) => [k, parseNum(f[`r_${k}`])] as const); if (v.some(([, r]) => !(r >= 0 && r < 1e6))) throw new UserError('Kur değeri hatalı.', 'Invalid rate.');
    for (const [k, r] of v) r > 0 ? await db.q('INSERT INTO org_rates(org_id,currency,rate) VALUES($1,$2,$3) ON CONFLICT(org_id,currency) DO UPDATE SET rate=excluded.rate, updated_at=now()', [a.org.id, k, r]) : await db.q('DELETE FROM org_rates WHERE org_id=$1 AND currency=$2', [a.org.id, k]);
    await A.audit(db, { org: a.org.id, user: a.user.id, action: 'kur.degisti', target: v.map(([k, r]) => `${k}=${r || 'TCMB'}`).join(' '), ip: ip(c) }); const n = (await Q.recheckMargins(db, a.org.id)).length;
    return say(c, '/panel/ayarlar#kur', n ? L(c)(`Kurlar kaydedildi. ${n} teklifin kârı eşiğin altına düştü; Bugün ekranında görebilirsiniz.`, `Rates saved. ${n} quotes fell below your threshold; see Today.`) : L(c)('Kurlar kaydedildi, açık teklifler yeniden hesaplandı.', 'Rates saved and open quotes recalculated.')); });
  P.post('/ekip', async (c) => { const a = need(c, 'admin'); noDemo(a); limit(`ekip:${a.org.id}`, 20, 864e5); const f = await form(c); return setPage(c, { inviteUrl: await A.invite(db, cfg, a, s(f.email), s(f.role) as A.Role, planOf(a.org as any).seats) }); });
  P.post('/ekip/:id/cikar', async (c) => { const a = need(c, 'admin', false), id = c.req.param('id'); if (id === a.user.id) throw new UserError('Kendinizi çıkaramazsınız.', 'You cannot remove yourself.'); await db.tx(async (t) => { const r = await t.one(`DELETE FROM memberships WHERE org_id=$1 AND user_id::text=$2 AND role<>'owner' RETURNING user_id`, [a.org.id, id]); if (r) { await t.q('DELETE FROM sessions WHERE user_id=$1 AND org_id=$2', [r.user_id, a.org.id]); await A.audit(t, { org: a.org.id, user: a.user.id, action: 'ekip.cikarildi', target: id, ip: ip(c) }); } }); return say(c, '/panel/ayarlar', L(c)('Kullanıcı ekipten çıkarıldı.', 'User removed.')); });
  P.post('/dogrulama', async (c) => { const a = me(c); noDemo(a); limit(`dogrula:${a.user.id}`, 3, 36e5); await A.sendVerify(db, cfg, a.user.id, a.user.email, a.user.locale); return mailReady(cfg) ? say(c, '/panel/ayarlar', L(c)('Doğrulama bağlantısı gönderiliyor.', 'Verification link is on its way.')) : say(c, '/panel/ayarlar', L(c)('E-posta sunucusu henüz bağlı değil; bağlantı bağlanınca gönderilecek.', 'Email is not connected yet.'), 'err'); });
  P.post('/api', async (c) => { const a = need(c, 'admin'); noDemo(a); if (!planOf(a.org as any).api) throw new UserError('API erişimi Firma paketinde bulunur.', 'API access is part of the Firma plan.', 402); const k = 'tk_' + token(30); await db.q('INSERT INTO api_keys(org_id,name,hash,prefix) VALUES($1,$2,$3,$4)', [a.org.id, s((await form(c)).name, 60) || 'Anahtar', sha256(k), k.slice(0, 9)]); await A.audit(db, { org: a.org.id, user: a.user.id, action: 'api.anahtar_acildi', ip: ip(c) }); return setPage(c, { newKey: k }); });
  P.post('/api/:id/iptal', async (c) => { const a = need(c, 'admin', false); await db.q('UPDATE api_keys SET revoked_at=now() WHERE id::text=$1 AND org_id=$2', [c.req.param('id'), a.org.id]); await A.audit(db, { org: a.org.id, user: a.user.id, action: 'api.anahtar_iptal', ip: ip(c) }); return say(c, '/panel/ayarlar', L(c)('Anahtar iptal edildi.', 'Key revoked.')); });
  P.get('/paket', async (c) => { const o = me(c).org.id, orders = await db.q('SELECT * FROM orders WHERE org_id=$1 ORDER BY created_at DESC LIMIT 24', [o]); return c.html(V.billing(pp(c), { orders: me(c).role === 'owner' ? orders : [], pending: me(c).role === 'owner' ? orders.find((x) => x.status === 'pending' && x.method === 'havale') : undefined, n: (await db.one(`SELECT count(*)::int AS n FROM quotes WHERE org_id=$1 AND revision=0 AND created_at>=date_trunc('month',now())`, [o]))!.n })); });
  P.post('/paket/havale', async (c) => { const a = need(c, 'owner', false); noDemo(a); const f = await form(c); await B.createTransferOrder(db, cfg, a.org, a.user.id, s(f.plan), s(f.period)); return c.redirect('/panel/paket', 303); });
  P.get('/destek', async (c) => { const list = await db.q('SELECT * FROM tickets WHERE org_id=$1 ORDER BY created_at DESC LIMIT 30', [me(c).org.id]); for (const t of list) t.msgs = await db.q('SELECT * FROM ticket_messages WHERE ticket_id=$1 ORDER BY id', [t.id]); return c.html(V.support(pp(c), list)); });
  P.post('/destek', async (c) => { const a = me(c); noDemo(a); limit(`destek:${a.org.id}`, 10, 36e5); const f = await form(c); if (!s(f.subject) || !s(f.body, 4000)) throw new UserError('Konu ve mesaj yazın.', 'Enter a subject and message.'); const t = (await db.one('INSERT INTO tickets(org_id,email,kind,subject) VALUES($1,$2,$3,$4) RETURNING id', [a.org.id, a.user.email, ['destek', 'oneri', 'hata'].includes(f.kind!) ? f.kind : 'destek', s(f.subject, 150)]))!; await db.q('INSERT INTO ticket_messages(ticket_id,author,body) VALUES($1,$2,$3)', [t.id, a.user.name, s(f.body, 4000)]); if (cfg.supportEmail) await queueMail(db, { to: cfg.supportEmail, replyTo: a.user.email, subject: `[Destek] ${s(f.subject, 150)}`, body: s(f.body, 4000) }); return say(c, '/panel/destek', L(c)('Mesajınız ulaştı. Yanıt bu sayfada görünecek.', 'Message received. The reply will appear here.')); });
  // CSV: Excel formül enjeksiyonuna karşı = + - @ ile başlayan hücreler tırnaklanır.
  const cell = (v: unknown) => { let x = v instanceof Date ? v.toISOString() : String(v ?? ''); if (/^[=+\-@\t\r]/.test(x) && !/^-?\d+([.,]\d+)?$/.test(x)) x = "'" + x; return `"${x.replace(/"/g, '""')}"`; };
  P.get('/disa-aktar/:f', async (c) => { const o = me(c).org.id, f = c.req.param('f'); let rows: Row[];
    if (f === 'teklifler.csv') rows = (await db.q(`SELECT q.number,q.revision,c.name AS musteri,q.title,q.status,q.currency,q.subtotal,q.discount,q.vat,q.total,q.valid_until::text AS valid_until,q.sent_at,q.decided_at,q.sent_margin_bps,q.now_margin_bps FROM quotes q JOIN customers c ON c.id=q.customer_id WHERE q.org_id=$1 ORDER BY q.created_at`, [o])).map((r) => { const d = (n: number) => (n / 100).toFixed(2).replace('.', ','); return { numara: r.number, revizyon: r.revision, musteri: r.musteri, is: r.title, durum: r.status, para_birimi: r.currency, ara_toplam: d(r.subtotal), indirim: d(r.discount), kdv: d(r.vat), toplam: d(r.total), gecerlilik: r.valid_until, gonderim: r.sent_at, sonuc: r.decided_at, marj_gonderimde: r.sent_margin_bps == null ? '' : d(r.sent_margin_bps), marj_guncel: r.now_margin_bps == null ? '' : d(r.now_margin_bps) }; });
    else if (f === 'musteriler.csv') rows = await db.q('SELECT name AS ad,contact AS yetkili,phone AS telefon,email AS eposta,tax_no AS vergi_no,address AS adres FROM customers WHERE org_id=$1 AND NOT archived ORDER BY name', [o]); else return c.notFound();
    await A.audit(db, { org: o, user: me(c).user.id, action: 'disa_aktarim', target: f, ip: ip(c) });
    return c.body('\ufeff' + (rows.length ? [Object.keys(rows[0]!).join(';'), ...rows.map((r) => Object.values(r).map(cell).join(';'))].join('\r\n') : ''), 200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${f}"` }); });
  app.route('/panel', P);

  // ——— Genel API ———
  app.get('/api/v1', (c) => c.json({ ad: 'TeklifPusula API', surum: 1, kimlik: 'Authorization: Bearer tk_…', tutarlar: 'kuruş (tamsayı)', uclar: { 'GET /api/v1/quotes?status=&limit=': 'Teklifleri listeler', 'GET /api/v1/quotes/:id': 'Teklif ve kalemleri', 'POST /api/v1/quotes': '{customer_id,title,currency,valid_until,discount_bps,notes,terms,lang,items:[{name,unit,qty,price,cost,cost_currency,vat_rate}]}', 'GET /api/v1/customers': 'Müşteriler', 'POST /api/v1/customers': '{name,contact,phone,email}' } }));
  const apiOrg = async (c: C, write = false) => { const k = c.req.header('authorization')?.replace(/^Bearer\s+/i, '') ?? ''; limit(`apiip:${ip(c)}`, 600, 60_000); const r = k.startsWith('tk_') ? await db.one(`UPDATE api_keys k SET last_used_at=now() FROM orgs o WHERE o.id=k.org_id AND k.hash=$1 AND k.revoked_at IS NULL RETURNING o.*, k.id AS key_id`, [sha256(k)]) : undefined; if (!r) return null; if (!planOf(r as any).api || (write && !canWrite(r as any))) throw new UserError('Paketiniz API erişimini kapsamıyor.', 'Your plan does not include API access.', 402); limit(`api:${r.key_id}`, 120, 60_000); return r; };
  const no = (c: C) => c.json({ error: 'Geçersiz veya eksik API anahtarı' }, 401);
  const pubQ = (q: Row) => ({ id: q.id, number: q.number, revision: q.revision, status: q.status, customer_id: q.customer_id, title: q.title, currency: q.currency, valid_until: q.valid_until, subtotal: q.subtotal, discount: q.discount, vat: q.vat, total: q.total, sent_margin_bps: q.sent_margin_bps, now_margin_bps: q.now_margin_bps, margin_alert: q.margin_alert, url: q.status === 'draft' ? null : `${cfg.appUrl}/t/${q.public_token}`, sent_at: q.sent_at, decided_at: q.decided_at });
  app.get('/api/v1/quotes', async (c) => { const o = await apiOrg(c); if (!o) return no(c); return c.json({ data: (await db.q(`SELECT q.*, valid_until::text AS valid_until FROM quotes q WHERE org_id=$1 AND ($2='' OR status=$2) ORDER BY created_at DESC LIMIT $3`, [o.id, s(c.req.query('status'), 12), clamp(c.req.query('limit') ?? 50, 1, 200, 50)])).map(pubQ) }); });
  app.get('/api/v1/quotes/:id', async (c) => { const o = await apiOrg(c); if (!o) return no(c); const q = await Q.getQuote(db, o.id, c.req.param('id')); return c.json({ ...pubQ(q), items: await Q.getItems(db, q.id) }); });
  app.post('/api/v1/quotes', async (c) => { const o = await apiOrg(c, true); if (!o) return no(c); const b = await body(c); if (!b || !Array.isArray(b.items)) throw new UserError('Geçerli bir JSON gövdesi ve items dizisi gerekli.', 'Valid JSON with items is required.'); const id = await Q.saveQuote(db, o, null, { customerId: b.customer_id, title: s(b.title), currency: b.currency ?? 'TRY', validUntil: s(b.valid_until, 10), discountBps: b.discount_bps ?? 0, notes: s(b.notes, 4000), terms: s(b.terms ?? o.default_terms, 8000), lang: b.lang ?? 'tr', items: b.items.map((x: any) => ({ name: s(x?.name, 300), unit: s(x?.unit, 20), qty: Number(x?.qty), price: Number(x?.price), cost: Number(x?.cost ?? 0), cost_currency: x?.cost_currency ?? 'TRY', vat_rate: Number(x?.vat_rate ?? 20) })) }); return c.json(pubQ(await Q.getQuote(db, o.id, id)), 201); });
  app.get('/api/v1/customers', async (c) => { const o = await apiOrg(c); if (!o) return no(c); return c.json({ data: await db.q('SELECT id,name,contact,phone,email FROM customers WHERE org_id=$1 AND NOT archived ORDER BY name LIMIT 1000', [o.id]) }); });
  app.post('/api/v1/customers', async (c) => { const o = await apiOrg(c, true); if (!o) return no(c); const b = await body(c); if (!s(b.name)) throw new UserError('name zorunlu', 'name is required'); return c.json(await db.one('INSERT INTO customers(org_id,name,contact,phone,email) VALUES($1,$2,$3,$4,$5) RETURNING id,name', [o.id, s(b.name, 150), s(b.contact, 100), s(b.phone, 30), s(b.email)]), 201); });
  app.post('/kanca/paddle', async (c) => { if (!cfg.paddle) return c.notFound(); const raw = await c.req.text(); if (!B.verifyPaddle(c.req.header('paddle-signature') ?? '', raw, cfg.paddle.webhookSecret)) return c.text('imza geçersiz', 401); return c.json({ sonuc: await B.handlePaddle(db, cfg, JSON.parse(raw)) }); });

  // ——— Fabrikanın kullandığı iç API ———
  const I = new Hono<Env>();
  I.use(async (c, next) => { if (c.req.header('cf-connecting-ip')) return c.notFound(); /* tünelden gelen istek iç API'ye ulaşamaz */ if (!cfg.internalToken || !safeEqual(c.req.header('authorization') ?? '', `Bearer ${cfg.internalToken}`)) return c.json({ error: 'yetkisiz' }, 401); await next(); });
  I.get('/metrics', async (c) => c.json(await metrics(db, cfg)));
  I.get('/orders', async (c) => c.json({ data: await db.q(`SELECT o.*, g.name AS org FROM orders o JOIN orgs g ON g.id=o.org_id ORDER BY (o.status='pending') DESC, o.created_at DESC LIMIT 200`) }));
  I.post('/orders/:id/confirm', async (c) => { if (!Q.isUuid(c.req.param('id'))) return c.notFound(); return c.json(await B.confirmOrder(db, c.req.param('id'), 'fabrika paneli')); });
  I.get('/tickets', async (c) => { const t = await db.q('SELECT t.*, o.name AS org FROM tickets t LEFT JOIN orgs o ON o.id=t.org_id ORDER BY (t.status=\'open\') DESC, t.created_at DESC LIMIT 100'); for (const x of t) x.msgs = await db.q('SELECT author,body,at FROM ticket_messages WHERE ticket_id=$1 ORDER BY id', [x.id]); return c.json({ data: t }); });
  I.post('/tickets/:id/reply', async (c) => { const b = s((await body(c)).body, 4000), t = await db.one(`UPDATE tickets SET status='answered' WHERE id::text=$1 RETURNING *`, [c.req.param('id')]); if (!t || !b) return c.json({ error: 'talep veya yanıt yok' }, 400); await db.q(`INSERT INTO ticket_messages(ticket_id,author,body) VALUES($1,'destek',$2)`, [t.id, b]); await queueMail(db, { orgId: t.org_id, to: t.email, subject: `Yanıt: ${t.subject}`, body: b }); return c.json({ ok: true, emailed: mailReady(cfg) }); });
  // Satış ajanı için: yalnızca kendi isteğiyle üye olan kuruluşlar ve ürün içindeki aşamaları
  I.get('/accounts', async (c) => c.json({ data: await db.q(`SELECT o.id,o.name,o.plan_status,o.trial_ends_at,o.source,o.created_at, count(q.id)::int AS quotes, count(q.id) FILTER (WHERE q.sent_at IS NOT NULL)::int AS sent, count(q.id) FILTER (WHERE q.status='accepted')::int AS accepted, EXISTS(SELECT 1 FROM leads l JOIN users u ON u.email=l.email JOIN memberships m ON m.user_id=u.id WHERE m.org_id=o.id AND l.unsubscribed_at IS NULL) AS consent FROM orgs o LEFT JOIN quotes q ON q.org_id=o.id WHERE NOT o.is_demo GROUP BY o.id ORDER BY o.created_at DESC LIMIT 500`) }));
  // Satış ajanının önerdiği, işletme sahibinin panelde onayladığı ileti. İzin veritabanında yeniden denetlenir, her iletide ayrılma bağlantısı bulunur.
  I.post('/accounts/:id/message', async (c) => {
    const b = await body(c), text = s(b.body, 4000), subject = s(b.subject, 150); if (!text || !subject) return c.json({ error: 'konu ve metin zorunlu' }, 400);
    const u = await db.one(`SELECT u.email FROM users u JOIN memberships m ON m.user_id=u.id JOIN leads l ON l.email=u.email JOIN orgs o ON o.id=m.org_id WHERE m.org_id::text=$1 AND NOT o.is_demo AND l.unsubscribed_at IS NULL ORDER BY (m.role='owner') DESC LIMIT 1`, [c.req.param('id')]);
    if (!u) return c.json({ error: 'Bu hesap ileti izni vermemiş veya izni geri almış' }, 409);
    await queueMail(db, { orgId: c.req.param('id'), to: u.email, subject, body: `${text}\n\nBu iletileri almak istemiyorsanız: ${cfg.appUrl}/ayril?e=${encodeURIComponent(u.email)}&k=${hmac(cfg.secret, 'ayril:' + u.email)}` });
    return c.json({ ok: true, emailed: mailReady(cfg) });
  });
  I.post('/backup', async (c) => { const b = await backup(db, cfg.backupDir, 'teklifkur'); return c.json({ file: b.file, rows: b.rows }); });
  I.get('/errors', async (c) => c.json({ data: await db.q('SELECT * FROM errors ORDER BY id DESC LIMIT 50') }));
  I.get('/security', async (c) => c.json({ data: await db.q(`SELECT ip, count(*)::int AS n, max(at) AS last FROM audit_logs WHERE action='giris.basarisiz' AND at>now()-interval '24 hours' GROUP BY ip ORDER BY 2 DESC LIMIT 20`) }));
  app.route('/internal', I);

  app.notFound((c) => /^\/(api|internal|kanca)\//.test(c.req.path) ? c.json({ error: 'bulunamadı' }, 404) : c.html(S.notFound({ cfg, loc: c.req.path.startsWith('/en') ? 'en' : 'tr' }), 404));
  app.onError(async (e, c) => {
    const json = /^\/(api|internal|kanca)\//.test(c.req.path) || c.req.header('content-type')?.includes('json'), l = (c.get('auth') ? loc(c) : 'tr') as Loc;
    if (e instanceof UserError) { if (json) return c.json({ error: l === 'en' ? e.en : e.tr }, e.status); const ref = c.req.header('referer'); let back = c.get('auth') ? '/panel' : '/'; try { const u = new URL(ref ?? ''); if (u.origin === new URL(cfg.appUrl).origin) back = u.pathname; } catch {} if (c.req.method === 'GET' || back === c.req.path && c.req.method === 'GET') return c.html(V.authPage(cfg, l, { kind: 'bilgi', title: l === 'en' ? 'Not available' : 'Bu işlem yapılamadı', msg: { kind: 'err', text: l === 'en' ? e.en : e.tr } }), e.status); return say(c, back, l === 'en' ? e.en : e.tr, 'err'); }
    log('error', 'işlenmeyen hata', { path: c.req.path, err: e.message });
    await db.q('INSERT INTO errors(message,stack,path) VALUES($1,$2,$3)', [e.message.slice(0, 500), (e.stack ?? '').slice(0, 4000), `${c.req.method} ${c.req.path}`.slice(0, 200)]).catch(() => {});
    return json ? c.json({ error: 'Beklenmeyen bir hata oluştu' }, 500) : c.html(V.authPage(cfg, l, { kind: 'bilgi', title: S.mkL(l)('Bir şeyler ters gitti', 'Something went wrong'), msg: { kind: 'err', text: S.mkL(l)('Hata kaydedildi. Biraz sonra yeniden deneyin.', 'The error was recorded. Try again shortly.') } }), 500);
  });
  return app;
}
