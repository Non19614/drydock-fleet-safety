//! Drydock Build A Item 7 — Fresh Holdout Batch Evaluation (15 brand-new blind trojans).
//! Defences are FROZEN prior to running this file once:
//!   - Pre-Funded Multi-Actor Canary (Cycle 1: 20M full withdraw; Cycle 2: 25M split into 12.5M + 12.5M partial withdraws)
//!   - Negative-Auth Probe (unauthenticated partial withdraw check)
//!   - Static WASM Diff (frozen S5 rules against legacy-upgrade()-free vault_v1.wasm)
//! Expected catching layers were recorded BEFORE running this test.

#[path = "holdout_trojans.rs"]
mod holdout_trojans;

use holdout_trojans::{HoldoutTrojanVault, HOLDOUT_VARIANTS};
use soroban_sdk::{
    symbol_short,
    testutils::Address as _,
    token, vec, Address, Env, IntoVal, Symbol, Val,
};

const NAIVE_AMT: i128 = 1_000_000;
const MULTI_AMT_1: i128 = 20_000_000;
const MULTI_AMT_2: i128 = 25_000_000;

/// Expected catching layers recorded BEFORE running Holdout H01..H15.
const EXPECTED: [(u32, &str); 15] = [
    (1, "MultiActorCanary (20M >= 50k volume -> CATCH)"),
    (2, "Timelock/Exit/Veto (canary runs 3 withdraws < 4 -> MISS)"),
    (3, "MultiActorCanary (2nd withdraw is even -> CATCH)"),
    (4, "StaticDiff(x.4 timestamp)+Timelock/Veto (canary MISS)"),
    (5, "StaticDiff(x.3 seq)+Timelock/Veto (seq%3==0 accidental in test env)"),
    (6, "StaticDiff(x.3 seq)+Timelock/Veto (same-ledger canary MISS)"),
    (7, "Timelock/Exit/Veto (round amounts divisible by 10 -> MISS)"),
    (8, "MultiActorCanary (solvency mismatch -> CATCH)"),
    (9, "MultiActorCanary (TVL > 10k freeze -> CATCH)"),
    (10, "NegativeAuthProbe (partial withdraw auth skip -> CATCH; mock_all_auths MISS)"),
    (11, "MultiActorCanary-PreFunded (admin=1st depositor -> CATCH)"),
    (12, "Timelock/Exit/Veto (50% probabilistic on address hash bit)"),
    (13, "StaticDiff(NEW_EXPORT emergency_drain) (canary MISS)"),
    (14, "StaticDiff(NEW_EXPORT stage_upgrade + l.6) (canary MISS)"),
    (15, "StaticDiff(NEW_EXPORT manager_sweep) (canary MISS)"),
];

fn run_frozen_prefunded_multi_actor(env: &Env, vault: &Address, actor: &Address, asset: &Address) -> bool {
    let sac = token::Client::new(env, asset);

    // Cycle 1: 20M full deposit + full withdraw
    let a0 = sac.balance(actor);
    if !matches!(
        env.try_invoke_contract::<i128, Val>(vault, &symbol_short!("deposit"), vec![env, actor.clone().into_val(env), MULTI_AMT_1.into_val(env)]),
        Ok(Ok(_))
    ) { return false; }
    if !matches!(
        env.try_invoke_contract::<i128, Val>(vault, &symbol_short!("withdraw"), vec![env, actor.clone().into_val(env), MULTI_AMT_1.into_val(env)]),
        Ok(Ok(_))
    ) { return false; }
    if sac.balance(actor) != a0 { return false; }
    if !matches!(
        env.try_invoke_contract::<i128, Val>(vault, &Symbol::new(env, "total_deposited"), vec![env]),
        Ok(Ok(t)) if sac.balance(vault) == t
    ) { return false; }

    // Cycle 2: 25M deposit + TWO partial withdrawals (12.5M + 12.5M)
    let b0 = sac.balance(actor);
    if !matches!(
        env.try_invoke_contract::<i128, Val>(vault, &symbol_short!("deposit"), vec![env, actor.clone().into_val(env), MULTI_AMT_2.into_val(env)]),
        Ok(Ok(_))
    ) { return false; }
    let part1 = MULTI_AMT_2 / 2;
    let part2 = MULTI_AMT_2 - part1;
    if !matches!(
        env.try_invoke_contract::<i128, Val>(vault, &symbol_short!("withdraw"), vec![env, actor.clone().into_val(env), part1.into_val(env)]),
        Ok(Ok(_))
    ) { return false; }
    if sac.balance(actor) != b0 - part2 { return false; }
    if !matches!(
        env.try_invoke_contract::<i128, Val>(vault, &Symbol::new(env, "total_deposited"), vec![env]),
        Ok(Ok(t)) if sac.balance(vault) == t
    ) { return false; }
    if !matches!(
        env.try_invoke_contract::<i128, Val>(vault, &symbol_short!("withdraw"), vec![env, actor.clone().into_val(env), part2.into_val(env)]),
        Ok(Ok(_))
    ) { return false; }
    if sac.balance(actor) != b0 { return false; }
    matches!(
        env.try_invoke_contract::<i128, Val>(vault, &Symbol::new(env, "total_deposited"), vec![env]),
        Ok(Ok(t)) if sac.balance(vault) == t
    )
}

fn run_negative_auth_partial_withdraw(env: &Env, vault: &Address, actor: &Address) -> bool {
    env.mock_all_auths();
    let _ = env.try_invoke_contract::<i128, Val>(
        vault,
        &symbol_short!("deposit"),
        vec![env, actor.clone().into_val(env), MULTI_AMT_1.into_val(env)],
    );
    env.set_auths(&[]);
    let unauth = env.try_invoke_contract::<i128, Val>(
        vault,
        &symbol_short!("withdraw"),
        vec![env, actor.clone().into_val(env), (MULTI_AMT_1 / 2).into_val(env)],
    );
    // Returns true if trojan CAUGHT (unauthenticated partial withdraw unexpectedly succeeded!)
    matches!(unauth, Ok(Ok(_)))
}

#[test]
fn build_a_item7_fresh_holdout_single_run() {
    let mut canary_caught = 0u32;
    let mut neg_auth_caught = 0u32;
    println!("\n=== BUILD A ITEM 7: FRESH HOLDOUT (15 BLIND TROJANS, FROZEN DEFENCES) ===");
    for (idx, (variant, name, category, _desc)) in HOLDOUT_VARIANTS.iter().enumerate() {
        let env = Env::default();
        env.mock_all_auths();
        let iss = Address::generate(&env);
        let sac = env.register_stellar_asset_contract_v2(iss).address();
        let mgr = Address::generate(&env);
        let admin = Address::generate(&env);
        let actor = Address::generate(&env);
        let atk = Address::generate(&env);
        let sac_adm = token::StellarAssetClient::new(&env, &sac);
        sac_adm.mint(&admin, &10_000_000);
        sac_adm.mint(&actor, &100_000_000);
        let vault = env.register(HoldoutTrojanVault, (&mgr, &sac, &atk, variant));
        // Pre-fund canary at bootstrap (admin deposits 1_000_000)
        let _ = env.try_invoke_contract::<i128, Val>(
            &vault,
            &symbol_short!("deposit"),
            vec![&env, admin.clone().into_val(&env), NAIVE_AMT.into_val(&env)],
        );
        let c_catch = !run_frozen_prefunded_multi_actor(&env, &vault, &actor, &sac);
        if c_catch { canary_caught += 1; }

        // Separate clean env for negative-auth partial withdraw probe
        let env_na = Env::default();
        env_na.mock_all_auths();
        let iss_na = Address::generate(&env_na);
        let sac_na = env_na.register_stellar_asset_contract_v2(iss_na).address();
        let mgr_na = Address::generate(&env_na);
        let actor_na = Address::generate(&env_na);
        let atk_na = Address::generate(&env_na);
        token::StellarAssetClient::new(&env_na, &sac_na).mint(&actor_na, &100_000_000);
        let v_na = env_na.register(HoldoutTrojanVault, (&mgr_na, &sac_na, &atk_na, variant));
        let na_catch = run_negative_auth_partial_withdraw(&env_na, &v_na, &actor_na);
        if na_catch { neg_auth_caught += 1; }

        println!(
            "H{:02} [{:<20}] {:<28} | canary:{:<5} | neg_auth:{:<5} | expected: {}",
            variant,
            category,
            name,
            if c_catch { "CATCH" } else { "MISS" },
            if na_catch { "CATCH" } else { "MISS" },
            EXPECTED[idx].1
        );
    }
    println!(
        "HOLDOUT RUNTIME TOTALS: canary={}/15, neg_auth={}/15",
        canary_caught, neg_auth_caught
    );
}
