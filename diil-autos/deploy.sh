#!/usr/bin/env bash
# Deploy / update DiiL Autos on the VPS (behind the existing Caddy container).
#   cd /opt/safestores && git pull && bash diil-autos/deploy.sh
set -euo pipefail
cd "$(dirname "$0")"
DOMAIN=${DOMAIN:-diilautos.com.ng}
CADDY=${CADDY:-$(docker ps --format '{{.Names}} {{.Image}} {{.Ports}}' | awk '$2 ~ /^caddy/ && /:443->/ {print $1; exit}')}

echo "== 1. Settings"
if [ ! -f .env ]; then
  cp .env.example .env
  sed -i "s/^DIIL_SECRET_KEY=.*/DIIL_SECRET_KEY=$(openssl rand -hex 32)/" .env
  chmod 600 .env
  echo "   created .env with a new secret key — COPY .env SOMEWHERE SAFE (it unlocks the stored key PINs)"
else echo "   keeping the existing .env"; fi
mkdir -p data backups
chown -R 1000:1000 data backups 2>/dev/null || true

echo "== 2. Building and starting"
docker compose up -d --build
for i in $(seq 1 30); do
  if docker exec diil-autos node -e "fetch('http://127.0.0.1:4100/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null; then echo "   app is up"; break; fi
  sleep 2; [ "$i" = 30 ] && { docker compose logs --tail=40; exit 1; }
done

echo "== 3. Web address ($DOMAIN)"
if [ -z "$CADDY" ]; then echo "   No Caddy container found: point your web server at the container diil-autos:4100"; exit 0; fi
FILE=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/etc/caddy/Caddyfile"}}{{.Source}}{{end}}{{end}}' "$CADDY")
NET=$(docker inspect -f '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}' diil-autos | awk '{print $1}')
docker network connect "$NET" "$CADDY" 2>/dev/null || true
if ! grep -q "^$DOMAIN" "$FILE"; then
  cp "$FILE" "$FILE.before-diil-$(date +%Y%m%d%H%M%S)"
  printf '\n%s {\n\tencode gzip zstd\n\trequest_body {\n\t\tmax_size 210MB\n\t}\n\treverse_proxy diil-autos:4100\n}\n\nwww.%s {\n\tredir https://%s{uri} permanent\n}\n' "$DOMAIN" "$DOMAIN" "$DOMAIN" >> "$FILE"
fi
sed -i "/^$DOMAIN {/,/^}/ s/max_size [0-9]*MB/max_size 210MB/" "$FILE"  # device files up to 200 MB
if docker exec "$CADDY" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1; then
  docker exec "$CADDY" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile && echo "   Caddy now serves https://$DOMAIN"
else echo "   !! Caddy rejected the new config; nothing reloaded. Check $FILE"; fi
IP=$( (getent ahostsv4 "$DOMAIN" || true) | awk '{print $1; exit}')
MY=$(curl -fsS -4 ifconfig.me 2>/dev/null || true)
[ -n "$IP" ] && [ "$IP" = "$MY" ] && echo "   DNS ok" || echo "   !! Add DNS A records: $DOMAIN and www -> ${MY:-the server IP}"
echo "Done. Open https://$DOMAIN and create the owner account."
