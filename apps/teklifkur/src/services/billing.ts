import type { Db, Queryable, Row } from '../../../../packages/core/db.ts';
import { hmac, safeEqual, token } from '../../../../packages/core/crypto.ts';
import type { Config } from '../config.ts';
import { PLANS, VAT, type PlanId } from './plans.ts';
import { audit, UserError } from './auth.ts';
import { queueMail } from './mail.ts';

export async function createTransferOrder(db: Db, cfg: Config, org: Row, userId: string, plan: string, period: string): Promise<Row> {
  if (!cfg.bank) throw new UserError('Havale ile ödeme henüz açılmadı.', 'Bank transfer is not available yet.', 409);
  const p = PLANS[plan as PlanId];
  if (!p || !['monthly', 'yearly'].includes(period)) throw new UserError('Paket seçimi geçersiz.', 'Invalid plan.');
  const net = period === 'yearly' ? p.yearly : p.monthly, vat = Math.round((net * VAT) / 100);
  return db.tx(async (t) => {
    await t.q(`UPDATE orders SET status='canceled' WHERE org_id=$1 AND status='pending' AND method='havale'`, [org.id]);
    const ref = 'TK' + token(8).replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 7).padEnd(7, 'X');
    const o = (await t.one(`INSERT INTO orders(org_id,ref,plan,period,net,vat,total,method) VALUES($1,$2,$3,$4,$5,$6,$7,'havale') RETURNING *`, [org.id, ref, p.id, period, net, vat, net + vat]))!;
    await audit(t, { org: org.id, user: userId, action: 'siparis.acildi', target: ref });
    return o;
  });
}
/** Ödemesi doğrulanan siparişi işler ve dönemi uzatır. Aynı sipariş ikinci kez işlenmez. */
export async function confirmOrder(db: Db, id: string, by: string): Promise<Row> {
  return db.tx(async (t) => {
    const o = await t.one(`UPDATE orders SET status='paid', paid_at=now() WHERE id=$1 AND status='pending' RETURNING *`, [id]);
    if (!o) throw new UserError('Sipariş bulunamadı veya daha önce sonuçlandı.', 'Order not found or already settled.', 409);
    await t.q(`UPDATE orgs SET plan=$2, plan_status='active', period_end = GREATEST(COALESCE(period_end, now()), now()) + $3::interval WHERE id=$1`, [o.org_id, o.plan, o.period === 'yearly' ? '1 year' : '1 month']);
    await audit(t, { org: o.org_id, action: 'odeme.onaylandi', target: `${o.ref} (${by})` });
    await t.q(`INSERT INTO events(name,org_id) VALUES('paid',$1)`, [o.org_id]);
    const org = (await t.one('SELECT name,email FROM orgs WHERE id=$1', [o.org_id]))!;
    await queueMail(t, { orgId: o.org_id, to: org.email, subject: 'Ödemeniz alındı, paketiniz açıldı', body: `Merhaba,\n\n${o.ref} numaralı siparişinizin ödemesi alındı. ${PLANS[o.plan as PlanId].name} paketiniz açık.` });
    return o;
  });
}
/** Paddle-Signature: ts=...;h1=... (birden çok h1 olabilir). 5 dakikadan eski imza reddedilir. */
export function verifyPaddle(header: string, raw: string, secret: string, now = Date.now()): boolean {
  const parts = header.split(';').map((x) => x.split('=')), ts = parts.find((x) => x[0] === 'ts')?.[1];
  if (!ts || Math.abs(now / 1000 - +ts) > 300) return false;
  const want = hmac(secret, `${ts}:${raw}`);
  return parts.some((x) => x[0] === 'h1' && safeEqual(x[1] ?? '', want));
}
export async function handlePaddle(db: Db, cfg: Config, ev: any): Promise<string> {
  const d = ev.data ?? {}, orgId = d.custom_data?.org_id as string | undefined;
  return db.tx(async (t) => {
    if (!(await t.one('INSERT INTO webhook_events(id,kind) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING id', [ev.event_id, ev.event_type]))) return 'tekrar';
    const org = await (orgId ? t.one('SELECT id FROM orgs WHERE id::text=$1', [orgId]) : d.subscription_id || d.id ? t.one('SELECT id FROM orgs WHERE provider_sub=$1', [d.subscription_id ?? d.id]) : undefined);
    if (!org) return 'kuruluş yok';
    const price = d.items?.[0]?.price?.id as string | undefined, key = Object.entries(cfg.paddle?.prices ?? {}).find(([, v]) => v === price)?.[0];
    const [plan, period] = (key ?? '').split('_');
    if (/^subscription\.(created|activated|updated|resumed|trialing|past_due|canceled|paused)$/.test(ev.event_type)) {
      const st = d.status === 'active' || d.status === 'trialing' ? 'active' : d.status === 'past_due' ? 'past_due' : 'canceled';
      await t.q(`UPDATE orgs SET plan_status=$2, provider_sub=$3, plan=COALESCE($4,plan), period_end=COALESCE($5::timestamptz, period_end) WHERE id=$1`,
        [org.id, st, d.id, plan && plan in PLANS ? plan : null, d.current_billing_period?.ends_at ?? null]);
      await audit(t, { org: org.id, action: `paddle.${ev.event_type}`, target: d.id });
    } else if (ev.event_type === 'transaction.completed' && plan && plan in PLANS) {
      const tot = d.details?.totals ?? {};
      if (d.currency_code !== 'TRY') { await audit(t, { org: org.id, action: 'paddle.tl_disi_odeme', target: d.id }); return 'TL dışı'; }
      await t.q(`INSERT INTO orders(org_id,ref,plan,period,net,vat,total,method,status,provider_ref,paid_at) VALUES($1,$2,$3,$4,$5,$6,$7,'paddle','paid',$8,now()) ON CONFLICT(provider_ref) DO NOTHING`,
        [org.id, 'PD' + token(6), plan, period === 'yearly' ? 'yearly' : 'monthly', +(tot.total ?? 0) - +(tot.tax ?? 0), +(tot.tax ?? 0), +(tot.total ?? 0), d.id]);
      await t.q(`INSERT INTO events(name,org_id) VALUES('paid',$1)`, [org.id]);
    }
    return 'işlendi';
  });
}
/** Aylık tekrarlayan gelir: ödenmiş dönemi süren kuruluşların son ödemesinin aylık karşılığı (KDV hariç). */
export const mrr = async (db: Queryable) => Number((await db.one(`SELECT COALESCE(sum(m),0) AS v FROM (SELECT DISTINCT ON (o.org_id) CASE WHEN o.period='yearly' THEN o.net/12 ELSE o.net END AS m
  FROM orders o JOIN orgs g ON g.id=o.org_id WHERE o.status='paid' AND g.plan_status IN ('active','past_due') AND g.period_end>now() AND NOT g.is_demo ORDER BY o.org_id, o.paid_at DESC) x`))!.v);
