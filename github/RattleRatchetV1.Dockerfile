# Trusted Rattle + AnTT ratchet checker image (`rattle-json-v1`, `rattle-json-dom-v1`, `antt-false-v1`).
#
# Built once on `linux/amd64` (e.g. `pop` Ryzen 9 5900X after `rattle/bootstrap.sh` completes)
# and published by digest to `ghcr.io/muncleuscles/rattle-json-ratchet-v1@sha256:...`.
# Set `vars.RATCHET_V1_IMAGE` on `MuncleUscles/rattle-json-ratchets` to that digest so standard
# GitHub-hosted `ubuntu-24.04` runners pull it in ~30 seconds via `github/build-ratchet-v1.sh`.
#
# Runtime container isolation (`scripts/verify_ratchet.py`):
#   --network=none --read-only --cap-drop=ALL --security-opt=no-new-privileges --user=65534:65534
#   --tmpfs=/tmp:rw,noexec,nosuid,size=1536m
#   --tmpfs=/run/rattle-bin:rw,exec,nosuid,nodev,size=64m (only for rattle-json-v1 / rattle-json-dom-v1 verified ELF)
FROM ubuntu@sha256:9c7f200c07e3d4a03e7249d2c16bf66a51120fb876aa2242cf31451412543289
LABEL org.opencontainers.image.source="https://github.com/MuncleUscles/rattle-json-ratchets"

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl python3 valgrind \
    && rm -rf /var/lib/apt/lists/* \
    && valgrind --version | grep -q 'valgrind-3.22.0'

# Pinned RFC 8259 benchmark corpus (`twitter.json`, `citm_catalog.json`, `canada.json`, `github_events.json`), SHA-256 verified.
RUN mkdir -p /opt/rattle/corpus \
    && curl --fail --location --retry 3 -o /opt/rattle/corpus/twitter.json \
         https://raw.githubusercontent.com/simdjson/simdjson-data/master/jsonexamples/twitter.json \
    && curl --fail --location --retry 3 -o /opt/rattle/corpus/citm_catalog.json \
         https://raw.githubusercontent.com/simdjson/simdjson-data/master/jsonexamples/citm_catalog.json \
    && curl --fail --location --retry 3 -o /opt/rattle/corpus/canada.json \
         https://raw.githubusercontent.com/simdjson/simdjson-data/master/jsonexamples/canada.json \
    && curl --fail --location --retry 3 -o /opt/rattle/corpus/github_events.json \
         https://raw.githubusercontent.com/simdjson/simdjson-data/master/jsonexamples/github_events.json \
    && printf '%s\n' \
         '30721e496a8d73cfc50658923c34eb2c0fbe15ee6835005e43ee624d8dedf200  /opt/rattle/corpus/twitter.json' \
         'a73e7a883f6ea8de113dff59702975e60119b4b58d451d518a929f31c92e2059  /opt/rattle/corpus/citm_catalog.json' \
         'f83b3b354030d5dd58740c68ac4fecef64cb730a0d12a90362a7f23077f50d78  /opt/rattle/corpus/canada.json' \
         'c9eebb2cf2d46649059e9d48700919bacb3e8e0fb58452065a1a9de7778fd22e  /opt/rattle/corpus/github_events.json' \
       | sha256sum --check

# Copy bootstrapped `rattle`, `antt`, `antt-core`, `antt/lib`, and pre-checked Rattle stdlib + `json_spec` + `json_harness`
# staged into `.rattle-stage/` by `github/stage-rattle-image.sh` from `anthropics/rattle@3237c1496bb7566637d2bacf51c67d8c984d4e56`.
COPY .rattle-stage/bin/ /opt/rattle/bin/
COPY .rattle-stage/antt/ /opt/rattle/antt/
COPY .rattle-stage/prebuilt/ /opt/rattle/prebuilt/
COPY compile_and_verify_rattle.sh /opt/rattle/prebuilt/compile_and_verify.sh
COPY compile_and_verify_dom.sh /opt/rattle/prebuilt/compile_and_verify_dom.sh

RUN chmod 0755 /opt/rattle/bin/antt /opt/rattle/bin/antt-core /opt/rattle/prebuilt/compile_and_verify.sh /opt/rattle/prebuilt/compile_and_verify_dom.sh \
    && (test ! -f /opt/rattle/bin/vg_rattle_loader || chmod 0755 /opt/rattle/bin/vg_rattle_loader) \
    && (test ! -f /opt/rattle/bin/rattle || chmod 0755 /opt/rattle/bin/rattle) \
    && mkdir -p /run/rattle-bin

ENV PATH="/opt/rattle/bin:${PATH}" \
    RATCHET_BIN=/opt/rattle/bin/rattle \
    RATCHET_ANTT=/opt/rattle/bin/antt \
    RATCHET_ANTT_CORE=/opt/rattle/bin/antt-core \
    RATCHET_ANTT_REPO=/opt/rattle/antt \
    RATCHET_PREBUILT=/opt/rattle/prebuilt \
    RATCHET_CORPUS_DIR=/opt/rattle/corpus \
    RATCHET_EXEC_TMPDIR=/run/rattle-bin \
    HOME=/tmp

USER 65534:65534
WORKDIR /tmp
