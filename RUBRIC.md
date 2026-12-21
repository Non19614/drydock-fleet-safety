# Judging Rubric Alignment — Drydock (`fleet-safety/`)

**Proposed Name:** **Drydock** *(working title: `fleet-safety`; alternatives: `SeaTrial`, `Bulkhead`)*  
**Core Claim:** A manager self-probe canary can be fooled by a trojan upgrade; a real multi-actor canary catches most; the rest (time-bombs and prod-address-targeted bombs) are stopped by a mandatory post-probe timelock, permissionless user exit under the old version, guardian veto, and SEP-55 attested-build verification.

---

## Score Breakdown (100 Points)

### 1. Working Product — 30 pts
| Deliverable | Classification | Evidence / Milestone |
|---|---|---|
| Live CAP-85 (`ExternalRef`) manager + factory + real-SAC canary + prod fleet on Stellar Testnet | **EARNABLE BY BUILD** | M1–M3 (`m0-proof.json`, `m2-proof.json`) |
| Live trojan separation: naive self-probe promotes & drains, multi-actor canary rejects & keeps prod on `v1` | **EARNABLE BY BUILD** | M1 (`npm test -- --fresh`, `< 2 min`, Node only, no wallet) |
| Post-probe timelock + permissionless user exit under `v1` + guardian veto (Ed25519 & ML-DSA-44) + 1-tx rollback | **EARNABLE BY BUILD** | M2 |
| Off-chain SEP-55 GitHub attestation verifier + on-chain signed-hash promotion gate | **EARNABLE BY BUILD** | M3 |
| Public web probe page (upload `.wasm`, size/rate-limited, disposable fleet, live counter) | **EARNABLE BY BUILD** | M7 |
| Two distinct fleet applications (real-SAC vault fleet + per-user smart-account fleet) | **EARNABLE BY BUILD** | M7 |
| Judge actually opens the link / runs the command during judging | **EXTERNAL** | Mitigated by `< 2 min` zero-wallet Node command + hosted page |

### 2. Innovation — 25 pts
| Deliverable | Classification | Evidence / Milestone |
|---|---|---|
| Empirical proof that manager self-probe canaries fail against canary-aware trojans (`v2_trojan.wasm`) | **EARNABLE BY BUILD** | M1, M4 |
| Multi-actor 2-cycle real-SAC probe + negative-auth probe + post-probe timelock + user exit + ML-DSA guardian veto | **EARNABLE BY BUILD** | M2 |
| 30+ labelled synthetic trojans including **15 blind-agent trojans** written without seeing the canary | **EARNABLE BY BUILD** | M4 |
| SEP-55 attested-build hash gate wired directly into CAP-85 fleet promotion | **EARNABLE BY BUILD** | M3, M6 |
| Judge's subjective weighting of defense-in-depth novelty | **EXTERNAL** | Grounded in honest catch/miss matrix (`T9`/`T10` not hidden) |

### 3. Market Fit — 25 pts
| Deliverable | Classification | Evidence / Milestone |
|---|---|---|
| Sourced faulty/malicious upgrade problem (Nomad, Munchables, UPCX, Wasabi, 37-attack study; Stellar = preventive control) | **EARNABLE BY BUILD** | `PROBLEM.md` |
| Honest operator fee crossover table (`N = 5, 50, 200, 1000`, pre-funded canary cold vs warm, explicitly stating where CAP-85 loses) | **EARNABLE BY BUILD** | M4 |
| Drop-in TypeScript + Rust SDKs so another factory team can adopt the gate | **EARNABLE BY BUILD** | M7 |
| Two real fleet shapes (vault fleet + per-user smart-account fleet) | **EARNABLE BY BUILD** | M7 |
| Real mainnet protocol adopting the gate post-hackathon | **EXTERNAL** | Not claimed; disclosed honestly in `LIMITS.md` |

### 4. Code Quality — 20 pts
| Deliverable | Classification | Evidence / Milestone |
|---|---|---|
| `cargo test` passes out-of-the-box with zero pre-build step | **EARNABLE BY BUILD** | M1–M4 |
| `proptest` stateful property tests over random upgrade sequences | **EARNABLE BY BUILD** | M4 |
| Adversarial tests trying every privileged call with a stranger's key | **EARNABLE BY BUILD** | M4 |
| Mutation testing (`cargo-mutants`) with every surviving mutant explained | **EARNABLE BY BUILD** | M4 |
| Hourly GitHub Actions proof job + CI deployed-equals-built SEP-55 check | **EARNABLE BY BUILD** | M5, M6 |
| Independent final review by a separate AI agent that did not build the code (not a formal audit) | **EARNABLE BY BUILD** | M8 |
