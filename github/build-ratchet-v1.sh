#!/usr/bin/env bash
set -euo pipefail
# Trusted ratchet checker setup (keccak24-circuit-v1, evm-equivalence-v1), before any
# contribution is loaded. All ratchet artifacts use the resulting immutable image ID
# with networking and host writes disabled (scripts/verify_ratchet.py).
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
if [[ -n "${RATCHET_V1_IMAGE:-}" ]]; then
    if [[ ! "${RATCHET_V1_IMAGE}" =~ ^([A-Za-z0-9][A-Za-z0-9./:_-]*@)?sha256:[a-f0-9]{64}$ ]]; then
        echo "RATCHET_V1_IMAGE must be a sha256-pinned image reference" >&2
        exit 1
    fi
    if [[ "${RATCHET_V1_IMAGE}" == *@sha256:* ]]; then
        docker pull --platform=linux/amd64 "${RATCHET_V1_IMAGE}" >&2
        repo_digests=$(docker image inspect "${RATCHET_V1_IMAGE}" --format '{{json .RepoDigests}}')
        if [[ "${repo_digests}" != *"${RATCHET_V1_IMAGE}"* ]]; then
            echo "Pulled image RepoDigests do not match ${RATCHET_V1_IMAGE}" >&2
            exit 1
        fi
        image_ref="${RATCHET_V1_IMAGE}"
    else
        image_ref=$(docker image inspect "${RATCHET_V1_IMAGE}" --format '{{.Id}}')
        if [[ "${image_ref}" != "${RATCHET_V1_IMAGE}" ]]; then
            echo "Local image ID does not match ${RATCHET_V1_IMAGE}" >&2
            exit 1
        fi
    fi
else
    policy_path="${OPEN_PROBLEM_DIR:-problem}/.open-math/open-policy.json"
    if [[ -f "$policy_path" ]] && grep -qE '"checker"[[:space:]]*:[[:space:]]*"(rattle-json-v1|rattle-json-dom-v1|verified-wasm-v1|antt-false-v1)"' "$policy_path"; then
        echo "RATCHET_V1_IMAGE must be set to the pinned ghcr.io/muncleuscles/rattle-json-ratchet-v1@sha256:... (or verified-wasm-ratchet-v1@sha256:...) image digest for Rattle/AnTT ratchet tracks" >&2
        exit 1
    fi
    docker build --platform=linux/amd64 -f "$root/github/RatchetV1.Dockerfile" -t open-math-ratchet-v1 "$root/github"
    image_ref=$(docker image inspect open-math-ratchet-v1 --format '{{.Id}}')
fi
if [[ -n "${GITHUB_ENV:-}" ]]; then
    printf 'TRUSTED_RATCHET_IMAGE=%s\n' "$image_ref" >> "$GITHUB_ENV"
else
    printf 'export TRUSTED_RATCHET_IMAGE=%q\n' "$image_ref"
fi
