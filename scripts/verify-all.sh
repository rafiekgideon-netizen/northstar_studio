#!/bin/sh
# Run from a fresh local extraction. No account, uploads or linked site required.
set -eu
cd "$(dirname "$0")/.."
export NEXT_TELEMETRY_DISABLED=1 
if [ -f SHA256SUMS ]; then sha256sum -c SHA256SUMS > /dev/null; fi
node scripts/preflight.mjs
npm ci --include=dev --no-audit --no-fund
if [ -z "${CHROMIUM_PATH:-}" ]; then ./node_modules/.bin/playwright install chromium; fi
if [ -z "${NS27_PG_BIN:-}" ]; then NS27_PG_BIN="$(pg_config --bindir)"; export NS27_PG_BIN; fi
for cmd in initdb pg_ctl postgres; do test -x "$NS27_PG_BIN/$cmd"; done
npm run test:schemas
npm run verify
npm run test:reader
npm run verify:release
npm run test:storage
npm run test:server
