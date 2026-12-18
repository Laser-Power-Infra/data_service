#!/bin/sh
# A throwaway test bed for comparing an old script with its rewrite when there are no secrets at hand:
#   ds-pg        Postgres 16 with armouring's tables (database "arm": schemas public and dhulagori), nothing in them
#   ds-fake-sfg  the fake SFG Data API (fake-sfg.mjs) on 127.0.0.1:8090 inside ds-pg's network
# Run a job against it with:  docker run --rm --network container:ds-pg -e DATABASE_URL=postgresql://postgres:pw@localhost:5432/arm ...
# The old scripts need DRY_TEST_PG=1 as well (Neon's driver cannot talk to a plain Postgres). Remove with: docker rm -f ds-pg ds-fake-sfg
#   sh tests/parity/up.sh        (needs the data-service image built: docker compose build)
set -eu
here=$(cd "$(dirname "$0")" && pwd)
image=${IMAGE:-data_service-data-service}
docker rm -f ds-pg ds-fake-sfg >/dev/null 2>&1 || true
docker run -d --name ds-pg -e POSTGRES_PASSWORD=pw -e POSTGRES_DB=arm postgres:16-alpine >/dev/null
until docker exec ds-pg pg_isready -U postgres >/dev/null 2>&1; do sleep 1; done
# The tables, straight from the Prisma schema (no migrations are copied here, so CHECK constraints and views are missing).
MSYS_NO_PATHCONV=1 docker run --rm -e DATABASE_URL=postgresql://x -w /app/jobs/armouring "$image" npx prisma migrate diff --from-empty --to-schema prisma/schema.prisma --script 2>/dev/null > "$here/.schema.sql"
docker exec -i ds-pg psql -U postgres -d arm -q < "$here/.schema.sql" >/dev/null 2>&1 || true
docker exec ds-pg psql -U postgres -d arm -qc 'create schema dhulagori'
docker exec -i -e PGOPTIONS="-c search_path=dhulagori" ds-pg psql -U postgres -d arm -q < "$here/.schema.sql" >/dev/null 2>&1 || true
MSYS_NO_PATHCONV=1 docker run -d --name ds-fake-sfg --network container:ds-pg -v "$here:/t:ro" node:24-bookworm-slim node /t/fake-sfg.mjs >/dev/null
docker exec ds-pg psql -U postgres -d arm -tc "select table_schema, count(*) from information_schema.tables where table_schema in ('public','dhulagori') group by 1"
