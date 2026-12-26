import type { Db, Queryable } from '../../../../packages/core/db.ts';
import type { Rates } from '../money.ts';

export const TCMB_URL = 'https://www.tcmb.gov.tr/kurlar/today.xml';
/** TCMB günlük kur dosyasından döviz satış kurlarını okur (birim 1'e indirgenir). */
export function parseTcmb(xml: string): { day: string; rates: Rates } {
  const d = /Tarih="(\d{2})\.(\d{2})\.(\d{4})"/.exec(xml);
  if (!d) throw new Error('TCMB yanıtında tarih bulunamadı');
  const rates: Rates = {};
  for (const m of xml.matchAll(/<Currency\b[^>]*\bKod="(USD|EUR|GBP)"[^>]*>([\s\S]*?)<\/Currency>/g)) {
    const unit = Number(/<Unit>(\d+)<\/Unit>/.exec(m[2]!)?.[1] ?? 1), sell = Number(/<ForexSelling>([\d.]+)<\/ForexSelling>/.exec(m[2]!)?.[1]);
    if (sell > 0) rates[m[1]!] = sell / unit;
  }
  if (!rates.USD || !rates.EUR) throw new Error('TCMB yanıtında USD/EUR kuru yok');
  return { day: `${d[3]}-${d[2]}-${d[1]}`, rates };
}
export async function refreshRates(db: Db, f: typeof fetch = fetch): Promise<{ day: string; rates: Rates }> {
  const r = await f(TCMB_URL, { signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`TCMB HTTP ${r.status}`);
  const p = parseTcmb(await r.text());
  for (const [c, v] of Object.entries(p.rates)) await db.q(
    `INSERT INTO rates(day,currency,rate,source) VALUES($1,$2,$3,'TCMB') ON CONFLICT(day,currency) DO UPDATE SET rate=excluded.rate, source=excluded.source, fetched_at=now()`, [p.day, c, v]);
  return p;
}
/** Kuruluşun elle girdiği kur, TCMB kurunun önüne geçer. */
export async function currentRates(db: Queryable, orgId?: string): Promise<{ rates: Rates; day: string | null; manual: string[] }> {
  const rows = await db.q(`SELECT DISTINCT ON (currency) currency, rate, day::text AS day FROM rates ORDER BY currency, day DESC`);
  const own = orgId ? await db.q('SELECT currency, rate FROM org_rates WHERE org_id=$1', [orgId]) : [];
  const rates: Rates = {};
  for (const r of [...rows, ...own]) rates[r.currency] = Number(r.rate);
  return { rates, day: rows.map((r) => r.day as string).sort().at(-1) ?? null, manual: own.map((r) => r.currency) };
}
