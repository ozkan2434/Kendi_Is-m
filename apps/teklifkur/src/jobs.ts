import type { Db } from '../../../packages/core/db.ts';
import { log } from '../../../packages/core/http.ts';
import { backup } from '../../../packages/core/backup.ts';
import type { Config } from './config.ts';
import { flushMail, queueMail } from './services/mail.ts';
import { refreshRates } from './services/rates.ts';
import { expireQuotes, followups, recheckMargins } from './services/quotes.ts';
import { purgeDemos } from './services/demo.ts';
import { fmt, pct } from './money.ts';

export async function alertOwners(db: Db, cfg: Config) {
  const fresh = await recheckMargins(db), by = new Map<string, typeof fresh>();
  for (const f of fresh) by.set(f.org_id, [...(by.get(f.org_id) ?? []), f]);
  for (const [org, list] of by) for (const u of await db.q(`SELECT u.email FROM memberships m JOIN users u ON u.id=m.user_id JOIN orgs o ON o.id=m.org_id WHERE m.org_id=$1 AND m.role='owner' AND NOT o.is_demo AND u.email_verified_at IS NOT NULL`, [org]))
    await queueMail(db, { orgId: org, to: u.email, subject: `${list.length} teklifinizin kârı kur nedeniyle düştü`, body: list.map((q) => `${q.number}: ${fmt(q.total, q.currency)}, kâr ${pct(q.sent_margin_bps)} iken ${pct(q.now_margin_bps)} oldu`).join('\n') + `\n\nİncelemek ve yeniden fiyatlamak için: ${cfg.appUrl}/panel` });
  return fresh.length;
}
async function digest(db: Db, cfg: Config) {
  for (const o of await db.q(`SELECT o.id, u.email FROM orgs o JOIN memberships m ON m.org_id=o.id AND m.role='owner' JOIN users u ON u.id=m.user_id WHERE NOT o.is_demo AND u.email_verified_at IS NOT NULL`)) {
    const f = await followups(db, o.id); if (!f.length) continue;
    await queueMail(db, { orgId: o.id, to: o.email, subject: `Bugün ${f.length} teklif sizden haber bekliyor`, body: f.slice(0, 15).map((q) => `${q.customer}: ${q.number}, ${fmt(q.total, q.currency)}`).join('\n') + `\n\n${cfg.appUrl}/panel` });
  }
}
const cleanup = async (db: Db) => {
  await db.q('DELETE FROM sessions WHERE expires_at<now()'); await db.q(`DELETE FROM tokens WHERE expires_at<now()-interval '7 days'`);
  await db.q(`DELETE FROM events WHERE at<now()-interval '400 days'`); await db.q(`DELETE FROM errors WHERE at<now()-interval '60 days'`); await purgeDemos(db);
};
export function startJobs(db: Db, cfg: Config): () => void {
  let last = '';
  const run = (name: string, fn: () => Promise<unknown>) => fn().catch(async (e) => { log('error', `iş başarısız: ${name}`, { err: e.message }); await db.q('INSERT INTO errors(message,stack,path) VALUES($1,$2,$3)', [String(e.message).slice(0, 500), String(e.stack ?? '').slice(0, 4000), `iş:${name}`]).catch(() => {}); });
  const minute = setInterval(() => void run('e-posta', () => flushMail(db, cfg)), 60_000);
  const hourly = async () => {
    await run('kur', () => refreshRates(db)); await run('süre', () => expireQuotes(db)); await run('marj', () => alertOwners(db, cfg));
    const tr = new Date(Date.now() + 3 * 36e5), d = tr.toISOString().slice(0, 10), h = tr.getUTCHours();
    if (h >= 8 && last !== d) { last = d; if (h < 11 && ![0, 6].includes(tr.getUTCDay())) await run('özet', () => digest(db, cfg)); await run('temizlik', () => cleanup(db)); await run('yedek', () => backup(db, cfg.backupDir, 'teklifkur')); }
  };
  void hourly();
  const hour = setInterval(() => void hourly(), 36e5);
  return () => { clearInterval(minute); clearInterval(hour); };
}
