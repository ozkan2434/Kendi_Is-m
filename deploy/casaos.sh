#!/usr/bin/env bash
# TeklifPusula'yı CasaOS sunucusuna kurar. Yeniden çalıştırmak günceller; veriler ve şifreler korunur.
# Kullanım: sudo bash casaos.sh [sunucunun-ev-ağındaki-IP-adresi]
# Depo gizliyse güncelleme dosyadan alınır: sudo PAKET=teklifkur.bundle bash casaos.sh [IP]
# (dosyayı üretmek için: git bundle create teklifkur.bundle main)
set -euo pipefail
DEPO="${DEPO:-https://github.com/ozkan2434/Kendi_Is-m.git}"; KLASOR="${KLASOR:-/DATA/AppData/teklifkur}"; ARAC=node:22-bookworm
dur() { echo; echo "DURDU: $*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || dur "Komutu sudo ile çalıştırın."
command -v docker >/dev/null || dur "Docker bulunamadı. Bu komut CasaOS sunucusunun terminalinde çalışmalı."
docker compose version >/dev/null 2>&1 || dur "docker compose bulunamadı."
IP="${1:-$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -1 || true)}"
IP="${IP:-$(hostname -I 2>/dev/null | awk '{print $1}' || true)}"
[[ "$IP" =~ ^[0-9]+(\.[0-9]+){3}$ ]] || dur "Sunucunun IP adresi bulunamadı. Sona yazın, örnek: sudo bash casaos.sh 192.168.1.50"
mkdir -p "$KLASOR"; chown 1000:1000 "$KLASOR"
# Sunucuda git veya Node gerekmesin diye ikisi de kapsayıcı içinden çalışır.
kap() { docker run --rm -u 1000:1000 -e HOME=/tmp -v "$KLASOR:/app" -w /app "$ARAC" "$@"; }
if [ -d "$KLASOR/.git" ]; then echo "Güncelleniyor..."; [ -z "${PAKET:-}" ] || install -o 1000 -g 1000 -m 600 "$PAKET" "$KLASOR/.git/guncelleme.bundle"
  kap git -c user.name=Kurulum -c user.email=kurulum@localhost pull -q --no-rebase --no-edit "$([ -n "${PAKET:-}" ] && echo .git/guncelleme.bundle || echo origin)" main
else [ -z "$(ls -A "$KLASOR")" ] || dur "$KLASOR klasörü dolu ve bu kuruluma ait değil."; echo "İndiriliyor..."; kap git clone -q "$DEPO" .; fi
SIFRE="$(kap node scripts/setup.ts | grep 'Panel şifreniz' || true)"
cd "$KLASOR"; mkdir -p backups; chown 1000:1000 backups
if grep -q '^SUNUCU_IP=' .env; then sed -i "s/^SUNUCU_IP=.*/SUNUCU_IP=$IP/" .env; else echo "SUNUCU_IP=$IP" >> .env; fi
# Şifre, uzun derleme sırasında bağlantı koparsa kaybolmasın diye hemen gösterilir.
[ -z "$SIFRE" ] || { echo; echo "$SIFRE"; echo; }
echo "Kuruluyor. İlk seferde birkaç dakika sürebilir..."
PROFIL=(); if grep -q '^TUNNEL_TOKEN=.' .env; then PROFIL=(--profile internet); fi
C=(docker compose -f docker-compose.casaos.yml "${PROFIL[@]}")
"${C[@]}" up -d --build -V --wait --wait-timeout 180 || { "${C[@]}" logs --tail 25; dur "Uygulama açılmadı. Yukarıdaki satırları gönderin. 4100 veya 4200 kapısı başka bir uygulamada olabilir."; }
echo; echo "HAZIR"; echo "Site : http://$IP:4100"; echo "Panel: http://$IP:4200"
[ -z "$SIFRE" ] || echo "$SIFRE"
case "$IP" in 10.0.2.*) echo "Not: Sunucu VirtualBox'ta NAT ağında görünüyor. Başka cihazdan açılması için ağ ayarını Köprü Bağdaştırıcısı yapıp komutu yeniden çalıştırın.";; esac
