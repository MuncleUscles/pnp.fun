# Trusted ratchet checker image (keccak24-circuit-v1, evm-equivalence-v1).
#
# Only pinned, hash-checked tools are installed here. Contributor artifacts are
# data mounted read-only at /input; the checker code is the protocol commit's
# ratchet/ package mounted read-only at /trusted/ratchet by scripts/verify_ratchet.py.
# The container runs with --network=none --read-only --cap-drop=ALL
# --security-opt=no-new-privileges --user=65534:65534 (see docker_command()).
#
# Pins (must match ratchet/keccak_miter.py and ratchet/evm_miter.py TOOL_PINS; they
# are bound into every reference_hash, so changing a pin requires a new ratchet config):
#   python3 3.12 (Ubuntu 24.04), z3-solver 5.5.0.0, python-sat 1.9.dev25 (CaDiCaL 1.9.5),
#   six 1.17.0, Foundry v1.7.1 (anvil/forge/cast, commit 4072e48705af9d93e3c0f6e29e93b5e9a40caed8).
#   solc 0.8.37+commit.f401782d (static linux-amd64 build). Used only by Epoch 2 targets with
#   `require_source: true` (evm_miter.SOLC_PIN joins their reference_hash); Epoch 1 hashes ignore it.
FROM ubuntu@sha256:9c7f200c07e3d4a03e7249d2c16bf66a51120fb876aa2242cf31451412543289
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl python3 python3-pip \
    && rm -rf /var/lib/apt/lists/*

# Foundry release tarball (sha256 from the GitHub release asset digest).
RUN curl --fail --location --retry 3 -o /tmp/foundry.tar.gz \
      https://github.com/foundry-rs/foundry/releases/download/v1.7.1/foundry_v1.7.1_linux_amd64.tar.gz \
    && echo 'cf7e688ed0c4c48adffca788b496076e31060b67ac5afe1e43dbb5499c20c88b  /tmp/foundry.tar.gz' | sha256sum --check \
    && mkdir -p /opt/foundry/bin && tar -xzf /tmp/foundry.tar.gz -C /opt/foundry/bin anvil forge cast \
    && rm /tmp/foundry.tar.gz \
    && /opt/foundry/bin/anvil --version | grep -q '1.7.1'

# solc static binary (sha256 from binaries.soliditylang.org/linux-amd64/list.json). Runs offline,
# reading candidate source from stdin (--standard-json); see evm_miter.compile_source().
RUN curl --fail --location --retry 3 -o /opt/foundry/bin/solc \
      'https://binaries.soliditylang.org/linux-amd64/solc-linux-amd64-v0.8.37+commit.f401782d' \
    && echo '5de843c2c93563cc66425c99a4fb13fdbf32b4c4ae07469480faaf126e14404a  /opt/foundry/bin/solc' | sha256sum --check \
    && chmod 0755 /opt/foundry/bin/solc \
    && /opt/foundry/bin/solc --version | grep -q '0.8.37+commit.f401782d'

# Exact wheels, hash-locked (pip --require-hashes refuses anything else).
RUN mkdir -p /tmp/wheels && cd /tmp/wheels \
    && curl --fail --location --retry 3 -O https://files.pythonhosted.org/packages/7e/46/fae38234604627a175c91baa0a02bcb4c42786e33102a0f83cd3604e5965/z3_solver-5.5.0.0-py3-none-manylinux_2_27_x86_64.whl \
    && curl --fail --location --retry 3 -O https://files.pythonhosted.org/packages/6b/8b/b2df0a7affd4d1bdd49da8b3c095f312ab19319e4eb53ee761b90479601b/python_sat-1.9.dev25-cp312-cp312-manylinux_2_24_x86_64.manylinux_2_28_x86_64.whl \
    && curl --fail --location --retry 3 -O https://files.pythonhosted.org/packages/b7/ce/149a00dd41f10bc29e5921b496af8b574d8413afcd5e30dfa0ed46c2cc5e/six-1.17.0-py2.py3-none-any.whl \
    && printf '%s\n' \
      'z3-solver==5.5.0.0 --hash=sha256:fd14a8733748c4e5a6f8aa458ab592753436c97ee0900a17bcfd6f618bc7d060' \
      'python-sat==1.9.dev25 --hash=sha256:fdd64c2bb1d083796292f2bea78be093081044294e5059b1fd53882d49bd1562' \
      'six==1.17.0 --hash=sha256:4721f391ed90541fddacab5acf947aa0d3dc7d27b2e1e8eda2be8970586c3274' \
      > /tmp/wheels/requirements.txt \
    && python3 -m pip install --no-index --find-links /tmp/wheels --require-hashes --break-system-packages \
         --no-cache-dir -r /tmp/wheels/requirements.txt \
    && rm -rf /tmp/wheels \
    && python3 -c "import z3, pysat; from pysat.solvers import Cadical195; Cadical195().delete(); assert z3.get_version_string() == '5.5.0'"

ENV PATH="/opt/foundry/bin:${PATH}" RATCHET_ANVIL=/opt/foundry/bin/anvil RATCHET_SOLC=/opt/foundry/bin/solc HOME=/tmp
USER 65534:65534
WORKDIR /tmp
