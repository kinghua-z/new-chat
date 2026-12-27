# ---- build stage ----
FROM rust:1-bookworm AS builder
WORKDIR /app

# native build deps for ring/sqlx (gcc/make already in rust image)
RUN apt-get update && apt-get install -y --no-install-recommends \
    pkg-config perl \
    && rm -rf /var/lib/apt/lists/*

# Cache dependency layer: copy manifests, create a dummy entrypoint, build deps
COPY Cargo.toml Cargo.lock ./
RUN mkdir -p src && echo 'fn main() {}' > src/main.rs
RUN cargo build --release

# Copy the real source, ensure timestamps are newer than build artifacts, then rebuild
COPY src ./src
RUN find src -name '*.rs' -exec touch {} + && cargo build --release

# ---- runtime stage ----
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY --from=builder /app/target/release/newchat-backend /usr/local/bin/newchat-backend

EXPOSE 8081
CMD ["newchat-backend"]
