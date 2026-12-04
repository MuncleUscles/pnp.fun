#!/usr/bin/env bash
set -euo pipefail
# This is trusted setup, before any contribution is loaded. All submissions use
# the resulting immutable image ID with networking and host writes disabled.
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
if [[ -n "${FULL_LEAN_V7_IMAGE:-}" ]]; then
    if [[ ! "${FULL_LEAN_V7_IMAGE}" =~ ^([A-Za-z0-9][A-Za-z0-9./:_-]*@)?sha256:[a-f0-9]{64}$ ]]; then
        echo "FULL_LEAN_V7_IMAGE must be a sha256-pinned image reference" >&2
        exit 1
    fi
    if [[ "${FULL_LEAN_V7_IMAGE}" == *@sha256:* ]]; then
        docker pull --platform=linux/amd64 "${FULL_LEAN_V7_IMAGE}" >&2
        repo_digests=$(docker image inspect "${FULL_LEAN_V7_IMAGE}" --format '{{json .RepoDigests}}')
        if [[ "${repo_digests}" != *"${FULL_LEAN_V7_IMAGE}"* ]]; then
            echo "Pulled image RepoDigests do not match ${FULL_LEAN_V7_IMAGE}" >&2
            exit 1
        fi
        image_ref="${FULL_LEAN_V7_IMAGE}"
    else
        image_ref=$(docker image inspect "${FULL_LEAN_V7_IMAGE}" --format '{{.Id}}')
        if [[ "${image_ref}" != "${FULL_LEAN_V7_IMAGE}" ]]; then
            echo "Local image ID does not match ${FULL_LEAN_V7_IMAGE}" >&2
            exit 1
        fi
    fi
else
    docker build --platform=linux/amd64 -f "$root/github/FullLeanV7.Dockerfile" -t open-math-full-lean-v7 "$root/github"
    image_ref=$(docker image inspect open-math-full-lean-v7 --format '{{.Id}}')
fi
if [[ -n "${GITHUB_ENV:-}" ]]; then
    printf 'TRUSTED_LEAN_IMAGE=%s\n' "$image_ref" >> "$GITHUB_ENV"
else
    printf 'export TRUSTED_LEAN_IMAGE=%q\n' "$image_ref"
fi
