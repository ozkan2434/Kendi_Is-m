import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { esc } from '../../../packages/core/http.ts';
export interface Post { slug: string; title: string; desc: string; date: string; body: string }
// Gövde güvenilir, depoda tutulan HTML'dir; kullanıcı girdisi içermez.
export const POSTS: Post[] = [
{ slug: 'dovizli-maliyet-tl-teklif', date: '2026-12-26', title: 'Maliyetiniz dolar, teklifiniz TL ise kârınız nasıl erir?', desc: 'Dövizle alıp TL ile teklif veren firmalar için kur artışının kâr marjına etkisi, örnek hesap ve dört önlem.', body: `
<p>Kamera, bilgisayar, inverter, klima ya da makine parçası satıyorsanız alış fiyatınız büyük ihtimalle dövize bağlı. Müşteriniz ise TL fiyat istiyor. Teklifi verdiğiniz gün ile müşterinin “tamam” dediği gün arasında kur değişirse farkı siz ödersiniz.</p>
<h2>Bir örnekle bakalım</h2><p>Bir sistemin size maliyeti 1.800 dolar. Kur 40 TL iken maliyetiniz 72.000 TL. Teklifi 100.000 TL + KDV olarak verdiniz. Kârınız 28.000 TL, yani satış fiyatının %28’i.</p>
<div class="tw"><table><thead><tr><th>Kur</th><th class="r">Maliyet</th><th class="r">Kâr</th><th class="r">Kâr marjı</th></tr></thead><tbody><tr><td>40,00</td><td class="r num">₺72.000</td><td class="r num">₺28.000</td><td class="r num">%28,0</td></tr><tr><td>42,00</td><td class="r num">₺75.600</td><td class="r num">₺24.400</td><td class="r num">%24,4</td></tr><tr><td>44,00</td><td class="r num">₺79.200</td><td class="r num">₺20.800</td><td class="r num">%20,8</td></tr><tr><td>48,00</td><td class="r num">₺86.400</td><td class="r num">₺13.600</td><td class="r num">%13,6</td></tr></tbody></table></div>
<p>Kur %5 arttığında kârınız %5 değil, yaklaşık %13 azalır: 28.000 TL’den 24.400 TL’ye. Çünkü artışın tamamı maliyete yansır, satış fiyatı ise yerinde durur. Marjınız ne kadar inceyse etki o kadar sert olur.</p>
<h2>Dört önlem</h2><ol><li><strong>Geçerlilik süresini kısa tutun.</strong> Otuz gün geçerli bir TL teklif, müşteriye ücretsiz kur garantisi vermek demektir. Çoğu işte 5 ila 7 gün yeterlidir.</li><li><strong>Maliyeti döviz olarak kaydedin.</strong> Excel’e “72.000 TL” yazarsanız bir hafta sonra bu rakamın hangi kurdan geldiğini bilemezsiniz.</li><li><strong>Açık tekliflerinizi kurla birlikte izleyin.</strong> Bütün teklifleri her gün elle hesaplamak gerçekçi değildir. En azından en büyük üç açık teklifi haftada iki kez yeniden hesaplayın.</li><li><strong>Fiyatı yenileyecekseniz müşteri onaylamadan yenileyin.</strong> Onaydan sonra gelen zam güven kaybettirir. Onaydan önce gelen, nedeni yazılmış yeni teklif ise çoğu zaman anlayışla karşılanır.</li></ol>
<p>Kendi rakamlarınızı <a href="/araclar/kur-ve-kar-hesaplama">ücretsiz kur ve kâr hesaplayıcıda</a> deneyebilirsiniz.</p>` },
{ slug: 'kar-marji-kar-orani-farki', date: '2026-12-26', title: 'Kâr oranı ile kâr marjı aynı şey değil: %25 eklemek neden %20 kazandırır?', desc: 'Maliyete eklenen kâr oranı ile satış üzerinden kâr marjı arasındaki fark, formüller ve hazır çevirme tablosu.', body: `
<p>“Üstüne %25 koyuyorum” diyen bir işletmenin kâr marjı %25 değil, %20’dir. Fark küçük görünür ama indirim verirken can yakar.</p>
<h2>İki farklı soru</h2><p><strong>Kâr oranı</strong> maliyete bakar: kâr ÷ maliyet. <strong>Kâr marjı</strong> satış fiyatına bakar: kâr ÷ satış fiyatı. Maliyeti 1.000 TL olan ürünü 1.250 TL’ye satarsanız kârınız 250 TL’dir. Maliyete göre %25, satışa göre %20 eder.</p>
<div class="tw"><table><thead><tr><th>Maliyete eklenen</th><th class="r">Gerçek marj</th><th class="r">%10 indirimden sonra marj</th></tr></thead><tbody><tr><td>%15</td><td class="r num">%13,0</td><td class="r num">%3,4</td></tr><tr><td>%25</td><td class="r num">%20,0</td><td class="r num">%11,1</td></tr><tr><td>%40</td><td class="r num">%28,6</td><td class="r num">%20,6</td></tr><tr><td>%60</td><td class="r num">%37,5</td><td class="r num">%30,6</td></tr></tbody></table></div>
<h2>Neden önemli?</h2><p>İndirim satış fiyatı üzerinden verilir. Maliyetin üstüne %15 koyup müşteriye %10 indirim yaparsanız elinizde %15 − %10 = %5 kalmaz; marjınız %3,4’e iner. Üstelik nakliye, vade ve işçilik fazlası henüz hesapta yok.</p>
<h2>Hedef marjdan fiyat bulma</h2><p>Satış fiyatı = maliyet ÷ (1 − hedef marj). Maliyet 1.000 TL ve hedef marj %25 ise fiyat 1.000 ÷ 0,75 = 1.333,33 TL olmalıdır, 1.250 TL değil.</p><p><a href="/araclar/kur-ve-kar-hesaplama">Hesaplayıcıda</a> hedef marjınızı yazıp fiyatı doğrudan görebilirsiniz.</p>` },
{ slug: 'teklif-takip-mesaji-ornekleri', date: '2026-12-26', title: 'Teklif gönderdiniz, ses çıkmadı: kısa ve rahatsız etmeyen 4 takip mesajı', desc: 'Müşteri teklifi açmadığında, açıp yanıtlamadığında, süre dolarken ve kur değiştiğinde gönderilecek WhatsApp mesajı örnekleri.', body: `
<p>Yanıt gelmeyen teklif her zaman “hayır” demek değildir. Mesaj arada kaynamış, karar başka birine kalmış ya da bir soru sorulmamış olabilir. Takip mesajının işi müşteriyi sıkıştırmak değil, yanıtlamayı kolaylaştırmaktır.</p>
<h2>1. Teklif hiç açılmadıysa</h2><p>“Merhaba Derya Hanım, salı günü gönderdiğim kamera teklifi elinize ulaştı mı? Bağlantıyı tekrar bırakıyorum.”</p><p>Tek amaç ulaştığından emin olmak. Fiyattan söz etmeyin.</p>
<h2>2. Açıldı ama yanıt gelmediyse</h2><p>“Merhaba Derya Hanım, teklifte netleştirmemi istediğiniz bir kalem var mı? İsterseniz daha uygun bir seçenek de hazırlayabilirim.”</p><p>Evet veya hayır yerine konuşulacak bir konu sorun.</p>
<h2>3. Süre dolmak üzereyse</h2><p>“Merhaba Derya Hanım, teklifimizdeki fiyatlar yarın akşama kadar geçerli. Devam etmek isterseniz bağlantıdan onaylamanız yeterli.”</p><p>Gerçek bir tarih yazın. Olmayan bir aciliyet uydurmak bir sonraki teklifinizi de değersizleştirir.</p>
<h2>4. Kur değiştiyse</h2><p>“Merhaba Derya Hanım, cihazların alış fiyatı dövize bağlı olduğu için teklifi bugünkü kurla yeniledim. Yeni fiyat ve geçerlilik tarihi bağlantıda.”</p><p>Nedeni açıkça söyleyin ve yeni teklifi eskisinin yerine koyun; ortada iki ayrı fiyat dolaşmasın.</p>
<h2>Ne sıklıkta?</h2><p>İki iş günü sonra ilk mesaj, geçerlilik bitmeden bir gün önce ikinci mesaj çoğu iş için yeterlidir. Müşteri “ilgilenmiyoruz” derse teşekkür edip nedenini sorun; en değerli bilgi çoğu zaman oradadır.</p>` },
];

// Pazarlama ajanının yazıp işletme sahibinin onayladığı yazılar content/*.json içinde durur. Metin olarak işlenir, HTML kabul edilmez.
const DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'content');
if (existsSync(DIR)) for (const f of readdirSync(DIR).filter((x) => x.endsWith('.json')).sort()) {
  const p = JSON.parse(readFileSync(join(DIR, f), 'utf8'));
  if (/^[a-z0-9-]{5,80}$/.test(p.slug) && !POSTS.some((x) => x.slug === p.slug)) POSTS.push({ slug: p.slug, title: p.title, desc: p.desc, date: p.date, body: p.blocks.map((b: { h?: string; p?: string }) => (b.h ? `<h2>${esc(b.h)}</h2>` : '') + (b.p ? `<p>${esc(b.p)}</p>` : '')).join('') });
}
