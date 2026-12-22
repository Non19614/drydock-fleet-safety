# Drydock

[![Hourly On-Chain Trojan Proof & Heartbeat](https://github.com/Non19614/drydock-fleet-safety/actions/workflows/hourly-proof.yml/badge.svg)](https://github.com/Non19614/drydock-fleet-safety/actions/workflows/hourly-proof.yml)
[![CI — Tests, Deployed-Equals-Built & SEP-55 Attestation](https://github.com/Non19614/drydock-fleet-safety/actions/workflows/ci.yml/badge.svg)](https://github.com/Non19614/drydock-fleet-safety/actions/workflows/ci.yml)

> **Status:** **Stellar Testnet only** (Mainnet is not deployed; Mainnet is roadmap only). Author's final prose README in progress — all verified numbers, commands, and live Testnet links live in [JUDGES.md](JUDGES.md), [PROBLEM.md](PROBLEM.md), [LIMITS.md](LIMITS.md), and [README-OUTLINE.md](README-OUTLINE.md).

## Try It Now (Node Only, No Wallet)

```bash
git clone https://github.com/Non19614/drydock-fleet-safety && cd drydock-fleet-safety
npm ci && npm test
```

- `npm test`: verifies recorded Stellar Testnet proof transactions (`m0-proof.json`, `m2-m3-proof.json`).
- `npm test -- --fresh`: deploys fresh Naive vs. Multi-Actor managers on Stellar Testnet via Friendbot and reproduces trojan separation live.
- `node scripts/check-deployed-equals-built.cjs --artifact`: verifies all 3 canonical CI-built Testnet contracts (`FleetSafetyManager`, `FleetConsentFactory`, `AccountFleetManager`) match their attested WASM SHA-256 hashes on-chain.
- `STELLAR_CLI_VERSION=30.1.0 cargo test --workspace`: runs the full Rust test suite (61 labelled synthetic vault trojans across 4 suites, 3 smart-account trojans, 2,000-sequence proptest, adversarial auth tests — zero pre-build step).

## Current Canonical Deployments (Stellar Testnet — Protocol 30)

| Contract | Live Testnet Contract ID | Canonical WASM SHA-256 | SEP-55 Attestation |
|---|---|---|---|
| `FleetSafetyManager` | `CBB3X46BKFFHUEGITWXOXLXQORHFOHXILJ32YB2AMJ72OBDDGMHWVABK` | `05ae3b10a38d901f9af71896b74a2844f630c40ddcf82878a45bd65ef01711eb` | **✓ Verified** |
| `FleetConsentFactory` | `CDDDZUEZCIHPGOU52EV3ECDTZIN2OKLMRMLIGMZTBLVUP6RX2DGNXWBI` | `8d69fa5566818bfbd4f3544bb619e3fa7adf8139adc919f1792481a298837974` | **✓ Verified** |
| `AccountFleetManager` | `CDYCFPSAE3UPKBDIZEKAR6XNIWABA62VJNKAGH2WQOJT7J4ZU3YBE5B6` | `305200e2ae0ad521ef1cf04a89dbcc8d6afcee24a06d9ced84a5f73a5574e951` | **✓ Verified** |

## Documentation Map

- [JUDGES.md](JUDGES.md) — Full claims table, current & historical Testnet txs, `gh attestation verify` outputs, and 50-member gated upgrade cost (`6,268` stroops / `1.48M` CPU vs `197,300` stroops / `27.54M` CPU standalone).
- [PROBLEM.md](PROBLEM.md) — Sourced upgrade incidents, reconciled Mainnet RPC vs. BigQuery Hubble census (`180,189` live contracts; `35/50` top hashes upgradeable = `155,652` instances; `19/23` wallet hashes upgradeable = `13,206` instances), and `#1` controller resolution.
- [LIMITS.md](LIMITS.md) — Structural canary misses, off-chain SEP-55 trust assumption, `cargo-mutants` (`255/266 = 95.9%` viable), and incident log (`INC-01`–`INC-04`).
- [PROVENANCE.md](PROVENANCE.md) · [AUDIT.md](AUDIT.md) · [DEPLOY-AND-MAINNET-PLAN.md](DEPLOY-AND-MAINNET-PLAN.md)
