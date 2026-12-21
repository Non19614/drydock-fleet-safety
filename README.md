# Drydock

[![Hourly On-Chain Trojan Proof & Heartbeat](https://github.com/Non19614/drydock-fleet-safety/actions/workflows/hourly-proof.yml/badge.svg)](https://github.com/Non19614/drydock-fleet-safety/actions/workflows/hourly-proof.yml)
[![CI — Tests, Deployed-Equals-Built & SEP-55 Attestation](https://github.com/Non19614/drydock-fleet-safety/actions/workflows/ci.yml/badge.svg)](https://github.com/Non19614/drydock-fleet-safety/actions/workflows/ci.yml)

A single faulty or malicious contract upgrade can drain every user at once: Nomad lost \$190M in August 2022 after a routine upgrade left the zero root trusted, Munchables lost \$62.8M in March 2024 to a malicious upgrade, and UPCX lost \$70M in April 2025 after an unauthorized upgrade of a proxy admin (see [PROBLEM.md](PROBLEM.md) for sources; on Stellar this is a preventive control with no public Soroban upgrade exploit as of December 2026). When one atomic transaction can now upgrade an entire fleet of customer accounts together, a simple admin self-test is easy to fool.

## Try It Now (Node Only, No Wallet)

```bash
cd fleet-safety && npm ci && npm test
```

- `npm test` (`4.75s`): verifies all 17 recorded Stellar Testnet transactions (`m0-proof.json` + `m2-m3-proof.json`).
- `npm test -- --fresh` (`80.29s`): deploys fresh managers on Stellar Testnet with disposable Friendbot accounts and reproduces the trojan separation live.
- `STELLAR_CLI_VERSION=30.1.0 cargo test --workspace`: runs all 31 labelled synthetic trojans, property tests, and adversarial auth tests with zero pre-build step.
- `node web/server.cjs`: opens the side-by-side live demo page on `http://127.0.0.1:3085`.

## One Measured Number

**2.5 XLM lost vs. 2.5 XLM kept** on the exact same malicious update (`v2_trojan.wasm`) on Stellar Testnet: the usual admin self-test promoted the update (`d404a122…`) and drained `2.5 XLM` from a customer (`3999c9e3…`), while Drydock's independent multi-user check caught the missing funds (`fe1814d1…`, `code = 4`), blocked promotion, kept production on `v1`, and returned the full `2.5 XLM`.

---

## How It Works

1. **Multi-Actor Real-SAC Canary (`contracts/manager/src/lib.rs`):** Stages the candidate WASM on a separate CAP-0085 `canary` `ExternalRef` and requires an independent non-admin, non-manager account to execute two real Stellar Asset Contract (SAC) deposit-and-withdraw cycles, checking exact depositor balance delta and vault solvency.
2. **Mandatory Timelock + Permissionless Exit + Post-Quantum Guardian Veto:** Passing the canary arms a mandatory waiting period (`Error #8` on early promote). During the window, users can withdraw under `v1` (`58a16bcc…`) and a CAP-0087 ML-DSA-44 guardian can veto and pause the manager (`5edd6963…`) even if the Ed25519 admin key was compromised, plus 1-tx atomic rollback (`ec2c5f51…`).
3. **SEP-55 Attested-Build Gate:** Requires an on-chain Ed25519 signature from a build-attestation verifier (`c500c41f…`) before `promote_prod` (`4fe9b141…`) can switch the `prod` `ExternalRef`.

## Measured Evidence Summary

- **31 labelled synthetic trojans (`16` controlled `T1–T16` + `15` blind-agent `B01–B15`):**
  - Usual admin self-test: **4 / 31 caught** (`0/16` controlled, `4/15` blind).
  - Drydock multi-user check: **18 / 31 caught** (`11/16` controlled, `7/15` blind; **19 / 31** with explicit negative-auth check).
  - **13 / 31 missed by pre-check alone** (including `T9` time-bomb, `T10` prod-address bomb, `T11` 3rd-call drain, `T16` ledger-sequence bomb, and 8 blind-agent variants) — explicitly tested and mitigated by timelock + exit + guardian veto + SEP-55 attestation.
- **Honest full operator fee crossover (vs. `3,946` stroops/vault standalone):**
  - `N = 5`: CAP-0085 **loses on fees** (`178,894` warm / `312,242` pre-funded cold vs. `19,730` standalone).
  - Warm crossover: **`N = 46`** (`178,894` stroops). Pre-funded cold crossover: **`N = 80`** (`312,242` stroops, down from `N = 274` without pre-funding).
  - `N = 1,000` *(projected from measured per-vault standalone cost)*: **`22.1×` cheaper** (`178,894` vs. `3,946,000` stroops projected).
- **Deployed == Built (`scripts/check-deployed-equals-built.cjs`):** `target/wasm32v1-none/release/fleet_manager.wasm` matches live Testnet manager `CCF5WXQFP3HF4RWOILZ4OASOS43WKGY36UPZ34BIWB3R4AQDIEAJH2E4` (`sha256: 8c6ff06e…50f3`).

## What This Can't Catch & Honest Limits

See [LIMITS.md](LIMITS.md) and [AUDIT.md](AUDIT.md) (reviewed by a separate AI agent — not a formal audit) for the full list of misses, off-chain SEP-55 verifier trust assumptions, and residual review items. Full judge verification table: [JUDGES.md](JUDGES.md).
