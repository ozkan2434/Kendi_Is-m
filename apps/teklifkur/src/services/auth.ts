import type { Db, Queryable, Row } from '../../../../packages/core/db.ts';
import { hashPassword, sha256, token, verifyPassword } from '../../../../packages/core/crypto.ts';
import type { Config } from '../config.ts';
import { queueMail } from './mail.ts';

export type Role = 'owner' | 'admin' | 'sales' | 'viewer';
const RANK: Record<Role, number> = { viewer: 0, sales: 1, admin: 2, owner: 3 };
export const atLeast = (r: Role, min: Role) => RANK[r] >= RANK[min];
type Status = 400 | 402 | 403 | 404 | 409 | 429;
export class UserError extends Error {
  tr: string; en: string; status: Status;
  constructor(tr: string, en: string, status: Status = 400) { super(tr); this.tr = tr; this.en = en; this.status = status; }
}
export const emailOk = (e: string) => e.length <= 200 && /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/.test(e);
const DAY = 864e5, SESSION_DAYS = 14;
let dummy: Promise<string> | undefined;

export const audit = (db: Queryable, a: { org?: string | null; user?: string | null; action: string; target?: string; ip?: string }) =>
  db.q('INSERT INTO audit_logs(org_id,user_id,action,target,ip) VALUES($1,$2,$3,$4,$5)', [a.org ?? null, a.user ?? null, a.action, a.target ?? '', a.ip ?? '']);

export function checkPassword(p: string, email = '') {
  if (p.length < 10 || p.length > 200) throw new UserError('Şifre en az 10 karakter olmalı.', 'Password must be at least 10 characters.');
  if (p.toLowerCase() === email.toLowerCase() || /^(.)\1+$/.test(p) || /^(1234567890|0123456789|qwertyuiop|password12?3?)/i.test(p))
    throw new UserError('Bu şifre çok kolay tahmin edilir; başka bir şifre seçin.', 'That password is too easy to guess; choose another.');
}
export async function createSession(db: Queryable, userId: string, orgId: string, ip: string, ua: string, hours = SESSION_DAYS * 24): Promise<string> {
  const t = token(32);
  await db.q('INSERT INTO sessions(hash,user_id,org_id,ip,ua,expires_at) VALUES($1,$2,$3,$4,$5,$6)', [sha256(t), userId, orgId, ip, ua.slice(0, 200), new Date(Date.now() + hours * 36e5)]);
  return t;
}
export async function signup(db: Db, cfg: Config, i: { name: string; company: string; email: string; password: string; locale: string; source: string; ip: string; ua: string }) {
  const email = i.email.trim().toLowerCase(), name = i.name.trim().slice(0, 100), company = i.company.trim().slice(0, 150);
  if (!name || !company) throw new UserError('Adınızı ve firma adınızı yazın.', 'Enter your name and company.');
  if (!emailOk(email)) throw new UserError('E-posta adresi geçerli görünmüyor.', 'That email address does not look valid.');
  checkPassword(i.password, email);
  const ph = await hashPassword(i.password);
  return db.tx(async (t) => {
    if (await t.one('SELECT 1 AS x FROM users WHERE email=$1', [email])) throw new UserError('Bu e-posta ile bir hesap var. Giriş yapın veya şifrenizi sıfırlayın.', 'An account with this email exists. Log in or reset your password.', 409);
    const u = (await t.one('INSERT INTO users(email,name,password_hash,locale) VALUES($1,$2,$3,$4) RETURNING id', [email, name, ph, i.locale]))!;
    const o = (await t.one('INSERT INTO orgs(name,email,source) VALUES($1,$2,$3) RETURNING id', [company, email, i.source.slice(0, 80)]))!;
    await t.q(`INSERT INTO memberships(org_id,user_id,role) VALUES($1,$2,'owner')`, [o.id, u.id]);
    await t.q(`INSERT INTO events(name,org_id,source) VALUES('signup',$1,$2)`, [o.id, i.source.slice(0, 80)]);
    await audit(t, { org: o.id, user: u.id, action: 'hesap.acildi', ip: i.ip });
    await sendVerify(t, cfg, u.id, email, i.locale);
    return { userId: u.id as string, orgId: o.id as string, session: await createSession(t, u.id, o.id, i.ip, i.ua) };
  });
}
export async function sendVerify(db: Queryable, cfg: Config, userId: string, email: string, loc: string) {
  const v = token(32);
  await db.q(`INSERT INTO tokens(hash,kind,user_id,email,expires_at) VALUES($1,'verify',$2,$3,$4)`, [sha256(v), userId, email, new Date(Date.now() + 3 * DAY)]);
  const url = `${cfg.appUrl}/dogrula?t=${v}`;
  await queueMail(db, loc === 'en' ? { to: email, subject: 'Confirm your email address', body: `Confirm your address to send quotes by email from TeklifPusula:\n\n${url}\n\nThe link works for 3 days. If you did not sign up, ignore this message.` }
    : { to: email, subject: 'E-posta adresinizi doğrulayın', body: `TeklifPusula üzerinden e-postayla teklif gönderebilmek için adresinizi doğrulayın:\n\n${url}\n\nBağlantı 3 gün geçerlidir. Üye olmadıysanız bu iletiyi dikkate almayın.` });
}
export async function login(db: Db, email: string, password: string, ip: string, ua: string) {
  const bad = new UserError('E-posta veya şifre hatalı.', 'Email or password is incorrect.');
  const u = await db.one('SELECT * FROM users WHERE email=$1', [email.trim().toLowerCase()]);
  if (!u) { dummy ??= hashPassword('zamanlama-esitleme'); await verifyPassword(password, await dummy); throw bad; }
  if (u.locked_until && +u.locked_until > Date.now()) { await verifyPassword(password, u.password_hash); throw bad; }
  if (!(await verifyPassword(password, u.password_hash))) {
    await db.q(`UPDATE users SET failed_logins=failed_logins+1, locked_until=CASE WHEN failed_logins>=9 THEN now()+interval '15 minutes' ELSE NULL END WHERE id=$1`, [u.id]);
    await audit(db, { user: u.id, action: 'giris.basarisiz', ip });
    throw bad;
  }
  const m = await db.one('SELECT org_id FROM memberships WHERE user_id=$1 ORDER BY created_at LIMIT 1', [u.id]);
  if (!m) throw new UserError('Hesabınız bir firmaya bağlı değil. Yöneticinizden davet isteyin.', 'Your account is not linked to a company. Ask for an invitation.', 403);
  await db.q('UPDATE users SET failed_logins=0, locked_until=NULL WHERE id=$1', [u.id]);
  await audit(db, { org: m.org_id, user: u.id, action: 'giris', ip });
  return createSession(db, u.id, m.org_id, ip, ua);
}
export interface Auth { user: Row; org: Row; role: Role }
export async function readSession(db: Db, raw: string | undefined): Promise<Auth | null> {
  if (!raw) return null;
  const r = await db.one(`SELECT to_jsonb(o) AS org, m.role, u.id, u.email, u.name, u.locale, u.email_verified_at FROM sessions s JOIN users u ON u.id=s.user_id
    JOIN memberships m ON m.user_id=s.user_id AND m.org_id=s.org_id JOIN orgs o ON o.id=s.org_id WHERE s.hash=$1 AND s.expires_at>now()`, [sha256(raw)]);
  if (!r) return null;
  const org = r.org; for (const k of ['trial_ends_at', 'period_end', 'created_at']) org[k] = org[k] ? new Date(org[k]) : null;
  return { user: { id: r.id, email: r.email, name: r.name, locale: r.locale, email_verified_at: r.email_verified_at }, org, role: r.role };
}
export const logout = (db: Db, raw: string) => db.q('DELETE FROM sessions WHERE hash=$1', [sha256(raw)]);

async function takeToken(t: Queryable, raw: string, kind: string) {
  const r = await t.one('UPDATE tokens SET used_at=now() WHERE hash=$1 AND kind=$2 AND used_at IS NULL AND expires_at>now() RETURNING *', [sha256(raw), kind]);
  if (!r) throw new UserError('Bağlantı geçersiz veya süresi dolmuş.', 'This link is invalid or has expired.');
  return r;
}
export const verifyEmail = (db: Db, raw: string) => db.tx(async (t) => {
  const k = await takeToken(t, raw, 'verify');
  await t.q('UPDATE users SET email_verified_at=now() WHERE id=$1 AND email=$2', [k.user_id, k.email]);
});
export async function requestReset(db: Db, cfg: Config, email: string) {
  const u = await db.one('SELECT id,email,locale FROM users WHERE email=$1', [email.trim().toLowerCase()]);
  if (!u) return;
  const v = token(32);
  await db.q(`INSERT INTO tokens(hash,kind,user_id,email,expires_at) VALUES($1,'reset',$2,$3,$4)`, [sha256(v), u.id, u.email, new Date(Date.now() + 36e5)]);
  const url = `${cfg.appUrl}/sifre-yenile?t=${v}`;
  await queueMail(db, { to: u.email, subject: u.locale === 'en' ? 'Reset your password' : 'Şifrenizi yenileyin', body: u.locale === 'en' ? `Set a new password within an hour:\n\n${url}\n\nIf you did not ask for this, ignore it; your password is unchanged.` : `Yeni şifrenizi bir saat içinde belirleyin:\n\n${url}\n\nBunu siz istemediyseniz iletiyi dikkate almayın; şifreniz değişmedi.` });
}
export async function resetPassword(db: Db, raw: string, pw: string) {
  checkPassword(pw); const ph = await hashPassword(pw);
  await db.tx(async (t) => {
    const k = await takeToken(t, raw, 'reset');
    await t.q('UPDATE users SET password_hash=$2, failed_logins=0, locked_until=NULL WHERE id=$1', [k.user_id, ph]);
    await t.q('DELETE FROM sessions WHERE user_id=$1', [k.user_id]);
    await audit(t, { user: k.user_id, action: 'sifre.yenilendi' });
  });
}
export async function invite(db: Db, cfg: Config, a: Auth, email: string, role: Role, seats: number) {
  email = email.trim().toLowerCase();
  if (!emailOk(email)) throw new UserError('E-posta adresi geçerli görünmüyor.', 'That email address does not look valid.');
  if (!['admin', 'sales', 'viewer'].includes(role)) throw new UserError('Geçersiz rol.', 'Invalid role.');
  const n = (await db.one(`SELECT (SELECT count(*) FROM memberships WHERE org_id=$1)::int + (SELECT count(*) FROM tokens WHERE org_id=$1 AND kind='invite' AND used_at IS NULL AND expires_at>now())::int AS n`, [a.org.id]))!.n;
  if (n >= seats) throw new UserError(`Paketiniz ${seats} kullanıcıya kadar. Daha fazlası için paketi yükseltin.`, `Your plan allows ${seats} user(s). Upgrade to add more.`, 402);
  if (await db.one('SELECT 1 AS x FROM users WHERE email=$1', [email])) throw new UserError('Bu e-posta zaten bir hesaba bağlı.', 'This email already has an account.', 409);
  const v = token(32);
  await db.q(`INSERT INTO tokens(hash,kind,org_id,email,role,expires_at) VALUES($1,'invite',$2,$3,$4,$5)`, [sha256(v), a.org.id, email, role, new Date(Date.now() + 7 * DAY)]);
  const url = `${cfg.appUrl}/davet?t=${v}`;
  await queueMail(db, { orgId: a.org.id, to: email, replyTo: a.user.email, subject: `${a.org.name}: TeklifPusula daveti`, body: `${a.user.name}, sizi ${a.org.name} ekibine davet etti.\n\nKatılmak için: ${url}\n\nBağlantı 7 gün geçerlidir.` });
  await audit(db, { org: a.org.id, user: a.user.id, action: 'davet.gonderildi', target: `${email} (${role})` });
  return url;
}
export const peekInvite = (db: Db, raw: string) => db.one(`SELECT t.email, t.role, o.name FROM tokens t JOIN orgs o ON o.id=t.org_id WHERE t.hash=$1 AND kind='invite' AND used_at IS NULL AND expires_at>now()`, [sha256(raw)]);
export async function acceptInvite(db: Db, raw: string, name: string, pw: string, ip: string, ua: string) {
  if (!name.trim()) throw new UserError('Adınızı yazın.', 'Enter your name.');
  checkPassword(pw); const ph = await hashPassword(pw);
  return db.tx(async (t) => {
    const k = await takeToken(t, raw, 'invite');
    if (await t.one('SELECT 1 AS x FROM users WHERE email=$1', [k.email])) throw new UserError('Bu e-posta zaten bir hesaba bağlı.', 'This email already has an account.', 409);
    const u = (await t.one('INSERT INTO users(email,name,password_hash,email_verified_at) VALUES($1,$2,$3,now()) RETURNING id', [k.email, name.trim().slice(0, 100), ph]))!;
    await t.q('INSERT INTO memberships(org_id,user_id,role) VALUES($1,$2,$3)', [k.org_id, u.id, k.role]);
    await audit(t, { org: k.org_id, user: u.id, action: 'davet.kabul', ip });
    return createSession(t, u.id, k.org_id, ip, ua);
  });
}
