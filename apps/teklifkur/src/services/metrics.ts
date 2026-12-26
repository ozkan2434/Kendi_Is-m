import type { Db } from '../../../../packages/core/db.ts';
import { mrr } from './billing.ts';
import type { Config } from '../config.ts';
/** Fabrika panelinin okuduğu ölçüler. Demo hesaplar hiçbir sayıya girmez. */
export async function metrics(db: Db, cfg: Config) {
  const o = (await db.one(`SELECT count(*)::int AS orgs, count(*) FILTER (WHERE plan_status='trial' AND trial_ends_at>now())::int AS trials,
      count(*) FILTER (WHERE plan_status IN ('active','past_due') AND period_end>now())::int AS subs,
      count(*) FILTER (WHERE plan_status='trial' AND trial_ends_at<=now())::int AS lapsed FROM orgs WHERE NOT is_demo`))!;
  const r = (await db.one(`SELECT COALESCE(sum(net),0) AS net, COALESCE(sum(vat),0) AS vat, COALESCE(sum(net) FILTER (WHERE paid_at>=date_trunc('month',now())),0) AS month, count(*)::int AS n FROM orders WHERE status='paid'`))!;
  const q = (await db.one(`SELECT count(*)::int AS all_, count(*) FILTER (WHERE q.sent_at IS NOT NULL)::int AS sent, count(*) FILTER (WHERE status='accepted')::int AS accepted, count(*) FILTER (WHERE margin_alert)::int AS alerts
      FROM quotes q JOIN orgs o ON o.id=q.org_id WHERE NOT o.is_demo`))!;
  const funnel = await db.q(`SELECT e.name, count(DISTINCT CASE WHEN e.org_id IS NOT NULL THEN e.org_id::text ELSE visitor END)::int AS n FROM events e LEFT JOIN orgs o ON o.id=e.org_id
      WHERE e.at>now()-interval '30 days' AND NOT COALESCE(o.is_demo,false) GROUP BY e.name`);
  const daily = await db.q(`SELECT d::date::text AS day, (SELECT count(DISTINCT visitor)::int FROM events WHERE name='page' AND at>=d AND at<d+interval '1 day') AS visitors,
      (SELECT count(*)::int FROM orgs WHERE NOT is_demo AND created_at>=d AND created_at<d+interval '1 day') AS signups FROM generate_series(date_trunc('day',now())-interval '29 days', date_trunc('day',now()), interval '1 day') d`);
  const sources = await db.q(`SELECT COALESCE(NULLIF(source,''),'doğrudan') AS source, count(DISTINCT visitor)::int AS n FROM events WHERE name='page' AND at>now()-interval '30 days' GROUP BY 1 ORDER BY 2 DESC LIMIT 8`);
  const pages = await db.q(`SELECT path, count(*)::int AS n FROM events WHERE name='page' AND at>now()-interval '30 days' GROUP BY 1 ORDER BY 2 DESC LIMIT 10`);
  const ops = (await db.one(`SELECT (SELECT count(*)::int FROM errors WHERE at>now()-interval '24 hours') AS errors24, (SELECT count(*)::int FROM emails WHERE status='queued') AS mail_queued,
      (SELECT count(*)::int FROM emails WHERE status='failed') AS mail_failed, (SELECT count(*)::int FROM tickets WHERE status='open') AS open_tickets, (SELECT max(day)::text FROM rates) AS rate_day,
      (SELECT count(*)::int FROM leads WHERE unsubscribed_at IS NULL) AS leads, (SELECT count(*)::int FROM audit_logs WHERE action='giris.basarisiz' AND at>now()-interval '24 hours') AS failed_logins`))!;
  return { at: new Date().toISOString(), customers: o, revenue: { mrr: await mrr(db), net: Number(r.net), vat: Number(r.vat), month: Number(r.month), payments: r.n }, quotes: { total: q.all_, sent: q.sent, accepted: q.accepted, alerts: q.alerts },
    funnel: Object.fromEntries(funnel.map((x) => [x.name, x.n])), daily, sources, pages, ops,
    config: { appUrl: cfg.appUrl, db: db.kind, smtp: !!cfg.smtpUrl, paddle: !!cfg.paddle, bank: !!cfg.bank, company: !!(cfg.company.name && cfg.company.address), support: !!cfg.supportEmail, ai: cfg.ai.enabled, https: cfg.appUrl.startsWith('https://') } };
}
