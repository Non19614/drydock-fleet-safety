# Independent AI Review (`fleet-safety/` — Drydock)

**Reviewed by a separate AI agent** (`research` subagent `eced58d9-46f8-480b-9d40-c07ee5d6d431`) that did not build the contracts or scripts. *(This is an automated AI review, not a formal human security audit.)*

## Review Summary & Standing Rules Check
- **Competitor names in public files:** **PASS (clean).** Zero competitor names found in `README.md`, `README-OUTLINE.md`, `JUDGES.md`, `LIMITS.md`, `RUBRIC.md`, `PROBLEM.md`, `PROVENANCE.md`, `DEMO.md`, or source files.
- **Hardcoded secrets / private keys:** **PASS (clean).** Zero secret seeds, private keys, or API tokens found.
- **Initial Readiness Score (pre-remediation):** `72–79 / 100` (Product `22–24/30`, Innovation `20–21/25`, Market Fit `18–20/25`, Code Quality `12–14/20`).

## Findings & Remediation Status

| # | Severity | Review Finding | Status After Remediation |
|---|---|---|---|
| 1 | High | Permissionless `probe_multi_actor` DoS/griefing (underfunded actor forces `reject_canary()`; repeated calls reset `unlock_at`). | **FIXED** in `contracts/manager/src/lib.rs`: checks `candidate != prod`, rejects with `AlreadyVerified (#13)` if `Pending` already exists for `candidate`, and verifies `sac.balance(&actor) >= max(amount_1, amount_2)` before probing. |
| 2 | High | Unbounded `DataKey::ProdVaults` (`Vec<Address>`) in instance storage breaks `O(1)` claim at `N = 1,000`. | **FIXED** in `contracts/manager/src/lib.rs`: replaced `Vec<Address>` with `DataKey::ProdCount` (`u32`). |
| 3 | High | Instance storage TTL never extended (`env.storage().instance().extend_ttl(...)` missing). | **FIXED** in `contracts/manager/src/lib.rs`: `extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO)` called on every state mutation. |
| 4 | Medium | `rollback_prod` and `deploy_prod_batch` ignore `Paused`. | **FIXED** in `contracts/manager/src/lib.rs`: both now return `ManagerError::Paused (#9)` when paused. |
| 5 | Medium | Trojan count drift (`25` vs `30+/31`). | **FIXED** in `contracts/manager/tests/trojan_matrix.rs`: expanded controlled suite to `T1–T16` (`16` controlled + `15` blind-agent `B01–B15` = **`31` labelled synthetic trojans**). |
| 6 | Medium | `prop_unverified_or_unattested_wasm_never_reaches_prod` never called `bootstrap_canary()` (no-op); `deploy_prod_batch` & `probe_naive` omitted from adversarial auth test. | **FIXED** in `contracts/manager/tests/full_m4_suite.rs`: now bootstraps canary, stages real uploaded `v2_good`/`v2_trojan` WASMs, and checks all privileged entrypoints. |
| 7 | Medium | `.github/workflows/ci.yml` referenced nonexistent `account_v1.wasm`/`account_v2_good.wasm`; `check-deployed-equals-built.cjs` read pre-committed `wasm/fleet_manager.wasm`. | **FIXED** in `.github/workflows/ci.yml` (`account_fleet.wasm`) and `scripts/check-deployed-equals-built.cjs` (prefers freshly compiled `target/wasm32v1-none/release/fleet_manager.wasm`). |
| 8 | Medium | `web/server.cjs` header overstated live Testnet execution (server does local fixture hash + live GitHub SEP-55 API check). | **FIXED** in `web/server.cjs` comments to state honestly that full live Testnet execution runs via `npm test -- --fresh`. |
| 9 | Low | Stale `target-real/` build cache in `fleet-safety/`. | **FIXED** (removed `target-real/`). |
| 10 | Residual (documented in `LIMITS.md`) | `repo_hash`/`attested_at` stored but not policy-filtered on-chain; `guardian_msg` & `sep55_msg` omit `current_contract_address`/`network_id`; immutable admin/guardian/verifier keys; `account-fleet` is `v1` unit-tested (no live `v2` upgrade tx yet); `cargo-mutants` not installed on this host. | **OPEN & DISCLOSED** honestly in `LIMITS.md` and `JUDGES.md`. |
