# Review of PR #22 by GPT-6

## Summary

The generator produces a matching P-256 key pair in the format the server accepts, and writes the private key with mode `0600`. Three changes are needed before merge. Losing the public-key file silently rotates the private key, the smoke check relies on a utility outside the app image’s configured `PATH`, and fresh startup introduces an undocumented host dependency.

## Findings

### IMPORTANT

- `dev/testenv/up.sh:124` — Removing only the public-key file causes the next run to overwrite the surviving private key. Existing browser subscriptions remain bound to the old public key, so restoring a reproducible file breaks delivery and discards the means to recover it. Derive a missing public key from the existing private key. If only the public key survives, stop with recovery instructions. Generate a fresh pair only when both files are absent.
- `dev/testenv/smoke.sh:140` — `podman exec … printenv` requires `printenv` on the container’s `PATH`. The minimal image in `nix/image.nix` exposes no such executable, so a correctly configured app can fail smoke. Read only the public-key entry with a filtered `podman inspect --format` expression and require a nonempty expected value before comparing. Keep the full environment out of smoke output because it contains the private key.
- `dev/testenv/up.sh:125` — Fresh startup now requires host `node`, including with `--skip-build`. The documented prerequisites omit Node, and the script first discovers it is missing after creating secrets and rewriting environment files. Add Node with JWK export support to `dev/testenv/README.md` and check for it before mutating state when generation is needed, or use the existing OpenSSL prerequisite.

## Verification

- `git diff origin/main...HEAD` showed changes only to the two scripts. The PR contains no task brief or REPORT. I read the separate `.review-evidence.md`.
- A foreground `python3` harness ran the exact generation block in a temporary directory. Node’s `createECDH('prime256v1')` derived the stored public key from the 32-byte private scalar. The private file had mode `0600`. Deleting only the public file and rerunning the block changed the scalar.
- `bash -n dev/testenv/up.sh`, `bash -n dev/testenv/smoke.sh`, and `git diff --check origin/main...HEAD` passed. I inspected the image definition and push route statically. The pod, smoke, and E2E were not run.

VERDICT: CHANGES_REQUESTED