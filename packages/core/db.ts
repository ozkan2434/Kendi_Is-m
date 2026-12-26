// Tek SQL lehçesi (PostgreSQL), iki sürücü:
//  - DATABASE_URL varsa gerçek PostgreSQL sunucusu (üretim)
//  - yoksa PGlite: Node içinde çalışan gömülü PostgreSQL (yerel geliştirme, testler)
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type Row = Record<string, any>;
export interface Queryable {
  q<T extends Row = Row>(sql: string, params?: unknown[]): Promise<T[]>;
  one<T extends Row = Row>(sql: string, params?: unknown[]): Promise<T | undefined>;
}
export interface Db extends Queryable {
  kind: 'postgres' | 'pglite';
  tx<T>(fn: (t: Queryable) => Promise<T>): Promise<T>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}
export interface Migration { id: string; sql: string }

const wrap = (run: (sql: string, p: unknown[]) => Promise<{ rows: any[] }>): Queryable => ({
  async q(sql, params = []) { return (await run(sql, params)).rows; },
  async one(sql, params = []) { return (await run(sql, params)).rows[0]; },
});

export async function openDb(opts: { url?: string; dir?: string }): Promise<Db> {
  if (opts.url) {
    const pg = (await import('pg')).default;
    pg.types.setTypeParser(20, Number); // int8: tutarlar kuruş cinsinden, 2^53 altında
    pg.types.setTypeParser(1700, Number);
    pg.types.setTypeParser(1082, (v: string) => v);
    const pool = new pg.Pool({ connectionString: opts.url, max: 10 });
    pool.on('error', (e) => console.error('[db] boşta bağlantı hatası', e.message));
    return {
      kind: 'postgres', ...wrap((s, p) => pool.query(s, p as any[])),
      async tx(fn) {
        const c = await pool.connect();
        try {
          await c.query('BEGIN');
          const out = await fn(wrap((s, p) => c.query(s, p as any[])));
          await c.query('COMMIT');
          return out;
        } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
      },
      async exec(sql) { await pool.query(sql); },
      close: () => pool.end(),
    };
  }
  const { PGlite } = await import('@electric-sql/pglite');
  if (opts.dir) mkdirSync(dirname(opts.dir), { recursive: true });
  const parsers = { 20: Number, 1700: Number, 1082: (v: string) => v };
  const db = await PGlite.create(opts.dir ?? 'memory://', { parsers });
  return {
    kind: 'pglite', ...wrap((s, p) => db.query(s, p as any[])),
    tx: (fn) => db.transaction((t) => fn(wrap((s, p) => t.query(s, p as any[])))) as Promise<any>,
    async exec(sql) { await db.exec(sql); },
    close: () => db.close(),
  };
}

export async function migrate(db: Db, list: Migration[]): Promise<string[]> {
  await db.exec('CREATE TABLE IF NOT EXISTS _migrations(id text PRIMARY KEY, at timestamptz NOT NULL DEFAULT now())');
  const done = new Set((await db.q('SELECT id FROM _migrations')).map((r) => r.id));
  const applied: string[] = [];
  for (const m of list) {
    if (done.has(m.id)) continue;
    await db.exec(`BEGIN; ${m.sql}; INSERT INTO _migrations(id) VALUES('${m.id.replace(/'/g, '')}'); COMMIT;`);
    applied.push(m.id);
  }
  return applied;
}
