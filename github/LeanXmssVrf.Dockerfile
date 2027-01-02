# Dedicated leanxmss-vrf verifier image (Lean 4.36.0 + ethereum/eth-xmss-vrf@c19ed7f60c60 formal/
# + ethereum/lean-xmss-specs@85ea0cc29991 (v0.2) formal/ + Kraken + VCVio + QuantumFoundations
# + PolyFun + Mathlib + 6 independent kernels).
# Trusted dependency installation only. Contributor code is never present here.
FROM ubuntu@sha256:9c7f200c07e3d4a03e7249d2c16bf66a51120fb876aa2242cf31451412543289 AS checkers
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git zstd xz-utils gcc libc6-dev python3 \
    && rm -rf /var/lib/apt/lists/*
RUN curl --fail --location --retry 3 -o /tmp/lean.tar.zst https://github.com/leanprover/lean4/releases/download/v4.36.0/lean-4.36.0-linux.tar.zst \
    && echo "2b7ab1ed8b92d2e6abfaf41344823b510064dbc9c0260cac73eb496ab2dea6eb  /tmp/lean.tar.zst" | sha256sum --check \
    && mkdir -p /opt/lean && tar --zstd -xf /tmp/lean.tar.zst --strip-components=1 -C /opt/lean \
    && rm /tmp/lean.tar.zst
RUN curl --fail --location --retry 3 -o /tmp/rust.tar.xz https://static.rust-lang.org/dist/rust-1.100.1-x86_64-unknown-linux-gnu.tar.xz \
    && echo "cf0d1dc00dbccc0bc63ec0bdb3da8bafe3e969cb3fbfa36dc5e6205467a50fea  /tmp/rust.tar.xz" | sha256sum --check \
    && mkdir -p /tmp/rust && tar -xJf /tmp/rust.tar.xz --exclude="*/rust-docs/*" --strip-components=1 -C /tmp/rust \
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

# Stage 2: runtime verifier image (Lean 4.36.0 + Python 3 + Git only; no native compilers).
FROM ubuntu@sha256:9c7f200c07e3d4a03e7249d2c16bf66a51120fb876aa2242cf31451412543289
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git zstd python3 \
    && rm -rf /var/lib/apt/lists/*
RUN curl --fail --location --retry 3 -o /tmp/lean.tar.zst https://github.com/leanprover/lean4/releases/download/v4.36.0/lean-4.36.0-linux.tar.zst \
    && echo "2b7ab1ed8b92d2e6abfaf41344823b510064dbc9c0260cac73eb496ab2dea6eb  /tmp/lean.tar.zst" | sha256sum --check \
    && mkdir -p /opt/lean && tar --zstd -xf /tmp/lean.tar.zst --strip-components=1 -C /opt/lean \
    && rm /tmp/lean.tar.zst
ENV PATH="/opt/lean/bin:${PATH}"

# 1. Materialize eth-xmss-vrf at /opt/eth-xmss-vrf and use its formal/ package as the workspace.
#    The Asm libraries elaborate the committed assembly in formal/verified_asm, and the Statements
#    libraries import them, so those inputs are required and hash-checked here.
RUN mkdir -p /opt/eth-xmss-vrf && cd /opt/eth-xmss-vrf && git init \
    && git remote add origin https://github.com/ethereum/eth-xmss-vrf.git \
    && git fetch --depth=1 origin c19ed7f60c605b209287f5a61f4b2705d1863f64 \
    && git checkout --detach FETCH_HEAD \
    && test "$(git rev-parse HEAD)" = c19ed7f60c605b209287f5a61f4b2705d1863f64 \
    && test "$(cat formal/lean-toolchain)" = leanprover/lean4:v4.36.0 \
    && (cd formal/verified_asm && sha256sum --check --strict SHA256SUMS) \
    && ln -sfn /opt/eth-xmss-vrf/formal /opt/full-lean

# 2. Fetch the Mathlib cache (the download lives in a BuildKit cache mount, so it never enters a
#    layer), check every package against the pinned manifest, and build the shared libraries and
#    lean-xmss-specs. The leanXMSS library includes upstream's own AxiomsCheck and StatementsCheck.
#    Its Challenge library (sorry by design) and Tests library are not built.
RUN --mount=type=cache,target=/root/.cache/mathlib cd /opt/full-lean \
    && lake exe cache get \
    && test "$(git -C .lake/packages/mathlib rev-parse HEAD)" = fc4f59e577feb1a4956671bc04ac18aaaf8cd842 \
    && test "$(git -C .lake/packages/leanxmss rev-parse HEAD)" = 85ea0cc29991a8fd3a25fc9ccba0f1282253f468 \
    && test "$(git -C .lake/packages/Kraken rev-parse HEAD)" = 6930e39c710ac5e5307612e985f97520858023ab \
    && test "$(git -C .lake/packages/VCVio rev-parse HEAD)" = f1e63c780de398fb62206dd5890f27e1ad64e0e6 \
    && test "$(git -C .lake/packages/QuantumFoundations rev-parse HEAD)" = 5ecbeec205ce3e9e4a5b7cb900c181884856ba19 \
    && test "$(git -C .lake/packages/PolyFun rev-parse HEAD)" = 528b3b1fda285487e55704409bd1b058dc18fcad \
    && test "$(git -C .lake/packages/plausible rev-parse HEAD)" = 054b228ce0ac61d767c6e71ba73a24728f191b72 \
    && test "$(git -C .lake/packages/LeanSearchClient rev-parse HEAD)" = 4fb58e749ef3fc0395fe274f6cab70c2ea85f1c9 \
    && test "$(git -C .lake/packages/importGraph rev-parse HEAD)" = 8370c640afcd1cc3fb1cb9bf1560cc66eafee5e0 \
    && test "$(git -C .lake/packages/proofwidgets rev-parse HEAD)" = 2f0f3520daeac2d9310ff25b7a877a0e5cdaa203 \
    && test "$(git -C .lake/packages/aesop rev-parse HEAD)" = 66ff77cf0c4c898799e4b94d14db55f7a02d0c5a \
    && test "$(git -C .lake/packages/Qq rev-parse HEAD)" = ff055a2fcc835935e0ae607339b455a5f5896b4b \
    && test "$(git -C .lake/packages/batteries rev-parse HEAD)" = b4b25a3886a16daacaf6615c2eea7170a6e8f458 \
    && test "$(git -C .lake/packages/cslib rev-parse HEAD)" = 22b39634cb3dc80d829683ad1f65c5680b722309 \
    && test "$(git -C .lake/packages/Cli rev-parse HEAD)" = 50810f72af7618bee62fe9800dc26e806c188703 \
    && git -C /opt/eth-xmss-vrf diff --exit-code \
    && bash -o pipefail -c "lake build VCVio QuantumFoundations PolyFun @leanxmss/leanXMSS 2>&1 | tee /tmp/specs-build.log" \
    && ! grep -q "declaration uses .sorry" /tmp/specs-build.log \
    && rm -f /tmp/specs-build.log \
    && chmod -R a+rX /opt/eth-xmss-vrf

# 3. Build the eth-xmss-vrf libraries by name. EthXmssChallenge, EthVrfChallenge and the command-line
#    executables are left out. Then check for duplicate modules, leaked challenge or test modules,
#    and at least one sentinel per library.
RUN cd /opt/full-lean \
    && bash -o pipefail -c "lake build \
         EthXmssSpec \
         EthXmssModelBase \
         EthXmssModelX64Code \
         EthXmssModelArmCode \
         EthXmssStatements \
         EthXmssFastElaborators \
         EthXmssProofs \
         EthVrfSpec \
         EthVrfAsmX64 \
         EthVrfAsmArm \
         EthVrfStatements \
         EthVrfProofs \
         2>&1 | tee /tmp/vrf-build.log" \
    && ! grep -q "declaration uses .sorry" /tmp/vrf-build.log \
    && rm -f /tmp/vrf-build.log \
    && lake env python3 -I -c "import os, pathlib; seen = {}; \
[seen.setdefault(rel, p) == p or (_ for _ in ()).throw(RuntimeError(f'duplicate olean: {rel}')) \
 for r in filter(None, os.environ['LEAN_PATH'].split(':')) if pathlib.Path(r).is_dir() \
 for dp, _, fns in os.walk(r, followlinks=True) for fn in fns if fn.endswith('.olean') \
 for rel, p in [(str(pathlib.Path(dp, fn).relative_to(r)), str(pathlib.Path(dp, fn).resolve()))]]; \
banned = [m for m in seen if m == 'Challenge.olean' or m.startswith(('EthXmss/Challenge/', 'EthVRF/Challenge/', 'Tests/'))]; \
assert not banned, f'challenge or test modules built: {banned}'; \
req = ['EthXmss/Spec/Schemes/LeanXmss.olean', 'EthXmss/Model/X64.olean', 'EthXmss/Model/Arm.olean', \
       'EthXmss/Asm/X64/XmssVerify.olean', 'EthXmss/Asm/Arm/XmssVerify.olean', \
       'EthXmss/Statements/SpecEquiv.olean', 'EthXmss/Statements/BinaryX64.olean', 'EthXmss/Statements/BinaryArm.olean', \
       'EthXmss/Proofs/Fast/Copy.olean', 'EthXmss/Proofs/SpecEquiv.olean', \
       'EthXmss/Proofs/XmssAsm/X64.olean', 'EthXmss/Proofs/XmssAsm/Arm.olean', \
       'EthVRF/Spec/LeanVrf.olean', 'EthVRF/Asm/X64/VrfVerify.olean', 'EthVRF/Asm/Arm/VrfVerify.olean', \
       'EthVRF/Statements/BinaryX64.olean', 'EthVRF/Statements/BinaryArm.olean', 'EthVRF/Proofs/Correctness.olean', \
       'EthVRF/Proofs/VrfAsm/X64.olean', 'EthVRF/Proofs/VrfAsm/Arm.olean', \
       'Model/SufCma.olean', 'Scheme/Spec.olean', 'Statements/Security.olean', \
       'Statements/QuantumSecurity.olean', 'Proof/MultiUser/Main.olean', 'AxiomsCheck.olean', \
       'Kraken/X64/WP.olean', 'Kraken/AArch64/OmniSemantics.olean', \
       'VCVio.olean', 'QuantumFoundations.olean', 'PolyFun.olean', 'Mathlib/Data/Nat/Basic.olean']; \
missing = [m for m in req if m not in seen]; \
assert not missing, f'missing sentinels: {missing}'; \
print(f'Verified {len(seen)} unique .olean modules and {len(req)} sentinels.')" \
    && chmod -R a+rX /opt/eth-xmss-vrf/formal/.lake/build

COPY --from=checkers --chmod=0755 /out/con-leche /out/con-ron /opt/lean/bin/
RUN test -x /opt/lean/bin/con-leche && /opt/lean/bin/con-leche --help >/dev/null \
    && test -x /opt/lean/bin/con-ron && /opt/lean/bin/con-ron --help >/dev/null \
    && git config --system --add safe.directory '*'
WORKDIR /opt/full-lean
USER 65534:65534
