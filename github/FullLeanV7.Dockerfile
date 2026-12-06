# Trusted dependency installation only. Contributor code is never present here.
#
# Stage 1 builds the con-leche and con-ron kernels from pinned upstream commits.
# The con-leche/con-ron binaries bundled in lean-4.36.0-linux.tar.zst hardcode
# whnfCore fuel (Level.defaultFuel = 10000) and exit 3 ("fuel exhausted:
# whnfCore") on EthLib's Secp256k1.Montgomery.scanProductDiff_spec, which every
# export mentioning EthLib.Execution.Evm.processMessage reaches through
# Precompiles.Table -> Ecrecover (leanprover/con-leche#16). Only the two
# resulting binaries are copied into the runtime image.
FROM ubuntu@sha256:9c7f200c07e3d4a03e7249d2c16bf66a51120fb876aa2242cf31451412543289 AS checkers
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git zstd xz-utils gcc libc6-dev \
    && rm -rf /var/lib/apt/lists/*
RUN curl --fail --location --retry 3 -o /tmp/lean.tar.zst https://github.com/leanprover/lean4/releases/download/v4.36.0/lean-4.36.0-linux.tar.zst \
    && echo '2b7ab1ed8b92d2e6abfaf41344823b510064dbc9c0260cac73eb496ab2dea6eb  /tmp/lean.tar.zst' | sha256sum --check \
    && mkdir -p /opt/lean && tar --zstd -xf /tmp/lean.tar.zst --strip-components=1 -C /opt/lean \
    && rm /tmp/lean.tar.zst
# Official standalone Rust 1.86.0 (Cargo.lock v4); sha256 from static.rust-lang.org.
RUN curl --fail --location --retry 3 -o /tmp/rust.tar.xz https://static.rust-lang.org/dist/rust-1.86.0-x86_64-unknown-linux-gnu.tar.xz \
    && echo '6b448b3669e0c74f7f4b87da7da4868a552fcbba1f955032d8925ad2fffb3798  /tmp/rust.tar.xz' | sha256sum --check \
    && mkdir -p /tmp/rust && tar -xJf /tmp/rust.tar.xz --strip-components=1 -C /tmp/rust \
    && /tmp/rust/install.sh --prefix=/opt/rust --components=rustc,cargo,rust-std-x86_64-unknown-linux-gnu \
    && rm -rf /tmp/rust /tmp/rust.tar.xz
ENV PATH="/opt/rust/bin:/opt/lean/bin:${PATH}" CARGO_HOME=/opt/cargo-home
RUN mkdir -p /src/con-leche && cd /src/con-leche && git init \
    && git remote add origin https://github.com/leanprover/con-leche.git \
    && git fetch --depth=1 origin e93680820f518c341ef632aa456bd66fe421c8fc \
    && git checkout --detach FETCH_HEAD \
    && test "$(git rev-parse HEAD)" = e93680820f518c341ef632aa456bd66fe421c8fc \
    && test "$(cat lean-toolchain)" = leanprover/lean4:v4.36.0 \
    && lake build con-leche \
    && install -D -m 0755 .lake/build/bin/con-leche /out/con-leche
RUN mkdir -p /src/con-ron && cd /src/con-ron && git init \
    && git remote add origin https://github.com/leanprover/con-ron.git \
    && git fetch --depth=1 origin a2c1972733ddc4cd44365a83c7c2b2995e9c4a69 \
    && git checkout --detach FETCH_HEAD \
    && test "$(git rev-parse HEAD)" = a2c1972733ddc4cd44365a83c7c2b2995e9c4a69 \
    && cargo build --locked --release -p con-ron --bin con-ron \
    && install -D -m 0755 target/release/con-ron /out/con-ron
RUN /out/con-leche --help >/dev/null && /out/con-ron --help >/dev/null

# Stage 2: runtime verifier image. No rustc, cargo or gcc.
FROM ubuntu@sha256:9c7f200c07e3d4a03e7249d2c16bf66a51120fb876aa2242cf31451412543289
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git zstd python3 \
    && rm -rf /var/lib/apt/lists/*
RUN curl --fail --location --retry 3 -o /tmp/lean.tar.zst https://github.com/leanprover/lean4/releases/download/v4.36.0/lean-4.36.0-linux.tar.zst \
    && echo '2b7ab1ed8b92d2e6abfaf41344823b510064dbc9c0260cac73eb496ab2dea6eb  /tmp/lean.tar.zst' | sha256sum --check \
    && mkdir -p /opt/lean && tar --zstd -xf /tmp/lean.tar.zst --strip-components=1 -C /opt/lean \
    && rm /tmp/lean.tar.zst
ENV PATH="/opt/lean/bin:${PATH}"
# EthLib's lakefile splits the executable specification (lean_lib EthLib) from
# its proofs (lean_lib Proofs, roots EthLib.{,Base.,Serialization.,Cryptography.,
# Networking.,Execution.,Consensus.,Engine.}Proofs). Building only EthLib left
# e.g. EthLib.Execution.Proofs.Evm.Call.Parent without an .olean (pnp.fun#134),
# so build Proofs explicitly and fail closed if sentinel proof modules are absent.
RUN mkdir -p /opt/full-lean && cd /opt/full-lean && git init \
    && git remote add origin https://github.com/ethereum/EthLib.git \
    && git fetch --depth=1 origin 212d502f4cdecf59985e427a7c31e5a623be5416 \
    && git checkout --detach FETCH_HEAD \
    && test "$(git rev-parse HEAD)" = 212d502f4cdecf59985e427a7c31e5a623be5416 \
    && test "$(cat lean-toolchain)" = leanprover/lean4:v4.36.0 \
    && lake exe cache get \
    && test "$(git -C .lake/packages/mathlib rev-parse HEAD)" = fc4f59e577feb1a4956671bc04ac18aaaf8cd842 \
    && test "$(git -C .lake/packages/VCVio rev-parse HEAD)" = de1c84d6a948a3f7f6b379d94dd4358904188b34 \
    && test "$(git -C .lake/packages/QuantumFoundations rev-parse HEAD)" = 5ecbeec205ce3e9e4a5b7cb900c181884856ba19 \
    && test "$(git -C .lake/packages/PolyFun rev-parse HEAD)" = 7f64d8b21a0e52d5f84b1a9477e9e65e44edf429 \
    && test "$(git -C .lake/packages/plausible rev-parse HEAD)" = 054b228ce0ac61d767c6e71ba73a24728f191b72 \
    && test "$(git -C .lake/packages/LeanSearchClient rev-parse HEAD)" = 4fb58e749ef3fc0395fe274f6cab70c2ea85f1c9 \
    && test "$(git -C .lake/packages/importGraph rev-parse HEAD)" = 8370c640afcd1cc3fb1cb9bf1560cc66eafee5e0 \
    && test "$(git -C .lake/packages/proofwidgets rev-parse HEAD)" = 2f0f3520daeac2d9310ff25b7a877a0e5cdaa203 \
    && test "$(git -C .lake/packages/aesop rev-parse HEAD)" = 66ff77cf0c4c898799e4b94d14db55f7a02d0c5a \
    && test "$(git -C .lake/packages/Qq rev-parse HEAD)" = ff055a2fcc835935e0ae607339b455a5f5896b4b \
    && test "$(git -C .lake/packages/batteries rev-parse HEAD)" = b4b25a3886a16daacaf6615c2eea7170a6e8f458 \
    && test "$(git -C .lake/packages/cslib rev-parse HEAD)" = 22b39634cb3dc80d829683ad1f65c5680b722309 \
    && test "$(git -C .lake/packages/Cli rev-parse HEAD)" = 50810f72af7618bee62fe9800dc26e806c188703 \
    && lake build \
         EthLib \
         Proofs \
         VCVio \
         QuantumFoundations \
         PolyFun \
    && for m in Execution/Proofs/Evm/Call/Parent Cryptography/Proofs/Sphincs/Correctness \
                Cryptography/Proofs/Xmss/Encoding Cryptography/Proofs/Xmss/CodeSize; do \
         test -f ".lake/build/lib/lean/EthLib/$m.olean" || { echo "missing EthLib/$m.olean" >&2; exit 1; }; \
       done \
    && rm -rf /root/.cache/mathlib \
    && chmod -R a+rX /opt/full-lean
# Replace only the two bundled kernels; lean, leanexport, leanchecker,
# leanchecker-paranoid, lean4lean and nanoda_bin stay as shipped in 4.36.0.
COPY --from=checkers --chmod=0755 /out/con-leche /out/con-ron /opt/lean/bin/
RUN test -x /opt/lean/bin/con-leche && /opt/lean/bin/con-leche --help >/dev/null \
    && test -x /opt/lean/bin/con-ron && /opt/lean/bin/con-ron --help >/dev/null
WORKDIR /opt/full-lean
USER 65534:65534
