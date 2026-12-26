import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { bodyLimit } from 'hono/body-limit';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Db, Row } from '../../../packages/core/db.ts';
import { hmac, safeEqual, sha256, token, verifyPassword } from '../../../packages/core/crypto.ts';
import { clientIp, log, originCheck, RateLimiter, secureHeaders } from '../../../packages/core/http.ts';
import { ROOT } from '../../../packages/core/env.ts';
import { parseNum } from '../../teklifkur/src/money.ts';
import type { Loc } from '../../teklifkur/src/views/layout.ts';
import { agentOf, AGENTS } from './agents.ts';
import type { Cfg } from './config.ts';
import { spent } from './llm.ts';
import type { Orchestrator } from './orchestrator.ts';
import { mergeBranch, productApi, T } from './tools.ts';
import * as V from './views.ts';

const PUB = [join(ROOT, 'apps/teklifkur/public'), join(dirname(fileURLToPath(import.meta.url)), '../public')], FONT = join(ROOT, 'node_modules/@fontsource-variable');
const files = new Map(PUB.flatMap((d) => readdirSync(d).map((f) => [f, readFileSync(join(d, f))] as const)));
const fonts = new Map<string, Buffer>(([['is-latin', 'instrument-sans/files/instrument-sans-latin-wght-normal'], ['is-ext', 'instrument-sans/files/instrument-sans-latin-ext-wght-normal'], ['bg-latin', 'bricolage-grotesque/files/bricolage-grotesque-latin-wght-normal'], ['bg-ext', 'bricolage-grotesque/files/bricolage-grotesque-latin-ext-wght-normal']] as const).map(([k, f]) => [`${k}.woff2`, readFileSync(join(FONT, `${f}.woff2`))] as const));
const MIME: Record<string, string> = { '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' };
const s = (v: unknown, max = 200) => (typeof v === 'string' ? v : '').trim().slice(0, max), idOf = (v: string) => (/^\d{1,15}$/.test(v) ? v : '0');

/** Onaylanan önerinin gerçek etkisi yalnızca burada uygulanır. */
export async function applyApproval(cfg: Cfg, a: Row): Promise<string> {
  const p = a.payload;
  if (a.action === 'dal_birlestir') return mergeBranch(cfg, p.branch);
  if (a.action === 'yazi_yayimla') {
    if (!/^[a-z0-9-]{5,80}$/.test(p.slug)) throw new Error('Geçersiz yazı adresi');
    const d = join(cfg.root, 'apps/teklifkur/content'), f = join(d, `${p.slug}.json`); if (existsSync(f)) throw new Error('Bu adreste bir yazı zaten var'); mkdirSync(d, { recursive: true });
    writeFileSync(f, JSON.stringify({ slug: p.slug, title: p.title, desc: p.desc, date: p.date, blocks: p.blocks }, null, 2) + '\n'); return 'Yazı kaydedildi. Ürünü yeniden başlatınca yayına girer.';
  }
  if (a.action === 'ileti_gonder') { const r = await productApi(cfg, `/internal/accounts/${p.org}/message`, { method: 'POST', body: JSON.stringify({ subject: p.subject, body: p.body }) }); return r.emailed ? 'İleti gönderim kuyruğunda.' : 'İleti kuyrukta; e-posta bağlantısı (SMTP) olmadığı için gitmedi.'; }
  if (a.action === 'bilgi') return 'Okundu';
  throw new Error('Bilinmeyen işlem');
}

export function createPanel(db: Db, cfg: Cfg, orc: Orchestrator) {
  const app = new Hono(), lim = new RateLimiter(), https = cfg.url.startsWith('https://'), CK = https ? '__Host-fb' : 'fb', ck = { httpOnly: true, secure: https, sameSite: 'Strict' as const, path: '/' };
  const ip = (c: Context) => clientIp(c, cfg.trustProxy), loc = (c: Context): Loc => (getCookie(c, 'dil') === 'en' ? 'en' : 'tr');
  const say = (c: Context, to: string, text: string, kind: 'ok' | 'err' = 'ok') => { const b = Buffer.from(JSON.stringify({ kind, text })).toString('base64url'); setCookie(c, 'fbi', `${b}.${hmac(cfg.panelHash, b)}`, { ...ck, maxAge: 30 }); return c.redirect(to, 303); };
  const heard = (c: Context) => { const v = getCookie(c, 'fbi'); if (!v || c.req.header('x-canli')) return null; deleteCookie(c, 'fbi', { path: '/', secure: https }); const [b, m] = v.split('.'); return b && m && safeEqual(hmac(cfg.panelHash, b), m) ? JSON.parse(Buffer.from(b, 'base64url').toString()) : null; };
  const audit = (c: Context, action: string, detail = '') => db.q('INSERT INTO panel_log(action,detail,ip) VALUES($1,$2,$3)', [action, detail.slice(0, 300), ip(c)]);
  const view = async (c: Context): Promise<V.Ctx> => ({ L: V.mkL(loc(c)), loc: loc(c), path: c.req.path, msg: heard(c), pending: (await db.one(`SELECT count(*)::int AS n FROM approvals WHERE status='bekliyor'`))!.n });
  const form = async (c: Context) => (await c.req.parseBody()) as Record<string, string>;
  const api = async (p: string) => { try { return await productApi(cfg, p); } catch { return null; } };
  const mem = async (a: string, k: string) => (await db.one('SELECT value FROM memories WHERE agent=$1 AND key=$2', [a, k]))?.value;
  const measures = async () => { const live = await api('/internal/metrics'); return { live: !!live, m: live ?? (await db.one('SELECT data FROM snapshots ORDER BY id DESC LIMIT 1'))?.data ?? null }; };
  const agentRows = () => db.q(`SELECT a.*, (SELECT title FROM tasks WHERE agent=a.id AND status='running' LIMIT 1) AS now, l.status AS last_status, COALESCE(l.result->>'summary', l.error) AS last_summary FROM agents a LEFT JOIN LATERAL (SELECT * FROM tasks WHERE agent=a.id AND status IN ('done','failed','blocked') ORDER BY COALESCE(finished_at,started_at,created_at) DESC LIMIT 1) l ON true`).then((r) => AGENTS.flatMap((a) => r.find((x) => x.id === a.id) ?? []));

  app.use(secureHeaders({ https })); app.use(bodyLimit({ maxSize: 100_000 })); app.use(originCheck(cfg.url, () => false));
  app.get('/s/:f', (c) => { const f = files.get(c.req.param('f')); return f ? c.body(f as any, 200, { 'Content-Type': MIME[extname(c.req.param('f'))] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' }) : c.notFound(); });
  app.get('/f/:f', (c) => { const f = fonts.get(c.req.param('f')); return f ? c.body(f as any, 200, { 'Content-Type': 'font/woff2', 'Cache-Control': 'public, max-age=31536000' }) : c.notFound(); });
  app.get('/saglik', async (c) => { await db.one('SELECT 1'); return c.json({ ok: true }); });
  const session = async (c: Context) => { const t = getCookie(c, CK); return !!t && !!(await db.one('SELECT 1 AS x FROM sessions WHERE hash=$1 AND expires_at>now()', [sha256(t)])); };
  app.get('/giris', async (c) => (await session(c)) ? c.redirect('/') : c.html(V.login(loc(c))));
  app.post('/giris', async (c) => {
    const L = V.mkL(loc(c)); if (!lim.check(`giris:${ip(c)}`, 8, 15 * 60_000)) return c.html(V.login(loc(c), L('Çok fazla deneme. 15 dakika sonra yeniden deneyin.', 'Too many attempts. Try again in 15 minutes.')), 429);
    if (!(await verifyPassword(s((await form(c)).p, 200), cfg.panelHash))) { await audit(c, 'Başarısız giriş'); return c.html(V.login(loc(c), L('Şifre yanlış.', 'Wrong password.')), 401); }
    const t = token(32); await db.q(`DELETE FROM sessions WHERE expires_at<now()`); await db.q(`INSERT INTO sessions(hash,expires_at,ip) VALUES($1,now()+interval '7 days',$2)`, [sha256(t), ip(c)]); setCookie(c, CK, t, { ...ck, maxAge: 7 * 86400 }); await audit(c, 'Giriş'); return c.redirect('/', 303);
  });
  // Buradan sonrası yalnızca oturumla
  app.use(async (c, next) => { if (!(await session(c))) return c.redirect('/giris', 303); await next(); c.res.headers.set('Cache-Control', 'no-store'); });
  app.post('/cikis', async (c) => { await db.q('DELETE FROM sessions WHERE hash=$1', [sha256(getCookie(c, CK)!)]); deleteCookie(c, CK, { path: '/', secure: https }); return c.redirect('/giris', 303); });
  app.post('/dil', async (c) => { setCookie(c, 'dil', (await form(c)).dil === 'en' ? 'en' : 'tr', { ...ck, maxAge: 31536000 }); let to = '/'; try { to = new URL(c.req.header('referer')!).pathname; } catch {} return c.redirect(to.startsWith('//') ? '/' : to, 303); });

  app.get('/', async (c) => { const x = await measures(); return c.html(V.overview(await view(c), { ...x, month: await mem('finans', 'ay'), agents: await agentRows(), running: await db.q(`SELECT * FROM tasks WHERE status='running' ORDER BY id`), last: await db.q(`SELECT * FROM tasks WHERE status IN ('done','failed','blocked') ORDER BY COALESCE(finished_at,started_at) DESC LIMIT 8`),
    counts: (await db.one(`SELECT count(*) FILTER (WHERE status='done' AND finished_at>now()-interval '24 hours')::int AS done, count(*) FILTER (WHERE status='failed' AND finished_at>now()-interval '24 hours')::int AS failed, count(*) FILTER (WHERE status='blocked')::int AS blocked FROM tasks`))!, dec: await db.q('SELECT * FROM decisions ORDER BY id DESC LIMIT 5'), deps: await mem('operasyon', 'bagimlilik'), sec: (await db.one('SELECT count(*)::int AS n FROM security_events WHERE resolved_at IS NULL'))!.n, sys: await mem('operasyon', 'sistem'), products: await db.q('SELECT * FROM products') })); });
  app.get('/ajanlar', async (c) => c.html(V.agentsPage(await view(c), await agentRows())));
  app.get('/ajanlar/:id', async (c) => { const a = agentOf(c.req.param('id')); if (!a) return c.notFound(); const q = (x: string) => db.q(x, [a.id]); return c.html(V.agentPage(await view(c), a, (await db.one('SELECT * FROM agents WHERE id=$1', [a.id]))!, { kpi: Number((await db.one(a.kpi.sql!))?.v ?? -1), tasks: await q('SELECT * FROM tasks WHERE agent=$1 ORDER BY id DESC LIMIT 15'), tools: await q('SELECT * FROM tool_calls WHERE agent=$1 ORDER BY id DESC LIMIT 15'), mem: await q('SELECT * FROM memories WHERE agent=$1 ORDER BY key'), msgs: await q('SELECT * FROM messages WHERE from_agent=$1 OR to_agent=$1 ORDER BY id DESC LIMIT 10') })); });
  app.post('/ajanlar/:id/durum', async (c) => { const r = await db.one('UPDATE agents SET paused=NOT paused WHERE id=$1 RETURNING name,paused', [c.req.param('id')]); if (!r) return c.notFound(); await audit(c, r.paused ? 'Ajan durduruldu' : 'Ajan başlatıldı', r.name); return say(c, `/ajanlar/${c.req.param('id')}`, r.paused ? `${r.name} durduruldu. Çalışan görevi varsa tamamlanır, yenisi başlamaz.` : `${r.name} yeniden çalışıyor.`); });
  app.post('/ajanlar/:id/calistir', async (c) => { const a = agentOf(c.req.param('id')), k = s((await form(c)).kind), sc = a?.schedule.find((x) => x.kind === k); if (!a || !sc) return c.notFound(); const id = await orc.add({ agent: a.id, kind: k, title: sc.title, by: 'sahip', priority: 1 }); await audit(c, 'Görev elle başlatıldı', sc.title); return id ? c.redirect(`/gorevler/${id}`, 303) : say(c, `/ajanlar/${a.id}`, 'Bu görev zaten sırada veya engelli bekliyor.', 'err'); });
  app.get('/gorevler', async (c) => { const f = s(c.req.query('durum'), 12), n = await db.q('SELECT status, count(*)::int AS n FROM tasks GROUP BY 1'); return c.html(V.tasksPage(await view(c), await db.q(`SELECT * FROM tasks WHERE $1='' OR status=$1 ORDER BY id DESC LIMIT 100`, [f]), f, Object.fromEntries(n.map((x) => [x.status, x.n])))); });
  app.post('/gorevler', async (c) => { const f = await form(c), title = s(f.title, 120); if (!title) return say(c, '/gorevler', 'Yapılacak işi yazın.', 'err'); const id = await orc.add({ agent: 'gelistirici', kind: 'gelistirme.duzelt', title, by: 'sahip', priority: 2, input: { aciklama: title, ayrinti: s(f.detail, 4000) } }); await audit(c, 'Geliştirme görevi açıldı', title); return id ? c.redirect(`/gorevler/${id}`, 303) : say(c, '/gorevler', 'Aynı başlıkta açık bir görev var.', 'err'); });
  app.get('/gorevler/:id', async (c) => { const id = idOf(c.req.param('id')), t = await db.one('SELECT * FROM tasks WHERE id=$1', [id]); if (!t) return c.notFound(); return c.html(V.taskPage(await view(c), t, await db.q('SELECT * FROM tool_calls WHERE task_id=$1 ORDER BY id LIMIT 300', [id]), await db.q('SELECT * FROM tasks WHERE parent_id=$1 ORDER BY id', [id]), await db.q('SELECT p.* FROM task_deps d JOIN tasks p ON p.id=d.dep_id WHERE d.task_id=$1', [id]))); });
  app.post('/gorevler/:id/yeniden', async (c) => { const id = idOf(c.req.param('id')), r = await db.one(`UPDATE tasks SET status='queued', attempts=0, error=NULL, review=NULL, run_after=now(), finished_at=NULL WHERE id=$1 AND status IN ('failed','blocked','canceled') RETURNING title`, [id]); if (r) await audit(c, 'Görev yeniden denendi', r.title); return c.redirect(`/gorevler/${id}`, 303); });
  app.get('/kararlar', async (c) => c.html(V.decisionsPage(await view(c), await db.q('SELECT * FROM decisions ORDER BY id DESC LIMIT 200'))));
  app.get('/urunler', async (c) => c.html(V.productsPage(await view(c), { products: await db.q('SELECT * FROM products'), opp: await db.q('SELECT * FROM opportunities ORDER BY total DESC'), back: await db.q(`SELECT * FROM backlog WHERE status='acik' ORDER BY score DESC`), m: (await measures()).m, repo: await mem('gelistirici', 'depo'), weights: {} })));
  app.get('/musteriler', async (c) => { const [a, o, t] = await Promise.all(['accounts', 'orders', 'tickets'].map((x) => api(`/internal/${x}`))); return c.html(V.customersPage(await view(c), { live: !!a, acc: a?.data ?? [], orders: o?.data ?? [], tickets: t?.data ?? [], hat: await mem('satis', 'hat') })); });
  app.post('/siparis/:id', async (c) => { try { const r = await productApi(cfg, `/internal/orders/${encodeURIComponent(c.req.param('id'))}/confirm`, { method: 'POST' }); await audit(c, 'Ödeme onaylandı', r.ref); return say(c, '/musteriler', `${r.ref} ödemesi onaylandı, paket açıldı.`); } catch { return say(c, '/musteriler', 'Sipariş onaylanamadı. Daha önce sonuçlanmış olabilir.', 'err'); } });
  app.post('/talep/:id', async (c) => { try { const r = await productApi(cfg, `/internal/tickets/${encodeURIComponent(c.req.param('id'))}/reply`, { method: 'POST', body: JSON.stringify({ body: s((await form(c)).body, 4000) }) }); await audit(c, 'Destek yanıtı', c.req.param('id')); return say(c, '/musteriler', r.emailed ? 'Yanıt kaydedildi ve e-posta kuyruğuna girdi.' : 'Yanıt kaydedildi. SMTP bağlı olmadığı için e-posta gitmedi.'); } catch { return say(c, '/musteriler', 'Yanıt kaydedilemedi.', 'err'); } });
  app.get('/finans', async (c) => c.html(V.financePage(await view(c), { m: (await measures()).m, month: await mem('finans', 'ay'), costs: await db.q('SELECT * FROM costs ORDER BY day DESC, id DESC LIMIT 100'), rate: (await mem('finans', 'kur'))?.usd, spent: await spent(db), budget: cfg.llm.budget, snaps: [] })));
  const refin = () => orc.add({ agent: 'finans', kind: 'finans.ozet', title: 'Gelir ve gider özeti', by: 'sahip', priority: 1 });
  app.post('/gider', async (c) => { const f = await form(c), v = parseNum(s(f.amount, 20)), k = s(f.category, 60); if (!k || !(Number(v) > 0)) return say(c, '/finans', 'Gider türünü ve sıfırdan büyük bir tutar yazın.', 'err'); await db.q('INSERT INTO costs(category,amount,currency,note,recurring) VALUES($1,$2,$3,$4,$5)', [k, v, f.currency === 'USD' ? 'USD' : 'TRY', s(f.note), f.recurring === '1']); await audit(c, 'Gider eklendi', `${k} ${v}`); await refin(); return say(c, '/finans', 'Gider kaydedildi. Özet birkaç saniye içinde yenilenir.'); });
  app.post('/gider/:id/sil', async (c) => { const r = await db.one(`DELETE FROM costs WHERE id=$1 AND source='elle' RETURNING category,amount`, [idOf(c.req.param('id'))]); if (r) { await audit(c, 'Gider silindi', `${r.category} ${r.amount}`); await refin(); } return say(c, '/finans', r ? 'Gider silindi.' : 'Kayıt bulunamadı.', r ? 'ok' : 'err'); });
  app.post('/kur', async (c) => { const v = Number(parseNum(s((await form(c)).usd, 20))); if (!(v > 0 && v < 10000)) return say(c, '/finans', 'Geçerli bir kur yazın.', 'err'); await db.q(`INSERT INTO memories(agent,key,value) VALUES('finans','kur',$1) ON CONFLICT(agent,key) DO UPDATE SET value=excluded.value, updated_at=now()`, [JSON.stringify({ usd: v })]); await audit(c, 'Kur kaydedildi', String(v)); await refin(); return say(c, '/finans', 'Kur kaydedildi.'); });
  app.get('/pazarlama', async (c) => c.html(V.marketingPage(await view(c), { m: (await measures()).m, seo: await db.one(`SELECT * FROM tasks WHERE kind='pazarlama.seo' AND status='done' ORDER BY id DESC LIMIT 1`) })));
  app.get('/guvenlik', async (c) => c.html(V.securityPage(await view(c), { ev: await db.q('SELECT * FROM security_events ORDER BY (resolved_at IS NOT NULL), last_at DESC LIMIT 100'), last: await db.one(`SELECT * FROM tasks WHERE kind='guvenlik.tarama' AND status IN ('done','failed') ORDER BY id DESC LIMIT 1`), logins: (await api('/internal/security'))?.data ?? null, log: await db.q('SELECT * FROM panel_log ORDER BY id DESC LIMIT 30'), denied: await db.q(`SELECT * FROM tool_calls WHERE NOT ok AND output='izin yok' ORDER BY id DESC LIMIT 20`) })));
  app.get('/sistem', async (c) => c.html(V.systemPage(await view(c), { sys: await mem('operasyon', 'sistem'), yedek: await mem('operasyon', 'yedek'), arsiv: T.arsivler({ cfg } as any).slice(0, 14), deps: await mem('operasyon', 'bagimlilik'), errors: (await api('/internal/errors'))?.data ?? null, db: db.kind, llm: cfg.llm })));
  app.get('/onaylar', async (c) => c.html(V.approvalsPage(await view(c), await db.q(`SELECT * FROM approvals ORDER BY (status='bekliyor') DESC, COALESCE(decided_at,created_at) DESC LIMIT 100`))));
  app.post('/onaylar/:id', async (c) => {
    const yes = (await form(c)).k === 'evet', id = idOf(c.req.param('id'));
    // Önce durum değişir: çift tıklama işlemi iki kez uygulayamaz. Hata olursa öneri geri açılır.
    const a = await db.one(`UPDATE approvals SET status=$2, decided_at=now(), result=NULL WHERE id=$1 AND status='bekliyor' RETURNING *`, [id, yes ? 'onaylandi' : 'reddedildi']); if (!a) return say(c, '/onaylar', 'Bu öneri daha önce sonuçlandı.', 'err');
    await audit(c, yes ? 'Onaylandı' : 'Reddedildi', a.title); if (!yes) return say(c, '/onaylar', 'Öneri reddedildi.');
    try { const r = await applyApproval(cfg, a); await db.q('UPDATE approvals SET result=$2 WHERE id=$1', [id, r]); return say(c, '/onaylar', r); }
    catch (e: any) { await db.q(`UPDATE approvals SET status='bekliyor', decided_at=NULL, result=$2 WHERE id=$1`, [id, e.message.slice(0, 300)]); return say(c, '/onaylar', `Uygulanamadı: ${e.message.slice(0, 200)}`, 'err'); }
  });
  app.notFound((c) => c.text('Sayfa bulunamadı', 404));
  app.onError((e, c) => { log('error', 'panel hatası', { path: c.req.path, err: e.message, stack: e.stack }); return c.text('Beklenmeyen bir hata oluştu. Kayıtlara bakın.', 500); });
  return app;
}
