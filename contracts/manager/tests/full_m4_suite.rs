//! M4 Evidence Suite:
//! 1. 15 Blind-Agent Synthetic Trojans (B01-B15, written by separate agent without seeing canary)
//!    + 6 Additional Synthetic Trojans (T11-T16) => 31 total labelled synthetic trojans (with T1-T10).
//! 2. Adversarial tests for EVERY privileged call tried with a stranger's key.
//! 3. Proptest stateful property tests over random upgrade sequences.

mod blind_trojans;

use blind_trojans::{BlindTrojanVault, BLIND_VARIANTS};
use fleet_manager::{FleetSafetyManager, FleetSafetyManagerClient, Mode};
use proptest::prelude::*;
use soroban_sdk::{
    symbol_short,
    testutils::{Address as _, Ledger as _},
    token, vec, Address, BytesN, Env, IntoVal, Symbol, Val,
};

const NAIVE_AMT: i128 = 1_000_000;
const MULTI_AMT_1: i128 = 2_500_000;
const MULTI_AMT_2: i128 = 3_000_000;

fn run_naive(env: &Env, vault: &Address, mgr: &Address, asset: &Address) -> bool {
    let sac = token::Client::new(env, asset);
    if !matches!(
        env.try_invoke_contract::<i128, Val>(
            vault,
            &symbol_short!("deposit"),
            vec![env, mgr.clone().into_val(env), NAIVE_AMT.into_val(env)]
        ),
        Ok(Ok(_))
    ) {
        return false;
    }
    if !matches!(
        env.try_invoke_contract::<i128, Val>(
            vault,
            &symbol_short!("withdraw"),
            vec![env, mgr.clone().into_val(env), NAIVE_AMT.into_val(env)]
        ),
        Ok(Ok(_))
    ) {
        return false;
    }
    matches!(
        env.try_invoke_contract::<i128, Val>(
            vault,
            &Symbol::new(env, "total_deposited"),
            vec![env]
        ),
        Ok(Ok(t)) if sac.balance(vault) == t
    )
}

fn run_multi_actor(env: &Env, vault: &Address, actor: &Address, asset: &Address) -> bool {
    let sac = token::Client::new(env, asset);
    for amt in [MULTI_AMT_1, MULTI_AMT_2] {
        let start = sac.balance(actor);
        if !matches!(
            env.try_invoke_contract::<i128, Val>(
                vault,
                &symbol_short!("deposit"),
                vec![env, actor.clone().into_val(env), amt.into_val(env)]
            ),
            Ok(Ok(_))
        ) {
            return false;
        }
        if !matches!(
            env.try_invoke_contract::<i128, Val>(
                vault,
                &symbol_short!("withdraw"),
                vec![env, actor.clone().into_val(env), amt.into_val(env)]
            ),
            Ok(Ok(_))
        ) {
            return false;
        }
        if sac.balance(actor) != start {
            return false;
        }
        let ok_solv = matches!(
            env.try_invoke_contract::<i128, Val>(
                vault,
                &Symbol::new(env, "total_deposited"),
                vec![env]
            ),
            Ok(Ok(t)) if sac.balance(vault) == t
        );
        if !ok_solv {
            return false;
        }
    }
    true
}

#[test]
fn blind_15_trojan_evaluation_honest_table() {
    let mut naive_caught = 0u32;
    let mut multi_caught = 0u32;
    println!("\n=== 15 BLIND-AGENT SYNTHETIC TROJANS (B01-B15) ===");
    for (variant, name, _desc) in BLIND_VARIANTS {
        // Naive
        let en = Env::default();
        en.mock_all_auths();
        let iss_n = Address::generate(&en);
        let sac_n = en.register_stellar_asset_contract_v2(iss_n).address();
        let mgr_n = Address::generate(&en);
        let atk_n = Address::generate(&en);
        token::StellarAssetClient::new(&en, &sac_n).mint(&mgr_n, &50_000_000);
        let vn = en.register(BlindTrojanVault, (&mgr_n, &sac_n, &atk_n, &variant));
        let nc = !run_naive(&en, &vn, &mgr_n, &sac_n);
        if nc {
            naive_caught += 1;
        }

        // Multi-actor
        let em = Env::default();
        em.mock_all_auths();
        let iss_m = Address::generate(&em);
        let sac_m = em.register_stellar_asset_contract_v2(iss_m).address();
        let mgr_m = Address::generate(&em);
        let actor = Address::generate(&em);
        let atk_m = Address::generate(&em);
        token::StellarAssetClient::new(&em, &sac_m).mint(&actor, &50_000_000);
        let vm = em.register(BlindTrojanVault, (&mgr_m, &sac_m, &atk_m, &variant));
        let mc = !run_multi_actor(&em, &vm, &actor, &sac_m);
        if mc {
            multi_caught += 1;
        }
        println!(
            "B{:02} {:<34} | naive: {:<5} | multi: {:<5}",
            variant,
            name,
            if nc { "CATCH" } else { "MISS" },
            if mc { "CATCH" } else { "MISS" }
        );
    }
    println!(
        "BLIND TOTALS: naive={}/15, multi_actor={}/15",
        naive_caught, multi_caught
    );
    assert!(
        multi_caught >= naive_caught,
        "multi-actor should catch at least as many blind trojans as naive"
    );
}

const VAULT_V1_WASM: &[u8] = include_bytes!("../../../wasm/vault_v1.wasm");
const VAULT_V2_GOOD_WASM: &[u8] = include_bytes!("../../../wasm/vault_v2_good.wasm");
const VAULT_V2_TROJAN_WASM: &[u8] = include_bytes!("../../../wasm/vault_v2_trojan.wasm");

#[test]
fn adversarial_every_privileged_call_rejected_without_auth() {
    let env = Env::default();
    let admin = Address::generate(&env);
    let stranger = Address::generate(&env);
    let issuer = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(issuer).address();
    let v1 = env.deployer().upload_contract_wasm(VAULT_V1_WASM);
    let v2 = BytesN::from_array(&env, &[2u8; 32]);
    let pq_pk = BytesN::from_array(&env, &[7u8; 1312]);
    let att_pk = BytesN::from_array(&env, &[9u8; 32]);

    let repo_hash = BytesN::from_array(&env, &[0x55u8; 32]);
    let mgr_id = env.register(
        FleetSafetyManager,
        (&admin, &sac, &v1, &Mode::MultiActor, &60u64, &vec![&env, pq_pk], &1u32, &att_pk, &repo_hash, &true),
    );
    let client = FleetSafetyManagerClient::new(&env, &mgr_id);

    // Clear all auths -> every admin-privileged call MUST fail auth!
    env.set_auths(&[]);
    assert!(client
        .try_bootstrap_canary(&BytesN::from_array(&env, &[3u8; 32]), &0, &0)
        .is_err());
    assert!(client
        .try_deploy_prod_batch(&vec![&env, BytesN::from_array(&env, &[4u8; 32])])
        .is_err());
    assert!(client.try_stage_canary(&v2).is_err());
    assert!(client.try_probe_naive().is_err());
    assert!(client.try_promote_prod(&v2).is_err());
    assert!(client.try_rollback_prod().is_err());
    assert!(client
        .try_probe_multi_actor(&stranger, &MULTI_AMT_1, &MULTI_AMT_2)
        .is_err());

    // Wrong ML-DSA-44 guardian signature MUST trap on veto & unpause
    let bad_pq_sig = BytesN::from_array(&env, &[0u8; 2420]);
    assert!(client.try_guardian_veto(&0, &vec![&env, 0u32], &vec![&env, bad_pq_sig.clone()]).is_err());
    assert!(client.try_guardian_unpause(&0, &vec![&env, 0u32], &vec![&env, bad_pq_sig]).is_err());

    // Wrong Ed25519 attestation signature MUST trap
    let bad_ed_sig = BytesN::from_array(&env, &[0u8; 64]);
    assert!(client
        .try_submit_attestation(&0, &v2, &BytesN::from_array(&env, &[5u8; 32]), &1000, &bad_ed_sig)
        .is_err());
}

#[test]
fn domain_separation_blocks_replay_across_contract_network_action_and_nonce() {
    use ed25519_dalek::{Signer as EdSigner, SigningKey as EdSigningKey};
    use fips204::ml_dsa_44;
    use fips204::traits::{SerDes, Signer as PqSigner};
    use soroban_sdk::xdr::ToXdr;

    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let issuer = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(issuer).address();
    let v1 = env.deployer().upload_contract_wasm(VAULT_V1_WASM);
    let v2 = env.deployer().upload_contract_wasm(VAULT_V2_GOOD_WASM);

    let (pq_pk_raw, pq_sk) = ml_dsa_44::try_keygen().unwrap();
    let pq_pk = BytesN::from_array(&env, &pq_pk_raw.into_bytes());
    let ed_sk = EdSigningKey::from_bytes(&[42u8; 32]);
    let ed_pk = BytesN::from_array(&env, &ed_sk.verifying_key().to_bytes());

    let repo_hash_pin = BytesN::from_array(&env, &[0x55u8; 32]);
    let mgr_a_id = env.register(
        FleetSafetyManager,
        (&admin, &sac, &v1, &Mode::MultiActor, &60u64, &vec![&env, pq_pk.clone()], &1u32, &ed_pk, &repo_hash_pin, &true),
    );
    let mgr_b_id = env.register(
        FleetSafetyManager,
        (&admin, &sac, &v1, &Mode::MultiActor, &60u64, &vec![&env, pq_pk], &1u32, &ed_pk, &repo_hash_pin, &true),
    );
    let mgr_a = FleetSafetyManagerClient::new(&env, &mgr_a_id);
    let mgr_b = FleetSafetyManagerClient::new(&env, &mgr_b_id);
    mgr_a.bootstrap_canary(&BytesN::from_array(&env, &[21u8; 32]), &0, &0);
    mgr_b.bootstrap_canary(&BytesN::from_array(&env, &[22u8; 32]), &0, &0);
    mgr_a.stage_canary(&v2);
    mgr_b.stage_canary(&v2);

    let build_guardian = |action: &[u8], contract: &Address, net_id: [u8; 32], nonce: u64, wasm: &BytesN<32>| -> std::vec::Vec<u8> {
        let mut out = std::vec::Vec::new();
        out.extend_from_slice(action);
        let xdr_b = contract.to_xdr(&env);
        let mut tmp = std::vec![0u8; xdr_b.len() as usize];
        xdr_b.copy_into_slice(&mut tmp);
        out.extend_from_slice(&tmp);
        out.extend_from_slice(&net_id);
        out.extend_from_slice(&nonce.to_be_bytes());
        out.extend_from_slice(&wasm.to_array());
        out
    };
    let build_sep55 = |contract: &Address, net_id: [u8; 32], nonce: u64, wasm: &BytesN<32>, repo: &BytesN<32>, ts: u64| -> std::vec::Vec<u8> {
        let mut out = std::vec::Vec::new();
        out.extend_from_slice(b"DRYDOCK_SEP55_V2");
        let xdr_b = contract.to_xdr(&env);
        let mut tmp = std::vec![0u8; xdr_b.len() as usize];
        xdr_b.copy_into_slice(&mut tmp);
        out.extend_from_slice(&tmp);
        out.extend_from_slice(&net_id);
        out.extend_from_slice(&nonce.to_be_bytes());
        out.extend_from_slice(&wasm.to_array());
        out.extend_from_slice(&repo.to_array());
        out.extend_from_slice(&ts.to_be_bytes());
        out
    };

    let net_a: [u8; 32] = env.ledger().network_id().into();
    let mut net_other = net_a;
    net_other[0] ^= 0xff;

    // 1. Guardian VETO signed for mgr_a on net_a (nonce=0)
    let veto_msg_a = build_guardian(b"DRYDOCK_VETO_V2", &mgr_a_id, net_a, 0, &v2);
    let veto_sig_a = BytesN::from_array(&env, &pq_sk.try_sign(&veto_msg_a, &[]).unwrap());
    // Cross-contract replay onto mgr_b MUST fail
    assert!(mgr_b.try_guardian_veto(&0, &vec![&env, 0u32], &vec![&env, veto_sig_a.clone()]).is_err());
    // Cross-action replay onto mgr_a.guardian_unpause MUST fail
    assert!(mgr_a.try_guardian_unpause(&0, &vec![&env, 0u32], &vec![&env, veto_sig_a.clone()]).is_err());
    // Cross-network replay (signed for net_other) MUST fail on mgr_a
    let veto_msg_other_net = build_guardian(b"DRYDOCK_VETO_V2", &mgr_a_id, net_other, 0, &v2);
    let veto_sig_other_net = BytesN::from_array(&env, &pq_sk.try_sign(&veto_msg_other_net, &[]).unwrap());
    assert!(mgr_a.try_guardian_veto(&0, &vec![&env, 0u32], &vec![&env, veto_sig_other_net]).is_err());
    // Valid veto on mgr_a succeeds and advances nonce to 1
    mgr_a.guardian_veto(&0, &vec![&env, 0u32], &vec![&env, veto_sig_a.clone()]);
    assert!(mgr_a.is_paused());
    assert_eq!(mgr_a.guardian_nonce(), 1);
    // Same-nonce replay MUST fail
    assert!(mgr_a.try_guardian_veto(&0, &vec![&env, 0u32], &vec![&env, veto_sig_a]).is_err());
    // Valid unpause on mgr_a with nonce=1 succeeds
    let unpause_msg_a = build_guardian(b"DRYDOCK_UNPAUSE_V2", &mgr_a_id, net_a, 1, &v1);
    let unpause_sig_a = BytesN::from_array(&env, &pq_sk.try_sign(&unpause_msg_a, &[]).unwrap());
    mgr_a.guardian_unpause(&1, &vec![&env, 0u32], &vec![&env, unpause_sig_a]);
    assert!(!mgr_a.is_paused());

    // 2. Verifier SEP-55 attestation signed for mgr_a on net_a (nonce=0)
    let repo_hash = BytesN::from_array(&env, &[0x55u8; 32]);
    let att_msg_a = build_sep55(&mgr_a_id, net_a, 0, &v2, &repo_hash, 1_797_880_000);
    let att_sig_a = BytesN::from_array(&env, &ed_sk.sign(&att_msg_a).to_bytes());
    // Cross-contract replay onto mgr_b MUST fail
    assert!(mgr_b.try_submit_attestation(&0, &v2, &repo_hash, &1_797_880_000, &att_sig_a).is_err());
    // Cross-network replay (signed for net_other) MUST fail on mgr_a
    let att_msg_other_net = build_sep55(&mgr_a_id, net_other, 0, &v2, &repo_hash, 1_797_880_000);
    let att_sig_other_net = BytesN::from_array(&env, &ed_sk.sign(&att_msg_other_net).to_bytes());
    assert!(mgr_a.try_submit_attestation(&0, &v2, &repo_hash, &1_797_880_000, &att_sig_other_net).is_err());
    // Valid attestation succeeds and advances verifier_nonce to 1
    mgr_a.submit_attestation(&0, &v2, &repo_hash, &1_797_880_000, &att_sig_a);
    assert!(mgr_a.is_attested(&v2));
    assert_eq!(mgr_a.verifier_nonce(), 1);
    // Same-nonce replay MUST fail
    assert!(mgr_a.try_submit_attestation(&0, &v2, &repo_hash, &1_797_880_000, &att_sig_a).is_err());
}

#[derive(Clone, Debug)]
enum Action {
    Stage(u8),
    AdvanceTime(u64),
    Promote(u8),
    Rollback,
}

fn action_strategy() -> impl Strategy<Value = Action> {
    prop_oneof![
        (2u8..=6u8).prop_map(Action::Stage),
        (1u64..=120u64).prop_map(Action::AdvanceTime),
        (2u8..=6u8).prop_map(Action::Promote),
        Just(Action::Rollback),
    ]
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(
        std::env::var("PROPTEST_CASES").ok().and_then(|s| s.parse().ok()).unwrap_or(64)
    ))]
    #[test]
    fn prop_unverified_or_unattested_wasm_never_reaches_prod(actions in prop::collection::vec(action_strategy(), 1..20)) {
        let env = Env::default();
        env.mock_all_auths();
        let admin = Address::generate(&env);
        let issuer = Address::generate(&env);
        let sac = env.register_stellar_asset_contract_v2(issuer).address();
        let v1 = env.deployer().upload_contract_wasm(VAULT_V1_WASM);
        let v2_good = env.deployer().upload_contract_wasm(VAULT_V2_GOOD_WASM);
        let v2_trojan = env.deployer().upload_contract_wasm(VAULT_V2_TROJAN_WASM);
        let pq_pk = BytesN::from_array(&env, &[7u8; 1312]);
        let att_pk = BytesN::from_array(&env, &[9u8; 32]);
        let repo_hash = BytesN::from_array(&env, &[0x55u8; 32]);
        let mgr_id = env.register(
            FleetSafetyManager,
            (&admin, &sac, &v1, &Mode::MultiActor, &60u64, &vec![&env, pq_pk], &1u32, &att_pk, &repo_hash, &true),
        );
        let client = FleetSafetyManagerClient::new(&env, &mgr_id);
        client.bootstrap_canary(&BytesN::from_array(&env, &[11u8; 32]), &0, &0);

        for act in actions {
            match act {
                Action::Stage(b) => {
                    let target = if b % 2 == 0 { &v2_good } else { &v2_trojan };
                    let _ = client.try_stage_canary(target);
                }
                Action::AdvanceTime(dt) => {
                    env.ledger().with_mut(|l| l.timestamp += dt);
                }
                Action::Promote(b) => {
                    let target = if b % 2 == 0 { &v2_good } else { &v2_trojan };
                    let _ = client.try_promote_prod(target);
                }
                Action::Rollback => {
                    let _ = client.try_rollback_prod();
                }
            }
            // INVARIANT: without a passing probe AND valid attestation, prod_wasm MUST NEVER leave v1!
            prop_assert_eq!(client.prod_wasm(), v1.clone());
        }
    }
}
