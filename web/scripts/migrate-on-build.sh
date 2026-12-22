#!/bin/sh
# Never set MIGRATE_ON_PREVIEW while previews share production's DATABASE_URL:
# it would apply an unmerged PR's schema to production. See docs/preview-databases.md.
set -e

if [ "$VERCEL_ENV" = "production" ]; then
  echo "[migrate-on-build] running migrations: VERCEL_ENV=production"
  exec drizzle-kit migrate
fi

if [ "$VERCEL_ENV" = "preview" ]; then
  if [ "$MIGRATE_ON_PREVIEW" = "1" ]; then
    echo "[migrate-on-build] running migrations: VERCEL_ENV=preview and MIGRATE_ON_PREVIEW=1"
    exec drizzle-kit migrate
  fi
  echo "[migrate-on-build] skipping migrations: VERCEL_ENV=preview but MIGRATE_ON_PREVIEW is not 1"
  exit 0
fi

echo "[migrate-on-build] skipping migrations: VERCEL_ENV=${VERCEL_ENV:-unset} (only production, or preview with MIGRATE_ON_PREVIEW=1, migrate)"
