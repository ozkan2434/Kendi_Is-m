// İlk kurulum: gizli anahtarları üretip .env dosyasına yazar. Var olan değerlere dokunmaz.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hashPassword, token } from '../packages/core/crypto.ts';
import { ROOT } from '../packages/core/env.ts';
const f = join(ROOT, '.env'), old = existsSync(f) ? readFileSync(f, 'utf8') : '', has = (k: string) => new RegExp(`^${k}=.+`, 'm').test(old), add: string[] = [];
if (!has('APP_SECRET')) add.push(`APP_SECRET=${token(32)}`);
if (!has('INTERNAL_TOKEN')) add.push(`INTERNAL_TOKEN=${token(32)}`);
if (!has('DB_PASSWORD')) add.push(`DB_PASSWORD=${token(24)}`);
let pw = ''; const reset = process.argv.includes('--sifre-yenile');
if (!has('PANEL_PASSWORD_HASH') || reset) { pw = token(12); add.push(`PANEL_PASSWORD_HASH='${await hashPassword(pw)}'`); }
if (add.length) writeFileSync(f, [reset ? old.replace(/^PANEL_PASSWORD_HASH=.*\n?/m, '').trimEnd() : old.trimEnd(), ...add].filter(Boolean).join('\n') + '\n', { mode: 0o600 });
console.log(add.length ? '.env hazır.' : '.env zaten hazır, değişiklik yapılmadı.');
if (pw) console.log(`\nPanel şifreniz (yalnızca bir kez gösterilir, saklayın): ${pw}\nUnutursanız: npm run kurulum -- --sifre-yenile`);
console.log('\nBaşlatmak için: npm start');
