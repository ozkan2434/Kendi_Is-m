// Kullanım: npm run geri-yukle -- <yedek.json.gz>. Yalnızca BOŞ veritabanına yükler. Önce sistemi durdurun.
import { basename, join } from 'node:path';
import { loadEnv } from '../packages/core/env.ts';
import { migrate, openDb } from '../packages/core/db.ts';
import { restore } from '../packages/core/backup.ts';
import { readConfig } from '../apps/teklifkur/src/config.ts';
import { migrations as product } from '../apps/teklifkur/src/schema.ts';
import { migrations as factory } from '../apps/fabrika/src/schema.ts';
loadEnv(); const file = process.argv[2]; if (!file) { console.error('Yedek dosyasını yazın: npm run geri-yukle -- backups/teklifkur-….json.gz'); process.exit(1); }
const cfg = readConfig(), isF = basename(file).startsWith('fabrika'), db = await openDb(isF ? { url: process.env.FABRIKA_DATABASE_URL, dir: join(cfg.dataDir!, '../fabrika') } : { url: cfg.databaseUrl, dir: cfg.dataDir });
try { await migrate(db, isF ? factory : product); console.log(`${await restore(db, file)} satır geri yüklendi.`); } catch (e: any) { console.error(e.message); process.exitCode = 1; } finally { await db.close(); }
