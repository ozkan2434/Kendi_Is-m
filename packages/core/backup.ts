// Sürücüden bağımsız mantıksal yedek: tüm tablolar tek .json.gz dosyasında, bütünlük özetiyle.
import { gunzipSync, gzipSync } from 'node:zlib';
import { mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sha256 } from './crypto.ts';
import type { Db } from './db.ts';

const tables = async (db: Db) => (await db.q(
  `SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY 1`)).map((r) => r.table_name as string);

export async function backup(db: Db, dir: string, name: string, keep = 14): Promise<{ file: string; rows: number }> {
  mkdirSync(dir, { recursive: true });
  const data: Record<string, unknown[]> = {};
  let rows = 0;
  await db.tx(async (t) => {
    await t.q('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    for (const n of await tables(db.kind === 'pglite' ? ({ q: t.q } as Db) : db)) {
      data[n] = (await t.q(`SELECT to_jsonb(x) AS j FROM "${n}" x`)).map((r) => r.j);
      rows += data[n]!.length;
    }
  });
  const body = JSON.stringify(data);
  const file = join(dir, `${name}-${new Date().toISOString().replace(/[:.]/g, '-')}.json.gz`);
  writeFileSync(file + '.tmp', gzipSync(JSON.stringify({ v: 1, at: new Date().toISOString(), sha256: sha256(body), data })), { mode: 0o600 });
  renameSync(file + '.tmp', file);
  const old = readdirSync(dir).filter((f) => f.startsWith(name + '-') && f.endsWith('.json.gz')).sort().slice(0, -keep);
  for (const f of old) unlinkSync(join(dir, f));
  return { file, rows };
}

export function readBackup(file: string): Record<string, any[]> {
  const b = JSON.parse(gunzipSync(readFileSync(file)).toString());
  if (sha256(JSON.stringify(b.data)) !== b.sha256) throw new Error('Yedek dosyası bozuk: özet tutmuyor');
  return b.data;
}

/** Şeması kurulmuş, BOŞ bir veritabanına geri yükler. Dolu tablonun üzerine yazmaz. */
export async function restore(db: Db, file: string): Promise<number> {
  const data = readBackup(file);
  const names = Object.keys(data).filter((n) => n !== '_migrations');
  const known = new Set(await tables(db));
  for (const n of names) {
    if (!known.has(n)) throw new Error(`Hedefte "${n}" tablosu yok; önce uygulamayı bir kez başlatın`);
    if ((await db.one(`SELECT 1 AS x FROM "${n}" LIMIT 1`))) throw new Error(`Hedefteki "${n}" tablosu dolu; geri yükleme durduruldu`);
  }
  // Yabancı anahtar sırası: bağımlı olunan tablo önce
  const deps = await db.q(`SELECT DISTINCT c.conrelid::regclass::text AS t, c.confrelid::regclass::text AS d FROM pg_constraint c WHERE c.contype='f'`);
  const order: string[] = [];
  const visit = (n: string, seen: string[] = []) => {
    if (order.includes(n) || seen.includes(n) || !names.includes(n)) return;
    for (const x of deps.filter((d) => d.t === n)) visit(x.d, [...seen, n]);
    order.push(n);
  };
  names.forEach((n) => visit(n));
  let rows = 0;
  await db.tx(async (t) => {
    for (const n of order) {
      const list = data[n]!;
      for (let i = 0; i < list.length; i += 500) {
        await t.q(`INSERT INTO "${n}" OVERRIDING SYSTEM VALUE SELECT * FROM jsonb_populate_recordset(NULL::"${n}", $1::jsonb)`, [JSON.stringify(list.slice(i, i + 500))]);
      }
      rows += list.length;
      for (const s of await t.q(`SELECT column_name AS c FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 AND is_identity='YES'`, [n])) {
        await t.q(`SELECT setval(pg_get_serial_sequence('"${n}"', '${s.c}'), COALESCE((SELECT max("${s.c}") FROM "${n}"), 0) + 1, false)`);
      }
    }
  });
  return rows;
}
