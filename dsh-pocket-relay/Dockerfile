# syntax=docker/dockerfile:1.7
# @author kongweiguang

# Stage 1: 构建与发布归档共用的 Bookworm Linux 二进制。
# 使用 BuildKit 缓存挂载加速重复构建，并在同一个 RUN 内把产物复制出缓存挂载路径，
# 供后续 artifact / runtime stage 稳定读取。
FROM rust:1.98.1-bookworm AS builder

WORKDIR /src

COPY Cargo.toml Cargo.lock rust-toolchain.toml ./
COPY src ./src

RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/usr/local/cargo/git \
    --mount=type=cache,target=/src/target \
    cargo build --locked --release --bin dsh-pocket-relay \
    && mkdir -p /out \
    && cp /src/target/release/dsh-pocket-relay /out/dsh-pocket-relay

# Stage 2: 仅导出构建得到的 Linux 二进制，供其他发布流程复用。
FROM scratch AS artifact

COPY --from=builder /out/dsh-pocket-relay /dsh-pocket-relay

# Stage 3: 最小化非 root 运行时镜像。
FROM debian:bookworm-slim AS runtime

ARG IMAGE_VERSION=dev
ARG IMAGE_REVISION=unknown
ARG IMAGE_CREATED=unknown

LABEL org.opencontainers.image.title="DSH Pocket Relay" \
      org.opencontainers.image.description="Self-hosted relay, address discovery, and STUN service for DSH Pocket." \
      org.opencontainers.image.authors="DSH Pocket contributors" \
      org.opencontainers.image.licenses="GPL-3.0-or-later" \
      org.opencontainers.image.version="${IMAGE_VERSION}" \
      org.opencontainers.image.revision="${IMAGE_REVISION}" \
      org.opencontainers.image.created="${IMAGE_CREATED}"

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 dsh-pocket-relay \
    && useradd --uid 10001 --gid 10001 --no-create-home --home-dir /app --shell /usr/sbin/nologin dsh-pocket-relay \
    && install -d -m 0700 -o 10001 -g 10001 /data \
    && install -d -m 0755 -o 10001 -g 10001 /app

COPY --from=builder --chmod=0755 /out/dsh-pocket-relay /usr/local/bin/dsh-pocket-relay

WORKDIR /app
ENV DSH_POCKET_RELAY_DATA_DIR=/data

EXPOSE 21116/tcp 3340/tcp 7842/udp 3478/udp 3479/udp

VOLUME ["/data"]
STOPSIGNAL SIGTERM
USER 10001:10001

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 CMD ["/usr/local/bin/dsh-pocket-relay", "--healthcheck"]

ENTRYPOINT ["/usr/local/bin/dsh-pocket-relay"]
