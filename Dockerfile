# syntax=docker/dockerfile:1
FROM rust:1-bookworm AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock* ./
COPY src ./src
# The Rust jobs and the JSON files they build in. The old scripts ride along unused (node_modules are ignored).
COPY jobs ./jobs
# Every binary of the workspace: the runner (data_service) and one per rewritten job (<app>-<script>).
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/target \
    cargo test --workspace && cargo build --release --workspace \
    && mkdir /out && find target/release -maxdepth 1 -type f -executable -exec cp {} /out/ \; && cp Cargo.lock /Cargo.lock

# Node runs the copied job scripts as they are (TypeScript, type stripping), until each one's Rust rewrite is validated
# and the script is retired (README, "Migrating a script").
FROM node:24-bookworm-slim
WORKDIR /app/jobs/armouring
# psql: the old tender-supply script reads the office database by running it (supply-history.ts). Goes with that script.
RUN apt-get update && apt-get install -y --no-install-recommends postgresql-client && rm -rf /var/lib/apt/lists/*
# The app's own lockfile, installed the way Vercel installs it (npm install): the same package versions the jobs run
# with inside armouring-dashboard. Not npm ci: the lockfile lacks one optional Linux package, so npm ci refuses it.
# shortcut: installs the whole app's packages (Next, React and all), a 3.3 GB image; trim to the 9 the jobs import when image size matters.
COPY jobs/armouring/package.json jobs/armouring/package-lock.json jobs/armouring/prisma.config.ts ./
COPY jobs/armouring/prisma ./prisma
RUN npm install --no-audit --no-fund
COPY jobs/armouring ./
WORKDIR /app
COPY jobs/node-dry ./jobs/node-dry
COPY jobs.json ./
COPY --from=build /out/ /usr/local/bin/
COPY --from=build /Cargo.lock /app/Cargo.lock
ENV DATA_DIR=/data PORT=8080
VOLUME /data
EXPOSE 8080
CMD ["data_service"]
