import PDFDocument from 'pdfkit';
import { join } from 'node:path';
import type { Row } from '../../../packages/core/db.ts';
import { ROOT } from '../../../packages/core/env.ts';
import { fmt, num, type Item } from './money.ts';
const F = join(ROOT, 'node_modules/@expo-google-fonts/instrument-sans');
export const fdate = (d: string | Date | null, loc = 'tr') => d ? new Intl.DateTimeFormat(loc === 'tr' ? 'tr-TR' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Istanbul' }).format(new Date(d)) : '–';

export function quotePdf(q: Row, items: Item[], org: Row): Promise<Buffer> {
  const L = (tr: string, en: string) => (q.lang === 'en' ? en : tr), loc = q.lang;
  // Yazı tipinde ₺ işareti yok; PDF'te tutarlar "1.234,56 TL" biçiminde yazılır.
  const m = (n: number) => q.currency === 'TRY' ? `${fmt(n, 'TRY', loc).replace('₺', '')} ${L('TL', 'TRY')}` : fmt(n, q.currency, loc);
  const doc = new PDFDocument({ size: 'A4', margins: { top: 48, left: 48, right: 48, bottom: 56 }, bufferPages: true, info: { Title: `${q.number}`, Author: org.name } });
  const out: Buffer[] = [];
  doc.on('data', (b: Buffer) => out.push(b));
  const end = new Promise<Buffer>((ok) => doc.on('end', () => ok(Buffer.concat(out))));
  doc.registerFont('r', join(F, '400Regular/InstrumentSans_400Regular.ttf')).registerFont('b', join(F, '600SemiBold/InstrumentSans_600SemiBold.ttf'));
  const X = 48, W = doc.page.width - 96, INK = '#16203f', MUT = '#5a6480', LINE = '#d3d9e8', BLUE = '#2740b8';
  doc.font('b').fontSize(17).fillColor(INK).text(org.name, X, 48, { width: W * 0.58 });
  doc.font('r').fontSize(8.5).fillColor(MUT).text([org.address, [org.phone, org.email].filter(Boolean).join('  ·  '), org.tax_no && `${L('Vergi no', 'Tax no')}: ${org.tax_no}${org.tax_office ? ` (${org.tax_office})` : ''}`].filter(Boolean).join('\n'), { width: W * 0.58, lineGap: 2 });
  const yl = doc.y;
  doc.font('b').fontSize(11).fillColor(BLUE).text(L('FİYAT TEKLİFİ', 'QUOTATION'), X + W * 0.6, 50, { width: W * 0.4, align: 'right' });
  doc.font('b').fontSize(10).fillColor(INK).text(q.number + (q.revision ? ` / R${q.revision}` : ''), { width: W * 0.4, align: 'right' });
  doc.font('r').fontSize(8.5).fillColor(MUT).text(`${L('Tarih', 'Date')}: ${fdate(q.sent_at ?? q.created_at, loc)}\n${L('Geçerlilik', 'Valid until')}: ${fdate(q.valid_until, loc)}`, { width: W * 0.4, align: 'right', lineGap: 2 });
  let y = Math.max(yl, doc.y) + 18;
  doc.moveTo(X, y).lineTo(X + W, y).strokeColor(LINE).stroke(); y += 12;
  doc.font('r').fontSize(8.5).fillColor(MUT).text(L('Sayın', 'To'), X, y);
  doc.font('b').fontSize(11).fillColor(INK).text(q.customer, { width: W });
  const cl = [q.contact, q.customer_address].filter(Boolean).join('\n');
  if (cl) doc.font('r').fontSize(8.5).fillColor(MUT).text(cl, { width: W });
  if (q.title) doc.moveDown(0.6).font('b').fontSize(10.5).fillColor(INK).text(q.title, { width: W });
  y = doc.y + 14;
  const cols = [[0, 0.44, 'left'], [0.44, 0.14, 'right'], [0.58, 0.17, 'right'], [0.75, 0.07, 'right'], [0.82, 0.18, 'right']] as const;
  const row = (cells: string[], font: string, color: string, size = 9) => {
    doc.font(font).fontSize(size);
    const h = Math.max(...cells.map((c, i) => doc.heightOfString(c, { width: W * cols[i]![1] - 8 })));
    if (y + h + 12 > doc.page.height - 80) { doc.addPage(); y = 48; }
    cells.forEach((c, i) => doc.fillColor(color).text(c, X + W * cols[i]![0] + (i ? 4 : 0), y, { width: W * cols[i]![1] - 8, align: cols[i]![2] }));
    y += h + 6; doc.moveTo(X, y).lineTo(X + W, y).lineWidth(0.6).strokeColor(LINE).stroke(); y += 6;
  };
  row([L('Açıklama', 'Description'), L('Miktar', 'Quantity'), L('Birim fiyat', 'Unit price'), L('KDV', 'VAT'), L('Tutar', 'Amount')], 'b', MUT, 8);
  for (const i of items) row([i.name, `${num(i.qty, loc)} ${i.unit}`, m(i.price), loc === 'tr' ? `%${i.vat_rate}` : `${i.vat_rate}%`, m(Math.round(i.qty * i.price))], 'r', INK);
  if (y > doc.page.height - 190) { doc.addPage(); y = 48; }
  y += 4;
  const sum = (k: string, v: string, big = false) => {
    doc.font(big ? 'b' : 'r').fontSize(big ? 12 : 9).fillColor(big ? INK : MUT).text(k, X + W * 0.5, y, { width: W * 0.25 });
    doc.fillColor(INK).text(v, X + W * 0.7, y, { width: W * 0.3 - 4, align: 'right' }); y += big ? 22 : 15;
  };
  sum(L('Ara toplam', 'Subtotal'), m(q.subtotal)); if (q.discount) sum(L('İndirim', 'Discount'), m(-q.discount)); sum(L('KDV', 'VAT'), m(q.vat)); sum(L('Genel toplam', 'Total'), m(q.total), true);
  const block = (t: string, s: string) => { if (!s) return; doc.font('b').fontSize(9).fillColor(INK).text(t, X, y + 6, { width: W }); doc.font('r').fontSize(8.5).fillColor(MUT).text(s, { width: W, lineGap: 2 }); y = doc.y + 6; };
  block(L('Notlar', 'Notes'), q.notes); block(L('Koşullar', 'Terms'), q.terms); if (org.iban) block('IBAN', org.iban);
  if (q.status === 'accepted' && q.evidence) block(L('Onay kaydı', 'Acceptance record'), `${q.evidence.name}${q.evidence.role ? `, ${q.evidence.role}` : ''}\n${new Date(q.evidence.at).toLocaleString(loc === 'tr' ? 'tr-TR' : 'en-GB', { timeZone: 'Europe/Istanbul' })} (UTC+3)\nSHA-256: ${q.evidence.hash}`);
  const n = doc.bufferedPageRange().count;
  for (let i = 0; i < n; i++) { doc.switchToPage(i); doc.page.margins.bottom = 0; doc.font('r').fontSize(7.5).fillColor(MUT).text(`${q.number}  ·  ${i + 1}/${n}`, X, doc.page.height - 36, { width: W, align: 'center', lineBreak: false }); }
  doc.end();
  return end;
}
