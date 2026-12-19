#!/usr/bin/env bash
# Sätter ett slumpmässigt CACHE-nummer i sw.js: YYYYMMDD-<slump>
set -euo pipefail
cd "$(dirname "$0")"
cache="$(date +%Y%m%d)-$((RANDOM % 9000 + 1000))"
sed -i -E "s/const CACHE = '[^']+';/const CACHE = '$cache';/" sw.js
echo "CACHE = '$cache'"
