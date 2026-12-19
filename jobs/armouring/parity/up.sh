#!/bin/sh
# Starts the parity runner on 127.0.0.1:18090: job X is armouring-dashboard's Node code (jobs.json here, entries/ for
# the routes), job X-rs is our Rust job built from this checkout. Every script is off in its own run log, so it only
# does dry runs. Needs secrets/armouring/armouring.env and a clone of armouring-dashboard beside this repo (ARM_REPO).
#   sh jobs/armouring/parity/up.sh [armouring commit, default 1bc8bba: the commit the Rust jobs follow]
#   curl -X POST -H "x-api-key: parity-key" "http://127.0.0.1:18090/jobs/X/run?dry=1&wait=1"      (then X-rs)
#   curl -H "x-api-key: parity-key" http://127.0.0.1:18090/compare/X
# Remove with: docker rm -f ds-parity ds-parity-pg
set -eu
export MSYS_NO_PATHCONV=1
abs() { (cd "$1" && (pwd -W 2>/dev/null || pwd)); }
here=$(abs "$(dirname "$0")")
repo=$(abs "$here/../../..")
arm=$(abs "${ARM_REPO:-$repo/../armouring-dashboard}")
commit=$(git -C "$arm" rev-parse --short "${1:-1bc8bba}")
ctx=$(mktemp -d)
git -C "$arm" archive --prefix=arm/ "$commit" | tar -x -C "$ctx"
git -C "$repo" archive --prefix=x/ 4ced5b3 jobs/node-dry | tar -x -C "$ctx" && mv "$ctx/x/jobs/node-dry" "$ctx/node-dry"
docker build -q -t data-service:parity "$repo"
docker build -q -t ds-parity -f "$here/Dockerfile" "$(abs "$ctx")"
rm -rf "$ctx"
docker network create ds-parity-net >/dev/null 2>&1 || true
docker rm -f ds-parity ds-parity-pg >/dev/null 2>&1 || true
docker run -d --name ds-parity-pg --network ds-parity-net -e POSTGRES_PASSWORD=pw -e POSTGRES_DB=parity postgres:17-alpine >/dev/null
until docker exec ds-parity-pg pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; do sleep 1; done
docker run -d --name ds-parity --network ds-parity-net -p 127.0.0.1:18090:8080 \
  -e SCRIPT_LOG_DB=postgres://postgres:pw@ds-parity-pg:5432/parity -e RUNNER_API_KEY=parity-key \
  -v "$here:/parity:ro" -v "$here/entries:/app/jobs/armouring/entries:ro" -v "$repo/secrets:/secrets:ro" ds-parity >/dev/null
echo "parity runner on http://127.0.0.1:18090 (armouring $commit)"
