import { html, raw } from 'hono/html';
import type { Config } from '../config.ts';
export type H = ReturnType<typeof html>;
export type Loc = 'tr' | 'en';
export type LFn = (tr: string, en: string) => string;
export const V = Date.now().toString(36); // statik dosya sürümü: her yayında önbellek yenilenir
export const mark = html`<svg class="mark" viewBox="0 0 28 28" aria-hidden="true"><rect x="8" y="2" width="17" height="20" rx="2" class="m3"/><rect x="5" y="4" width="17" height="20" rx="2" class="m2"/><rect x="2" y="6" width="17" height="20" rx="2" class="m1"/><path d="M6 19l3.5-4 3 2.5L16 12" class="ml"/></svg>`;
export const icon = (n: string) => {
  const p: Record<string, string> = {
    home: 'M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z', doc: 'M6 2h8l5 5v15H6zM14 2v5h5M9 13h7M9 17h7', users: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21c0-4 3-6 7-6s7 2 7 6M17 4a4 4 0 0 1 0 7M18 15c2.5.5 4 2.500 4 6',
    box: 'M3 7l9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4M12 11v10', cog: 'M4 6h10M18 6h2M4 12h2M10 12h10M4 18h8M16 18h4M16 4v4M8 10v4M14 16v4', card: 'M2 5h20v14H2zM2 10h20M6 15h4', help: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM9 9a3 3 0 1 1 4 2.800c-.7.4-1 .9-1 1.700M12 17v.5',
    sun: 'M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM12 1v3M12 20v3M1 12h3M20 12h3M4 4l2 2M18 18l2 2M4 20l2-2M18 6l2-2', out: 'M10 3H4v18h6M15 7l5 5-5 5M20 12H9', menu: 'M3 6h18M3 12h18M3 18h18', plus: 'M12 4v16M4 12h16', trash: 'M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14' };
  return html`<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="${p[n] ?? ''}"/></svg>`;
};
export interface PageOpts { cfg: Config; loc: Loc; title: string; desc?: string; path?: string; alt?: string; noindex?: boolean; jsonld?: object; scripts?: string[]; bodyClass?: string }
export const page = (o: PageOpts, body: unknown) => html`<!doctype html>
<html lang="${o.loc}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${o.title}</title>${o.desc ? html`<meta name="description" content="${o.desc}"><meta property="og:description" content="${o.desc}">` : ''}
<meta property="og:title" content="${o.title}"><meta property="og:type" content="website"><meta property="og:site_name" content="TeklifPusula"><meta name="color-scheme" content="light dark">
${o.noindex ? html`<meta name="robots" content="noindex,nofollow">` : ''}
${o.path && !o.noindex ? html`<link rel="canonical" href="${o.cfg.appUrl}${o.path}">` : ''}
${o.alt ? html`<link rel="alternate" hreflang="${o.loc}" href="${o.cfg.appUrl}${o.path}"><link rel="alternate" hreflang="${o.loc === 'tr' ? 'en' : 'tr'}" href="${o.cfg.appUrl}${o.alt}">` : ''}
<link rel="icon" href="/s/icon.svg" type="image/svg+xml"><link rel="preload" href="/f/is-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/s/app.css?v=${V}"><script src="/s/theme.js?v=${V}"></script>
${(o.scripts ?? []).map((s) => s.startsWith('http') ? html`<script src="${s}" defer></script>` : html`<script type="module" src="/s/${s}?v=${V}"></script>`)}<script type="module" src="/s/app.js?v=${V}"></script>
${o.jsonld ? html`<script type="application/ld+json">${raw(JSON.stringify(o.jsonld).replace(/</g, '\\u003c'))}</script>` : ''}
</head><body class="${o.bodyClass ?? ''}">${body}</body></html>`;
export const themeBtn = (L: LFn) => html`<button type="button" class="iconbtn" data-theme-toggle aria-label="${L('Açık veya koyu görünüm', 'Light or dark theme')}">${icon('sun')}</button>`;
export const flash = (m?: { kind: 'ok' | 'err'; text: string } | null) => m ? html`<div class="flash ${m.kind}" role="${m.kind === 'err' ? 'alert' : 'status'}">${m.text}</div>` : '';
export const STATUS: Record<string, [string, string, string]> = { draft: ['Taslak', 'Draft', ''], sent: ['Gönderildi', 'Sent', 'blue'], viewed: ['Görüldü', 'Viewed', 'yellow'], accepted: ['Onaylandı', 'Accepted', 'green'], declined: ['Reddedildi', 'Declined', 'pink'], expired: ['Süresi doldu', 'Expired', ''], superseded: ['Yenilendi', 'Replaced', ''] };
export const badge = (s: string, L: LFn) => html`<span class="badge ${STATUS[s]?.[2]}">${L(STATUS[s]?.[0] ?? s, STATUS[s]?.[1] ?? s)}</span>`;
