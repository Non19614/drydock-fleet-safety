# Integrating Drydock with OpenZeppelin Stellar `Upgradeable` Vaults

This guide documents the **exact** code, crate versions, line counts, and snags encountered when gating a standalone OpenZeppelin `Upgradeable` vault (`contracts/vault-oz-v1`) with Drydock's `FleetSafetyManager` on Stellar Testnet (Protocol 30).

- **Live Testnet proof script:** `node scripts/oz-adoption-live.cjs`
- **Horizon-confirmed proof artifact:** [oz-adoption-proof.json](../oz-adoption-proof.json) (regenerated on every run; every tx re-confirmed on Horizon)

---

## 1. Exact Crate Versions (OpenZeppelin `stellar-contracts`, MIT)

```toml
# Cargo.toml (3 dependency lines)
stellar-contract-utils = { git = "https://github.com/OpenZeppelin/stellar-contracts", rev = "239b89c85c515e72a8c9f9c29d59a48381e583f3" }
stellar-access = { git = "https://github.com/OpenZeppelin/stellar-contracts", rev = "239b89c85c515e72a8c9f9c29d59a48381e583f3" }
stellar-macros = { git = "https://github.com/OpenZeppelin/stellar-contracts", rev = "239b89c85c515e72a8c9f9c29d59a48381e583f3" }
```

*(Why git `rev` instead of crates.io `0.8.0`? See Section 4 below.)*

---

## 2. Exact Lines Added to an OpenZeppelin Vault (**20 Lines Total** — Not Rounded Down)

Assuming your vault already implements its business logic (`deposit`, `withdraw`, `total_deposited`), gating it with OpenZeppelin `Upgradeable` + Drydock takes **17 lines in `src/lib.rs` + 3 lines in `Cargo.toml` = 20 lines** (plus **3 one-time role-handoff transactions** — see below):

```rust
// 1. Imports (3 lines; note `Symbol` and `Vec` must also be imported from `soroban_sdk`)
use stellar_access::access_control::{grant_role_no_auth, set_admin, AccessControl};
use stellar_contract_utils::upgradeable::{self as upgradeable, Upgradeable};
use stellar_macros::only_role;

// 2. Inside __constructor(env: Env, admin: Address, asset: Address) (2 lines)
set_admin(&env, &admin);
grant_role_no_auth(&env, &admin, &symbol_short!("upgrader"), &admin);

// 3. Monotonic version getter required by Drydock's canary probe (3 lines)
pub fn version(_env: Env) -> u32 {
    1 // bump to >= 2 in candidate upgrades
}

// 4. OpenZeppelin Upgradeable trait gated to the "upgrader" role (7 lines)
#[contractimpl]
impl Upgradeable for VaultOzV1 {
    #[only_role(operator, "upgrader")]
    fn upgrade(e: &Env, new_wasm_hash: BytesN<32>, operator: Address) {
        upgradeable::upgrade(e, &new_wasm_hash);
    }
}

// 5. Expose OpenZeppelin AccessControl role management (2 lines)
#[contractimpl(contracttrait)]
impl AccessControl for VaultOzV1 {}
```

### Role Handoff (3 On-Chain Transactions)
Once your vault and Drydock `FleetSafetyManager` are deployed:
1. `oz_vault.grant_role(drydock_manager_id, symbol("upgrader"), admin)` — grants `"upgrader"` to Drydock's manager contract.
2. `oz_vault.revoke_role(admin, symbol("upgrader"), admin)` — revokes `"upgrader"` from the EOA admin so direct `oz_vault.upgrade(...)` calls fail (`HostError: Error(Contract, #2000)` `Unauthorized`).
3. `oz_vault.renounce_admin()` — the EOA admin renounces the AccessControl admin entirely. **Without this step the bypass is still open:** the admin could call `grant_role(admin, "upgrader", admin)` again and upgrade directly, skipping every Drydock gate. After renouncing, `get_admin()` returns `None`, so no new `"upgrader"` holders can ever be minted; `upgrade` checks only the `"upgrader"` role, which the Drydock manager still holds, so gated upgrades keep working. The live script asserts that the re-grant attempt fails after this step.

**Tradeoff (stated honestly):** `renounce_admin` is irreversible — role membership is frozen, so you cannot later hand the gate to a different manager. If you need that, use OpenZeppelin's two-step `transfer_admin_role` / `accept_admin_transfer` to move admin to a governance contract instead; that requires the new admin contract to expose an `accept_admin_transfer` entrypoint, which this demo's manager does not.

---

## 3. What the Vault Must Expose for Drydock's Real-User Test

`FleetSafetyManager::probe_multi_actor` invokes these exact 4 entrypoints on the canary instance (plus the 2-arg constructor when `bootstrap_canary` deploys the canary):
1. `__constructor(env: Env, admin: Address, asset: Address)` — initializes the vault for the SAC asset.
2. `version(env: Env) -> u32` — must return `1` on v1 and `>= 2` on candidate upgrades (`FAIL_VERSION_NOT_HIGHER = 1` otherwise).
3. `deposit(env: Env, from: Address, amount: i128) -> Result<i128, VaultError>` — pulls `amount` from `from` via SAC and credits `from`.
4. `withdraw(env: Env, to: Address, amount: i128) -> Result<i128, VaultError>` — returns `amount` to `to` via SAC (including split partial withdrawals in Cycle 2).
5. `total_deposited(env: Env) -> i128` — must equal `sac.balance(&vault)` after every cycle (`FAIL_VAULT_SAC_SOLVENCY = 5` otherwise).

---

## 4. What Did Not Work or Needed Changes (Honest Notes)

1. **`FleetSafetyManager` needed a `promote_upgradeable(target, candidate_wasm)` method behind a default-off cargo feature (`contracts/manager/src/lib.rs`):**
   Drydock's original `promote_prod` updates a CAP-0085 `ExternalRef("prod")` pointer. Standalone OpenZeppelin `Upgradeable` contracts use `ContractExecutable::Wasm` instead of `ExternalRef`, so `FleetSafetyManager` could not upgrade them without adding `promote_upgradeable(env, target, candidate_wasm)`, which enforces the exact same 5-layer gates (admin auth, not paused, `Pending` verified, timelock elapsed, SEP-55 attested) and then invokes `target.upgrade(candidate_wasm, env.current_contract_address())`. This method is gated behind the `oz-adoption` cargo feature (**off by default**) so the canonical `fleet_manager.wasm` — the SEP-55-attested build CI checks — stays byte-identical; `fleet_manager_oz.wasm` is the same crate built with `--features oz-adoption`.
2. **Published crates.io `stellar-contract-utils = "0.8.0"` conflicted with `soroban-sdk = 30.1.0`:**
   The crates.io `0.8.0` release still depends on `soroban-sdk v28.0.0`, which failed to build alongside our Protocol 30 workspace (`soroban-sdk = "=30.1.0"`). Pinning `OpenZeppelin/stellar-contracts` git `rev = "239b89c85c515e72a8c9f9c29d59a48381e583f3"` (which upgraded its workspace to `soroban-sdk = "30.0.0"`) resolved the conflict cleanly.
3. **`#[contractimpl(contracttrait)] impl AccessControl` macro hygiene:**
   `soroban-sdk`'s `contracttrait` expansion requires `Symbol` and `Vec` to be imported into the contract module's scope, and `grant_role_no_auth` in `0.8.0` takes 4 arguments `(e, account, role, caller)` rather than 3.
4. **Honest scope on `vault-oz-v2-trojan` (hidden `insider_sweep`):**
   Just like in [INCIDENTS.md](../INCIDENTS.md), Drydock's real-user probe **did not stop** `vault-oz-v2-trojan` (`code=0`) because its `deposit`/`withdraw` are honest. It was stopped by the later layers: timelock (`#8`) + owner `v1`/`v2-good` exit, SEP-55 attestation gate (`#11`), and 3-of-5 ML-DSA-44 guardian veto (`#9`).
5. **Stellar Testnet write-fee surge (`43–60 KiB` WASMs):**
   During the live run, Testnet Soroban write fees exceeded the `uint32` max single-tx fee (`4.29B` stroops) and a single Friendbot account's `10,000 XLM` balance for `60 KiB` uploads. `scripts/oz-adoption-live.cjs` automatically wraps >`4B`-stroop uploads in standard `FeeBumpTransaction` (`int64` fee) and tops up the disposable Friendbot uploader when needed.
