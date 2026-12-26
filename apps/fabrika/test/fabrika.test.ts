import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { migrate, openDb, type Db } from '../../../packages/core/db.ts';
import { hashPassword } from '../../../packages/core/crypto.ts';
import { ROOT } from '../../../packages/core/env.ts';
import { createApp } from '../../teklifkur/src/app.ts';
import { readConfig } from '../../teklifkur/src/config.ts';
import { migrations as productSchema } from '../../teklifkur/src/schema.ts';
import { AGENTS } from '../src/agents.ts';
import { createPanel } from '../src/app.ts';
import { readCfg, type Cfg } from '../src/config.ts';
import { contrast, HANDLERS, scoreOf, SECRETS } from '../src/handlers.ts';
import { spent, work } from '../src/llm.ts';
import { Orchestrator } from '../src/orchestrator.ts';
import { migrations } from '../src/schema.ts';
import { useTool, workspace } from '../src/tools.ts';

// Ajanlar burada sahte veriyle değil, bellekte açılan gerçek ürünle konuşur.
let db: Db, pdb: Db, cfg: Cfg, orc: Orchestrator, app: ReturnType<typeof createPanel>, srv: ReturnType<typeof serve>;
const U = 'http://localhost:4200', one = (q: string, p: unknown[] = []) => db.one(q, p), flush = () => orc.drain();
before(async () => {
  const backupDir = mkdtempSync(join(tmpdir(), 'fb-')); pdb = await openDb({}); await migrate(pdb, productSchema);
  const product = createApp(pdb, { ...readConfig({}), internalToken: 'ic', backupDir }); let port = 0; await new Promise<void>((ok) => { srv = serve({ fetch: product.fetch, port: 0 }, (i) => { port = i.port; ok(); }); });
  cfg = { ...readCfg({ PANEL_PASSWORD_HASH: await hashPassword('panel-sifresi'), INTERNAL_TOKEN: 'ic', URUN_IC_URL: `http://127.0.0.1:${port}` }), backupDir };
  db = await openDb({}); await migrate(db, migrations); orc = new Orchestrator(db, cfg); app = createPanel(db, cfg, orc);
});
after(async () => { srv.close(); (srv as any).closeAllConnections?.(); await db.close(); await pdb.close(); });
/** Yavaş ve kendini çağıran görevler (test paketi) burada çalıştırılmaz. */
const stub = async (kind: string, fn: any, run: () => Promise<void>) => { const o = HANDLERS[kind]!; HANDLERS[kind] = fn; try { await run(); } finally { HANDLERS[kind] = o; } };

test('kuruluş: yönetici 10 uzman ajanı kurar, görev zinciri gerçek ürün verisiyle tamamlanır', async () => {
  await stub('kalite.test', async () => ({ summary: 'test ortamında atlandı' }), async () => { await orc.boot(); await flush(); });
  assert.equal((await one(`SELECT count(*)::int AS n FROM agents WHERE created_by='yonetici'`))!.n, 10);
  const bad = await db.q(`SELECT kind,status,error FROM tasks WHERE status NOT IN ('done','blocked') AND kind<>'guvenlik.tarama'`); assert.deepEqual(bad, []);
  assert.equal((await one(`SELECT id FROM opportunities WHERE status='secildi'`))!.id, 'teklif-kur');
  assert.ok((await one(`SELECT count(*)::int AS n FROM decisions`))!.n >= 3); assert.ok((await one(`SELECT count(*)::int AS n FROM tool_calls WHERE ok`))!.n > 10);
  assert.equal((await one(`SELECT value->>'gelir' AS v FROM memories WHERE key='ay'`))!.v, '0', 'gelir uydurulmaz');
  const w = await one(`SELECT (SELECT max(finished_at) FROM tasks WHERE kind='operasyon.saglik')<=(SELECT started_at FROM tasks WHERE kind='tasarim.denetim' ORDER BY id LIMIT 1) AS ok`); assert.ok(w!.ok, 'bağımlı görev öncülünü bekler');
  await orc.boot(); assert.equal((await one('SELECT count(*)::int AS n FROM agents'))!.n, AGENTS.length);
});
test('yetki: izinsiz araç reddedilir ve kaydedilir', async () => {
  const t = (await one(`SELECT id FROM tasks LIMIT 1`))!; let ran = false;
  await assert.rejects(useTool({ db, taskId: t.id, agent: 'pazarlama' }, 'calisma_kopyasi', 'dene', async () => { ran = true; }), /izni yok/); assert.equal(ran, false);
  assert.equal((await one(`SELECT count(*)::int AS n FROM tool_calls WHERE output='izin yok'`))!.n, 1);
  await assert.rejects(orc.add({ agent: 'pazarlama', kind: 'gelistirme.duzelt', title: 'x', by: 'sahip' }), /verilemez/);
});
test('hata: yeniden dener, hakkı bitince yönetici yeniden planlar, aynı iş iki kez açılmaz', async () => {
  let n = 0;
  await stub('satis.hat', async () => { if (++n < 2) throw new Error('geçici'); return { summary: 'oldu' }; }, async () => {
    const id = await orc.add({ agent: 'satis', kind: 'satis.hat', title: 'deneme', by: 'sahip' }); assert.equal(await orc.add({ agent: 'satis', kind: 'satis.hat', title: 'deneme', by: 'sahip' }), null);
    await flush(); let t = await one('SELECT * FROM tasks WHERE id=$1', [id]); assert.equal(t!.status, 'queued'); assert.ok(t!.run_after > new Date()); await db.q('UPDATE tasks SET run_after=now() WHERE id=$1', [id]); await flush(); t = await one('SELECT * FROM tasks WHERE id=$1', [id]); assert.equal(t!.status, 'done'); assert.equal(t!.attempts, 2);
  });
  await stub('finans.ozet', async () => { throw new Error('bölme hatası'); }, async () => {
    const id = await orc.add({ agent: 'finans', kind: 'finans.ozet', title: 'bozuk', by: 'sahip', maxAttempts: 1 }); await flush(); assert.equal((await one('SELECT status FROM tasks WHERE id=$1', [id]))!.status, 'failed');
    const k = await one('SELECT agent,status FROM tasks WHERE parent_id=$1', [id]); assert.deepEqual(k, { agent: 'gelistirici', status: 'blocked' }); assert.ok(await one(`SELECT 1 AS x FROM decisions WHERE title='Yeniden planlandı: bozuk'`));
  });
});
test('bütçe: anahtar olsa da sınır yoksa veya yetmiyorsa model çağrılmaz', async () => {
  assert.equal(readCfg({ PANEL_PASSWORD_HASH: 'x', INTERNAL_TOKEN: 'x', ANTHROPIC_API_KEY: 'x' }).llm.enabled, false);
  const c: any = { cfg: { ...cfg, llm: { enabled: true, budget: 0.05, model: 'claude-opus-5-6' } }, db, tool: () => assert.fail('model çağrıldı') }; process.env.ANTHROPIC_API_KEY = 'gecersiz'; try { await assert.rejects(work(c, { system: '', prompt: 'x' }), /bütçesi yetmiyor/); } finally { delete process.env.ANTHROPIC_API_KEY; } assert.equal(await spent(db), 0);
});
test('çalışma kopyası: yalnızca izinli yollar, var olan test değişmez', async () => {
  const t = (await one(`SELECT id FROM tasks WHERE agent='gelistirici' LIMIT 1`))!, c: any = { db, cfg, taskId: 900000 + Number(t.id), agent: 'gelistirici', tool: (_n: string, _l: string, f: any) => f() }, w = workspace(c);
  try { await w.open(); for (const p of ['../x', '.env', 'apps/../.env', 'node_modules/x.js', '/etc/passwd', 'package.json']) await assert.rejects(async () => w.write(p, 'x'), /izin yok/, p); await assert.rejects(async () => w.write('apps/teklifkur/test/urun.test.ts', ''), /testler değiştirilemez/); await w.write('docs/deneme.md', 'x'); assert.equal(await w.read('docs/deneme.md'), 'x'); }
  finally { await w.close(); const { execFileSync } = await import('node:child_process'); execFileSync('git', ['branch', '-D', w.branch], { cwd: ROOT }); }
});
test('hesaplar: puan, karşıtlık, sır örüntüleri', () => {
  assert.equal(scoreOf({ a: 10, b: 5 }, { a: 50, b: 50 }), 75); assert.throws(() => scoreOf({ a: 11 }, { a: 1 })); assert.equal(Math.round(contrast('#000', '#fff')), 21);
  const hit = (s: string) => SECRETS.some(([, r]) => r.test(s)); assert.ok(hit('postgres://u:' + 'gercekSifre1@h/db')); assert.ok(!hit('postgres://u:${DB_PASSWORD}@h/db')); assert.ok(hit('AKIA' + 'ABCDEFGHIJKLMNOP'));
});
test('panel: oturum, kaynak denetimi, sayfalar, onay bir kez uygulanır', async () => {
  let ck = ''; const f = (p: string, b?: Record<string, string>, o = U) => app.request(U + p, { method: b ? 'POST' : 'GET', headers: { cookie: ck, ...(b ? { origin: o, 'content-type': 'application/x-www-form-urlencoded' } : {}) }, body: b && new URLSearchParams(b).toString() });
  assert.equal((await f('/')).headers.get('location'), '/giris'); assert.equal((await f('/onaylar/1', { k: 'evet' })).headers.get('location'), '/giris'); assert.equal((await f('/giris', { p: 'yanlis' })).status, 401); assert.equal((await f('/giris', { p: 'panel-sifresi' }, 'https://kotu.example')).status, 403);
  const r = await f('/giris', { p: 'panel-sifresi' }); assert.equal(r.status, 303); assert.match(r.headers.get('set-cookie')!, /HttpOnly.*SameSite=Strict/i); ck = r.headers.get('set-cookie')!.split(';')[0]!;
  const id = (await one('SELECT id FROM tasks LIMIT 1'))!.id;
  for (const l of ['tr', 'en']) for (const p of ['/', '/onaylar', '/ajanlar', ...AGENTS.map((a) => `/ajanlar/${a.id}`), '/gorevler', '/gorevler?durum=done', `/gorevler/${id}`, '/kararlar', '/urunler', '/musteriler', '/finans', '/pazarlama', '/guvenlik', '/sistem']) { const x = await app.request(U + p, { headers: { cookie: `${ck}; dil=${l}` } }), h = await x.text(); assert.equal(x.status, 200, p); assert.ok(!/undefined|NaN|\[object/.test(h), `${l} ${p}: ${/.{40}(undefined|NaN|\[object).{40}/s.exec(h)?.[0]}`); }
  await f('/gider', { category: '<b>Sunucu', amount: '500', currency: 'TRY' }); await flush(); assert.equal((await one(`SELECT value->>'net' AS v FROM memories WHERE key='ay'`))!.v, '-500'); assert.match(await (await f('/finans')).text(), /&lt;b&gt;Sunucu/);
  await db.q(`INSERT INTO approvals(agent,action,title,detail,key) VALUES('satis','ileti_gonder','t','d','k1')`); const a = (await one(`SELECT id FROM approvals WHERE key='k1'`))!; await f(`/onaylar/${a.id}`, { k: 'evet' }); assert.equal((await one('SELECT status FROM approvals WHERE id=$1', [a.id]))!.status, 'bekliyor', 'uygulanamayan öneri açık kalır'); await f(`/onaylar/${a.id}`, { k: 'hayir' }); await f(`/onaylar/${a.id}`, { k: 'evet' }); assert.equal((await one('SELECT status FROM approvals WHERE id=$1', [a.id]))!.status, 'reddedildi');
  await f('/cikis', {}); assert.equal((await f('/')).headers.get('location'), '/giris');
});
test('ürün çökünce: sağlık görevi hata verir, panel son ölçüyle açık kalır', async () => {
  const good = cfg.product.url; cfg.product.url = 'http://127.0.0.1:9'; const id = await orc.add({ agent: 'operasyon', kind: 'operasyon.saglik', title: 'çökük', by: 'sahip', maxAttempts: 1 }); await flush(); assert.equal((await one('SELECT status FROM tasks WHERE id=$1', [id]))!.status, 'failed');
  const r = await app.request(U + '/giris', { method: 'POST', headers: { origin: U, 'content-type': 'application/x-www-form-urlencoded' }, body: 'p=panel-sifresi' }), h = await (await app.request(U + '/', { headers: { cookie: r.headers.get('set-cookie')!.split(';')[0]! } })).text(); assert.match(h, /Ürüne ulaşılamıyor/); cfg.product.url = good;
});
