# Trusted VerifiedWasm + AnTT ratchet checker image (`verified-wasm-v1`, `antt-false-v1`).
#
# Layered on the audited `rattle-json-ratchet-v1` base image, adding:
#   - Full pre-bootstrapped Rattle + AnTT + `x86-model` SDK (`rattle-sdk-v1`, SHA-256 pinned)
#   - Native Bazel 9.3.1 + Rust 1.94.0 (`x86_64-unknown-linux-musl`) + vendored offline Cargo crates
#   - Frozen `/trusted/verified-wasm` Day-0 baseline (`42111b4ea78e39dc211fad6eb60c9cf99d3b9307`)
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
    VERIFIED_WASM_CUMULATIVE_RATCHET=1 \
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

# 4. Clone frozen Day-0 VerifiedWasm baseline (`42111b4ea78e39dc211fad6eb60c9cf99d3b9307`)
#    and overlay SHA-256-pinned pre-warmed offline Cargo vendor/target + Bazel repo/disk caches
#    (`rattle-sdk-v1`, built inside this exact base image at deterministic `/work/run/ws`)
RUN mkdir -p /trusted /opt/verified-wasm-cache /work \
    && git clone https://github.com/MuncleUscles/verified-wasm.git /trusted/verified-wasm \
    && git -C /trusted/verified-wasm checkout --detach 42111b4ea78e39dc211fad6eb60c9cf99d3b9307 \
    && test "$(git -C /trusted/verified-wasm rev-parse HEAD)" = "42111b4ea78e39dc211fad6eb60c9cf99d3b9307" \
    && rm -rf /trusted/verified-wasm/.git \
    && ln -sfn /opt/rattle/rattle /trusted/verified-wasm/.rattle-sdk \
    && curl -fsSL --retry 3 \
         https://github.com/MuncleUscles/verified-wasm/releases/download/rattle-sdk-v1/verified-wasm-cargo-harness-linux-x86_64.tar.zst \
         -o /tmp/verified-wasm-cargo-harness.tar.zst \
    && echo "5e8a1908354f482539d17dd0a8492378ca920c00d34810628ba63fa958e0db6a  /tmp/verified-wasm-cargo-harness.tar.zst" | sha256sum --check --strict \
    && tar --zstd -xf /tmp/verified-wasm-cargo-harness.tar.zst -C / \
    && rm -f /tmp/verified-wasm-cargo-harness.tar.zst \
    && curl -fsSL --retry 3 \
         https://github.com/MuncleUscles/verified-wasm/releases/download/rattle-sdk-v1/verified-wasm-bazel-cache-linux-x86_64.tar.zst.part-aa \
         -o /tmp/bazel-cache.part-aa \
    && echo "ad1f80b28fb407df38089da522983c70c2a3404b809ab1d7bab69da63c1d0f31  /tmp/bazel-cache.part-aa" | sha256sum --check --strict \
    && curl -fsSL --retry 3 \
         https://github.com/MuncleUscles/verified-wasm/releases/download/rattle-sdk-v1/verified-wasm-bazel-cache-linux-x86_64.tar.zst.part-ab \
         -o /tmp/bazel-cache.part-ab \
    && echo "337efb257294a2ef262a2f0dfdf18f404c7b34cfda4ea3d4a1e8651354ecf1b8  /tmp/bazel-cache.part-ab" | sha256sum --check --strict \
    && cat /tmp/bazel-cache.part-aa /tmp/bazel-cache.part-ab > /opt/verified-wasm-cache/bazel-caches.tar.zst \
    && rm -f /tmp/bazel-cache.part-aa /tmp/bazel-cache.part-ab \
    && echo "6ed9fe05dc2935758659084f52c10697d0e74599d38c7fa041a4832b1ab557b8  /opt/verified-wasm-cache/bazel-caches.tar.zst" | sha256sum --check --strict \
    && test -f /usr/local/cargo/config.toml \
    && test -d /opt/cargo-vendor \
    && test -f /opt/verified-wasm-harness/cargo-target.tar.zst \
    && test -x /opt/verified-wasm-harness/target/release/verified-wasm-diff-oracle \
    && test -x /opt/verified-wasm-harness/target/release/ratchet_runner \
    && rm -rf /usr/local/cargo/registry /usr/local/cargo/git /root/.cache /tmp/* \
    && chmod 0777 /work \
    && chmod -R u+rwX,go-w,a+rX /trusted/verified-wasm /opt/cargo-vendor /usr/local/cargo /opt/verified-wasm-cache /opt/verified-wasm-harness

# 5. Pre-stage frozen Day-0 `/opt/verified-wasm/lib/libverified_wasm.so` fallback for `--mode def`
#    (`.wast`-only Layer-1 Build Def proposal checks, which do not compile `.rt` sources; `--mode impl`
#    and `--mode optimise` explicitly set `VERIFIED_WASM_LIB_PATH=<ws>/lib/libverified_wasm.so` first).
RUN mkdir -p /work/run/ws /work/run/home /opt/verified-wasm/lib \
    && tar --zstd -xf /opt/verified-wasm-cache/bazel-caches.tar.zst -C /work/run \
    && cp -a /trusted/verified-wasm/. /work/run/ws/ \
    && ln -sfn /opt/rattle/rattle /work/run/ws/.rattle-sdk \
    && (cd /work/run/ws \
        && HOME=/work/run/home bazel \
             --output_user_root=/work/run/buser \
             --output_base=/work/run/bbase \
             --host_jvm_args=-Xmx1536m \
             build --remote_download_outputs=all --define=checked=off --jobs=4 \
             --repository_cache=/work/run/repo-cache \
             --disk_cache=/work/run/disk-cache \
             //crates/verified_wasm_ffi:libverified_wasm.so \
        && install -m 0755 bazel-bin/crates/verified_wasm_ffi/libverified_wasm.so /opt/verified-wasm/lib/libverified_wasm.so \
        && HOME=/work/run/home bazel --output_user_root=/work/run/buser --output_base=/work/run/bbase shutdown) \
    && rm -rf /work/run /root/.cache /tmp/* \
    && test -s /opt/verified-wasm/lib/libverified_wasm.so \
    && chmod -R u+rwX,go-w,a+rX /opt/verified-wasm

# 6. Bake `/trusted/ratchet/` entrypoints (also overridable via read-only bind mount by `verify_ratchet.py`)
COPY ratchet/ /trusted/ratchet/
RUN chmod -R a-w,a+rX /trusted/ratchet

ENV HOME=/tmp
USER 65534:65534
WORKDIR /tmp
