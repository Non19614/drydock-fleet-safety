//! Mutation-killing unit tests covering every branch, boundary, and invariant of FleetSafetyManager.
use ed25519_dalek::{Signer as EdSigner, SigningKey as EdSigningKey};
use fips204::ml_dsa_44;
use fips204::traits::{SerDes, Signer as PqSigner};
use fleet_manager::{FleetSafetyManager, FleetSafetyManagerClient, Mode, FAIL_DEPOSITOR_SAC_DELTA, FAIL_VERSION_NOT_HIGHER};
use soroban_sdk::{
    testutils::{Address as _, Ledger as _},
    token, vec,
    xdr::ToXdr,
    Address, BytesN, Env,
};

const VAULT_V1_WASM: &[u8] = include_bytes!("../../../wasm/vault_v1.wasm");
const VAULT_V2_GOOD_WASM: &[u8] = include_bytes!("../../../wasm/vault_v2_good.wasm");
const VAULT_V2_TROJAN_WASM: &[u8] = include_bytes!("../../../wasm/vault_v2_trojan.wasm");

#[test]
fn manager_multi_actor_and_naive_full_branch_coverage() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| l.timestamp = 10_000);

    let admin = Address::generate(&env);
    let actor = Address::generate(&env);
    let issuer = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(issuer).address();
    let sac_admin = token::StellarAssetClient::new(&env, &sac);
    let sac_tok = token::Client::new(&env, &sac);
    sac_admin.mint(&admin, &100_000_000);
    sac_admin.mint(&actor, &30_000_000);

    let v1 = env.deployer().upload_contract_wasm(VAULT_V1_WASM);
    let v2_good = env.deployer().upload_contract_wasm(VAULT_V2_GOOD_WASM);
    let v2_trojan = env.deployer().upload_contract_wasm(VAULT_V2_TROJAN_WASM);

    let (pq_pk_raw, pq_sk) = ml_dsa_44::try_keygen().unwrap();
    let pq_pk = BytesN::from_array(&env, &pq_pk_raw.into_bytes());
    let ed_sk = EdSigningKey::from_bytes(&[77u8; 32]);
    let ed_pk = BytesN::from_array(&env, &ed_sk.verifying_key().to_bytes());

    let repo_hash = BytesN::from_array(&env, &[0x33u8; 32]);
    let wrong_repo = BytesN::from_array(&env, &[0x44u8; 32]);

    // 1. Multi-Actor manager (require_attestation = true)
    let mgr_id = env.register(
        FleetSafetyManager,
        (&admin, &sac, &v1, &Mode::MultiActor, &60u64, &vec![&env, pq_pk.clone()], &1u32, &ed_pk, &repo_hash, &true),
    );
    let mgr = FleetSafetyManagerClient::new(&env, &mgr_id);

    // Initial view getters
    assert_eq!(mgr.prod_count(), 0);
    assert_eq!(mgr.guardian_nonce(), 0);
    assert_eq!(mgr.verifier_nonce(), 0);
    assert!(!mgr.is_attested(&v2_good));
    assert!(mgr.pending().is_none());

    // Bootstrap with probe_reserve > 0 AND canary_seed > 0
    let canary_id = mgr.bootstrap_canary(&BytesN::from_array(&env, &[1u8; 32]), &5_000_000, &2_000_000);
    assert_eq!(sac_tok.balance(&mgr_id), 5_000_000);
    assert_eq!(sac_tok.balance(&canary_id), 2_000_000);

    // Deploy 2 prod vaults -> prod_count == 2
    mgr.deploy_prod_batch(&vec![
        &env,
        BytesN::from_array(&env, &[2u8; 32]),
        BytesN::from_array(&env, &[3u8; 32]),
    ]);
    assert_eq!(mgr.prod_count(), 2);

    // Mode & actor & amount & SameAsProd guards
    assert!(mgr.try_probe_naive().is_err());
    assert!(mgr.try_probe_multi_actor(&admin, &1_000_000, &1_000_000).is_err());
    assert!(mgr.try_probe_multi_actor(&mgr_id, &1_000_000, &1_000_000).is_err());
    assert!(mgr.try_probe_multi_actor(&actor, &0, &1_000_000).is_err());
    assert!(mgr.try_probe_multi_actor(&actor, &1_000_000, &0).is_err());
    assert!(mgr.try_probe_multi_actor(&actor, &1_000_000, &1_000_000).is_err()); // candidate == prod

    // Stage trojan -> MultiActor rejects with FAIL_DEPOSITOR_SAC_DELTA (4)
    mgr.stage_canary(&v2_trojan);
    // Underfunded actor checks (actor has 30_000_000)
    assert!(mgr.try_probe_multi_actor(&actor, &30_000_001, &1_000_000).is_err());
    assert!(mgr.try_probe_multi_actor(&actor, &1_000_000, &30_000_001).is_err());
    let res_t = mgr.probe_multi_actor(&actor, &2_500_000, &3_000_000);
    assert!(!res_t.passed);
    assert_eq!(res_t.failure_code, FAIL_DEPOSITOR_SAC_DELTA);
    assert!(mgr.pending().is_none());

    // Stage v2_good -> test actor/amount guards AFTER staging so they hit the exact error codes
    let rem = sac_tok.balance(&actor);
    mgr.stage_canary(&v2_good);
    assert_eq!(
        mgr.try_probe_multi_actor(&admin, &1_000_000, &1_000_000),
        Err(Ok(fleet_manager::ManagerError::WrongMode))
    );
    assert_eq!(
        mgr.try_probe_multi_actor(&mgr_id, &1_000_000, &1_000_000),
        Err(Ok(fleet_manager::ManagerError::WrongMode))
    );
    assert_eq!(
        mgr.try_probe_multi_actor(&actor, &0, &1_000_000),
        Err(Ok(fleet_manager::ManagerError::InvalidAmount))
    );
    assert_eq!(
        mgr.try_probe_multi_actor(&actor, &1_000_000, &1),
        Err(Ok(fleet_manager::ManagerError::InvalidAmount))
    );
    // Exact boundary amount_2 == 2 MUST succeed (kills < 2 -> <= 2)
    let res_g = mgr.probe_multi_actor(&actor, &rem, &2);
    assert!(res_g.passed);
    assert!(mgr.pending().is_some());
    assert_eq!(mgr.pending().unwrap().unlock_at, 10_060);
    // Second probe on already-verified candidate rejected (#13)
    assert!(mgr.try_probe_multi_actor(&actor, &1_000_000, &1_000_000).is_err());

    // Wrong candidate promote fails
    assert!(mgr.try_promote_prod(&v2_trojan).is_err());
    // Early promote at 10_059 fails (#8)
    env.ledger().with_mut(|l| l.timestamp = 10_059);
    assert!(mgr.try_promote_prod(&v2_good).is_err());

    // At exact unlock_at = 10_060, unattested fails (#11)
    env.ledger().with_mut(|l| l.timestamp = 10_060);
    assert!(mgr.try_promote_prod(&v2_good).is_err());

    // Wrong repo_hash MUST be rejected with WrongRepoHash (#14)
    assert_eq!(
        mgr.try_submit_attestation(&0, &v2_good, &wrong_repo, &10_060, &BytesN::from_array(&env, &[0u8; 64])),
        Err(Ok(fleet_manager::ManagerError::WrongRepoHash))
    );

    // Submit valid domain-separated SEP-55 attestation (nonce=0) matching pinned repo_hash
    let mut att_msg = std::vec::Vec::new();
    att_msg.extend_from_slice(b"DRYDOCK_SEP55_V2");
    let xdr_b = mgr_id.to_xdr(&env);
    let mut tmp = std::vec![0u8; xdr_b.len() as usize];
    xdr_b.copy_into_slice(&mut tmp);
    att_msg.extend_from_slice(&tmp);
    let net_id: [u8; 32] = env.ledger().network_id().into();
    att_msg.extend_from_slice(&net_id);
    att_msg.extend_from_slice(&0u64.to_be_bytes());
    att_msg.extend_from_slice(&v2_good.to_array());
    att_msg.extend_from_slice(&repo_hash.to_array());
    att_msg.extend_from_slice(&10_060u64.to_be_bytes());
    let att_sig = BytesN::from_array(&env, &ed_sk.sign(&att_msg).to_bytes());
    mgr.submit_attestation(&0, &v2_good, &repo_hash, &10_060, &att_sig);
    assert!(mgr.is_attested(&v2_good));
    assert_eq!(mgr.verifier_nonce(), 1);

    // Promote after unlock_at (10_065 > 10_060) succeeds (kills `<` -> `>` mutant)!
    env.ledger().with_mut(|l| l.timestamp = 10_065);
    mgr.promote_prod(&v2_good);
    assert_eq!(mgr.prod_wasm(), v2_good);

    // Veto (nonce=0) + Unpause (nonce=1) -> guardian_nonce MUST become 2!
    let mut veto_msg = std::vec::Vec::new();
    veto_msg.extend_from_slice(b"DRYDOCK_VETO_V2");
    veto_msg.extend_from_slice(&tmp);
    veto_msg.extend_from_slice(&net_id);
    veto_msg.extend_from_slice(&0u64.to_be_bytes());
    veto_msg.extend_from_slice(&v2_good.to_array());
    let veto_sig = BytesN::from_array(&env, &pq_sk.try_sign(&veto_msg, &[]).unwrap());
    mgr.guardian_veto(&0, &vec![&env, 0u32], &vec![&env, veto_sig]);
    assert_eq!(mgr.guardian_nonce(), 1);

    let mut unp_msg = std::vec::Vec::new();
    unp_msg.extend_from_slice(b"DRYDOCK_UNPAUSE_V2");
    unp_msg.extend_from_slice(&tmp);
    unp_msg.extend_from_slice(&net_id);
    unp_msg.extend_from_slice(&1u64.to_be_bytes());
    unp_msg.extend_from_slice(&v2_good.to_array());
    let unp_sig = BytesN::from_array(&env, &pq_sk.try_sign(&unp_msg, &[]).unwrap());
    mgr.guardian_unpause(&1, &vec![&env, 0u32], &vec![&env, unp_sig]);
    assert_eq!(mgr.guardian_nonce(), 2);

    // Two-step timelocked guardian key rotation (propose -> early execute rejected -> execute -> new key signs)
    let (pq_pk2_raw, pq_sk2) = ml_dsa_44::try_keygen().unwrap();
    let pq_pk2 = BytesN::from_array(&env, &pq_pk2_raw.into_bytes());
    let mut set2_bytes = soroban_sdk::Bytes::new(&env);
    set2_bytes.extend_from_slice(&1u32.to_be_bytes());
    set2_bytes.append(&pq_pk2.clone().into());
    let pk2_hash: BytesN<32> = env.crypto().sha256(&set2_bytes).into();
    let mut rot_msg = std::vec::Vec::new();
    rot_msg.extend_from_slice(b"DRYDOCK_ROTATE_GUARDIAN_V2");
    rot_msg.extend_from_slice(&tmp);
    rot_msg.extend_from_slice(&net_id);
    rot_msg.extend_from_slice(&2u64.to_be_bytes());
    rot_msg.extend_from_slice(&pk2_hash.to_array());
    let rot_sig = BytesN::from_array(&env, &pq_sk.try_sign(&rot_msg, &[]).unwrap());
    let rot_unlock = mgr.propose_guardian_rotation(&vec![&env, pq_pk2.clone()], &1, &2, &vec![&env, 0u32], &vec![&env, rot_sig]);
    assert_eq!(rot_unlock, 10_125);
    assert_eq!(mgr.try_execute_guardian_rotation(), Err(Ok(fleet_manager::ManagerError::TimelockActive)));
    env.ledger().with_mut(|l| l.timestamp = 10_125);
    mgr.execute_guardian_rotation();
    assert_eq!(mgr.try_execute_guardian_rotation(), Err(Ok(fleet_manager::ManagerError::NoPendingRotation)));
    // New guardian key (pq_sk2) can now sign veto at nonce=3!
    let mut veto2_msg = std::vec::Vec::new();
    veto2_msg.extend_from_slice(b"DRYDOCK_VETO_V2");
    veto2_msg.extend_from_slice(&tmp);
    veto2_msg.extend_from_slice(&net_id);
    veto2_msg.extend_from_slice(&3u64.to_be_bytes());
    veto2_msg.extend_from_slice(&v2_good.to_array());
    let veto2_sig = BytesN::from_array(&env, &pq_sk2.try_sign(&veto2_msg, &[]).unwrap());
    mgr.guardian_veto(&3, &vec![&env, 0u32], &vec![&env, veto2_sig]);
    assert!(mgr.is_paused());

    // 2. Naive manager (require_attestation = false)
    let nmgr_id = env.register(
        FleetSafetyManager,
        (&admin, &sac, &v1, &Mode::Naive, &0u64, &vec![&env, pq_pk], &1u32, &ed_pk, &repo_hash, &false),
    );
    let nmgr = FleetSafetyManagerClient::new(&env, &nmgr_id);
    nmgr.bootstrap_canary(&BytesN::from_array(&env, &[9u8; 32]), &10_000_000, &0);
    // Probing v1 fails version check (< 2)
    let nv1 = nmgr.probe_naive();
    assert!(!nv1.passed);
    assert_eq!(nv1.failure_code, FAIL_VERSION_NOT_HIGHER);
    // Multi-actor call on Naive mode fails
    assert!(nmgr.try_probe_multi_actor(&actor, &1_000_000, &1_000_000).is_err());
    // Stage v2_good -> Naive passes and promotes WITHOUT attestation (require_attestation == false)
    nmgr.stage_canary(&v2_good);
    let nv2 = nmgr.probe_naive();
    assert!(nv2.passed);
    nmgr.promote_prod(&v2_good);
    assert_eq!(nmgr.prod_wasm(), v2_good);
}

#[test]
fn cancel_guardian_rotation_happy_path_and_nonce_increment() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| l.timestamp = 20_000);

    let admin = Address::generate(&env);
    let issuer = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(issuer).address();
    let v1 = env.deployer().upload_contract_wasm(VAULT_V1_WASM);
    let (pq_pk_raw, pq_sk) = ml_dsa_44::try_keygen().unwrap();
    let pq_pk = BytesN::from_array(&env, &pq_pk_raw.into_bytes());
    let (pq_pk2_raw, _pq_sk2) = ml_dsa_44::try_keygen().unwrap();
    let pq_pk2 = BytesN::from_array(&env, &pq_pk2_raw.into_bytes());
    let ed_pk = BytesN::from_array(&env, &[7u8; 32]);
    let repo_hash = BytesN::from_array(&env, &[0x33u8; 32]);

    let mgr_id = env.register(
        FleetSafetyManager,
        (&admin, &sac, &v1, &Mode::MultiActor, &60u64, &vec![&env, pq_pk], &1u32, &ed_pk, &repo_hash, &false),
    );
    let mgr = FleetSafetyManagerClient::new(&env, &mgr_id);

    // No pending rotation -> cancel fails with NoPendingRotation
    assert_eq!(
        mgr.try_cancel_guardian_rotation(&0, &vec![&env, 0u32], &vec![&env, BytesN::from_array(&env, &[0u8; 2420])]),
        Err(Ok(fleet_manager::ManagerError::NoPendingRotation))
    );

    let xdr_b = mgr_id.to_xdr(&env);
    let mut tmp = std::vec![0u8; xdr_b.len() as usize];
    xdr_b.copy_into_slice(&mut tmp);
    let net_id: [u8; 32] = env.ledger().network_id().into();
    let mut set2_bytes = soroban_sdk::Bytes::new(&env);
    set2_bytes.extend_from_slice(&1u32.to_be_bytes());
    set2_bytes.append(&pq_pk2.clone().into());
    let pk2_hash: BytesN<32> = env.crypto().sha256(&set2_bytes).into();

    // Propose rotation at nonce=0 -> guardian_nonce becomes 1
    let mut rot_msg = std::vec::Vec::new();
    rot_msg.extend_from_slice(b"DRYDOCK_ROTATE_GUARDIAN_V2");
    rot_msg.extend_from_slice(&tmp);
    rot_msg.extend_from_slice(&net_id);
    rot_msg.extend_from_slice(&0u64.to_be_bytes());
    rot_msg.extend_from_slice(&pk2_hash.to_array());
    let rot_sig = BytesN::from_array(&env, &pq_sk.try_sign(&rot_msg, &[]).unwrap());
    mgr.propose_guardian_rotation(&vec![&env, pq_pk2], &1, &0, &vec![&env, 0u32], &vec![&env, rot_sig]);
    assert_eq!(mgr.guardian_nonce(), 1);

    // Cancel rotation at nonce=1 -> guardian_nonce MUST become 2 (kills +1 -> -1 and +1 -> *1)
    let mut can_msg = std::vec::Vec::new();
    can_msg.extend_from_slice(b"DRYDOCK_CANCEL_ROTATION_V2");
    can_msg.extend_from_slice(&tmp);
    can_msg.extend_from_slice(&net_id);
    can_msg.extend_from_slice(&1u64.to_be_bytes());
    can_msg.extend_from_slice(&pk2_hash.to_array());
    let can_sig = BytesN::from_array(&env, &pq_sk.try_sign(&can_msg, &[]).unwrap());
    mgr.cancel_guardian_rotation(&1, &vec![&env, 0u32], &vec![&env, can_sig]);
    assert_eq!(mgr.guardian_nonce(), 2);

    // Pending rotation MUST be removed (even after timelock elapses, execute fails)
    env.ledger().with_mut(|l| l.timestamp = 20_100);
    assert_eq!(
        mgr.try_execute_guardian_rotation(),
        Err(Ok(fleet_manager::ManagerError::NoPendingRotation))
    );
}

#[test]
fn cancel_guardian_rotation_rejects_wrong_nonce_and_bad_sig() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| l.timestamp = 30_000);

    let admin = Address::generate(&env);
    let issuer = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(issuer).address();
    let v1 = env.deployer().upload_contract_wasm(VAULT_V1_WASM);
    let (pq_pk_raw, pq_sk) = ml_dsa_44::try_keygen().unwrap();
    let pq_pk = BytesN::from_array(&env, &pq_pk_raw.into_bytes());
    let (pq_pk2_raw, pq_sk2) = ml_dsa_44::try_keygen().unwrap();
    let pq_pk2 = BytesN::from_array(&env, &pq_pk2_raw.into_bytes());
    let ed_pk = BytesN::from_array(&env, &[7u8; 32]);
    let repo_hash = BytesN::from_array(&env, &[0x33u8; 32]);

    let mgr_id = env.register(
        FleetSafetyManager,
        (&admin, &sac, &v1, &Mode::MultiActor, &60u64, &vec![&env, pq_pk], &1u32, &ed_pk, &repo_hash, &false),
    );
    let mgr = FleetSafetyManagerClient::new(&env, &mgr_id);

    let xdr_b = mgr_id.to_xdr(&env);
    let mut tmp = std::vec![0u8; xdr_b.len() as usize];
    xdr_b.copy_into_slice(&mut tmp);
    let net_id: [u8; 32] = env.ledger().network_id().into();
    let mut set2_bytes = soroban_sdk::Bytes::new(&env);
    set2_bytes.extend_from_slice(&1u32.to_be_bytes());
    set2_bytes.append(&pq_pk2.clone().into());
    let pk2_hash: BytesN<32> = env.crypto().sha256(&set2_bytes).into();

    // Propose rotation at nonce=0 -> expected_nonce becomes 1
    let mut rot_msg = std::vec::Vec::new();
    rot_msg.extend_from_slice(b"DRYDOCK_ROTATE_GUARDIAN_V2");
    rot_msg.extend_from_slice(&tmp);
    rot_msg.extend_from_slice(&net_id);
    rot_msg.extend_from_slice(&0u64.to_be_bytes());
    rot_msg.extend_from_slice(&pk2_hash.to_array());
    let rot_sig = BytesN::from_array(&env, &pq_sk.try_sign(&rot_msg, &[]).unwrap());
    mgr.propose_guardian_rotation(&vec![&env, pq_pk2], &1, &0, &vec![&env, 0u32], &vec![&env, rot_sig]);

    // Wrong nonces (0 and 2) MUST be rejected with InvalidNonce (kills != -> ==)
    assert_eq!(
        mgr.try_cancel_guardian_rotation(&0, &vec![&env, 0u32], &vec![&env, BytesN::from_array(&env, &[0u8; 2420])]),
        Err(Ok(fleet_manager::ManagerError::InvalidNonce))
    );
    assert_eq!(
        mgr.try_cancel_guardian_rotation(&2, &vec![&env, 0u32], &vec![&env, BytesN::from_array(&env, &[0u8; 2420])]),
        Err(Ok(fleet_manager::ManagerError::InvalidNonce))
    );

    // Valid nonce (1) signed by WRONG guardian key (pq_sk2 instead of current pq_sk) MUST fail
    let mut bad_msg = std::vec::Vec::new();
    bad_msg.extend_from_slice(b"DRYDOCK_CANCEL_ROTATION_V2");
    bad_msg.extend_from_slice(&tmp);
    bad_msg.extend_from_slice(&net_id);
    bad_msg.extend_from_slice(&1u64.to_be_bytes());
    bad_msg.extend_from_slice(&pk2_hash.to_array());
    let bad_sig = BytesN::from_array(&env, &pq_sk2.try_sign(&bad_msg, &[]).unwrap());
    assert!(mgr.try_cancel_guardian_rotation(&1, &vec![&env, 0u32], &vec![&env, bad_sig]).is_err());
    assert_eq!(mgr.guardian_nonce(), 1);
}

#[test]
fn guardian_recovery_any_one_cancels_and_silence_executes() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| l.timestamp = 40_000);

    let admin = Address::generate(&env);
    let issuer = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(issuer).address();
    let v1 = env.deployer().upload_contract_wasm(VAULT_V1_WASM);
    let (pk0_raw, _sk0) = ml_dsa_44::try_keygen().unwrap();
    let (pk1_raw, sk1) = ml_dsa_44::try_keygen().unwrap();
    let (pk2_raw, _sk2) = ml_dsa_44::try_keygen().unwrap();
    let (new_pk_raw, new_sk) = ml_dsa_44::try_keygen().unwrap();
    let pks0 = vec![
        &env,
        BytesN::from_array(&env, &pk0_raw.into_bytes()),
        BytesN::from_array(&env, &pk1_raw.into_bytes()),
        BytesN::from_array(&env, &pk2_raw.into_bytes()),
    ];
    let new_pks = vec![&env, BytesN::from_array(&env, &new_pk_raw.into_bytes())];

    let mgr_id = env.register(
        FleetSafetyManager,
        (
            &admin,
            &sac,
            &v1,
            &Mode::MultiActor,
            &60u64,
            &pks0,
            &2u32,
            &BytesN::from_array(&env, &[7u8; 32]),
            &BytesN::from_array(&env, &[0x33u8; 32]),
            &false,
        ),
    );
    let mgr = FleetSafetyManagerClient::new(&env, &mgr_id);

    // Invalid config rejected (both 0 and > len kill || -> && and > -> <)
    assert_eq!(
        mgr.try_propose_guardian_recovery(&new_pks, &0),
        Err(Ok(fleet_manager::ManagerError::InvalidGuardianConfig))
    );
    assert_eq!(
        mgr.try_propose_guardian_recovery(&new_pks, &2),
        Err(Ok(fleet_manager::ManagerError::InvalidGuardianConfig))
    );
    assert_eq!(
        mgr.try_propose_guardian_rotation(&new_pks, &0, &0, &vec![&env, 0u32], &vec![&env, BytesN::from_array(&env, &[0u8; 2420])]),
        Err(Ok(fleet_manager::ManagerError::InvalidGuardianConfig))
    );
    assert_eq!(
        mgr.try_propose_guardian_rotation(&new_pks, &2, &0, &vec![&env, 0u32], &vec![&env, BytesN::from_array(&env, &[0u8; 2420])]),
        Err(Ok(fleet_manager::ManagerError::InvalidGuardianConfig))
    );
    assert_eq!(mgr.recovery_delay_secs(), 180);
    assert!(mgr.is_demo_recovery_delay());
    assert_eq!(
        mgr.try_execute_guardian_recovery(),
        Err(Ok(fleet_manager::ManagerError::NoPendingRecovery))
    );

    // 1. Admin proposes recovery -> long delay = 3 * 60 = 180s
    let unlock1 = mgr.propose_guardian_recovery(&new_pks, &1);
    assert_eq!(unlock1, 40_180);
    assert_eq!(
        mgr.try_execute_guardian_recovery(),
        Err(Ok(fleet_manager::ManagerError::TimelockActive))
    );

    // 2. ANY ONE guardian (guardian index 1 alone, even though threshold is 2-of-3!) cancels!
    let xdr_b = mgr_id.to_xdr(&env);
    let mut tmp = std::vec![0u8; xdr_b.len() as usize];
    xdr_b.copy_into_slice(&mut tmp);
    let net_id: [u8; 32] = env.ledger().network_id().into();
    let mut set_b = soroban_sdk::Bytes::new(&env);
    set_b.extend_from_slice(&1u32.to_be_bytes());
    set_b.append(&new_pks.get(0).unwrap().into());
    let set_hash: BytesN<32> = env.crypto().sha256(&set_b).into();

    let mut can_msg = std::vec::Vec::new();
    can_msg.extend_from_slice(b"DRYDOCK_CANCEL_RECOVERY_V2");
    can_msg.extend_from_slice(&tmp);
    can_msg.extend_from_slice(&net_id);
    can_msg.extend_from_slice(&0u64.to_be_bytes());
    can_msg.extend_from_slice(&set_hash.to_array());
    let can_sig = BytesN::from_array(&env, &sk1.try_sign(&can_msg, &[]).unwrap());
    mgr.cancel_guardian_recovery(&0, &1, &can_sig);
    assert_eq!(mgr.guardian_nonce(), 1);
    assert_eq!(
        mgr.try_execute_guardian_recovery(),
        Err(Ok(fleet_manager::ManagerError::NoPendingRecovery))
    );

    // 3. Admin re-proposes; guardians stay silent for full 180s -> executes & replaces guardian set!
    let unlock2 = mgr.propose_guardian_recovery(&new_pks, &1);
    assert_eq!(unlock2, 40_180);
    env.ledger().with_mut(|l| l.timestamp = 40_180);
    mgr.execute_guardian_recovery();
    assert_eq!(mgr.guardian_threshold(), 1);
    assert_eq!(mgr.guardian_count(), 1);

    // Replacement guardian key can now veto at nonce=1
    let mut veto_msg = std::vec::Vec::new();
    veto_msg.extend_from_slice(b"DRYDOCK_VETO_V2");
    veto_msg.extend_from_slice(&tmp);
    veto_msg.extend_from_slice(&net_id);
    veto_msg.extend_from_slice(&1u64.to_be_bytes());
    veto_msg.extend_from_slice(&v1.to_array());
    let veto_sig = BytesN::from_array(&env, &new_sk.try_sign(&veto_msg, &[]).unwrap());
    mgr.guardian_veto(&1, &vec![&env, 0u32], &vec![&env, veto_sig]);
    assert!(mgr.is_paused());
}

#[test]
fn kill_remaining_manager_mutants() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| l.timestamp = 50_000);

    let admin = Address::generate(&env);
    let actor = Address::generate(&env);
    let issuer = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(issuer).address();
    let sac_admin = token::StellarAssetClient::new(&env, &sac);
    sac_admin.mint(&actor, &10_000_000);

    let v1 = env.deployer().upload_contract_wasm(VAULT_V1_WASM);
    let v2_good = env.deployer().upload_contract_wasm(VAULT_V2_GOOD_WASM);
    let (pk_raw, _sk) = ml_dsa_44::try_keygen().unwrap();
    let pks = vec![&env, BytesN::from_array(&env, &pk_raw.into_bytes())];
    let dummy32 = BytesN::from_array(&env, &[9u8; 32]);

    // 1. Constructor recovery-delay floor clamp (0 -> 15, 5 -> 15, 6 -> 18) & PROD_MIN_RECOVERY_DELAY_SECS (7*24*3600 = 604_800)
    let m_zero = FleetSafetyManagerClient::new(
        &env,
        &env.register(FleetSafetyManager, (&admin, &sac, &v1, &Mode::MultiActor, &0u64, &pks, &1u32, &dummy32, &dummy32, &false)),
    );
    assert_eq!(m_zero.recovery_delay_secs(), 15);
    assert!(m_zero.is_demo_recovery_delay());

    let m_exact_floor = FleetSafetyManagerClient::new(
        &env,
        &env.register(FleetSafetyManager, (&admin, &sac, &v1, &Mode::MultiActor, &5u64, &pks, &1u32, &dummy32, &dummy32, &false)),
    );
    assert_eq!(m_exact_floor.recovery_delay_secs(), 15);
    assert!(m_exact_floor.is_demo_recovery_delay());

    let m_prod_minus_1 = FleetSafetyManagerClient::new(
        &env,
        &env.register(FleetSafetyManager, (&admin, &sac, &v1, &Mode::MultiActor, &201_599u64, &pks, &1u32, &dummy32, &dummy32, &false)),
    );
    assert_eq!(m_prod_minus_1.recovery_delay_secs(), 604_797);
    assert!(m_prod_minus_1.is_demo_recovery_delay());

    let m_prod_exact = FleetSafetyManagerClient::new(
        &env,
        &env.register(FleetSafetyManager, (&admin, &sac, &v1, &Mode::MultiActor, &201_600u64, &pks, &1u32, &dummy32, &dummy32, &false)),
    );
    assert_eq!(m_prod_exact.recovery_delay_secs(), 604_800);
    assert!(!m_prod_exact.is_demo_recovery_delay());

    // 2. bootstrap_canary(probe_reserve=0, canary_seed=0) MUST NOT invoke sac.transfer or canary.deposit
    m_zero.bootstrap_canary(&BytesN::from_array(&env, &[11u8; 32]), &0, &0);
    // Only the top-level admin auth for bootstrap_canary — zero sub-invocations (kills > 0 -> >= 0 on both)
    assert_eq!(env.auths().len(), 1);
    assert_eq!(env.auths()[0].1.sub_invocations.len(), 0);

    // 3. Exact-balance amount_2 == actor_bal MUST succeed (kills actor_bal < amount_2 -> <=)
    m_zero.stage_canary(&v2_good);
    let exact_res = m_zero.probe_multi_actor(&actor, &2_000_000, &10_000_000);
    assert!(exact_res.passed);

    // 4. Downgrade candidate returning version() == 1 (< 2) MUST fail with FAIL_VERSION_NOT_HIGHER (kills v < 2 -> v > 2)
    let m_downgrade = FleetSafetyManagerClient::new(
        &env,
        &env.register(FleetSafetyManager, (&admin, &sac, &v2_good, &Mode::MultiActor, &15u64, &pks, &1u32, &dummy32, &dummy32, &false)),
    );
    m_downgrade.bootstrap_canary(&BytesN::from_array(&env, &[12u8; 32]), &0, &0);
    m_downgrade.stage_canary(&v1);
    let dg_res = m_downgrade.probe_multi_actor(&actor, &2_000_000, &2_000_000);
    assert!(!dg_res.passed);
    assert_eq!(dg_res.failure_code, FAIL_VERSION_NOT_HIGHER);
}
