#!/usr/bin/env bash
# Sätter ett slumpmässigt CACHE-nummer i js/version.js: YYYYMMDD-<slump>
set -euo pipefail
cd "$(dirname "$0")"
cache="$(date +%Y%m%d)-$((RANDOM % 9000 + 1000))"
sed -i -E "s/PALLET_POLKA_VERSION = '[^']+';/PALLET_POLKA_VERSION = '$cache';/" js/version.js
echo "CACHE = '$cache'"
