# Provenance — Drydock (`fleet-safety/`)

- **Project Creation Date:** `2026-12-21` (strictly within the Stellar Hacks: Full Orbit hackathon window, after `2026-12-14`).
- **Pre-Hackathon Code Reused:** **None.** Zero source files in `fleet-safety/` predate `2026-12-21`.
- **Git History Squash Notice:**
  - On **`2026-12-21T20:15Z`** (commit `f6e47a3`), the `main` branch history was squashed into a single clean root commit via `git checkout --orphan` to permanently purge an earlier comparison fixture (`wasm/real_target_manager.wasm`, `scripts/real-target-test.cjs`, `real-target-proof.json`) and accidental `test_snapshots/` artifacts from git history.
  - **No commits were backdated.** All commits after `f6e47a3` are recorded normally in small, incremental commits.
- **Milestone Timeline (All Dates UTC):**
  - `2026-12-21` (M0–M1): Initial CAP-0085 `FleetSafetyManager`, `vault-v1` / `vault-v2-good` / `vault-v2-trojan`, live Testnet trojan separation (`Naive` vs `MultiActor`), and fee crossover measurements (`N = 5, 50`).
  - `2026-12-21` (M2–M3): Mandatory post-probe timelock, permissionless `v1` user exit, CAP-0087 ML-DSA-44 guardian veto/unpause, 1-tx atomic rollback, and SEP-55 Ed25519 attestation gate.
  - `2026-12-21` (M4–M7): 31 labelled synthetic trojans (`T1–T16` + 15 blind-agent `B01–B15`), 2,000-sequence `proptest`, domain-separated V2 signed messages, `expected_repo_hash` pinning, two-step timelocked guardian key rotation, smart-account fleet (`account-fleet` / `account-fleet-v2` / `account-fleet-v2-trojan` / `account-fleet-manager`), live Testnet disposable-fleet web probe (`web/server.cjs`), `cargo-mutants` (`86/97 = 88.7%` killed), public repo + green `ci.yml` + `hourly-proof.yml`.
- **Direct Open-Source Dependencies & Licenses:**
  - `soroban-sdk = "=30.1.0"` — Apache-2.0
  - `@stellar/stellar-sdk = "17.5.0"` — Apache-2.0
  - `@noble/post-quantum` — MIT (JS ML-DSA-44 guardian signing)
  - `proptest` (dev-dependency) — MIT / Apache-2.0
  - `ed25519-dalek` / `fips204` (dev-dependencies) — BSD-3-Clause / MIT
- **Synthetic Fixtures:** All trojan contracts (`v2_trojan`, `account-fleet-v2-trojan`, `account-fleet-v2-probe-aware-trojan`, and the 31 matrix variants, including 15 written by a separate AI agent) are **labelled synthetic test fixtures** written for this repository.
- **No Third-Party Contract Code Copied:** All contracts in `fleet-safety/contracts/` are original implementations.
