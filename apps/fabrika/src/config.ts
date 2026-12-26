import { join } from 'node:path';
import { ROOT } from '../../../packages/core/env.ts';
export interface Cfg { port: number; url: string; databaseUrl?: string; dataDir?: string; backupDir: string; trustProxy: boolean; panelHash: string; product: { url: string; token: string }; llm: { enabled: boolean; budget: number; model: string }; root: string; secret: string; loop: boolean }
export function readCfg(e = process.env): Cfg {
  const url = (e.FABRIKA_URL ?? 'http://localhost:4200').replace(/\/$/, '');
  if (!e.PANEL_PASSWORD_HASH || !e.INTERNAL_TOKEN) throw new Error('Önce "npm run kurulum" çalıştırın: PANEL_PASSWORD_HASH ve INTERNAL_TOKEN gerekli');
  const budget = Number(e.LLM_AYLIK_BUTCE_USD ?? 0);
  return { port: +(e.FABRIKA_PORT ?? 4200), url, databaseUrl: e.FABRIKA_DATABASE_URL || undefined, dataDir: join(ROOT, 'data', 'fabrika'), backupDir: e.BACKUP_DIR ?? join(ROOT, 'backups'), trustProxy: e.TRUST_PROXY === '1',
    panelHash: e.PANEL_PASSWORD_HASH, product: { url: (e.URUN_IC_URL ?? 'http://localhost:4100').replace(/\/$/, ''), token: e.INTERNAL_TOKEN },
    // Para harcama yetkisi bütçeyle verilir: anahtar olsa bile bütçe 0 iken model çağrılmaz.
    llm: { enabled: !!e.ANTHROPIC_API_KEY && budget > 0, budget, model: e.AI_MODEL ?? 'claude-opus-5-6' }, root: ROOT, secret: e.APP_SECRET ?? 'yalnizca-yerel-gelistirme', loop: e.FABRIKA_DONGU !== '0' };
}
