# İş Fabrikası ve TeklifPusula

**TeklifPusula** (`apps/teklifkur`): maliyeti döviz, satışı TL olan işletmeler için teklif takibi. Kur değiştikçe açık tekliflerin kâr marjını izler, düşünce uyarır, tek tıkla yeni fiyat çıkarır. Müşteri teklifi bağlantıdan görür ve onaylar.

**Fabrika** (`apps/fabrika`): TeklifPusula'yı işleten 11 ajan ve yönetim paneli. Ajanlar gerçek ürün verisiyle çalışır; her görev, araç çağrısı ve karar kaydedilir.

## Bilgisayarınızda çalıştırma

Node.js 22.18 veya üstü ve Git gerekir. Veritabanı kurmanız gerekmez.

```
git clone https://github.com/ozkan2434/Kendi_Is-m
cd Kendi_Is-m
npm ci
npm run kurulum
npm start
```

`kurulum` komutunun gösterdiği panel şifresini saklayın. Ürün http://localhost:4100, panel http://localhost:4200 adresinde açılır.

## Yayına alma

Docker kurulu bir Linux sunucu (en az 2 GB bellek) ve iki DNS kaydı gerekir: biri site, biri panel için.

1. Depoyu sunucuya alın, `npm run kurulum` çalıştırın. Sunucuda Node yoksa: `docker run --rm -u "$(id -u)" -v "$PWD:/app" -w /app node:22 node scripts/setup.ts`
2. `.env` dosyasında `ALAN_ADI`, `PANEL_ADI` ve [.env.example](.env.example) içindeki işletme, e-posta ve ödeme değerlerini doldurun.
3. `mkdir -p backups && docker compose up -d --build -V` çalıştırın. HTTPS sertifikasını Caddy kendisi alır. Depo klasörü ve `backups`, 1000 numaralı kullanıcıya ait olmalıdır.
4. Panelde Sistem sayfasında eksik bağımlılık kalmadığını görün.

Güncelleme ve ajan değişikliklerini yayına alma: `git pull`, sonra `docker compose up -d --build -V`. Geri alma: `git revert <kayıt>` ve aynı komut.

## CasaOS'a kurma

CasaOS terminalinde:

```
curl -fsSL https://raw.githubusercontent.com/ozkan2434/Kendi_Is-m/main/deploy/casaos.sh -o casaos.sh && sudo bash casaos.sh
```

Site `http://SUNUCU:4100`, panel `http://SUNUCU:4200` adresinde yalnızca ev ağında açılır. Aynı komut güncelleme de yapar. Ayarlar `/DATA/AppData/teklifkur/.env` dosyasındadır; değiştirdikten sonra komutu yeniden çalıştırın.

İnternete açmak için Cloudflare'de bir tünel oluşturup hedefini `http://teklifkur:4100` yapın, `.env` dosyasına `SITE_ADRESI=https://alan-adiniz` ve `TUNNEL_TOKEN=...` ekleyin. Modemde kapı açmak gerekmez, panel internete çıkmaz.

## Komutlar

| Komut | İşi |
|---|---|
| `npm test` | Bütün testler. `TEST_DATABASE_URL` verilirse ürün testleri gerçek PostgreSQL üzerinde çalışır |
| `npm run typecheck` | Tip denetimi |
| `npm run yedek` | Elle yedek |
| `npm run geri-yukle -- backups/dosya.json.gz` | Boş veritabanına geri yükleme |
| `npm run kurulum -- --sifre-yenile` | Panel şifresini yenileme |

## Belgeler

[Karar kaydı](docs/kararlar.md), [satış ve pazarlama planı](docs/satis-pazarlama.md), [güvenlik ve yedek](docs/guvenlik.md), [fırsat puanları](docs/firsatlar.json)
