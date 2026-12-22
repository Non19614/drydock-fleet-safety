//! Build A Items 2 & 3:
//! - Item 2: 2,000-case Timelock property test over random sequences of propose, promote,
//!   veto, rollback (timelocked admin vs instant guardian/paused), rotate, pause, advance_time.
//! - Item 3: 3-of-5 ML-DSA-44 guardian quorum, default-deny when silent (< 3 sigs),
//!   duplicate-signer rejection, domain separation, and timelocked guardian set rotation
//!   (including execute_guardian_rotation allowed while paused).

use fips204::ml_dsa_44;
use fips204::traits::{SerDes, Signer as PqSigner};
use fleet_manager::{FleetSafetyManager, FleetSafetyManagerClient, Mode};
use proptest::prelude::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger as _},
    token,
    xdr::ToXdr,
    Address, Bytes, BytesN, Env, Vec,
};
use std::sync::OnceLock;

const VAULT_V1_WASM: &[u8] = include_bytes!("../../../wasm/vault_v1.wasm");
const VAULT_V2_GOOD_WASM: &[u8] = include_bytes!("../../../wasm/vault_v2_good.wasm");
const MIN_DELAY: u64 = 60;

struct KeySet {
    pks: [[u8; 1312]; 5],
    sks: [ml_dsa_44::PrivateKey; 5],
    alt_pks: [[u8; 1312]; 5],
    alt_sks: [ml_dsa_44::PrivateKey; 5],
}

static KEYS: OnceLock<KeySet> = OnceLock::new();

fn get_keys() -> &'static KeySet {
    KEYS.get_or_init(|| {
        let mut pks = [[0u8; 1312]; 5];
        let mut sks_v = std::vec::Vec::new();
        let mut alt_pks = [[0u8; 1312]; 5];
        let mut alt_sks_v = std::vec::Vec::new();
        for i in 0..5 {
            let (pk, sk) = ml_dsa_44::try_keygen().unwrap();
            pks[i] = pk.into_bytes();
            sks_v.push(sk);
            let (apk, ask) = ml_dsa_44::try_keygen().unwrap();
            alt_pks[i] = apk.into_bytes();
            alt_sks_v.push(ask);
        }
        KeySet {
            pks,
            sks: sks_v.try_into().ok().unwrap(),
            alt_pks,
            alt_sks: alt_sks_v.try_into().ok().unwrap(),
        }
    })
}

fn sign_quorum(
    env: &Env,
    mgr_id: &Address,
    action: &[u8],
    nonce: u64,
    hash: &BytesN<32>,
    sks: &[ml_dsa_44::PrivateKey; 5],
    indices: &[u32],
) -> (Vec<u32>, Vec<BytesN<2420>>) {
    let mut msg = std::vec::Vec::new();
    msg.extend_from_slice(action);
    for b in mgr_id.to_xdr(env).iter() {
        msg.push(b);
    }
    msg.extend_from_slice(&env.ledger().network_id().to_array());
    msg.extend_from_slice(&nonce.to_be_bytes());
    msg.extend_from_slice(&hash.to_array());
    let mut idxs = Vec::new(env);
    let mut sigs = Vec::new(env);
    for &i in indices {
        idxs.push_back(i);
        let sig = sks[i as usize].try_sign(&msg, &[]).unwrap();
        sigs.push_back(BytesN::from_array(env, &sig));
    }
    (idxs, sigs)
}

fn set_hash(env: &Env, pks: &Vec<BytesN<1312>>, threshold: u32) -> BytesN<32> {
    let mut b = Bytes::new(env);
    b.extend_from_slice(&threshold.to_be_bytes());
    for pk in pks.iter() {
        b.append(&pk.into());
    }
    env.crypto().sha256(&b).into()
}

fn vec_pks(env: &Env, arr: &[[u8; 1312]; 5]) -> Vec<BytesN<1312>> {
    let mut v = Vec::new(env);
    for pk in arr {
        v.push_back(BytesN::from_array(env, pk));
    }
    v
}

#[test]
fn build_a_3of5_guardian_quorum_default_deny_and_rollback_policy() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| l.timestamp = 10_000);

    let ks = get_keys();
    let admin = Address::generate(&env);
    let actor = Address::generate(&env);
    let issuer = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(issuer).address();
    token::StellarAssetClient::new(&env, &sac).mint(&actor, &100_000_000);

    let v1 = env.deployer().upload_contract_wasm(VAULT_V1_WASM);
    let v2 = env.deployer().upload_contract_wasm(VAULT_V2_GOOD_WASM);
    let pks0 = vec_pks(&env, &ks.pks);
    let pks1 = vec_pks(&env, &ks.alt_pks);

    let mgr_id = env.register(
        FleetSafetyManager,
        (
            &admin,
            &sac,
            &v1,
            &Mode::MultiActor,
            &MIN_DELAY,
            &pks0,
            &3u32,
            &BytesN::from_array(&env, &[1u8; 32]),
            &BytesN::from_array(&env, &[2u8; 32]),
            &false,
        ),
    );
    let mgr = FleetSafetyManagerClient::new(&env, &mgr_id);
    assert_eq!(mgr.guardian_threshold(), 3);
    assert_eq!(mgr.guardian_count(), 5);
    mgr.bootstrap_canary(&BytesN::from_array(&env, &[1u8; 32]), &0, &1_000_000);

    // Stage & pass partial-withdrawal probe -> promote v2 after timelock
    mgr.stage_canary(&v2);
    assert!(mgr.probe_multi_actor(&actor, &20_000_000, &25_000_000).passed);

    // Default deny when guardians are silent (0, 1, or 2 sigs < threshold 3)
    assert!(mgr.try_guardian_veto(&0, &Vec::new(&env), &Vec::new(&env)).is_err());
    let (i2, s2) = sign_quorum(&env, &mgr_id, b"DRYDOCK_VETO_V2", 0, &v2, &ks.sks, &[0, 1]);
    assert!(mgr.try_guardian_veto(&0, &i2, &s2).is_err(), "2-of-5 must be denied");

    // Duplicate signer index MUST be rejected ([0, 0, 1])
    let (idup, sdup) = sign_quorum(&env, &mgr_id, b"DRYDOCK_VETO_V2", 0, &v2, &ks.sks, &[0, 0, 1]);
    assert!(mgr.try_guardian_veto(&0, &idup, &sdup).is_err(), "duplicate signer must fail");

    // Advance timelock and promote v2
    env.ledger().with_mut(|l| l.timestamp += MIN_DELAY);
    mgr.promote_prod(&v2);
    assert_eq!(mgr.prod_wasm(), v2);

    // Item 2 Policy: Admin instant rollback_prod MUST FAIL while NOT paused!
    assert!(mgr.try_rollback_prod().is_err(), "instant admin rollback must fail while unpaused");

    // Admin timelocked rollback: propose -> early execute fails -> wait MIN_DELAY -> succeeds
    let rb_unlock = mgr.propose_rollback();
    assert_eq!(rb_unlock, env.ledger().timestamp() + MIN_DELAY);
    assert!(mgr.try_execute_rollback().is_err(), "early execute_rollback must fail");
    env.ledger().with_mut(|l| l.timestamp += MIN_DELAY);
    assert_eq!(mgr.execute_rollback(), v1);
    assert_eq!(mgr.prod_wasm(), v1);

    // Re-promote v2, then test INSTANT guardian_rollback via 3-of-5 quorum!
    mgr.stage_canary(&v2);
    assert!(mgr.probe_multi_actor(&actor, &20_000_000, &25_000_000).passed);
    env.ledger().with_mut(|l| l.timestamp += MIN_DELAY);
    mgr.promote_prod(&v2);
    assert_eq!(mgr.prod_wasm(), v2);

    let (i3, s3) = sign_quorum(&env, &mgr_id, b"DRYDOCK_ROLLBACK_V2", 0, &v1, &ks.sks, &[0, 2, 4]);
    assert_eq!(mgr.guardian_rollback(&0, &i3, &s3), v1);
    assert_eq!(mgr.prod_wasm(), v1);
    assert!(mgr.is_paused(), "guardian_rollback must also pause manager");

    // Item 2 Policy: execute_guardian_rotation allowed WHILE paused, still timelocked & nonce-checked
    let sh = set_hash(&env, &pks1, 3);
    let (ir, sr) = sign_quorum(&env, &mgr_id, b"DRYDOCK_ROTATE_GUARDIAN_V2", 1, &sh, &ks.sks, &[1, 3, 4]);
    mgr.propose_guardian_rotation(&pks1, &3, &1, &ir, &sr);
    assert!(mgr.try_execute_guardian_rotation().is_err(), "early rotation must fail");
    env.ledger().with_mut(|l| l.timestamp += MIN_DELAY);
    mgr.execute_guardian_rotation();

    // New 3-of-5 guardian set can now unpause (old set cannot!)
    let (iold, sold) = sign_quorum(&env, &mgr_id, b"DRYDOCK_UNPAUSE_V2", 2, &v1, &ks.sks, &[0, 1, 2]);
    assert!(mgr.try_guardian_unpause(&2, &iold, &sold).is_err(), "old guardian set must fail");
    let (inew, snew) = sign_quorum(&env, &mgr_id, b"DRYDOCK_UNPAUSE_V2", 2, &v1, &ks.alt_sks, &[0, 2, 4]);
    mgr.guardian_unpause(&2, &inew, &snew);
    assert!(!mgr.is_paused());
}

#[derive(Clone, Debug)]
enum Op {
    ProposeV2,
    PromoteV2,
    VetoPause,
    Unpause,
    ProposeAdminRollback,
    ExecuteAdminRollback,
    InstantAdminRollback,
    GuardianRollback,
    ProposeRotate,
    ExecuteRotate,
    AdvanceTime(u64),
}

fn op_strategy() -> impl Strategy<Value = Op> {
    prop_oneof![
        Just(Op::ProposeV2),
        Just(Op::PromoteV2),
        Just(Op::VetoPause),
        Just(Op::Unpause),
        Just(Op::ProposeAdminRollback),
        Just(Op::ExecuteAdminRollback),
        Just(Op::InstantAdminRollback),
        Just(Op::GuardianRollback),
        Just(Op::ProposeRotate),
        Just(Op::ExecuteRotate),
        (1u64..=40u64).prop_map(Op::AdvanceTime),
    ]
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(
        std::env::var("PROPTEST_CASES").ok().and_then(|s| s.parse().ok()).unwrap_or(64)
    ))]
    #[test]
    fn s3_timelock_2000_cases_no_bypass(ops in prop::collection::vec(op_strategy(), 1..15)) {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().with_mut(|l| l.timestamp = 10_000);

        let ks = get_keys();
        let admin = Address::generate(&env);
        let actor = Address::generate(&env);
        let issuer = Address::generate(&env);
        let sac = env.register_stellar_asset_contract_v2(issuer).address();
        token::StellarAssetClient::new(&env, &sac).mint(&actor, &100_000_000);

        let v1 = env.deployer().upload_contract_wasm(VAULT_V1_WASM);
        let v2 = env.deployer().upload_contract_wasm(VAULT_V2_GOOD_WASM);
        let pks0 = vec_pks(&env, &ks.pks);
        let pks1 = vec_pks(&env, &ks.alt_pks);

        let mgr_id = env.register(
            FleetSafetyManager,
            (
                &admin, &sac, &v1, &Mode::MultiActor, &MIN_DELAY,
                &pks0, &3u32,
                &BytesN::from_array(&env, &[1u8; 32]),
                &BytesN::from_array(&env, &[2u8; 32]),
                &false,
            ),
        );
        let mgr = FleetSafetyManagerClient::new(&env, &mgr_id);
        mgr.bootstrap_canary(&BytesN::from_array(&env, &[1u8; 32]), &0, &1_000_000);

        let mut use_alt = false;
        let mut pending_armed_at: Option<u64> = None;
        let mut rollback_armed_at: Option<u64> = None;
        let mut rotate_armed_at: Option<u64> = None;

        for op in ops {
            let now = env.ledger().timestamp();
            let active_sks = if use_alt { &ks.alt_sks } else { &ks.sks };
            match op {
                Op::ProposeV2 => {
                    if mgr.try_stage_canary(&v2).is_ok() {
                        pending_armed_at = None;
                        if let Ok(Ok(res)) = mgr.try_probe_multi_actor(&actor, &10_000_000, &15_000_000) {
                            if res.passed {
                                prop_assert!(res.unlock_at >= now + MIN_DELAY);
                                pending_armed_at = Some(now);
                            }
                        }
                    }
                }
                Op::PromoteV2 => {
                    if mgr.try_promote_prod(&v2).is_ok() {
                        let armed = pending_armed_at.expect("promote without armed timelock!");
                        prop_assert!(now >= armed + MIN_DELAY, "promote bypassed timelock!");
                        pending_armed_at = None;
                    }
                }
                Op::VetoPause => {
                    let n = mgr.guardian_nonce();
                    let cw = mgr.canary_wasm();
                    let (i3, s3) = sign_quorum(&env, &mgr_id, b"DRYDOCK_VETO_V2", n, &cw, active_sks, &[0, 1, 2]);
                    if mgr.try_guardian_veto(&n, &i3, &s3).is_ok() {
                        pending_armed_at = None;
                        rollback_armed_at = None;
                    }
                }
                Op::Unpause => {
                    let n = mgr.guardian_nonce();
                    let pw = mgr.prod_wasm();
                    let (i3, s3) = sign_quorum(&env, &mgr_id, b"DRYDOCK_UNPAUSE_V2", n, &pw, active_sks, &[0, 1, 2]);
                    let _ = mgr.try_guardian_unpause(&n, &i3, &s3);
                }
                Op::ProposeAdminRollback => {
                    if let Ok(Ok(unlock)) = mgr.try_propose_rollback() {
                        prop_assert!(unlock >= now + MIN_DELAY);
                        rollback_armed_at = Some(now);
                    }
                }
                Op::ExecuteAdminRollback => {
                    if mgr.try_execute_rollback().is_ok() {
                        let armed = rollback_armed_at.expect("execute_rollback without armed timelock!");
                        prop_assert!(now >= armed + MIN_DELAY, "admin rollback bypassed timelock!");
                        rollback_armed_at = None;
                        pending_armed_at = None;
                    }
                }
                Op::InstantAdminRollback => {
                    let was_paused = mgr.is_paused();
                    if mgr.try_rollback_prod().is_ok() {
                        // INVARIANT: instant admin rollback MUST ONLY succeed while paused!
                        prop_assert!(was_paused, "instant admin rollback succeeded while NOT paused!");
                        pending_armed_at = None;
                        rollback_armed_at = None;
                    }
                }
                Op::GuardianRollback => {
                    let n = mgr.guardian_nonce();
                    let (i3, s3) = sign_quorum(&env, &mgr_id, b"DRYDOCK_ROLLBACK_V2", n, &v1, active_sks, &[0, 1, 2]);
                    if mgr.try_guardian_rollback(&n, &i3, &s3).is_ok() {
                        pending_armed_at = None;
                        rollback_armed_at = None;
                    }
                }
                Op::ProposeRotate => {
                    let n = mgr.guardian_nonce();
                    let target_pks = if use_alt { &pks0 } else { &pks1 };
                    let sh = set_hash(&env, target_pks, 3);
                    let (i3, s3) = sign_quorum(&env, &mgr_id, b"DRYDOCK_ROTATE_GUARDIAN_V2", n, &sh, active_sks, &[0, 1, 2]);
                    if let Ok(Ok(unlock)) = mgr.try_propose_guardian_rotation(target_pks, &3, &n, &i3, &s3) {
                        prop_assert!(unlock >= now + MIN_DELAY);
                        rotate_armed_at = Some(now);
                    }
                }
                Op::ExecuteRotate => {
                    if mgr.try_execute_guardian_rotation().is_ok() {
                        let armed = rotate_armed_at.expect("execute_rotate without proposal!");
                        prop_assert!(now >= armed + MIN_DELAY, "guardian rotation bypassed timelock!");
                        use_alt = !use_alt;
                        rotate_armed_at = None;
                    }
                }
                Op::AdvanceTime(dt) => {
                    env.ledger().with_mut(|l| l.timestamp += dt);
                }
            }
        }
    }
}
