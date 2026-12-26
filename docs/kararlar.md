# Karar kaydı

## İş modeli: TeklifPusula
Yedi fırsat on ölçütle puanlandı ([firsatlar.json](firsatlar.json)). TeklifPusula 74,2 ile birinci, bakım takibi 64,6 ile ikinci oldu. Puanlar kaynaklara dayanan yargıdır, ölçüm değildir.

Lehine:
- Türkiye'de 2025'te 4,0 milyon etkin girişim var; %31,6'sı ticarette, %12,4'ü sanayide ([Alomaliye, TÜİK verisi](https://www.alomaliye.com/2026/08/28/aktif-girisim-sayisi-4-milyonu-asti-2025/amp/)). Hedef kitlemizin bunun ne kadarı olduğu bilinmiyor.
- Teklif yazılımına para ödeniyor: [Planports](https://planports.com/en/pricing.html) kullanıcı başına ayda 16,50 ile 40 dolar, [TeamGram](https://www.capterra.com/p/167763/TeamGram/pricing/) 24 ile 48 dolar.
- [Faturaport](https://faturaport.com/teklif-hazirlama) tanıtım sayfasında kur uyarısı, marj izleme ve online onaydan söz etmiyor.

Aleyhine: teklif modülü muhasebe paketlerinin içinde ucuza geliyor. Fark kur ve marj takibinde. Ödeme isteği henüz hiçbir müşteriyle sınanmadı.

**Vazgeçme ölçütü:** 20 hedef işletmeyle görüşmenin sonunda en az 5'i sorunu kendiliğinden anlatmıyor veya en az 2'si ödemeye razı olmuyorsa ürün yönü değiştirilir.

## Ad değişikliği: TeklifPusula (27 Aralık 2026)
İlk ad TeklifKur'du. Alan adı araştırmasında [teklifkur.com](https://teklifkur.com) adresinde aynı adla çalışan bir teklif yazılımı bulundu; alan adı 18 Aralık 2026'da kaydedilmiş. Karışıklık ve marka anlaşmazlığı riski nedeniyle ad değiştirildi. MarjKoru elendi: ürün adı, işletmenin müşterisine giden teklif sayfasında da görünüyor ve orada "marj" sözcüğü istenmez. Marka tescili resmî olarak sorgulanmadı.

Bu rakip fiyat varsayımımızı da zorluyor: sınırsız teklifi ücretsiz veriyor, Pro paketi KDV dahil ayda 149,90 TL ([fiyat sayfası](https://teklifkur.com/fiyatlar)). Sayfalarında kur değişince kâr marjını izleme ve uyarı görülmedi. Müşterinin bu fark için daha fazla ödeyip ödemeyeceği ilk görüşmelerde sınanmalıdır.

## Fiyat (KDV hariç, aylık)
Tek 390 TL, Ekip 990 TL, Firma 1.990 TL. Yıllıkta iki ay ücretsiz. 14 gün kartsız deneme. Bu fiyatlar varsayımdır; ilk 10 görüşmede sınanmalıdır.

## Teknik
- **TypeScript, Hono, PostgreSQL:** derleme adımı yok, bağımlılık az. Yerelde aynı SQL gömülü PGlite ile çalışır.
- **Ödeme:** Stripe Türkiye'deki işletmeleri desteklemiyor, [Paddle başvuru kabul ediyor](https://quasa.io/tr/media/stripe-mi-paddle-mi-turkiyede-sirket-konumu-komisyondan-once-geliyor). Havale ikinci yol olarak hazır; ödemeyi siz panelden onaylarsınız.
- **Ajanlar:** kontrol, ölçüm ve yedek işleri kurallı kodla yapılır; bunlar model ücreti doğurmaz. Araştırma, yazı ve kod düzeltme Claude kullanır, aylık bütçe sınırı olmadan çalışmaz.
- **Onay:** ana dala birleştirme, yazı yayımlama ve müşteriye ileti sizin onayınızla olur.
