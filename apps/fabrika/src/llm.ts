// Claude ile araçlı çalışma döngüsü. Mesaj geçmişi yalnızca sona eklenir; her çağrıdan önce aylık bütçe denetlenir.
import type Anthropic from '@anthropic-ai/sdk';
import type { Db } from '../../../packages/core/db.ts';
import type { Ctx } from './tools.ts';
import type { Cfg } from './config.ts';
export class Blocked extends Error {}
// USD / 1M belirteç (2026-12). Model değişirse güncellenmeli; bilinmeyen model en pahalı sayılır.
const PRICE: Record<string, [number, number, number, number]> = { 'claude-opus-5-6': [4, 20, 0.2, 5], 'claude-sonnet-5-6': [2, 10, 0.1, 2.5], 'claude-haiku-5-5': [0.5, 2.5, 0.05, 0.625] }, MAXP: [number, number, number, number] = [10, 50, 1, 12.5];
export const spent = async (db: Db) => Number((await db.one(`SELECT COALESCE(sum(amount),0) AS v FROM costs WHERE source='dil_modeli' AND day>=date_trunc('month',now())`))!.v);
export const requireLlm = (cfg: Cfg) => { if (!cfg.llm.enabled) throw new Blocked('Yapay zekâ modeli bağlı değil: ANTHROPIC_API_KEY ve aylık harcama sınırı (LLM_AYLIK_BUTCE_USD) gerekli'); };
export interface LTool { name: string; description: string; schema: Record<string, any>; run(i: any): Promise<unknown> }
const MAX_OUT = 16000;
export async function work(c: Ctx, o: { system: string; prompt: string; tools?: LTool[]; web?: number; maxTurns?: number; format?: Record<string, unknown> }): Promise<string> {
  requireLlm(c.cfg);
  const { default: SDK } = await import('@anthropic-ai/sdk');
  const client = new SDK(), tools: any[] = (o.tools ?? []).map((t) => ({ name: t.name, description: t.description, strict: true, input_schema: { type: 'object', additionalProperties: false, properties: t.schema, required: Object.keys(t.schema) } }));
  if (o.web) tools.push({ type: 'web_search_20260318', name: 'web_search', max_uses: o.web });
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: 'user', content: o.prompt }], P = PRICE[c.cfg.llm.model] ?? MAXP;
  let container: string | undefined;
  for (let turn = 0; turn < (o.maxTurns ?? 12); turn++) {
    const left = c.cfg.llm.budget - (await spent(c.db)), size = JSON.stringify(messages).length / 2 + 4000, worst = (size * P[3] + MAX_OUT * P[1]) / 1e6 + (o.web ?? 0) * 0.01;
    if (left < worst) throw new Blocked(`Aylık yapay zekâ bütçesi yetmiyor: kalan $${left.toFixed(2)}, bu adım en çok $${worst.toFixed(2)}`);
    const r = await c.tool('dil_modeli', `${c.cfg.llm.model}, adım ${turn + 1}`, async () => {
      const m = await client.beta.messages.create({ model: c.cfg.llm.model, max_tokens: MAX_OUT, system: o.system, messages, cache_control: { type: 'ephemeral' }, ...(tools.length ? { tools } : {}), ...(container ? { container } : {}),
        output_config: { effort: 'medium', ...(o.format ? { format: { type: 'json_schema', schema: o.format } } : {}) }, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } as any) as Anthropic.Beta.BetaMessage;
      const u = m.usage, usd = (u.input_tokens * P[0] + u.output_tokens * P[1] + (u.cache_read_input_tokens ?? 0) * P[2] + (u.cache_creation_input_tokens ?? 0) * P[3]) / 1e6 + ((u as any).server_tool_use?.web_search_requests ?? 0) * 0.01;
      await c.db.q(`INSERT INTO costs(category,amount,currency,note,source) VALUES('yapay zekâ',$1,'USD',$2,'dil_modeli')`, [usd, `${c.agent} görev ${c.taskId}`]);
      return m;
    });
    container = (r as any).container?.id ?? container;
    if (r.stop_reason === 'pause_turn') { messages.push({ role: 'assistant', content: r.content as any }); continue; }
    if (r.stop_reason === 'end_turn') return r.content.map((b) => (b.type === 'text' ? b.text : '')).join('').trim();
    if (r.stop_reason !== 'tool_use') throw new Error(`Model işi bitiremedi: ${r.stop_reason}`);
    messages.push({ role: 'assistant', content: r.content as any });
    const res: any[] = [];
    for (const b of r.content) if (b.type === 'tool_use') { const t = o.tools?.find((x) => x.name === b.name); try { if (!t) throw new Error('bilinmeyen araç'); const v = await t.run(b.input); res.push({ type: 'tool_result', tool_use_id: b.id, content: typeof v === 'string' ? v : JSON.stringify(v) }); } catch (e: any) { res.push({ type: 'tool_result', tool_use_id: b.id, is_error: true, content: e.message }); } }
    messages.push({ role: 'user', content: res });
  }
  throw new Error('Model izin verilen adım sayısında işi bitiremedi');
}
