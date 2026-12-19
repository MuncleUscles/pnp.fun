# Incremental SHA-256-pinned unified Rattle + AnTT checker image (`rattle-json-v1`, `rattle-json-dom-v1`, `antt-false-v1`).
#
# Extends the audited `anthropics/rattle@3237c1496bb7566637d2bacf51c67d8c984d4e56` base image
# with the SHA-256-verified 4th corpus file (`github_events.json`), dual-kernel-verified
# `json_dom_spec` (`Rfc8259Dom.antt` + `DomView`), `json_dom_harness` (`Guarantee.antt` `refl`),
# and `compile_and_verify_dom.sh`.
FROM ghcr.io/muncleuscles/rattle-json-ratchet-v1@sha256:6a3e0c8e6a04a118c9da6f7fcd7667e6a05a9a5fe62d8e8d2dea5b26d0ca6508
LABEL org.opencontainers.image.source="https://github.com/MuncleUscles/rattle-json-ratchets"

USER root
SHELL ["/bin/bash", "-c"]

RUN curl --fail --location --retry 3 -o /opt/rattle/corpus/github_events.json \
      https://raw.githubusercontent.com/simdjson/simdjson-data/master/jsonexamples/github_events.json \
    && echo "c9eebb2cf2d46649059e9d48700919bacb3e8e0fb58452065a1a9de7778fd22e  /opt/rattle/corpus/github_events.json" | sha256sum --check

COPY json_dom_spec /tmp/build_dom_spec/src_crate
COPY json_dom_harness /opt/rattle/prebuilt/json_dom_harness
COPY compile_and_verify_rattle.sh /opt/rattle/prebuilt/compile_and_verify.sh
COPY compile_and_verify_dom.sh /opt/rattle/prebuilt/compile_and_verify_dom.sh

RUN set -eux; \
    chmod 0755 /opt/rattle/prebuilt/compile_and_verify.sh /opt/rattle/prebuilt/compile_and_verify_dom.sh; \
    . /opt/rattle/prebuilt/logic_flags.env; \
    export GLIBC_TUNABLES="glibc.malloc.top_pad=67108864:glibc.malloc.hugetlb=1:glibc.malloc.tcache_count=1000"; \
    B=/tmp/build_dom_spec/out; \
    S=/tmp/build_dom_spec/src_crate; \
    P=/opt/rattle/prebuilt; \
    mkdir -p "$B"; \
    IFACES=(--interface "$P/crates/core.interface" --interface "$P/crates/alloc.interface"); \
    CG_IFACES=(--codegen-interface "$P/crates/core.codegen-interface" --codegen-interface "$P/crates/alloc.codegen-interface"); \
    BELOW=(--contracts "$P/crates/core.contracts" --contracts "$P/crates/global.contracts" --contracts "$P/crates/alloc.contracts"); \
    SPEC_ANTT=(--antt "Lib.antt=$S/specs/Lib.antt" --antt "Rfc8259Dom.antt=$S/specs/Rfc8259Dom.antt" --antt "SpecLemmas.antt=$S/specs/SpecLemmas.antt"); \
    PROOF_ANTT=(--antt "Lib.antt=$S/proofs/Lib.antt" --antt "Invariants.antt=$S/proofs/Invariants.antt"); \
    /opt/rattle/bin/rattle interface --crate-name json_dom_spec --threads 4 --output "$B/json_dom_spec.rti" --codegen-output "$B/json_dom_spec.rtc" "${IFACES[@]}" "${CG_IFACES[@]}" "$S/src/lib.rt"; \
    /opt/rattle/bin/rattle bodies --crate-name json_dom_spec --threads 4 --output "$B/json_dom_spec.rtb" "${IFACES[@]}" "${CG_IFACES[@]}" "$S/src/lib.rt"; \
    mkdir -p "$B/json_dom_spec.contracts.cache"; \
    /opt/rattle/bin/rattle contracts --crate-name json_dom_spec --threads 4 --library-crates core,global,alloc --checked-logic "$P/checked_logic" "${LOGIC_ARGS[@]}" --output "$B/json_dom_spec.contracts" "${IFACES[@]}" "${CG_IFACES[@]}" "${BELOW[@]}" "${SPEC_ANTT[@]}" --untracked "$S/src/lib.rt"; \
    mkdir -p "$B/json_dom_spec.untyped.theorem.cache"; \
    /opt/rattle/bin/rattle theorem --crate-name json_dom_spec --threads 4 --checked-logic "$P/checked_logic" "${LOGIC_ARGS[@]}" --processor x86-64-v3 --output "$B/json_dom_spec.untyped.theorem" "${IFACES[@]}" "${CG_IFACES[@]}" "${BELOW[@]}" --contracts "$B/json_dom_spec.contracts" "${PROOF_ANTT[@]}" --untracked "$S/src/lib.rt"; \
    mkdir -p "$B/json_dom_spec.theorem.cache"; \
    /opt/rattle/bin/rattle typing --crate-name json_dom_spec --threads 4 --checked-logic "$P/checked_logic" "${LOGIC_ARGS[@]}" --output "$B/json_dom_spec.theorem" "${BELOW[@]}" "$B/json_dom_spec.untyped.theorem"; \
    /opt/rattle/bin/antt-core --kernel both -j 4 --allow-native-ext nat,char,string --allow-axioms Prim.Axiom.ac,Prim.Axiom.lem --process-memory 10GiB "$P/checked_logic" "$P/crates/core.contracts.cache" "$P/crates/global.contracts.cache" "$P/crates/alloc.contracts.cache" "$B/json_dom_spec.contracts.cache" "$B/json_dom_spec.untyped.theorem.cache" "$B/json_dom_spec.theorem.cache"; \
    mv "$B/json_dom_spec.rti" "$P/crates/json_dom_spec.interface"; \
    mv "$B/json_dom_spec.rtc" "$P/crates/json_dom_spec.codegen-interface"; \
    mv "$B/json_dom_spec.rtb" "$P/crates/json_dom_spec.bodies"; \
    mv "$B/json_dom_spec.contracts" "$P/crates/json_dom_spec.contracts"; \
    mv "$B/json_dom_spec.contracts.below" "$P/crates/json_dom_spec.contracts.below"; \
    mv "$B/json_dom_spec.contracts.layouts" "$P/crates/json_dom_spec.contracts.layouts"; \
    mv "$B/json_dom_spec.contracts.records" "$P/crates/json_dom_spec.contracts.records"; \
    mv "$B/json_dom_spec.contracts.cache" "$P/crates/json_dom_spec.contracts.cache"; \
    mv "$B/json_dom_spec.theorem" "$P/crates/json_dom_spec.theorem"; \
    rm -rf /tmp/build_dom_spec; \
    chmod -R a+rX "$P/crates"/json_dom_spec.* "$P/json_dom_harness" /opt/rattle/corpus/github_events.json

USER 65534:65534
WORKDIR /tmp
