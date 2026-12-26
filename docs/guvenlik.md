# Güvenlik ve yedek

## Koruma
- Şifreler scrypt ile özetlenir. Oturum, API anahtarı ve davet belirteçleri veritabanında yalnızca özetiyle durur.
- Her sorgu kuruluş kimliğiyle sınırlıdır; testler başka kuruluşun verisine erişilemediğini denetler.
- Satır içi betiğe izin vermeyen içerik güvenlik ilkesi, kaynak denetimi, giriş sınırlaması ve imzalı webhook vardır.
- Ajanlar yalnızca listelerindeki araçları kullanır. Geliştirici ajan ayrı bir git çalışma kopyasında çalışır, `.env` dosyasına erişemez, var olan testi değiştiremez.
- Bu koruma uygulama düzeyindedir. Geliştirici ajanın yazdığı kodun testi panelin çalıştığı makinede koşar; bu yüzden paneli başka önemli sistemlerle aynı sunucuda çalıştırmayın.

## Yedek
Operasyon ajanı her gün iki veritabanını `backups/` klasörüne yazar, son 14'ünü tutar ve ürün yedeğini boş bir veritabanına geri yükleyerek dener.

**Bu klasör aynı makinededir.** Disk kaybına karşı her gün başka bir yere kopyalayın; örneğin `rsync -a backups/ yedek-sunucu:/yedek/`. Dosyalar müşteri verisi içerir ve şifreli değildir; hedef disk şifreli olmalıdır.

## Kurtarma
1. `docker compose stop teklifkur fabrika`
2. Boş bir veritabanı oluşturup `DATABASE_URL` değerini ona yöneltin. Komut dolu tablonun üzerine yazmaz.
3. `npm run geri-yukle -- backups/teklifkur-....json.gz`
4. Uygulamayı yeni adresle başlatın, `/saglik` adresini ve birkaç teklifi kontrol edin.

## Olay anında
Sızan anahtarı önce sağlayıcıdan iptal edin, sonra `.env` içinde değiştirip yeniden başlatın. Kişisel veri sızıntısında KVKK bildirim süresi için hemen avukatınıza danışın.
