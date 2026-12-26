import type { Db, Row } from '../../../packages/core/db.ts';
import { log } from '../../../packages/core/http.ts';
import { AGENTS, agentOf, type AgentId } from './agents.ts';
import type { Cfg } from './config.ts';
import { HANDLERS } from './handlers.ts';
import { Blocked } from './llm.ts';
import { useTool, type Ctx } from './tools.ts';

export interface NewTask { agent: AgentId; kind: string; title: string; input?: object; priority?: number; parent?: number | null; by: string; deps?: number[]; maxAttempts?: number }
export class Orchestrator {
  db: Db; cfg: Cfg; private running = new Map<string, Promise<void>>(); private timer?: NodeJS.Timeout; private stopping = false;
  constructor(db: Db, cfg: Cfg) { this.db = db; this.cfg = cfg; }

  /** İlk açılışta yönetici uzman ajanları kaydeder ve kuruluş görev zincirini açar. */
  async boot() {
    for (const a of AGENTS) await this.db.q('INSERT INTO agents(id,name,created_by) VALUES($1,$2,$3) ON CONFLICT(id) DO UPDATE SET name=excluded.name', [a.id, a.name, a.id === 'yonetici' ? 'sistem' : 'yonetici']);
    // Yarım kalan görevler: süreç kapanmışsa yeniden kuyruğa
    await this.db.q(`UPDATE tasks SET status='queued', error='Sistem yeniden başladı' WHERE status='running'`);
    await this.db.q(`INSERT INTO products(id,name,url,stage) VALUES('teklifkur','TeklifPusula',$1,'yerelde') ON CONFLICT(id) DO UPDATE SET url=excluded.url, name=excluded.name`, [this.cfg.product.url]);
    if (await this.db.one('SELECT 1 AS x FROM tasks LIMIT 1')) return;
    await this.db.q(`INSERT INTO decisions(agent,title,reason) VALUES('yonetici','Uzman ajanlar kuruldu',$1)`, [`${AGENTS.length - 1} ajan görev, araç izni, kural ve başarı ölçütüyle kaydedildi.`]);
    const by = 'yonetici', t = async (agent: AgentId, kind: string, title: string, deps: (number | null)[] = []) => this.add({ agent, kind, title, by, priority: 2, deps: deps.filter((x): x is number => !!x) });
    const r = await t('arastirma', 'arastirma.puanla', 'Fırsatları puanla ve iş modelini seç'), h = await t('operasyon', 'operasyon.saglik', 'Ürünün ayakta olduğunu doğrula', [r]), q = await t('kalite', 'kalite.test', 'Test paketini çalıştır', [r]);
    const s = await t('guvenlik', 'guvenlik.tarama', 'Yayın öncesi güvenlik taraması', [h, q]), d = await t('tasarim', 'tasarim.denetim', 'Yayın öncesi arayüz denetimi', [h]), b = await t('operasyon', 'operasyon.bagimlilik', 'Dış bağımlılıkları denetle', [h]);
    const p = await t('urun', 'urun.oncelik', 'İlk iş listesini çıkar', [b, d]), k = await t('operasyon', 'operasyon.yedek', 'İlk yedeği al ve geri yüklemeyi dene', [h]), f = await t('finans', 'finans.ozet', 'İlk gelir ve gider özeti', [h]), e = await t('pazarlama', 'pazarlama.seo', 'SEO denetimi', [h]), z = await t('satis', 'satis.hat', 'Satış hattını kur', [h]);
    await t('yonetici', 'yonetim.degerlendirme', 'Kuruluş değerlendirmesi', [s, p, k, f, e, z]);
  }
  /** Aynı türde açık görev varken yenisini açmaz (null döner). */
  async add(t: NewTask): Promise<number | null> {
    if (!agentOf(t.agent) || !HANDLERS[t.kind]) throw new Error(`Bilinmeyen ajan veya görev türü: ${t.agent}/${t.kind}`);
    if (!t.kind.startsWith(t.agent === 'yonetici' ? 'yonetim.' : `${KIND_PREFIX[t.agent]}.`)) throw new Error(`${t.kind} görevi ${t.agent} ajanına verilemez`);
    if (await this.db.one(`SELECT 1 AS x FROM tasks WHERE kind=$1 AND title=$2 AND status IN ('queued','running','blocked')`, [t.kind, t.title])) return null;
    return this.db.tx(async (x) => {
      const id = (await x.one('INSERT INTO tasks(agent,kind,title,input,priority,parent_id,created_by,max_attempts) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id', [t.agent, t.kind, t.title, JSON.stringify(t.input ?? {}), t.priority ?? 5, t.parent ?? null, t.by, t.maxAttempts ?? 3]))!.id as number;
      for (const d of t.deps ?? []) await x.q('INSERT INTO task_deps VALUES($1,$2)', [id, d]);
      if (t.by !== t.agent) await x.q('INSERT INTO messages(from_agent,to_agent,task_id,body) VALUES($1,$2,$3,$4)', [t.by, t.agent, id, t.title]);
      return id;
    });
  }
  async schedule() {
    for (const a of AGENTS) for (const s of a.schedule) {
      const last = await this.db.one('SELECT created_at, status FROM tasks WHERE kind=$1 ORDER BY id DESC LIMIT 1', [s.kind]);
      if (last && (+last.created_at > Date.now() - s.everyMin * 60_000 || ['queued', 'running'].includes(last.status))) continue;
      if (last?.status === 'blocked') await this.db.q(`UPDATE tasks SET status='canceled', finished_at=now() WHERE kind=$1 AND status='blocked'`, [s.kind]);
      await this.add({ agent: a.id, kind: s.kind, title: s.title, priority: s.priority, by: 'yonetici' });
    }
    // Öncülü başarısız olan görev bekletilmez
    await this.db.q(`UPDATE tasks t SET status='canceled', error='Bağlı olduğu görev tamamlanamadı', finished_at=now() WHERE status='queued' AND kind<>'yonetim.degerlendirme' AND EXISTS(SELECT 1 FROM task_deps d JOIN tasks p ON p.id=d.dep_id WHERE d.task_id=t.id AND p.status IN ('failed','canceled'))`);
  }
  /** Hazır görevleri başlatır: her ajan aynı anda tek iş yapar. */
  async dispatch(): Promise<number> {
    let started = 0;
    for (const t of await this.db.q(`SELECT DISTINCT ON (t.agent) t.* FROM tasks t JOIN agents a ON a.id=t.agent WHERE t.status='queued' AND t.run_after<=now() AND NOT a.paused
        AND NOT EXISTS(SELECT 1 FROM task_deps d JOIN tasks p ON p.id=d.dep_id WHERE d.task_id=t.id AND p.status NOT IN ('done','failed','canceled','blocked')) ORDER BY t.agent, t.priority, t.id`)) {
      if (this.running.has(t.agent) || this.running.size >= 4 || this.stopping) continue;
      if (!(await this.db.one(`UPDATE tasks SET status='running', started_at=now(), attempts=attempts+1 WHERE id=$1 AND status='queued' RETURNING id`, [t.id]))) continue;
      started++; const p = this.execute({ ...t, attempts: t.attempts + 1 }).catch((e) => log('error', 'görev kaydı yazılamadı', { id: t.id, err: e.message })).finally(() => this.running.delete(t.agent)); this.running.set(t.agent, p);
    }
    return started;
  }
  private ctx(t: Row): Ctx {
    const { db, cfg } = this, agent = t.agent as AgentId;
    return { db, cfg, taskId: t.id, agent, input: t.input, tool: (name, label, fn) => useTool({ db, taskId: t.id, agent }, name, label, fn),
      remember: async (k, v) => { await db.q('INSERT INTO memories(agent,key,value) VALUES($1,$2,$3) ON CONFLICT(agent,key) DO UPDATE SET value=excluded.value, updated_at=now()', [agent, k, JSON.stringify(v)]); }, recall: async (k) => (await db.one('SELECT value FROM memories WHERE agent=$1 AND key=$2', [agent, k]))?.value,
      decide: async (title, reason, data = {}) => { await db.q('INSERT INTO decisions(agent,title,reason,data,task_id) VALUES($1,$2,$3,$4,$5)', [agent, title, reason, JSON.stringify(data), t.id]); },
      delegate: (x) => this.add({ ...x, parent: t.id, by: agent }), propose: async (p) => { await db.q('INSERT INTO approvals(agent,action,title,detail,payload,key) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(key) DO NOTHING', [agent, p.action, p.title, p.detail, JSON.stringify(p.payload ?? {}), p.key]); } };
  }
  private async execute(t: Row) {
    try {
      const r = await HANDLERS[t.kind]!(this.ctx(t)); if (!r?.summary) throw new Error('Görev sonuç üretmedi');
      await this.db.q(`UPDATE tasks SET status='done', result=$2, error=NULL, review=$3, finished_at=now() WHERE id=$1`, [t.id, JSON.stringify(r), t.attempts > 1 ? `Kabul: ${t.attempts}. denemede tamamlandı` : 'Kabul: ilk denemede tamamlandı']);
    } catch (e: any) { await this.failed(t, e); }
  }
  /** Yönetici değerlendirmesi: engel mi, geçici hata mı, yoksa yeniden planlama mı gerekiyor? */
  private async failed(t: Row, e: Error) {
    const msg = String(e.message).slice(0, 1000);
    if (e instanceof Blocked) return void (await this.db.q(`UPDATE tasks SET status='blocked', error=$2, review='Dış bağımlılık bekliyor; koşul sağlanınca yeniden denenecek' WHERE id=$1`, [t.id, msg]));
    if (t.attempts < t.max_attempts) { const s = 15 * 4 ** (t.attempts - 1); return void (await this.db.q(`UPDATE tasks SET status='queued', error=$2, review=$3, run_after=now()+make_interval(secs => $4) WHERE id=$1`, [t.id, msg, `${t.attempts}. deneme başarısız; ${s} sn sonra yeniden denenecek`, s])); }
    await this.db.q(`UPDATE tasks SET status='failed', error=$2, review='Deneme hakkı bitti; yönetici yeniden planladı', finished_at=now() WHERE id=$1`, [t.id, msg]);
    // Aynı hatayı sonsuza dek devretmemek için devredilmiş görev yeniden devredilmez.
    const kind = t.kind as string, next = kind === 'gelistirme.duzelt' || t.parent_id ? null : /ECONNREFUSED|fetch failed|HTTP 5\d\d|sağlık|timeout/i.test(msg) ? null : kind === 'kalite.test' ? null : await this.add({ agent: 'gelistirici', kind: 'gelistirme.duzelt', title: `Başarısız görevi incele: ${t.title}`, by: 'yonetici', parent: t.id, input: { aciklama: `"${t.title}" görevi üç denemede tamamlanamadı`, ayrinti: msg } });
    await this.db.q(`INSERT INTO decisions(agent,title,reason,task_id) VALUES('yonetici',$1,$2,$3)`, [`Yeniden planlandı: ${t.title}`, `Neden: ${msg.slice(0, 300)}. ${next ? 'Kök neden için geliştiriciye devredildi.' : /ECONNREFUSED|fetch failed/i.test(msg) ? 'Ürün yanıt vermiyor; ürün açılınca zamanlanmış görev yeniden çalışacak.' : 'Zamanlanmış bir sonraki tur beklenecek.'}`, t.id]);
  }
  async tick() { await this.schedule(); return this.dispatch(); }
  /** Kuyruk boşalana kadar çalışır (testler ve tek seferlik tur için). */
  async drain(max = 200) { for (let i = 0; i < max; i++) { const s = await this.dispatch(); if (!s && !this.running.size) return; if (this.running.size) await Promise.race(this.running.values()); } throw new Error('Kuyruk boşalmadı'); }
  start() { let busy = false; const go = async () => { if (busy) return; busy = true; try { await this.tick(); } catch (e: any) { log('error', 'döngü hatası', { err: e.message }); } finally { busy = false; } }; void go(); this.timer = setInterval(go, 3000); }
  async stop() { this.stopping = true; clearInterval(this.timer); await Promise.race([Promise.allSettled(this.running.values()), new Promise((r) => setTimeout(r, 4000))]); }
}
const KIND_PREFIX: Record<AgentId, string> = { yonetici: 'yonetim', arastirma: 'arastirma', urun: 'urun', gelistirici: 'gelistirme', tasarim: 'tasarim', kalite: 'kalite', guvenlik: 'guvenlik', pazarlama: 'pazarlama', satis: 'satis', finans: 'finans', operasyon: 'operasyon' };
