#!/bin/sh
# Copies armouring-dashboard's sync code (scripts + the lib they import) from a git ref of the sibling checkout.
# The copy is never edited by hand: run this again to pick up armouring's changes. Our own files live in entries/.
#   sh jobs/armouring/vendor.sh [ref]        default ref: origin/main (run `git fetch` in armouring first)
set -eu
here=$(cd "$(dirname "$0")" && pwd)
src=${ARMOURING_REPO:-"$here/../../../armouring-dashboard"}
ref=${1:-origin/main}

rm -rf "$here/lib" "$here/scripts" "$here/prisma" "$here/components"
git -C "$src" archive "$ref" lib scripts prisma/schema.prisma prisma/data components/flow prisma.config.ts package.json package-lock.json | tar -x -C "$here"
# lib/tables imports three plain .ts helpers from components/flow; the React files beside them are not needed.
find "$here/components" -name '*.tsx' -delete
git -C "$src" rev-parse "$ref" > "$here/VENDORED_FROM"
echo "vendored armouring-dashboard $(cat "$here/VENDORED_FROM")"
# The database's own table and column names, and the ids Prisma makes itself: the Rust jobs build this in.
node "$here/../node-dry/schema-map.mjs" "$here/prisma/schema.prisma" > "$here/schema-map.json"
