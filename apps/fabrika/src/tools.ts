import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statfsSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { cpus, freemem, loadavg, tmpdir, totalmem, uptime } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { openDb, migrate, type Db } from '../../../packages/core/db.ts';
import { backup, restore } from '../../../packages/core/backup.ts';
import { migrations as productSchema } from '../../teklifkur/src/schema.ts';
import { agentOf, type AgentId, type Tool } from './agents.ts';
import type { Cfg } from './config.ts';

/** Gizli değişkenler alt süreçlere geçmez; yalnızca çalışmak için gerekenler geçer. */
const cleanEnv = () => Object.fromEntries(['PATH', 'HOME', 'USERPROFILE', 'SystemRoot', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'LANG', 'HTTPS_PROXY', 'NODE_EXTRA_CA_CERTS', 'npm_config_cafile'].flatMap((k) => (process.env[k] ? [[k, process.env[k]!]] : [])));
const run = (file: string, args: string[], cwd: string, timeout = 300_000) => new Promise<{ code: number; out: string }>((ok) => execFile(file, args, { cwd, timeout, maxBuffer: 20e6, env: cleanEnv() as NodeJS.ProcessEnv }, (e, so, se) => ok({ code: e ? (typeof (e as any).code === 'number' ? (e as any).code : 1) : 0, out: `${so}\n${se}` })));
const npmCli = () => [join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'), join(dirname(process.execPath), '../lib/node_modules/npm/bin/npm-cli.js')].find(existsSync);

export interface Ctx { db: Db; cfg: Cfg; taskId: number; agent: AgentId; input: any; tool<T>(name: Tool, label: string, fn: () => Promise<T>): Promise<T>; remember(k: string, v: unknown): Promise<void>; recall<T = any>(k: string): Promise<T | undefined>; decide(title: string, reason: string, data?: object): Promise<void>; delegate(t: { agent: AgentId; kind: string; title: string; input?: object; priority?: number }): Promise<number | null>; propose(p: { action: string; title: string; detail: string; payload?: object; key: string }): Promise<void> }
const short = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v) ?? '').slice(0, 1500);
export async function useTool<T>(c: Pick<Ctx, 'db' | 'taskId' | 'agent'>, name: Tool, label: string, fn: () => Promise<T>): Promise<T> {
  const t0 = Date.now(), rec = (ok: boolean, out: unknown) => c.db.q('INSERT INTO tool_calls(task_id,agent,tool,input,ok,output,ms) VALUES($1,$2,$3,$4,$5,$6,$7)', [c.taskId, c.agent, name, label.slice(0, 500), ok, short(out), Date.now() - t0]);
  if (!agentOf(c.agent)?.tools.includes(name)) { await rec(false, 'izin yok'); throw new Error(`${c.agent} ajanının "${name}" aracına izni yok`); }
  try { const r = await fn(); await rec(true, r); return r; } catch (e: any) { await rec(false, e.message); throw e; }
}
const api = async (cfg: Cfg, path: string, init: RequestInit = {}) => { const r = await fetch(cfg.product.url + path, { ...init, headers: { authorization: `Bearer ${cfg.product.token}`, 'content-type': 'application/json' }, signal: AbortSignal.timeout(20_000) }); if (!r.ok) throw new Error(`Ürün iç API ${path}: HTTP ${r.status}`); return r.json() as Promise<any>; };
export const productApi = api;
export const T = {
  olcu: (c: Ctx) => c.tool('urun_olcu', '/internal/metrics', () => api(c.cfg, '/internal/metrics')),
  hesaplar: async (c: Ctx) => (await c.tool('urun_hesaplar', '/internal/accounts', () => api(c.cfg, '/internal/accounts'))).data as any[],
  talepler: async (c: Ctx) => (await c.tool('urun_talepler', '/internal/tickets', () => api(c.cfg, '/internal/tickets'))).data as any[],
  girisler: async (c: Ctx) => (await c.tool('urun_guvenlik', '/internal/security', () => api(c.cfg, '/internal/security'))).data as any[],
  yedekAl: (c: Ctx) => c.tool('urun_yedek', '/internal/backup', () => api(c.cfg, '/internal/backup', { method: 'POST' })) as Promise<{ file: string; rows: number }>,
  kendiYedek: (c: Ctx) => c.tool('urun_yedek', 'panel veritabanı', () => backup(c.db, c.cfg.backupDir, 'fabrika')),
  // Sayfalar iç adresten okunur; site haritasındaki genel adres iç adrese çevrilir.
  sayfa: async (c: Ctx, path: string) => { let r!: Response, body = ''; const t0 = Date.now(); await c.tool('urun_sayfa', path, async () => { r = await fetch(c.cfg.product.url + path, { redirect: 'manual', headers: { 'user-agent': 'fabrika-monitor' }, signal: AbortSignal.timeout(15_000) }); body = await r.text(); return `HTTP ${r.status}, ${body.length} bayt`; }); return { status: r.status, headers: r.headers, body, ms: Date.now() - t0 }; },
  oku: (c: Ctx, p: string) => { let s = ''; return c.tool('dosya_oku', p, async () => { s = readFileSync(join(c.cfg.root, p), 'utf8'); return `${s.length} karakter`; }).then(() => s); },
  git: async (c: Ctx, args: string[]) => { let o = ''; await c.tool('git_oku', args.join(' '), async () => { const r = await run('git', args, c.cfg.root); if (r.code) throw new Error(r.out.slice(0, 300)); o = r.out; return o; }); return o; },
  test: async (c: Ctx, cwd = c.cfg.root) => { let o!: { code: number; out: string }; await c.tool('test_calistir', relative(c.cfg.root, cwd) || '.', async () => { o = await run(process.execPath, ['--test', '--test-reporter=spec', 'apps/*/test/*.test.ts'], cwd); return o.out.slice(-1500); }); const n = (k: string) => Number(new RegExp(`ℹ ${k} (\\d+)`).exec(o.out)?.[1] ?? 0); return { ok: o.code === 0 && n('pass') > 0, pass: n('pass'), fail: n('fail'), failed: [...new Set([...o.out.matchAll(/^\s*✖ (.+?) \([\d.]+ms\)/gm)].map((m) => m[1]!))], tail: o.out.slice(-4000) }; },
  tip: (c: Ctx, cwd = c.cfg.root) => c.tool('tip_denetimi', relative(c.cfg.root, cwd) || '.', async () => { const r = await run(process.execPath, [join(c.cfg.root, 'node_modules/typescript/bin/tsc'), '--noEmit', '-p', cwd], cwd); return { ok: r.code === 0, out: r.out.trim().slice(0, 3000) }; }),
  paket: (c: Ctx) => c.tool('paket_denetimi', 'npm audit --omit=dev', async () => { const cli = npmCli(), r = cli ? await run(process.execPath, [cli, 'audit', '--json', '--omit=dev'], c.cfg.root, 60_000) : await run('npm', ['audit', '--json', '--omit=dev'], c.cfg.root, 60_000); const j = JSON.parse(r.out.slice(r.out.indexOf('{'), r.out.lastIndexOf('}') + 1)); if (!j.metadata) throw new Error(`npm audit sonuç vermedi: ${j.message ?? j.error?.summary ?? 'bilinmiyor'}`); return Object.values(j.vulnerabilities ?? {}).map((v: any) => ({ name: v.name, severity: v.severity, range: v.range })); }),
  /** Yedeği bellekteki boş bir PostgreSQL'e geri yükler ve satır sayar. */
  yedekDene: (c: Ctx, file: string) => c.tool('yedek_dene', file, async () => { const d = await openDb({}); try { await migrate(d, productSchema); return { rows: await restore(d, file) }; } finally { await d.close(); } }),
  sistem: (c: Ctx) => c.tool('sistem_oku', 'bellek, disk, yük', async () => { const f = statfsSync(c.cfg.root); return { bellek: Math.round(100 * (1 - freemem() / totalmem())), disk: Math.round(100 * (1 - f.bavail / f.blocks)), yuk: Math.round(100 * loadavg()[0]! / cpus().length), acik_saat: Math.round(uptime() / 3600), node: process.version }; }),
  arsivler: (c: Ctx) => existsSync(c.cfg.backupDir) ? readdirSync(c.cfg.backupDir).filter((f) => f.endsWith('.json.gz')).map((f) => ({ f, at: statSync(join(c.cfg.backupDir, f)).mtime, kb: Math.round(statSync(join(c.cfg.backupDir, f)).size / 1024) })).sort((a, b) => +b.at - +a.at) : [],
};
/** Geliştirici ajanın yalıtılmış çalışma kopyası: ayrı git worktree, sınırlı yollar, testlere yalnızca ekleme. */
export function workspace(c: Ctx) {
  const branch = `ajan/gorev-${c.taskId}`, dir = join(mkdtempSync(join(tmpdir(), 'fabrika-')), 'kod');
  const safe = (p: string, write: boolean) => {
    const f = resolve(dir, p), r = relative(dir, f).split(sep).join('/');
    if (r.startsWith('..') || r === '' || !/^(apps|packages|docs)\//.test(r) || /(^|\/)(node_modules|\.git|\.env|data)(\/|$|\.)/.test(r)) throw new Error(`Bu yola izin yok: ${p}`);
    if (write && /\/test\//.test(r) && existsSync(f)) throw new Error('Var olan testler değiştirilemez; yeni test dosyası ekleyin');
    let up = f; while (!existsSync(up)) up = dirname(up); if (!(realpathSync(up) + sep).startsWith(realpathSync(dir) + sep)) throw new Error('Çalışma kopyası dışına çıkılamaz');
    return f;
  };
  const git = async (a: string[], cwd = dir) => { const r = await run('git', a, cwd); if (r.code) throw new Error(`git ${a[0]}: ${r.out.trim().slice(0, 300)}`); return r.out; };
  return { dir, branch,
    open: () => c.tool('calisma_kopyasi', `aç ${branch}`, async () => { await run('git', ['branch', '-D', branch], c.cfg.root); await git(['worktree', 'add', '-b', branch, dir, 'HEAD'], c.cfg.root); symlinkSync(join(c.cfg.root, 'node_modules'), join(dir, 'node_modules'), 'junction'); return branch; }),
    list: (p: string) => c.tool('calisma_kopyasi', `listele ${p}`, async () => (await git(['ls-files', '--', p || '.'])).slice(0, 8000)),
    read: (p: string) => { let s = ''; return c.tool('calisma_kopyasi', `oku ${p}`, async () => { s = readFileSync(safe(p, false), 'utf8'); return `${s.length} karakter`; }).then(() => s); },
    write: (p: string, s: string) => c.tool('calisma_kopyasi', `yaz ${p}`, async () => { const f = safe(p, true); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, s); return `${s.length} karakter yazıldı`; }),
    replace: (p: string, a: string, b: string) => c.tool('calisma_kopyasi', `değiştir ${p}`, async () => { const f = safe(p, true), s = readFileSync(f, 'utf8'); if (s.split(a).length !== 2) throw new Error('Aranan metin dosyada tam bir kez geçmeli'); writeFileSync(f, s.replace(a, () => b)); return 'değiştirildi'; }),
    commit: (msg: string) => c.tool('calisma_kopyasi', `kaydet: ${msg}`, async () => { await git(['add', '-A', 'apps', 'packages', 'docs']); await git(['-c', 'user.name=Fabrika Gelistirici Ajan', '-c', 'user.email=ajan@localhost', 'commit', '-m', msg]); return (await git(['diff', '--stat', 'HEAD~1'])).slice(0, 2000); }),
    close: async () => { rmSync(join(dir, 'node_modules'), { force: true }); await run('git', ['worktree', 'remove', '--force', dir], c.cfg.root); } };
}
export async function mergeBranch(cfg: Cfg, branch: string): Promise<string> {
  if (!/^ajan\/gorev-\d+$/.test(branch)) throw new Error('Geçersiz dal adı');
  const st = await run('git', ['status', '--porcelain', '--untracked-files=no'], cfg.root); if (st.out.trim()) throw new Error('Çalışma klasöründe kaydedilmemiş değişiklik var; önce onları kaydedin');
  const r = await run('git', ['-c', 'user.name=Fabrika', '-c', 'user.email=ajan@localhost', 'merge', '--no-ff', '-m', `Onaylandı: ${branch}`, branch], cfg.root); if (r.code) { await run('git', ['merge', '--abort'], cfg.root); throw new Error(`Birleştirme çakıştı: ${r.out.slice(0, 200)}`); }
  return 'Dal birleştirildi. Ürünü yeniden başlatınca etkin olur.';
}
