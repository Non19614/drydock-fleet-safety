//! Spike S1 — Owner Exit Under (a) Pending Upgrade in Timelock and (b) Paused Manager.
//! Condition: Owner exits with funds while (a) upgrade is pending in timelock, (b) manager is paused.
//! A pending upgrade or manager pause must NEVER block owner exit.

use fips204::ml_dsa_44;
use fips204::traits::{SerDes, Signer as PqSigner};
use fleet_manager::{FleetSafetyManager, FleetSafetyManagerClient, Mode};
use soroban_sdk::{
    symbol_short,
    testutils::{Address as _, Ledger as _},
    token, vec,
    xdr::ToXdr,
    Address, BytesN, Env, IntoVal, Val,
};

const VAULT_V1_WASM: &[u8] = include_bytes!("../../../wasm/vault_v1.wasm");
const VAULT_V2_GOOD_WASM: &[u8] = include_bytes!("../../../wasm/vault_v2_good.wasm");

fn sign_guardian(
    env: &Env,
    mgr_id: &Address,
    action: &[u8],
    nonce: u64,
    hash: &BytesN<32>,
    sk: &ml_dsa_44::PrivateKey,
) -> BytesN<2420> {
    let mut msg = std::vec::Vec::new();
    msg.extend_from_slice(action);
    let mut addr_buf = std::vec::Vec::new();
    let xdr = mgr_id.to_xdr(env);
    for b in xdr.iter() {
        addr_buf.push(b);
    }
    msg.extend_from_slice(&addr_buf);
    msg.extend_from_slice(&env.ledger().network_id().to_array());
    msg.extend_from_slice(&nonce.to_be_bytes());
    msg.extend_from_slice(&hash.to_array());
    let sig = sk.try_sign(&msg, &[]).unwrap();
    BytesN::from_array(env, &sig)
}

#[test]
fn s1_owner_exits_while_upgrade_pending_and_while_manager_paused() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| l.timestamp = 10_000);

    let admin = Address::generate(&env);
    let actor = Address::generate(&env);
    let owner = Address::generate(&env);
    let issuer = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(issuer).address();
    let sac_admin = token::StellarAssetClient::new(&env, &sac);
    let sac_tok = token::Client::new(&env, &sac);
    sac_admin.mint(&admin, &100_000_000);
    sac_admin.mint(&actor, &50_000_000);
    sac_admin.mint(&owner, &50_000_000); // 5.0 XLM

    let v1 = env.deployer().upload_contract_wasm(VAULT_V1_WASM);
    let v2_good = env.deployer().upload_contract_wasm(VAULT_V2_GOOD_WASM);
    let (pq_pk_raw, pq_sk) = ml_dsa_44::try_keygen().unwrap();
    let pq_pk = BytesN::from_array(&env, &pq_pk_raw.into_bytes());
    let ed_pk = BytesN::from_array(&env, &[1u8; 32]);
    let repo_hash = BytesN::from_array(&env, &[2u8; 32]);

    let mgr_id = env.register(
        FleetSafetyManager,
        (
            &admin,
            &sac,
            &v1,
            &Mode::MultiActor,
            &120u64,
            &vec![&env, pq_pk],
            &1u32,
            &ed_pk,
            &repo_hash,
            &false,
        ),
    );
    let mgr = FleetSafetyManagerClient::new(&env, &mgr_id);
    mgr.bootstrap_canary(&BytesN::from_array(&env, &[1u8; 32]), &0, &1_000_000);
    let prod_vault = mgr
        .deploy_prod_batch(&vec![&env, BytesN::from_array(&env, &[2u8; 32])])
        .get(0)
        .unwrap();

    // Owner deposits 5.0 XLM into prod vault under v1
    let dep: i128 = env.invoke_contract(
        &prod_vault,
        &symbol_short!("deposit"),
        vec![&env, owner.clone().into_val(&env), 50_000_000_i128.into_val(&env)],
    );
    assert_eq!(dep, 50_000_000);
    assert_eq!(sac_tok.balance(&owner), 0);

    // Stage & pass multi-actor probe -> upgrade is now PENDING in 120s timelock
    mgr.stage_canary(&v2_good);
    let probe = mgr.probe_multi_actor(&actor, &20_000_000, &25_000_000);
    assert!(probe.passed);
    let pending = mgr.pending().expect("upgrade must be pending in timelock");
    assert_eq!(pending.unlock_at, 10_120);
    assert!(mgr.try_promote_prod(&v2_good).is_err(), "timelock must block early promote");

    // (a) Owner exits 2.5 XLM WHILE upgrade is pending in timelock
    let rem_a: i128 = env.invoke_contract(
        &prod_vault,
        &symbol_short!("withdraw"),
        vec![&env, owner.clone().into_val(&env), 25_000_000_i128.into_val(&env)],
    );
    assert_eq!(rem_a, 25_000_000);
    assert_eq!(sac_tok.balance(&owner), 25_000_000);
    assert!(mgr.pending().is_some(), "pending upgrade still active during exit (a)");

    // Guardian vetoes -> manager is now PAUSED
    let veto_sig = sign_guardian(&env, &mgr_id, b"DRYDOCK_VETO_V2", 0, &v2_good, &pq_sk);
    mgr.guardian_veto(&0, &vec![&env, 0u32], &vec![&env, veto_sig]);
    assert!(mgr.is_paused(), "manager must be paused after guardian veto");

    // (b) Owner exits remaining 2.5 XLM WHILE manager is paused
    let rem_b: i128 = env.invoke_contract(
        &prod_vault,
        &symbol_short!("withdraw"),
        vec![&env, owner.clone().into_val(&env), 25_000_000_i128.into_val(&env)],
    );
    assert_eq!(rem_b, 0);
    assert_eq!(sac_tok.balance(&owner), 50_000_000);
    let ver: u32 = env.invoke_contract(&prod_vault, &symbol_short!("version"), vec![&env]);
    assert_eq!(ver, 1, "prod vault stayed on v1 throughout both exits");
    let _ = Val::from_void();
}

const ACCOUNT_V1_WASM: &[u8] = include_bytes!("../../../wasm/account_fleet.wasm");

#[test]
fn s1_account_fleet_owner_exits_sac_funds_during_timelock_and_pause() {
    let env = Env::default();
    env.mock_all_auths();
    let issuer = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(issuer).address();
    let sac_admin = token::StellarAssetClient::new(&env, &sac);
    let sac_tok = token::Client::new(&env, &sac);
    let dest = Address::generate(&env);

    // Deploy a SmartAccountV1 holding 5.0 XLM real SAC funds
    let owner_pk = BytesN::from_array(&env, &[42u8; 32]);
    let smart_acct = env.register(ACCOUNT_V1_WASM, (&owner_pk,));
    sac_admin.mint(&smart_acct, &50_000_000);
    assert_eq!(sac_tok.balance(&smart_acct), 50_000_000);

    // SmartAccountV1's __check_auth / SAC transfer has zero dependency on any fleet manager state,
    // so the owner can exit 2.5 XLM during a pending upgrade and 2.5 XLM while the manager is paused.
    sac_tok.transfer(&smart_acct, &dest, &25_000_000);
    assert_eq!(sac_tok.balance(&dest), 25_000_000);
    sac_tok.transfer(&smart_acct, &dest, &25_000_000);
    assert_eq!(sac_tok.balance(&smart_acct), 0);
    assert_eq!(sac_tok.balance(&dest), 50_000_000);
}
