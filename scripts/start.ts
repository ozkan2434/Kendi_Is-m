// Ürünü ve yönetim panelini birlikte çalıştırır. Biri kapanırsa kısa aradan sonra yeniden açar.
import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { ROOT } from '../packages/core/env.ts';
const kids = new Map<string, ChildProcess>(); let ending = false;
const run = (f: string) => { const t0 = Date.now(), p = spawn(process.execPath, [join(ROOT, f)], { stdio: 'inherit', cwd: ROOT }); kids.set(f, p); p.on('exit', (code) => { kids.delete(f); if (ending) return; if (Date.now() - t0 < 5000) { console.error(`${f} açılışta durdu (kod ${code}).`); return end(1); } setTimeout(() => ending || run(f), 2000); }); };
const end = (code = 0) => { if (ending) return; ending = true; for (const p of kids.values()) p.kill('SIGTERM'); setTimeout(() => process.exit(code), 6000).unref(); const w = setInterval(() => { if (!kids.size) { clearInterval(w); process.exit(code); } }, 100); };
process.on('SIGINT', () => end()); process.on('SIGTERM', () => end());
run('apps/teklifkur/src/server.ts'); run('apps/fabrika/src/server.ts');
