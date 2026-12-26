import nodemailer, { type Transporter } from 'nodemailer';
import type { Db, Queryable } from '../../../../packages/core/db.ts';
import type { Config } from '../config.ts';
import { log } from '../../../../packages/core/http.ts';

export const mailReady = (cfg: Config) => !!cfg.smtpUrl;
export async function queueMail(db: Queryable, m: { orgId?: string | null; to: string; subject: string; body: string; replyTo?: string }) {
  const clean = (s: string) => s.replace(/[\r\n]+/g, ' ').trim();
  await db.q('INSERT INTO emails(org_id,to_addr,subject,body,reply_to) VALUES($1,$2,$3,$4,$5)', [m.orgId ?? null, clean(m.to), clean(m.subject), m.body, clean(m.replyTo ?? '')]);
}
let transport: Transporter | undefined;
/** Kuyruğu gönderir. SMTP yoksa hiçbir şeyi "gönderildi" saymaz; iletiler kuyrukta bekler. */
export async function flushMail(db: Db, cfg: Config): Promise<number> {
  if (!cfg.smtpUrl) return 0;
  transport ??= nodemailer.createTransport(cfg.smtpUrl);
  let sent = 0;
  for (const m of await db.q(`SELECT * FROM emails WHERE status='queued' AND created_at > now() - interval '2 days' ORDER BY id LIMIT 50`)) {
    try {
      await transport.sendMail({ from: cfg.mailFrom, to: m.to_addr, subject: m.subject, text: m.body, replyTo: m.reply_to || undefined });
      await db.q(`UPDATE emails SET status='sent', sent_at=now(), attempts=attempts+1 WHERE id=$1`, [m.id]);
      sent++;
    } catch (e: any) {
      log('warn', 'e-posta gönderilemedi', { id: m.id, err: e.message });
      await db.q(`UPDATE emails SET attempts=attempts+1, error=$2, status=CASE WHEN attempts>=4 THEN 'failed' ELSE 'queued' END WHERE id=$1`, [m.id, String(e.message).slice(0, 300)]);
    }
  }
  return sent;
}
