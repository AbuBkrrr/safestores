#!/usr/bin/env bash
# Run on the OLD VPS to pack everything DiiL Autos needs for the new host:
# a consistent copy of the database, all stored files, and .env (the secret key).
#   cd /opt/safestores && git pull && bash diil-autos/cpanel/export-from-vps.sh
# The app keeps running. Run it again just before you switch the domain over.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=${OUT:-/root/diil-move-$(date +%Y%m%d-%H%M).tar.gz}
[ -f .env ] || { echo "No diil-autos/.env here: is this the right server?"; exit 1; }
echo "== Copying the database safely while the app runs"
docker exec diil-autos node -e "require('better-sqlite3')('/data/diil.db').backup('/data/diil-move.db').then(()=>console.log('   database copied'))"
echo "== Packing database + files + .env into $OUT"
TMP=$(mktemp -d)
mkdir -p "$TMP/data"
mv data/diil-move.db "$TMP/data/diil.db"
[ -d data/files ] && cp -a data/files "$TMP/data/files"
for f in data/*.json; do [ -f "$f" ] && cp "$f" "$TMP/data/"; done
grep -v -e "^BACKUP_DIR=" -e "^BACKUP_HOST_DIR=" .env | sed 's/diilautos\.com\.ng/diilautos.com/g' > "$TMP/.env"  # backups go to data/backups; new address diilautos.com
tar -czf "$OUT" -C "$TMP" .
rm -rf "$TMP"
chmod 600 "$OUT"
echo "Done: $OUT ($(du -h "$OUT" | cut -f1))"
echo "Download it (e.g. with WinSCP / FileZilla over SFTP) and keep it private: it holds the secret key and customer data."
