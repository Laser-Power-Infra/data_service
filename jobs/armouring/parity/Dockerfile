# The parity runner (local, never deployed): data_service's runner with armouring-dashboard's Node code beside the Rust
# jobs, and the Node dry-run hook from commit 4ced5b3. up.sh builds it; its context is made by up.sh.
ARG RUNNER=data-service:parity
FROM ${RUNNER} AS runner

FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends postgresql-client ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app/jobs/armouring
COPY arm/package.json arm/package-lock.json arm/prisma.config.ts ./
COPY arm/prisma ./prisma
RUN npm install --no-audit --no-fund && npm install --no-save --no-audit --no-fund tsx@4
COPY arm ./
RUN npx prisma generate
COPY node-dry /app/jobs/node-dry
COPY --from=runner /usr/local/bin/ /usr/local/bin/
WORKDIR /app
ENV DATA_DIR=/data PORT=8080 JOBS_FILE=/parity/jobs.json
CMD ["data_service"]
