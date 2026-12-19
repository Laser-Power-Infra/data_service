# syntax=docker/dockerfile:1
FROM rust:1-bookworm AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock* ./
COPY src ./src
COPY migrations ./migrations
COPY jobs ./jobs
# Every binary of the workspace: the runner (data_service) and one per job (<app>-<job>).
# Tests run in release mode so they share one compile with the binaries (debug_assert! and overflow checks are off).
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/target \
    cargo test --release --workspace && cargo build --release --workspace \
    && mkdir /out && find target/release -maxdepth 1 -type f -executable -exec cp {} /out/ \;

# Every job is a Rust binary now, so the runtime needs no Node. TLS roots are built into the binaries (webpki-roots).
FROM debian:bookworm-slim
WORKDIR /app
COPY jobs.json ./
COPY --from=build /out/ /usr/local/bin/
ENV DATA_DIR=/data PORT=8080
VOLUME /data
EXPOSE 8080
CMD ["data_service"]
