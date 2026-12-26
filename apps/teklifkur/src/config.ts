import { join } from 'node:path';
import { ROOT } from '../../../packages/core/env.ts';

export interface Config {
  port: number; appUrl: string; databaseUrl?: string; dataDir?: string; backupDir: string; trustProxy: boolean; internalToken: string;
  smtpUrl?: string; mailFrom: string; supportEmail: string;
  paddle?: { clientToken: string; webhookSecret: string; env: 'sandbox' | 'production'; prices: Record<string, string> };
  bank?: { name: string; iban: string; holder: string };
  company: { name: string; address: string; taxNo: string };
  ai: { enabled: boolean; model: string; dailyLimit: number }; secret: string; jobs: boolean;
}
export function readConfig(e = process.env): Config {
  const appUrl = (e.APP_URL ?? 'http://localhost:4100').replace(/\/$/, '');
  const prod = e.NODE_ENV === 'production';
  if (prod) for (const k of ['APP_URL', 'DATABASE_URL', 'APP_SECRET', 'INTERNAL_TOKEN']) if (!e[k]) throw new Error(`Üretimde ${k} zorunlu`);
  return {
    port: +(e.PORT ?? 4100), appUrl, databaseUrl: e.DATABASE_URL || undefined, dataDir: join(ROOT, 'data', 'teklifkur'),
    backupDir: e.BACKUP_DIR ?? join(ROOT, 'backups'), trustProxy: e.TRUST_PROXY === '1', internalToken: e.INTERNAL_TOKEN ?? '',
    smtpUrl: e.SMTP_URL || undefined, mailFrom: e.MAIL_FROM ?? 'TeklifPusula <bildirim@localhost>', supportEmail: e.SUPPORT_EMAIL ?? '',
    paddle: e.PADDLE_CLIENT_TOKEN && e.PADDLE_WEBHOOK_SECRET ? {
      clientToken: e.PADDLE_CLIENT_TOKEN, webhookSecret: e.PADDLE_WEBHOOK_SECRET, env: e.PADDLE_ENV === 'production' ? 'production' : 'sandbox',
      prices: JSON.parse(e.PADDLE_PRICES ?? '{}') } : undefined,
    bank: e.BANK_IBAN ? { iban: e.BANK_IBAN, name: e.BANK_NAME ?? '', holder: e.BANK_HOLDER ?? '' } : undefined,
    company: { name: e.COMPANY_NAME ?? '', address: e.COMPANY_ADDRESS ?? '', taxNo: e.COMPANY_TAX_NO ?? '' },
    ai: { enabled: !!e.ANTHROPIC_API_KEY && e.AI_DRAFTS === '1', model: e.AI_MODEL ?? 'claude-opus-5-6', dailyLimit: +(e.AI_DAILY_LIMIT ?? 20) },
    secret: e.APP_SECRET ?? 'yalnizca-yerel-gelistirme', jobs: e.JOBS !== '0',
  };
}
