import type { Db, Queryable, Row } from '../../../../packages/core/db.ts';
import { sha256, token } from '../../../../packages/core/crypto.ts';
import { CURRENCIES, marginBps, reprice, totals, type Item, type Rates } from '../money.ts';
import { UserError } from './auth.ts';
import { currentRates } from './rates.ts';
import { planOf } from './plans.ts';

export interface QuoteInput { customerId: string; title: string; currency: string; validUntil: string; discountBps: number; notes: string; terms: string; lang: string; items: Item[] }
const MAX = 9e13;
const bad = (tr: string, en: string) => new UserError(tr, en);
export const isUuid = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(s);

export function validate(i: QuoteInput) {
  if (!isUuid(i.customerId)) throw bad('Bir müşteri seçin.', 'Choose a customer.');
  if (!(CURRENCIES as readonly string[]).includes(i.currency)) throw bad('Para birimi desteklenmiyor.', 'Unsupported currency.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(i.validUntil) || isNaN(Date.parse(i.validUntil))) throw bad('Geçerlilik tarihi hatalı.', 'Invalid validity date.');
  if (!Number.isInteger(i.discountBps) || i.discountBps < 0 || i.discountBps > 10000) throw bad('İndirim %0 ile %100 arasında olmalı.', 'Discount must be between 0% and 100%.');
  if (!i.items.length) throw bad('En az bir kalem ekleyin.', 'Add at least one line.');
  if (i.items.length > 200) throw bad('Bir teklifte en fazla 200 kalem olabilir.', 'A quote can have at most 200 lines.');
  i.items.forEach((x, n) => {
    const e = (tr: string, en: string) => bad(`${n + 1}. kalem: ${tr}`, `Line ${n + 1}: ${en}`);
    if (!x.name.trim()) throw e('ad boş olamaz.', 'name is required.');
    if (!(x.qty > 0 && x.qty < 1e7)) throw e('miktar sıfırdan büyük olmalı.', 'quantity must be above zero.');
    if (!Number.isSafeInteger(x.price) || x.price < 0 || x.price * x.qty > MAX) throw e('fiyat hatalı.', 'invalid price.');
    if (!Number.isSafeInteger(x.cost) || x.cost < 0 || x.cost * x.qty > MAX) throw e('maliyet hatalı.', 'invalid cost.');
    if (!(CURRENCIES as readonly string[]).includes(x.cost_currency)) throw e('maliyet para birimi hatalı.', 'invalid cost currency.');
    if (![0, 1, 10, 20].includes(x.vat_rate)) throw e('KDV oranı 0, 1, 10 veya 20 olmalı.', 'VAT rate must be 0, 1, 10 or 20.');
  });
}
export const getItems = (db: Queryable, id: string) => db.q<Item & Row>('SELECT name,unit,qty,price,cost,cost_currency,vat_rate FROM quote_items WHERE quote_id=$1 ORDER BY pos', [id]);
export const event = (db: Queryable, id: string, kind: string, actor = '', meta: object = {}) => db.q('INSERT INTO quote_events(quote_id,kind,actor,meta) VALUES($1,$2,$3,$4)', [id, kind, actor, JSON.stringify(meta)]);
export async function getQuote(db: Queryable, orgId: string, id: string): Promise<Row> {
  const q = isUuid(id) ? await db.one(`SELECT q.*, valid_until::text AS valid_until, c.name AS customer, c.contact, c.email AS customer_email, c.phone AS customer_phone, c.address AS customer_address, c.tax_no AS customer_tax, u.name AS owner
    FROM quotes q JOIN customers c ON c.id=q.customer_id LEFT JOIN users u ON u.id=q.owner_id WHERE q.org_id=$1 AND q.id=$2`, [orgId, id]) : undefined;
  if (!q) throw new UserError('Teklif bulunamadı.', 'Quote not found.', 404);
  return q;
}
async function putItems(t: Queryable, id: string, items: Item[]) {
  await t.q('DELETE FROM quote_items WHERE quote_id=$1', [id]);
  await t.q(`INSERT INTO quote_items(quote_id,pos,name,unit,qty,price,cost,cost_currency,vat_rate)
    SELECT $1, x.pos, x.name, x.unit, x.qty, x.price, x.cost, x.cost_currency, x.vat_rate FROM jsonb_to_recordset($2::jsonb) AS x(pos int,name text,unit text,qty double precision,price bigint,cost bigint,cost_currency text,vat_rate int)`,
    [id, JSON.stringify(items.map((x, pos) => ({ ...x, pos, name: x.name.trim().slice(0, 300), unit: x.unit.trim().slice(0, 20) || 'adet' })))]);
}
export async function saveQuote(db: Db, org: Row, userId: string | null, i: QuoteInput, id?: string): Promise<string> {
  validate(i);
  const t0 = totals(i.items, i.discountBps);
  return db.tx(async (t) => {
    if (!(await t.one('SELECT 1 AS x FROM customers WHERE id=$1 AND org_id=$2', [i.customerId, org.id]))) throw bad('Müşteri bulunamadı.', 'Customer not found.');
    const f = [i.customerId, i.title.slice(0, 200), i.currency, i.validUntil, i.discountBps, i.notes.slice(0, 4000), i.terms.slice(0, 8000), i.lang === 'en' ? 'en' : 'tr', t0.subtotal, t0.discount, t0.vat, t0.total];
    if (id) {
      const r = await t.one(`UPDATE quotes SET customer_id=$3,title=$4,currency=$5,valid_until=$6,discount_bps=$7,notes=$8,terms=$9,lang=$10,subtotal=$11,discount=$12,vat=$13,total=$14,updated_at=now()
        WHERE org_id=$1 AND id=$2 AND status='draft' RETURNING id`, [org.id, id, ...f]);
      if (!r) throw new UserError('Yalnızca taslak teklif düzenlenebilir. Gönderilmiş teklif için revizyon açın.', 'Only drafts can be edited. Create a revision for a sent quote.', 409);
    } else {
      const o = (await t.one('UPDATE orgs SET quote_seq=quote_seq+1 WHERE id=$1 RETURNING quote_seq,quote_prefix,plan,plan_status,trial_ends_at,period_end', [org.id]))!;
      const lim = planOf(o as any).quotes;
      if (lim && o.plan_status !== 'trial') {
        const n = (await t.one(`SELECT count(*)::int AS n FROM quotes WHERE org_id=$1 AND revision=0 AND created_at >= date_trunc('month', now())`, [org.id]))!.n;
        if (n >= lim) throw new UserError(`Bu ayki ${lim} teklif hakkınız doldu. Sınırsız teklif için Ekip paketine geçin.`, `You have used this month's ${lim} quotes. Move to the Ekip plan for unlimited quotes.`, 402);
      }
      const number = `${o.quote_prefix}-${new Date().getFullYear()}-${String(o.quote_seq).padStart(4, '0')}`;
      id = (await t.one(`INSERT INTO quotes(org_id,number,owner_id,public_token,customer_id,title,currency,valid_until,discount_bps,notes,terms,lang,subtotal,discount,vat,total)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`, [org.id, number, userId, token(18), ...f]))!.id as string;
      await event(t, id, 'created');
    }
    await putItems(t, id!, i.items);
    return id!;
  });
}
const today = () => new Date(Date.now() + 3 * 36e5).toISOString().slice(0, 10); // Türkiye saati (UTC+3)
export async function markSent(db: Db, orgId: string, id: string, actor: string, channel: string) {
  await db.tx(async (t) => {
    const q = await getQuote(t, orgId, id);
    if (['sent', 'viewed'].includes(q.status)) return event(t, id, 'reshared', actor, { channel });
    if (q.status !== 'draft') throw new UserError('Bu teklif artık gönderilemez; revizyon açın.', 'This quote can no longer be sent; create a revision.', 409);
    if (q.valid_until < today()) throw bad('Geçerlilik tarihi geçmiş. Önce tarihi güncelleyin.', 'The validity date has passed. Update it first.');
    const { rates } = await currentRates(t, orgId), m = marginBps(await getItems(t, id), q.discount_bps, q.currency, rates);
    await t.q(`UPDATE quotes SET status='sent', sent_at=now(), rates=$2, sent_margin_bps=$3, now_margin_bps=$3, margin_alert=false, updated_at=now() WHERE id=$1`, [id, JSON.stringify(rates), m]);
    if (q.parent_id) await t.q(`UPDATE quotes SET status='superseded', margin_alert=false, updated_at=now() WHERE id=$1 AND org_id=$2 AND status IN ('sent','viewed','expired','declined')`, [q.parent_id, orgId]);
    await event(t, id, 'sent', actor, { channel });
    await t.q(`INSERT INTO events(name,org_id) VALUES('quote_sent',$1)`, [orgId]);
  });
}
/** Yeni revizyon taslağı. mode='kur' ise dövizli kalemlerin fiyatını bugünkü kura göre taşır. */
export async function revise(db: Db, org: Row, id: string, actor: string, mode: 'kopya' | 'kur'): Promise<string> {
  return db.tx(async (t) => {
    const q = await getQuote(t, org.id, id);
    if (q.status === 'draft') throw bad('Taslak zaten düzenlenebilir.', 'A draft can already be edited.');
    if (q.status === 'accepted' || q.status === 'superseded') throw new UserError('Onaylanmış veya yenilenmiş teklif revize edilemez; kopyalayıp yeni teklif açın.', 'An accepted or replaced quote cannot be revised.', 409);
    const open = await t.one(`SELECT id FROM quotes WHERE parent_id=$1 AND status='draft'`, [id]);
    if (open && mode === 'kopya') return open.id;
    if (open) await t.q('DELETE FROM quotes WHERE id=$1', [open.id]);
    let items = await getItems(t, id) as Item[];
    if (mode === 'kur') items = reprice(items, q.currency, q.rates as Rates, (await currentRates(t, org.id)).rates);
    const s = totals(items, q.discount_bps), rev = (await t.one('SELECT max(revision)::int AS r FROM quotes WHERE org_id=$1 AND number=$2', [org.id, q.number]))!.r + 1;
    const until = new Date(Date.now() + org.valid_days * 864e5).toISOString().slice(0, 10);
    const n = (await t.one(`INSERT INTO quotes(org_id,number,revision,parent_id,owner_id,public_token,customer_id,title,currency,valid_until,discount_bps,notes,terms,lang,subtotal,discount,vat,total)
      SELECT org_id,number,$3,id,owner_id,$4,customer_id,title,currency,$5,discount_bps,notes,terms,lang,$6,$7,$8,$9 FROM quotes WHERE org_id=$1 AND id=$2 RETURNING id`,
      [org.id, id, rev, token(18), until, s.subtotal, s.discount, s.vat, s.total]))!.id;
    await putItems(t, n, items);
    await event(t, n, mode === 'kur' ? 'repriced' : 'revised', actor, { from: q.total, to: s.total });
    return n;
  });
}
export async function publicQuote(db: Queryable, tok: string): Promise<Row | null> {
  if (!/^[\w-]{20,40}$/.test(tok)) return null;
  const q = await db.one(`SELECT q.*, q.valid_until::text AS valid_until, c.name AS customer, c.contact, c.address AS customer_address, c.tax_no AS customer_tax, to_jsonb(o) AS org, u.name AS owner,
    (SELECT public_token FROM quotes n WHERE n.parent_id=q.id AND n.status<>'draft' ORDER BY revision DESC LIMIT 1) AS newer
    FROM quotes q JOIN customers c ON c.id=q.customer_id JOIN orgs o ON o.id=q.org_id LEFT JOIN users u ON u.id=q.owner_id WHERE q.public_token=$1 AND q.status<>'draft'`, [tok]);
  return q ?? null;
}
export async function recordView(db: Db, tok: string) {
  await db.tx(async (t) => {
    const q = await t.one(`UPDATE quotes SET view_count=view_count+1, first_viewed_at=COALESCE(first_viewed_at,now()), last_viewed_at=now(), status=CASE WHEN status='sent' THEN 'viewed' ELSE status END
      WHERE public_token=$1 AND status<>'draft' RETURNING id, view_count`, [tok]);
    if (q) await event(t, q.id, 'viewed', '', { n: q.view_count });
  });
}
/** Onaylanan içeriğin değişmediğini sonradan gösterebilmek için içerik özeti. */
export const contentHash = (q: Row, items: Item[]) => sha256(JSON.stringify({ n: q.number, r: q.revision, c: q.currency, v: q.valid_until, t: q.total, d: q.discount_bps, terms: q.terms, notes: q.notes,
  items: items.map((i) => [i.name, i.unit, i.qty, i.price, i.vat_rate]) }));

export async function decide(db: Db, tok: string, d: { accept: boolean; name: string; role: string; reason: string; ip: string; ua: string; agreed: boolean }) {
  const name = d.name.trim().slice(0, 100);
  if (d.accept && (name.length < 3 || !d.agreed)) throw bad('Onay için adınızı yazın ve onay kutusunu işaretleyin.', 'Enter your name and tick the box to accept.');
  return db.tx(async (t) => {
    const q = await publicQuote(t, tok);
    if (!q) throw new UserError('Teklif bulunamadı.', 'Quote not found.', 404);
    const ev = { name, role: d.role.trim().slice(0, 100), reason: d.reason.trim().slice(0, 1000), ip: d.ip, ua: d.ua.slice(0, 250), at: new Date().toISOString(), hash: contentHash(q, await getItems(t, q.id)) };
    const r = await t.one(`UPDATE quotes SET status=$2, decided_at=now(), evidence=$3, margin_alert=false, updated_at=now() WHERE id=$1 AND status IN ('sent','viewed') AND valid_until >= $4 RETURNING id`,
      [q.id, d.accept ? 'accepted' : 'declined', JSON.stringify(ev), today()]);
    if (!r) throw new UserError('Bu teklif artık yanıtlanamıyor: süresi dolmuş, yenilenmiş veya daha önce yanıtlanmış.', 'This quote can no longer be answered: it expired, was replaced or was already answered.', 409);
    await event(t, q.id, d.accept ? 'accepted' : 'declined', name, d.accept ? {} : { reason: ev.reason });
    await t.q('INSERT INTO events(name,org_id) VALUES($1,$2)', [d.accept ? 'quote_accepted' : 'quote_declined', q.org_id]);
    return q;
  });
}
/** Açık tekliflerin marjını güncel kurla yeniden hesaplar; eşik aşılırsa uyarı açar. Yeni uyarıları döner. */
export async function recheckMargins(db: Db, orgId?: string): Promise<Row[]> {
  const fresh: Row[] = [];
  const open = await db.q(`SELECT q.id,q.org_id,q.number,q.total,q.currency,q.discount_bps,q.sent_margin_bps,q.now_margin_bps,q.margin_alert,o.margin_alert_bps,o.name AS org FROM quotes q JOIN orgs o ON o.id=q.org_id
    WHERE q.status IN ('sent','viewed') AND q.sent_margin_bps IS NOT NULL ${orgId ? 'AND q.org_id=$1' : ''}`, orgId ? [orgId] : []);
  const cache = new Map<string, Rates>();
  for (const q of open) {
    if (!cache.has(q.org_id)) cache.set(q.org_id, (await currentRates(db, q.org_id)).rates);
    const m = marginBps(await getItems(db, q.id), q.discount_bps, q.currency, cache.get(q.org_id)!);
    if (m === null) continue;
    const alert = q.sent_margin_bps - m >= q.margin_alert_bps || (m < 0 && q.sent_margin_bps >= 0);
    if (m !== q.now_margin_bps || alert !== q.margin_alert) await db.q('UPDATE quotes SET now_margin_bps=$2, margin_alert=$3 WHERE id=$1', [q.id, m, alert]);
    if (alert && !q.margin_alert) { await event(db, q.id, 'margin_alert', '', { from: q.sent_margin_bps, to: m }); fresh.push({ ...q, now_margin_bps: m }); }
  }
  return fresh;
}
export const expireQuotes = async (db: Db) => {
  const r = await db.q(`UPDATE quotes SET status='expired', margin_alert=false, updated_at=now() WHERE status IN ('sent','viewed') AND valid_until < $1 RETURNING id`, [today()]);
  for (const x of r) await event(db, x.id, 'expired');
  return r.length;
};
/** Bugün aranması gereken teklifler ve nedeni. */
export const followups = (db: Queryable, orgId: string) => db.q(`SELECT * FROM (SELECT q.id,q.number,q.revision,q.title,q.total,q.currency,q.status,q.valid_until::text AS valid_until,q.view_count,q.last_viewed_at,q.sent_at,q.margin_alert,q.sent_margin_bps,q.now_margin_bps,q.public_token,q.lang,
    c.name AS customer,c.contact,c.phone,c.email, CASE WHEN q.margin_alert THEN 'margin' WHEN q.valid_until <= $2::date + 1 THEN 'expiring'
      WHEN q.status='viewed' AND q.last_viewed_at < now() - make_interval(days => o.followup_days) THEN 'viewed'
      WHEN q.status='sent' AND q.sent_at < now() - make_interval(days => o.followup_days) THEN 'unopened' END AS why
    FROM quotes q JOIN customers c ON c.id=q.customer_id JOIN orgs o ON o.id=q.org_id
    WHERE q.org_id=$1 AND q.status IN ('sent','viewed') AND (q.snooze_until IS NULL OR q.snooze_until <= $2)) x
  WHERE why IS NOT NULL ORDER BY array_position(ARRAY['margin','expiring','viewed','unopened'], why), total DESC LIMIT 50`, [orgId, today()]);
