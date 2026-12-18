#!/bin/sh
# A throwaway test bed for running a job with no secrets at hand:
#   ds-pg        Postgres 16 with armouring's tables (database "arm": schemas public and dhulagori), nothing in them
#   ds-fake-sfg  the fake SFG Data API (fake-sfg.mjs) on 127.0.0.1:8090 inside ds-pg's network
# Run a job against it with:  docker run --rm --network container:ds-pg -e DATABASE_URL=postgresql://postgres:pw@localhost:5432/arm ...
# Remove with: docker rm -f ds-pg ds-fake-sfg
#   sh tests/parity/up.sh        (run a job with the data-service image: docker compose build)
set -eu
here=$(cd "$(dirname "$0")" && pwd)
schema=$(cd "$here/../../jobs/armouring/common" && pwd)
docker rm -f ds-pg ds-fake-sfg >/dev/null 2>&1 || true
docker run -d --name ds-pg -e POSTGRES_PASSWORD=pw -e POSTGRES_DB=arm postgres:16-alpine >/dev/null
until docker exec ds-pg pg_isready -U postgres >/dev/null 2>&1; do sleep 1; done
# The tables, from armouring-dashboard's schema (a copy in common/; its migrations are not here, so CHECK constraints and views are missing).
# Prisma needs OpenSSL and a datasource URL to print the SQL, though it never connects.
MSYS_NO_PATHCONV=1 docker run --rm -v "$schema:/s:ro" node:24-bookworm-slim sh -c 'apt-get update -qq >/dev/null && apt-get install -y -qq openssl >/dev/null 2>&1; cd /tmp
  echo "export default { schema: \"/s/schema.prisma\", datasource: { url: \"postgresql://x\" } };" > prisma.config.mjs
  npx -y prisma@7.10.1 migrate diff --config prisma.config.mjs --from-empty --to-schema /s/schema.prisma --script' 2>/dev/null > "$here/.schema.sql"
docker exec -i ds-pg psql -U postgres -d arm -q < "$here/.schema.sql" >/dev/null 2>&1 || true
docker exec ds-pg psql -U postgres -d arm -qc 'create schema dhulagori'
docker exec -i -e PGOPTIONS="-c search_path=dhulagori" ds-pg psql -U postgres -d arm -q < "$here/.schema.sql" >/dev/null 2>&1 || true
MSYS_NO_PATHCONV=1 docker run -d --name ds-fake-sfg --network container:ds-pg -v "$here:/t:ro" node:24-bookworm-slim node /t/fake-sfg.mjs >/dev/null
docker exec ds-pg psql -U postgres -d arm -tc "select table_schema, count(*) from information_schema.tables where table_schema in ('public','dhulagori') group by 1"
