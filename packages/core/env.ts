import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
/** .env dosyasını yükler; ortamda zaten tanımlı değişkenler korunur. */
export function loadEnv() { const f = join(ROOT, '.env'); if (existsSync(f)) process.loadEnvFile(f); }
