# Trusted VerifiedWasm + AnTT ratchet checker image (`verified-wasm-v1`, `antt-false-v1`).
#
# Layered on the audited `rattle-json-ratchet-v1` base image, adding:
#   - Full pre-bootstrapped Rattle + AnTT + `x86-model` SDK (`rattle-sdk-v1`, SHA-256 pinned)
#   - Native Bazel 9.3.1 + Rust 1.94.0 (`x86_64-unknown-linux-musl`) + vendored offline Cargo crates
#   - Frozen `/trusted/verified-wasm` Day-0 baseline (`c73597390bddb60dbc162fb722e4e5fe31d3fae3`)
#   - Pre-warmed Bazel (`repo-cache` + `disk-cache`) and Cargo (`verified-wasm-diff-oracle`,
#     `ratchet_runner`, `wasmtime`, `wasmi`, `wasm-smith`) archives for fast `--network=none` runs
#   - `/trusted/ratchet/` checker entrypoints
#
# Runtime container isolation (`scripts/verify_ratchet.py`):
#   --network=none --read-only --cap-drop=ALL --security-opt=no-new-privileges --user=65534:65534
FROM ghcr.io/muncleuscles/rattle-json-ratchet-v1@sha256:127f8c814a0c3c9563d1e4bef9bd3ecaac23a545c4eff61a23424d64c1d25b43
LABEL org.opencontainers.image.source="https://github.com/MuncleUscles/pnp.fun"

USER root
SHELL ["/bin/bash", "-o", "pipefail", "-c"]

ENV DEBIAN_FRONTEND=noninteractive \
    LC_ALL=C.UTF-8 \
    LANG=C.UTF-8 \
    RATTLE_HOME=/opt/rattle/rattle \
    VERIFIED_WASM_TRUSTED_ROOT=/trusted/verified-wasm \
    RUSTUP_HOME=/usr/local/rustup \
    CARGO_HOME=/usr/local/cargo \
    CARGO_NET_OFFLINE=true \
    PATH="/opt/rattle/bin:/usr/local/cargo/bin:/usr/local/bin:/usr/bin:/bin"

# 1. System build/verification tools + standalone Bazel 9.3.1 binary (zero runtime Bazelisk network lookup)
RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential \
      ca-certificates \
      curl \
      git \
      libc6-dbg \
      musl-tools \
      python3 \
      valgrind \
      zstd \
    && rm -rf /var/lib/apt/lists/* \
    && valgrind --version | grep -q 'valgrind-3.22.0' \
    && curl -fsSL https://github.com/bazelbuild/bazelisk/releases/latest/download/bazelisk-linux-amd64 -o /tmp/bazelisk \
    && chmod 0755 /tmp/bazelisk \
    && mkdir -p /tmp/bazelisk-home \
    && USE_BAZEL_VERSION=9.3.1 BAZELISK_HOME=/tmp/bazelisk-home /tmp/bazelisk --version \
    && BAZEL_REAL="$(find /tmp/bazelisk-home -type f -name bazel -executable | head -n 1)" \
    && test -n "$BAZEL_REAL" \
    && install -m 0755 "$BAZEL_REAL" /usr/local/bin/bazel \
    && rm -rf /tmp/bazelisk /tmp/bazelisk-home \
    && /usr/local/bin/bazel --version | grep -q 'bazel 9.3.1'

# 2. Pinned Rust 1.94.0 toolchain (+ musl target required by Rattle Bazel rules)
RUN curl --proto "=https" --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y \
      --no-modify-path \
      --default-toolchain 1.94.0 \
      --profile minimal \
      --target x86_64-unknown-linux-musl \
    && chmod -R a+rX /usr/local/rustup /usr/local/cargo \
    && rustc --version | grep -q '1.94.0'

# 3. Overlay SHA-256-pinned pre-bootstrapped Rattle + AnTT + x86-model SDK (`rattle-sdk-v1`)
#    while preserving `/opt/rattle/bin/*` (`vg_rattle_loader`, `antt`, `antt-core`, `rattle`),
#    `/opt/rattle/prebuilt`, and `/opt/rattle/corpus` so `antt-false-v1` works unchanged.
RUN cp -a /opt/rattle/bin /tmp/rattle-orig-bin \
    && curl -fsSL --retry 3 \
         https://github.com/MuncleUscles/verified-wasm/releases/download/rattle-sdk-v1/rattle-sdk-linux-x86_64.tar.zst \
         -o /tmp/rattle-sdk.tar.zst \
    && echo "836f571899f66cf2c0022c73ceca7903fa98ce721666d2776b588c220c489f6e  /tmp/rattle-sdk.tar.zst" | sha256sum --check --strict \
    && tar --zstd -xf /tmp/rattle-sdk.tar.zst -C /opt/rattle \
    && rm -f /tmp/rattle-sdk.tar.zst \
    && cp -an /tmp/rattle-orig-bin/. /opt/rattle/bin/ \
    && rm -rf /tmp/rattle-orig-bin \
    && (test -e /opt/rattle/rattle/antt || ln -snf ../antt /opt/rattle/rattle/antt) \
    && test -f /opt/rattle/rattle/MODULE.bazel \
    && test -x /opt/rattle/rattle/build/rattle \
    && test -x /opt/rattle/antt/target/release/antt \
    && test -x /opt/rattle/antt/target/release/antt-core \
    && test -d /opt/rattle/x86-model \
    && chmod -R u+w,go-w,a+rX /opt/rattle

# 4. Clone frozen Day-0 VerifiedWasm baseline (`c73597390bddb60dbc162fb722e4e5fe31d3fae3`)
#    and vendor locked Cargo crates (`wasmtime`, `wasmi`, `wasm-smith`, `wat`, `serde`) offline
RUN mkdir -p /trusted \
    && git clone https://github.com/MuncleUscles/verified-wasm.git /trusted/verified-wasm \
    && git -C /trusted/verified-wasm checkout --detach c73597390bddb60dbc162fb722e4e5fe31d3fae3 \
    && test "$(git -C /trusted/verified-wasm rev-parse HEAD)" = "c73597390bddb60dbc162fb722e4e5fe31d3fae3" \
    && rm -rf /trusted/verified-wasm/.git \
    && ln -sfn /opt/rattle/rattle /trusted/verified-wasm/.rattle-sdk \
    && mkdir -p /opt/cargo-vendor /usr/local/cargo \
    && CARGO_NET_OFFLINE=false cargo vendor --locked --manifest-path /trusted/verified-wasm/Cargo.toml /opt/cargo-vendor > /usr/local/cargo/config.toml \
    && rm -rf /usr/local/cargo/registry /usr/local/cargo/git \
    && chmod -R a+rX /opt/cargo-vendor /usr/local/cargo

# 5. Pre-warm Bazel (`repo-cache` + `disk-cache`) and Cargo (`verified-wasm-diff-oracle`,
#    `ratchet_runner`, `verified-wasm` conformance test harness) at deterministic `/work/run/ws`
RUN mkdir -p /work/run/ws /work/run/repo-cache /work/run/disk-cache /work/run/cargo-target \
      /opt/verified-wasm-cache /opt/verified-wasm-harness/target/release \
    && cp -a /trusted/verified-wasm/. /work/run/ws/ \
    && ln -sfn /opt/rattle/rattle /work/run/ws/.rattle-sdk \
    && ( \
         cd /work/run/ws \
         && python3 scripts/run_nonvacuity_checks.py -j 4 \
         && bazel \
              --output_user_root=/work/run/bazel-user \
              --output_base=/work/run/bazel-base \
              --host_jvm_args=-Xmx2560m \
              build \
              --remote_download_outputs=all \
              --define=checked=off \
              --jobs=4 \
              --local_resources=memory=HOST_RAM*.65 \
              --repository_cache=/work/run/repo-cache \
              --disk_cache=/work/run/disk-cache \
              //bricks/sockets \
              //crates/verified_wasm_core \
              //crates/verified_wasm_verdict \
              //crates/verified_wasm_ffi:libverified_wasm.so \
         && bazel \
              --output_user_root=/work/run/bazel-user \
              --output_base=/work/run/bazel-base \
              shutdown \
         && CARGO_TARGET_DIR=/work/run/cargo-target cargo build --release --locked -p verified-wasm-diff-oracle --bin verified-wasm-diff-oracle \
         && CARGO_TARGET_DIR=/work/run/cargo-target cargo build --release --locked -p verified-wasm --bin ratchet_runner \
         && CARGO_TARGET_DIR=/work/run/cargo-target cargo test --release --locked -p verified-wasm --no-run \
       ) \
    && install -m 0755 /work/run/cargo-target/release/verified-wasm-diff-oracle /opt/verified-wasm-harness/target/release/verified-wasm-diff-oracle \
    && install -m 0755 /work/run/cargo-target/release/ratchet_runner /opt/verified-wasm-harness/target/release/ratchet_runner \
    && rm -rf /work/run/cargo-target/release/incremental \
    && tar -C /work/run -cf - repo-cache disk-cache | zstd -3 -T0 -q -o /opt/verified-wasm-cache/bazel-caches.tar.zst \
    && tar -C /work/run/cargo-target -cf - . | zstd -3 -T0 -q -o /opt/verified-wasm-harness/cargo-target.tar.zst \
    && chmod -R u+rwX /work/run \
    && rm -rf /work/run /root/.cache /tmp/* \
    && mkdir -p /work \
    && chmod 0777 /work \
    && chmod -R u+rwX,go-w,a+rX /trusted/verified-wasm /opt/verified-wasm-cache /opt/verified-wasm-harness

# 6. Bake `/trusted/ratchet/` entrypoints (also overridable via read-only bind mount by `verify_ratchet.py`)
COPY ratchet/ /trusted/ratchet/
RUN chmod -R a-w,a+rX /trusted/ratchet

ENV HOME=/tmp
USER 65534:65534
WORKDIR /tmp
