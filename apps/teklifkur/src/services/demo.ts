import type { Db } from '../../../../packages/core/db.ts';
import { token } from '../../../../packages/core/crypto.ts';
import { createSession, type Auth } from './auth.ts';
import { decide, event, markSent, recheckMargins, recordView, saveQuote } from './quotes.ts';
import type { Item } from '../money.ts';

const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
/** 24 saat yaşayan, hayali verilerle dolu deneme alanı. Ölçülere girmez, e-posta göndermez. */
export async function createDemo(db: Db, loc: string, ip: string, ua: string): Promise<string> {
  const { u, o } = await db.tx(async (t) => {
    const u = (await t.one(`INSERT INTO users(email,name,password_hash,locale) VALUES($1,$2,'-',$3) RETURNING id`, [`demo-${token(9)}@demo.invalid`, loc === 'en' ? 'Demo User' : 'Demo Kullanıcı', loc]))!;
    const o = (await t.one(`INSERT INTO orgs(name,email,phone,address,is_demo,trial_ends_at,default_terms,iban) VALUES('Örnek Güvenlik Sistemleri','demo@demo.invalid','','Örnek Mah. Deneme Sok. No: 1, İstanbul',true,now()+interval '1 day',$1,'') RETURNING *`,
      ['Teslim: sipariş onayından sonra 5 iş günü.\nÖdeme: %50 siparişte, %50 teslimde.\nFiyatlar geçerlilik tarihine kadar sabittir.']))!;
    await t.q(`INSERT INTO memberships(org_id,user_id,role) VALUES($1,$2,'owner')`, [o.id, u.id]);
    for (const [c, v] of [['USD', 40], ['EUR', 46], ['GBP', 53]] as const) await t.q('INSERT INTO org_rates(org_id,currency,rate) VALUES($1,$2,$3)', [o.id, c, v]);
    return { u, o };
  });
  const cust: string[] = [];
  for (const [n, k] of [['Deniz Apart Yönetimi', 'Deniz K.'], ['Kuzey Depolama A.Ş.', 'Ekin T.'], ['Mavi Klinik', 'Umut S.'], ['Çınar Site Yönetimi', 'Derya A.']])
    cust.push((await db.one('INSERT INTO customers(org_id,name,contact) VALUES($1,$2,$3) RETURNING id', [o.id, n, k]))!.id);
  const P: [string, string, string, number, string, number][] = [['KMR-4MP', '4 MP IP kamera', 'adet', 5200, 'USD', 3000], ['NVR-16', '16 kanal kayıt cihazı', 'adet', 14500, 'USD', 2800], ['HDD-4T', '4 TB disk', 'adet', 9800, 'USD', 1800],
    ['CAT6', 'CAT6 kablo', 'metre', 1400, 'TRY', 4500], ['ISC-MNT', 'Montaj ve devreye alma', 'nokta', 45000, 'TRY', 6000], ['SWT-16P', '16 port PoE switch', 'adet', 17500, 'USD', 2500]];
  for (const p of P) await db.q('INSERT INTO products(org_id,code,name,unit,cost,cost_currency,markup_bps) VALUES($1,$2,$3,$4,$5,$6,$7)', [o.id, ...p]);
  const it = (n: number, qty: number, price: number): Item => ({ name: P[n]![1], unit: P[n]![2], qty, price, cost: P[n]![3], cost_currency: P[n]![4], vat_rate: 20 });
  const mk = (c: number, title: string, until: number, items: Item[]) => saveQuote(db, o, u.id, { customerId: cust[c]!, title, currency: 'TRY', validUntil: day(until), discountBps: 0, notes: '', terms: o.default_terms, lang: 'tr', items });
  const a = await mk(1, 'Depo kamera sistemi', 6, [it(0, 24, 270400), it(1, 2, 742400), it(2, 4, 462500), it(3, 900, 2030), it(4, 24, 72000)]);
  const b = await mk(0, 'Bina girişi ve otopark', 1, [it(0, 8, 268000), it(1, 1, 740000), it(3, 250, 2100), it(4, 8, 75000)]);
  const c = await mk(2, 'Klinik iç mekân kameraları', 9, [it(0, 6, 275000), it(5, 1, 880000), it(4, 6, 70000)]);
  const d = await mk(3, 'Site çevre güvenliği', 12, [it(0, 16, 265000), it(1, 1, 735000), it(4, 16, 71000)]);
  const e = await mk(2, 'Ek bina genişletme', 14, [it(0, 4, 275000), it(4, 4, 75000)]);
  for (const id of [a, b, c, d]) await markSent(db, o.id, id, 'Demo', 'demo');
  const tok = async (id: string) => (await db.one('SELECT public_token AS t FROM quotes WHERE id=$1', [id]))!.t as string;
  await recordView(db, await tok(a)); await recordView(db, await tok(a)); await recordView(db, await tok(b)); await recordView(db, await tok(c));
  await decide(db, await tok(c), { accept: true, name: 'Umut S.', role: 'Klinik müdürü', reason: '', ip: '192.0.2.10', ua: 'demo', agreed: true });
  await db.q(`UPDATE quotes SET sent_at=now()-interval '4 days', first_viewed_at=CASE WHEN first_viewed_at IS NULL THEN NULL ELSE now()-interval '3 days' END, last_viewed_at=CASE WHEN last_viewed_at IS NULL THEN NULL ELSE now()-interval '3 days' END WHERE org_id=$1 AND status<>'draft'`, [o.id]);
  await db.q(`UPDATE quote_events SET at=at-interval '4 days' WHERE quote_id IN (SELECT id FROM quotes WHERE org_id=$1) AND kind IN ('created','sent')`, [o.id]);
  await db.q('UPDATE org_rates SET rate=rate*1.06, updated_at=now() WHERE org_id=$1', [o.id]);
  await recheckMargins(db, o.id); void e; void event;
  return createSession(db, u.id, o.id, ip, ua, 24);
}
export async function purgeDemos(db: Db) {
  return db.tx(async (t) => {
    const us = await t.q(`SELECT m.user_id FROM memberships m JOIN orgs o ON o.id=m.org_id WHERE o.is_demo AND o.created_at < now()-interval '1 day'`);
    // quotes.customer_id kısıtı nedeniyle önce teklifler
    await t.q(`DELETE FROM quotes WHERE org_id IN (SELECT id FROM orgs WHERE is_demo AND created_at < now()-interval '1 day')`);
    await t.q(`DELETE FROM orgs WHERE is_demo AND created_at < now()-interval '1 day'`);
    for (const x of us) await t.q('DELETE FROM users WHERE id=$1', [x.user_id]);
    return us.length;
  });
}
export const isDemo = (a: Auth) => !!a.org.is_demo;
