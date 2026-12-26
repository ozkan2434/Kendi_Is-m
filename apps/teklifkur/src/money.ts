export const CURRENCIES = ['TRY', 'USD', 'EUR', 'GBP'] as const;
export type Rates = Record<string, number>; // 1 birim döviz = kaç TL
export interface Item { name: string; unit: string; qty: number; price: number; cost: number; cost_currency: string; vat_rate: number }
export interface Totals { subtotal: number; discount: number; vat: number; total: number }

/** "1.234,56", "1234.56", "1,234.56", "1.500" (bin beş yüz) biçimlerini kabul eder. Geçersizse NaN. */
export function parseNum(v: unknown): number {
  let s = String(v ?? '').trim().replace(/[\s₺$€£%]/g, '');
  if (!s) return 0;
  if (!/^-?[\d.,]+$/.test(s)) return NaN;
  const c = s.lastIndexOf(','), d = s.lastIndexOf('.');
  if (c >= 0 && d >= 0) s = c > d ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else if (c >= 0) s = s.replace(',', '.');
  else if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  return Number(s);
}
export const toMinor = (v: unknown) => Math.round(parseNum(v) * 100);

export function totals(items: Item[], discountBps: number): Totals {
  let subtotal = 0, discount = 0, vat = 0;
  for (const i of items) {
    const line = Math.round(i.qty * i.price), disc = Math.round((line * discountBps) / 10000);
    subtotal += line; discount += disc; vat += Math.round(((line - disc) * i.vat_rate) / 100);
  }
  return { subtotal, discount, vat, total: subtotal - discount + vat };
}

/** Tutarı bir para biriminden diğerine çevirir; gereken kur yoksa null. */
export function convert(amount: number, from: string, to: string, rates: Rates): number | null {
  if (from === to) return amount;
  const f = from === 'TRY' ? 1 : rates[from], t = to === 'TRY' ? 1 : rates[to];
  return f && t ? (amount * f) / t : null;
}

/** İndirim sonrası, KDV hariç brüt kâr marjı (baz puan). Kur eksikse veya maliyet hiç girilmemişse null. */
export function marginBps(items: Item[], discountBps: number, currency: string, rates: Rates): number | null {
  if (!items.some((i) => i.cost > 0)) return null;
  const t = totals(items, discountBps), net = t.subtotal - t.discount;
  if (net <= 0) return null;
  let cost = 0;
  for (const i of items) {
    const c = convert(i.cost * i.qty, i.cost_currency, currency, rates);
    if (c === null) return null;
    cost += c;
  }
  return Math.round(((net - cost) / net) * 10000);
}

/** Dövizli maliyeti olan kalemlerin fiyatını, eski kurdaki kâr oranını koruyacak şekilde yeni kura taşır. */
export function reprice(items: Item[], currency: string, old: Rates, now: Rates): Item[] {
  return items.map((i) => {
    if (i.cost <= 0 || i.cost_currency === currency) return { ...i };
    const a = convert(i.cost, i.cost_currency, currency, old), b = convert(i.cost, i.cost_currency, currency, now);
    return a && b ? { ...i, price: Math.round((i.price * b) / a) } : { ...i };
  });
}
const SYM: Record<string, string> = { TRY: '₺', USD: '$', EUR: '€', GBP: '£' };
export function fmt(minor: number, cur = 'TRY', loc = 'tr'): string {
  const n = new Intl.NumberFormat(loc === 'tr' ? 'tr-TR' : 'en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Math.abs(minor) / 100);
  return `${minor < 0 ? '-' : ''}${SYM[cur] ?? cur + ' '}${n}`;
}
export const pct = (bps: number | null | undefined, loc = 'tr') => bps == null ? '–' :
  loc === 'tr' ? `%${(bps / 100).toFixed(1).replace('.', ',')}` : `${(bps / 100).toFixed(1)}%`;
export const num = (n: number, loc = 'tr', d = 4) => new Intl.NumberFormat(loc === 'tr' ? 'tr-TR' : 'en-GB', { maximumFractionDigits: d }).format(n);
