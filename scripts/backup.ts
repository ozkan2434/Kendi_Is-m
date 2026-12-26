// Çalışan sistemde yedek: ürün iç API'den, PostgreSQL varsa doğrudan. Panel veritabanı yalnızca PostgreSQL'de doğrudan yedeklenir.
import { loadEnv } from '../packages/core/env.ts';
import { openDb } from '../packages/core/db.ts';
import { backup } from '../packages/core/backup.ts';
import { readConfig } from '../apps/teklifkur/src/config.ts';
loadEnv(); const cfg = readConfig();
for (const [name, url] of [['teklifkur', cfg.databaseUrl], ['fabrika', process.env.FABRIKA_DATABASE_URL]] as const) if (url) { const db = await openDb({ url }), r = await backup(db, cfg.backupDir, name); await db.close(); console.log(`${name}: ${r.rows} satır, ${r.file}`); }
if (!cfg.databaseUrl) { const r = await fetch(`${process.env.URUN_IC_URL ?? 'http://localhost:4100'}/internal/backup`, { method: 'POST', headers: { authorization: `Bearer ${cfg.internalToken}` } }).catch(() => null); if (!r?.ok) { console.error('Yedek alınamadı. Gömülü veritabanında önce "npm start" ile sistemi açın.'); process.exit(1); } const j: any = await r.json(); console.log(`teklifkur: ${j.rows} satır, ${j.file}`); }
