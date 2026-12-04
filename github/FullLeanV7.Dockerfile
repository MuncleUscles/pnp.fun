# Trusted dependency installation only. Contributor code is never present here.
FROM ubuntu@sha256:9c7f200c07e3d4a03e7249d2c16bf66a51120fb876aa2242cf31451412543289
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git zstd python3 \
    && rm -rf /var/lib/apt/lists/*
RUN curl --fail --location --retry 3 -o /tmp/lean.tar.zst https://github.com/leanprover/lean4/releases/download/v4.36.0/lean-4.36.0-linux.tar.zst \
    && echo '2b7ab1ed8b92d2e6abfaf41344823b510064dbc9c0260cac73eb496ab2dea6eb  /tmp/lean.tar.zst' | sha256sum --check \
    && mkdir -p /opt/lean && tar --zstd -xf /tmp/lean.tar.zst --strip-components=1 -C /opt/lean \
    && rm /tmp/lean.tar.zst
ENV PATH="/opt/lean/bin:${PATH}"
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
         EthLib.Cryptography.Proofs.Sphincs.Correctness \
         EthLib.Cryptography.Proofs.Xmss.Encoding \
         EthLib.Cryptography.Proofs.Xmss.CodeSize \
         VCVio \
         QuantumFoundations \
         PolyFun \
    && rm -rf /root/.cache/mathlib \
    && chmod -R a+rX /opt/full-lean
WORKDIR /opt/full-lean
USER 65534:65534
