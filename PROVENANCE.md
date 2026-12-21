# Provenance — Drydock (`fleet-safety/`)

- **Project Creation Date:** `2026-12-21` (strictly within the Stellar Hacks: Full Orbit hackathon window, after `2026-12-14`).
- **Pre-Hackathon Code Reused:** **None.** Zero source files in `fleet-safety/` predate `2026-12-21`.
- **Direct Open-Source Dependencies & Licenses:**
  - `soroban-sdk = "=30.1.0"` — Apache-2.0
  - `@stellar/stellar-sdk = "17.5.0"` — Apache-2.0
  - `@noble/post-quantum` — MIT (used in JS for ML-DSA-44 guardian signing in M2+)
  - `proptest` (dev-dependency, M4) — MIT / Apache-2.0
- **Synthetic Fixtures:** All trojan contracts (`v2_trojan` and the 30+ matrix variants, including 15 written by an independent blind agent in M4) are **labelled synthetic test fixtures** written for this repository to test canary and timelock boundaries.
- **No Third-Party Contract Code Copied:** All contracts in `fleet-safety/contracts/` are original implementations.
