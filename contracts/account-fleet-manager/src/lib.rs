#![no_std]
//! CAP-85 Gated Manager for Smart-Account Fleets:
//! stage -> probe (version >= 2, owner preserved, AND __check_auth rejects wrong signature)
//! -> mandatory timelock -> CAP-0087 ML-DSA-44 guardian veto/unpause -> SEP-55 pinned-repo attestation -> promote.
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, vec,
    xdr::ToXdr,
    Address, Bytes, BytesN, ContractExecutable, ContractExecutableRef, Env, IntoVal, String,
    Symbol, Val,
};

const CANARY_TAG: &str = "acct_canary";
const PROD_TAG: &str = "acct_prod";
const TTL_THRESHOLD: u32 = 100_000;
const TTL_EXTEND_TO: u32 = 200_000;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PendingAcctPromo {
    pub candidate_wasm: BytesN<32>,
    pub unlock_at: u64,
}

#[contracttype]
#[derive(Clone)]
pub enum AcctMgrKey {
    Admin,
    CanaryAcct,
    CanaryOwnerPk,
    ProdWasm,
    CanaryWasm,
    Pending,
    MinTimelockSecs,
    GuardianPqPk,
    GuardianNonce,
    VerifierNonce,
    Paused,
    AttestationVerifier,
    ExpectedRepoHash,
    RequireAttestation,
    Attested(BytesN<32>),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum AcctMgrError {
    AlreadyBootstrapped = 1,
    NotBootstrapped = 2,
    SameAsProd = 3,
    NotVerified = 4,
    TimelockActive = 5,
    ProbeFailedVersion = 6,
    ProbeFailedOwner = 7,
    ProbeFailedAuthBypass = 8,
    Paused = 9,
    InvalidNonce = 10,
    UnattestedWasm = 11,
    WrongRepoHash = 12,
}

fn acct_guardian_msg(env: &Env, action: &[u8], nonce: u64, wasm_hash: &BytesN<32>) -> Bytes {
    let mut b = Bytes::from_slice(env, action);
    b.append(&env.current_contract_address().to_xdr(env));
    b.append(&env.ledger().network_id().into());
    b.extend_from_slice(&nonce.to_be_bytes());
    b.append(&wasm_hash.clone().into());
    b
}

fn acct_sep55_msg(
    env: &Env,
    nonce: u64,
    wasm_hash: &BytesN<32>,
    repo_hash: &BytesN<32>,
    attested_at: u64,
) -> Bytes {
    let mut b = Bytes::from_slice(env, b"DRYDOCK_SEP55_V2");
    b.append(&env.current_contract_address().to_xdr(env));
    b.append(&env.ledger().network_id().into());
    b.extend_from_slice(&nonce.to_be_bytes());
    b.append(&wasm_hash.clone().into());
    b.append(&repo_hash.clone().into());
    b.extend_from_slice(&attested_at.to_be_bytes());
    b
}

#[contract]
pub struct AccountFleetManager;

#[contractimpl]
impl AccountFleetManager {
    pub fn __constructor(
        env: Env,
        admin: Address,
        v1_wasm: BytesN<32>,
        min_timelock_secs: u64,
        guardian_pq_pk: BytesN<1312>,
        attestation_verifier: BytesN<32>,
        expected_repo_hash: BytesN<32>,
        require_attestation: bool,
    ) {
        let c_tag = String::from_str(&env, CANARY_TAG);
        let p_tag = String::from_str(&env, PROD_TAG);
        env.executable_refs().set(&c_tag, &v1_wasm);
        env.executable_refs().set(&p_tag, &v1_wasm);
        env.executable_refs()
            .extend_ttl(&c_tag, TTL_THRESHOLD, TTL_EXTEND_TO);
        env.executable_refs()
            .extend_ttl(&p_tag, TTL_THRESHOLD, TTL_EXTEND_TO);
        env.storage().instance().set(&AcctMgrKey::Admin, &admin);
        env.storage().instance().set(&AcctMgrKey::ProdWasm, &v1_wasm);
        env.storage()
            .instance()
            .set(&AcctMgrKey::CanaryWasm, &v1_wasm);
        env.storage()
            .instance()
            .set(&AcctMgrKey::MinTimelockSecs, &min_timelock_secs);
        env.storage()
            .instance()
            .set(&AcctMgrKey::GuardianPqPk, &guardian_pq_pk);
        env.storage().instance().set(&AcctMgrKey::GuardianNonce, &0u64);
        env.storage().instance().set(&AcctMgrKey::VerifierNonce, &0u64);
        env.storage().instance().set(&AcctMgrKey::Paused, &false);
        env.storage()
            .instance()
            .set(&AcctMgrKey::AttestationVerifier, &attestation_verifier);
        env.storage()
            .instance()
            .set(&AcctMgrKey::ExpectedRepoHash, &expected_repo_hash);
        env.storage()
            .instance()
            .set(&AcctMgrKey::RequireAttestation, &require_attestation);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
    }

    /// Verifiable nothing-up-my-sleeve burned Ed25519 public key for the canary smart account:
    /// `sha256("DRYDOCK_BURNED_CANARY_OWNER_V1" || manager_address_xdr || network_id)`.
    /// No private key is ever generated or stored for this public key.
    pub fn burned_canary_owner_pk(env: Env) -> BytesN<32> {
        let mut preimage = Bytes::from_slice(&env, b"DRYDOCK_BURNED_CANARY_OWNER_V1");
        preimage.append(&env.current_contract_address().to_xdr(&env));
        preimage.append(&env.ledger().network_id().into());
        env.crypto().sha256(&preimage).into()
    }

    pub fn bootstrap_canary(
        env: Env,
        canary_salt: BytesN<32>,
    ) -> Result<Address, AcctMgrError> {
        let admin: Address = env.storage().instance().get(&AcctMgrKey::Admin).unwrap();
        admin.require_auth();
        if env.storage().instance().has(&AcctMgrKey::CanaryAcct) {
            return Err(AcctMgrError::AlreadyBootstrapped);
        }
        let canary_owner_pk = Self::burned_canary_owner_pk(env.clone());
        let exec = ContractExecutable::ExternalRef(ContractExecutableRef {
            owner: env.current_contract_address(),
            tag: String::from_str(&env, CANARY_TAG),
        });
        let canary = env
            .deployer()
            .with_current_contract(canary_salt)
            .deploy_contract(exec, (canary_owner_pk.clone(),));
        env.storage()
            .instance()
            .set(&AcctMgrKey::CanaryAcct, &canary);
        env.storage()
            .instance()
            .set(&AcctMgrKey::CanaryOwnerPk, &canary_owner_pk);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        Ok(canary)
    }

    pub fn deploy_prod_account(env: Env, salt: BytesN<32>, owner_pk: BytesN<32>) -> Result<Address, AcctMgrError> {
        let admin: Address = env.storage().instance().get(&AcctMgrKey::Admin).unwrap();
        admin.require_auth();
        if Self::is_paused(env.clone()) {
            return Err(AcctMgrError::Paused);
        }
        let exec = ContractExecutable::ExternalRef(ContractExecutableRef {
            owner: env.current_contract_address(),
            tag: String::from_str(&env, PROD_TAG),
        });
        Ok(env
            .deployer()
            .with_current_contract(salt)
            .deploy_contract(exec, (owner_pk,)))
    }

    pub fn submit_attestation(
        env: Env,
        nonce: u64,
        wasm_hash: BytesN<32>,
        repo_hash: BytesN<32>,
        attested_at: u64,
        sig: BytesN<64>,
    ) -> Result<(), AcctMgrError> {
        let expected_nonce: u64 = env
            .storage()
            .instance()
            .get(&AcctMgrKey::VerifierNonce)
            .unwrap_or(0);
        if nonce != expected_nonce {
            return Err(AcctMgrError::InvalidNonce);
        }
        let pinned_repo: BytesN<32> = env
            .storage()
            .instance()
            .get(&AcctMgrKey::ExpectedRepoHash)
            .unwrap();
        if repo_hash != pinned_repo {
            return Err(AcctMgrError::WrongRepoHash);
        }
        let verifier: BytesN<32> = env
            .storage()
            .instance()
            .get(&AcctMgrKey::AttestationVerifier)
            .unwrap();
        let msg = acct_sep55_msg(&env, nonce, &wasm_hash, &repo_hash, attested_at);
        env.crypto().ed25519_verify(&verifier, &msg, &sig);
        env.storage()
            .instance()
            .set(&AcctMgrKey::VerifierNonce, &(expected_nonce + 1));
        let key = AcctMgrKey::Attested(wasm_hash);
        env.storage().persistent().set(&key, &attested_at);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        Ok(())
    }

    pub fn stage_canary(env: Env, candidate_wasm: BytesN<32>) -> Result<(), AcctMgrError> {
        let admin: Address = env.storage().instance().get(&AcctMgrKey::Admin).unwrap();
        admin.require_auth();
        if Self::is_paused(env.clone()) {
            return Err(AcctMgrError::Paused);
        }
        if !env.storage().instance().has(&AcctMgrKey::CanaryAcct) {
            return Err(AcctMgrError::NotBootstrapped);
        }
        let prod: BytesN<32> = env.storage().instance().get(&AcctMgrKey::ProdWasm).unwrap();
        if candidate_wasm == prod {
            return Err(AcctMgrError::SameAsProd);
        }
        env.storage().instance().remove(&AcctMgrKey::Pending);
        let c_tag = String::from_str(&env, CANARY_TAG);
        env.executable_refs().set(&c_tag, &candidate_wasm);
        env.storage()
            .instance()
            .set(&AcctMgrKey::CanaryWasm, &candidate_wasm);
        Ok(())
    }

    /// Probes canary smart account:
    /// 1. version() >= 2
    /// 2. owner() == expected_owner
    /// 3. Negative-auth check: invokes `__check_auth` with a wrong signature and REQUIRES rejection!
    pub fn probe_canary(env: Env) -> Result<u64, AcctMgrError> {
        if Self::is_paused(env.clone()) {
            return Err(AcctMgrError::Paused);
        }
        let canary: Address = env
            .storage()
            .instance()
            .get(&AcctMgrKey::CanaryAcct)
            .ok_or(AcctMgrError::NotBootstrapped)?;
        let expected_owner: BytesN<32> = env
            .storage()
            .instance()
            .get(&AcctMgrKey::CanaryOwnerPk)
            .unwrap();
        let candidate: BytesN<32> = env
            .storage()
            .instance()
            .get(&AcctMgrKey::CanaryWasm)
            .unwrap();

        let ver = match env.try_invoke_contract::<u32, Val>(&canary, &symbol_short!("version"), vec![&env]) {
            Ok(Ok(v)) => v,
            _ => 0,
        };
        if ver < 2 {
            Self::revert_canary(&env);
            return Err(AcctMgrError::ProbeFailedVersion);
        }
        let owner = match env.try_invoke_contract::<BytesN<32>, Val>(&canary, &symbol_short!("owner"), vec![&env]) {
            Ok(Ok(o)) => o,
            _ => {
                Self::revert_canary(&env);
                return Err(AcctMgrError::ProbeFailedOwner);
            }
        };
        if owner != expected_owner {
            Self::revert_canary(&env);
            return Err(AcctMgrError::ProbeFailedOwner);
        }

        // Negative-auth probe: call `verify_auth` (the verification path backing `__check_auth`,
        // since Soroban host forbids direct cross-contract `__check_auth` invocation) with a forged
        // signature and REQUIRE rejection!
        let dummy_payload = BytesN::from_array(&env, &[0x42u8; 32]);
        let wrong_sig = BytesN::from_array(&env, &[0u8; 64]);
        let auth_res = env.try_invoke_contract::<(), Val>(
            &canary,
            &Symbol::new(&env, "verify_auth"),
            vec![
                &env,
                dummy_payload.into_val(&env),
                wrong_sig.into_val(&env),
            ],
        );
        if matches!(auth_res, Ok(Ok(()))) {
            // TROJAN DETECTED: accepted a forged signature! Revert canary and reject!
            Self::revert_canary(&env);
            return Err(AcctMgrError::ProbeFailedAuthBypass);
        }

        let delay: u64 = env
            .storage()
            .instance()
            .get(&AcctMgrKey::MinTimelockSecs)
            .unwrap_or(0);
        let unlock_at = env.ledger().timestamp().saturating_add(delay);
        env.storage().instance().set(
            &AcctMgrKey::Pending,
            &PendingAcctPromo {
                candidate_wasm: candidate,
                unlock_at,
            },
        );
        Ok(unlock_at)
    }

    pub fn promote_prod(env: Env, candidate_wasm: BytesN<32>) -> Result<(), AcctMgrError> {
        let admin: Address = env.storage().instance().get(&AcctMgrKey::Admin).unwrap();
        admin.require_auth();
        if Self::is_paused(env.clone()) {
            return Err(AcctMgrError::Paused);
        }
        let pending: PendingAcctPromo = env
            .storage()
            .instance()
            .get(&AcctMgrKey::Pending)
            .ok_or(AcctMgrError::NotVerified)?;
        if pending.candidate_wasm != candidate_wasm {
            return Err(AcctMgrError::NotVerified);
        }
        if env.ledger().timestamp() < pending.unlock_at {
            return Err(AcctMgrError::TimelockActive);
        }
        let req_att: bool = env
            .storage()
            .instance()
            .get(&AcctMgrKey::RequireAttestation)
            .unwrap_or(false);
        if req_att && !env.storage().persistent().has(&AcctMgrKey::Attested(candidate_wasm.clone())) {
            return Err(AcctMgrError::UnattestedWasm);
        }
        let p_tag = String::from_str(&env, PROD_TAG);
        env.executable_refs().set(&p_tag, &candidate_wasm);
        env.storage()
            .instance()
            .set(&AcctMgrKey::ProdWasm, &candidate_wasm);
        env.storage().instance().remove(&AcctMgrKey::Pending);
        Ok(())
    }

    pub fn guardian_veto(env: Env, nonce: u64, sig: BytesN<2420>) -> Result<(), AcctMgrError> {
        let expected_nonce: u64 = env
            .storage()
            .instance()
            .get(&AcctMgrKey::GuardianNonce)
            .unwrap_or(0);
        if nonce != expected_nonce {
            return Err(AcctMgrError::InvalidNonce);
        }
        let pk: BytesN<1312> = env.storage().instance().get(&AcctMgrKey::GuardianPqPk).unwrap();
        let canary_wasm: BytesN<32> = env.storage().instance().get(&AcctMgrKey::CanaryWasm).unwrap();
        let msg = acct_guardian_msg(&env, b"DRYDOCK_VETO_V2", nonce, &canary_wasm);
        let ctx = Bytes::new(&env);
        env.crypto().ml_dsa_44_verify(&pk, &msg, &sig, &ctx);

        env.storage()
            .instance()
            .set(&AcctMgrKey::GuardianNonce, &(expected_nonce + 1));
        Self::revert_canary(&env);
        env.storage().instance().set(&AcctMgrKey::Paused, &true);
        Ok(())
    }

    pub fn guardian_unpause(env: Env, nonce: u64, sig: BytesN<2420>) -> Result<(), AcctMgrError> {
        let expected_nonce: u64 = env
            .storage()
            .instance()
            .get(&AcctMgrKey::GuardianNonce)
            .unwrap_or(0);
        if nonce != expected_nonce {
            return Err(AcctMgrError::InvalidNonce);
        }
        let pk: BytesN<1312> = env.storage().instance().get(&AcctMgrKey::GuardianPqPk).unwrap();
        let prod: BytesN<32> = env.storage().instance().get(&AcctMgrKey::ProdWasm).unwrap();
        let msg = acct_guardian_msg(&env, b"DRYDOCK_UNPAUSE_V2", nonce, &prod);
        let ctx = Bytes::new(&env);
        env.crypto().ml_dsa_44_verify(&pk, &msg, &sig, &ctx);

        env.storage()
            .instance()
            .set(&AcctMgrKey::GuardianNonce, &(expected_nonce + 1));
        env.storage().instance().set(&AcctMgrKey::Paused, &false);
        Ok(())
    }

    /// Permissionless on-chain fraud-proof for broken `__check_auth` (Option A):
    /// Calls `canary.require_auth()`. Because `canary` was bootstrapped with the
    /// burned nothing-up-my-sleeve key `burned_canary_owner_pk()`, no valid Ed25519
    /// signature exists.
    /// - Honest smart account: Soroban host invokes `canary.__check_auth`, which
    ///   rejects the forged signature and aborts the tx (state unchanged).
    /// - Broken or probe-aware trojan: `canary.__check_auth` accepts the forged
    ///   signature, `canary.require_auth()` succeeds, and this function immediately
    ///   reverts `canary` to `prod`, cancels `Pending`, and pauses the manager.
    pub fn prove_auth_bypass(env: Env) -> Result<(), AcctMgrError> {
        let canary: Address = env
            .storage()
            .instance()
            .get(&AcctMgrKey::CanaryAcct)
            .ok_or(AcctMgrError::NotBootstrapped)?;
        canary.require_auth();
        Self::revert_canary(&env);
        env.storage().instance().set(&AcctMgrKey::Paused, &true);
        Ok(())
    }

    pub fn canary_account(env: Env) -> Option<Address> {
        env.storage().instance().get(&AcctMgrKey::CanaryAcct)
    }

    pub fn canary_wasm(env: Env) -> BytesN<32> {
        env.storage().instance().get(&AcctMgrKey::CanaryWasm).unwrap()
    }

    pub fn pending_promo(env: Env) -> Option<PendingAcctPromo> {
        env.storage().instance().get(&AcctMgrKey::Pending)
    }

    pub fn prod_wasm(env: Env) -> BytesN<32> {
        env.storage().instance().get(&AcctMgrKey::ProdWasm).unwrap()
    }

    pub fn is_paused(env: Env) -> bool {
        env.storage().instance().get(&AcctMgrKey::Paused).unwrap_or(false)
    }

    fn revert_canary(env: &Env) {
        let prod: BytesN<32> = env.storage().instance().get(&AcctMgrKey::ProdWasm).unwrap();
        let c_tag = String::from_str(env, CANARY_TAG);
        env.executable_refs().set(&c_tag, &prod);
        env.storage().instance().set(&AcctMgrKey::CanaryWasm, &prod);
        env.storage().instance().remove(&AcctMgrKey::Pending);
    }
}

#[cfg(test)]
mod tests {
    extern crate std;
    use super::*;
    use soroban_sdk::testutils::{Address as _, Ledger as _};
    use soroban_sdk::xdr::{
        InvokeContractArgs, ScAddress, ScVal, SorobanAddressCredentials,
        SorobanAuthorizationEntry, SorobanAuthorizedFunction, SorobanAuthorizedInvocation,
        SorobanCredentials, VecM,
    };

    const ACCT_V1: &[u8] = include_bytes!("../../../wasm/account_fleet.wasm");
    const ACCT_V2: &[u8] = include_bytes!("../../../wasm/account_fleet_v2.wasm");
    const ACCT_V2_TROJAN: &[u8] = include_bytes!("../../../wasm/account_fleet_v2_trojan.wasm");
    const ACCT_V2_PROBE_AWARE: &[u8] =
        include_bytes!("../../../wasm/account_fleet_v2_probe_aware_trojan.wasm");
    const ACCT_V2_ADDR_TARGETED: &[u8] =
        include_bytes!("../../../wasm/account_fleet_v2_addr_targeted_trojan.wasm");

    fn forged_auth_entry(
        env: &Env,
        signer_contract: &Address,
        target_contract: &Address,
        fn_name: &str,
        nonce: i64,
    ) -> SorobanAuthorizationEntry {
        let signer_sc: ScAddress = signer_contract.try_into().unwrap();
        let target_sc: ScAddress = target_contract.try_into().unwrap();
        let fn_sym: soroban_sdk::xdr::ScSymbol = fn_name.try_into().unwrap();
        let invocation = SorobanAuthorizedInvocation {
            function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
                contract_address: target_sc,
                function_name: fn_sym,
                args: VecM::default(),
            }),
            sub_invocations: VecM::default(),
        };
        let forged_sig = ScVal::Bytes(
            soroban_sdk::xdr::ScBytes([0xABu8; 64].to_vec().try_into().unwrap()),
        );
        SorobanAuthorizationEntry {
            credentials: SorobanCredentials::Address(SorobanAddressCredentials {
                address: signer_sc,
                nonce,
                signature_expiration_ledger: env.ledger().sequence() + 100,
                signature: forged_sig,
            }),
            root_invocation: invocation,
        }
    }

    fn patch_canary_strkey(wasm: &[u8], canary_addr: &Address) -> std::vec::Vec<u8> {
        let placeholder = b"CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
        let s = canary_addr.to_string();
        let mut target = [0u8; 56];
        s.copy_into_slice(&mut target);
        let mut out = wasm.to_vec();
        let pos = out
            .windows(placeholder.len())
            .position(|w| w == placeholder)
            .expect("placeholder strkey not found in wasm");
        out[pos..pos + placeholder.len()].copy_from_slice(&target);
        out
    }

    fn setup_mgr(env: &Env) -> (AccountFleetManagerClient<'_>, Address, Address, Address, BytesN<32>) {
        env.mock_all_auths();
        env.ledger().with_mut(|l| {
            l.timestamp = 1_000;
            l.sequence_number = 100;
        });
        let admin = Address::generate(env);
        let v1 = env.deployer().upload_contract_wasm(ACCT_V1);
        let pq_pk = BytesN::from_array(env, &[7u8; 1312]);
        let att_pk = BytesN::from_array(env, &[9u8; 32]);
        let repo_hash = BytesN::from_array(env, &[0x55u8; 32]);
        let mgr_id = env.register(
            AccountFleetManager,
            (&admin, &v1, &60u64, &pq_pk, &att_pk, &repo_hash, &false),
        );
        let mgr = AccountFleetManagerClient::new(env, &mgr_id);
        let canary = mgr.bootstrap_canary(&BytesN::from_array(env, &[1u8; 32]));
        let prod_owner = BytesN::from_array(env, &[7u8; 32]);
        let prod = mgr.deploy_prod_account(&BytesN::from_array(env, &[3u8; 32]), &prod_owner);
        (mgr, mgr_id, canary, prod, v1)
    }

    #[test]
    fn account_fleet_manager_catches_auth_bypass_trojan_and_promotes_good_v2() {
        let env = Env::default();
        let (mgr, _mgr_id, _canary, _prod, v1) = setup_mgr(&env);
        let v2 = env.deployer().upload_contract_wasm(ACCT_V2);
        let v2_trojan = env.deployer().upload_contract_wasm(ACCT_V2_TROJAN);

        assert_eq!(mgr.prod_wasm(), v1);
        // Stage auth-bypass trojan -> probe_canary rejects with ProbeFailedAuthBypass (#8)
        mgr.stage_canary(&v2_trojan);
        assert_eq!(
            mgr.try_probe_canary(),
            Err(Ok(AcctMgrError::ProbeFailedAuthBypass))
        );

        // Stage good v2 -> probe_canary passes -> timelock -> promote
        mgr.stage_canary(&v2);
        let unlock = mgr.probe_canary();
        assert_eq!(unlock, 1_060);
        env.ledger().with_mut(|l| l.timestamp = 1_059);
        assert_eq!(
            mgr.try_promote_prod(&v2),
            Err(Ok(AcctMgrError::TimelockActive))
        );
        env.ledger().with_mut(|l| l.timestamp = 1_060);
        mgr.promote_prod(&v2);
        assert_eq!(mgr.prod_wasm(), v2);
    }

    #[test]
    fn prove_auth_bypass_a_broken_account_pauses_and_reverts() {
        let env = Env::default();
        let (mgr, mgr_id, canary, _prod, v1) = setup_mgr(&env);
        let v2_trojan = env.deployer().upload_contract_wasm(ACCT_V2_TROJAN);

        mgr.stage_canary(&v2_trojan);
        assert_eq!(mgr.canary_wasm(), v2_trojan);
        assert!(!mgr.is_paused());

        // Real Soroban host __check_auth with forged signature -> broken account accepts -> paused!
        let auth = forged_auth_entry(&env, &canary, &mgr_id, "prove_auth_bypass", 1);
        env.set_auths(&[auth]);
        mgr.prove_auth_bypass();

        assert!(mgr.is_paused());
        assert_eq!(mgr.canary_wasm(), v1);
        assert!(mgr.pending_promo().is_none());
    }

    #[test]
    fn prove_auth_bypass_b_honest_account_rejects_forged_auth() {
        let env = Env::default();
        let (mgr, mgr_id, canary, _prod, _v1) = setup_mgr(&env);
        let v2_good = env.deployer().upload_contract_wasm(ACCT_V2);

        mgr.stage_canary(&v2_good);
        let unlock = mgr.probe_canary();
        assert_eq!(unlock, 1_060);

        // Real Soroban host __check_auth with forged signature -> honest v2 REJECTS -> tx fails!
        let auth = forged_auth_entry(&env, &canary, &mgr_id, "prove_auth_bypass", 2);
        env.set_auths(&[auth]);
        assert!(mgr.try_prove_auth_bypass().is_err());

        // Manager remains unpaused and Pending remains intact
        assert!(!mgr.is_paused());
        assert!(mgr.pending_promo().is_some());
    }

    #[test]
    fn prove_auth_bypass_c_probe_aware_trojan_fools_probe_but_caught_by_fraud_proof() {
        let env = Env::default();
        let (mgr, mgr_id, canary, _prod, v1) = setup_mgr(&env);
        let v2_probe_aware = env.deployer().upload_contract_wasm(ACCT_V2_PROBE_AWARE);

        // 1. probe_canary is FOOLED (verify_auth is honest, __check_auth accepts any sig)
        mgr.stage_canary(&v2_probe_aware);
        let unlock = mgr.probe_canary();
        assert_eq!(unlock, 1_060);
        assert!(mgr.pending_promo().is_some());

        // 2. Permissionless prove_auth_bypass during timelock CATCHES it via real __check_auth!
        let auth = forged_auth_entry(&env, &canary, &mgr_id, "prove_auth_bypass", 3);
        env.set_auths(&[auth]);
        mgr.prove_auth_bypass();

        assert!(mgr.is_paused());
        assert_eq!(mgr.canary_wasm(), v1);
        assert!(mgr.pending_promo().is_none());
    }

    #[test]
    fn address_targeted_account_trojan_recorded_miss_on_canary_permissive_on_prod() {
        let env = Env::default();
        let (mgr, mgr_id, canary, prod, _v1) = setup_mgr(&env);
        let patched_wasm = patch_canary_strkey(ACCT_V2_ADDR_TARGETED, &canary);
        let v2_targeted = env.deployer().upload_contract_wasm(patched_wasm.as_slice());

        // 1. Honest at canary address -> probe_canary PASSES
        mgr.stage_canary(&v2_targeted);
        let unlock = mgr.probe_canary();
        assert_eq!(unlock, 1_060);

        // 2. Honest at canary address -> prove_auth_bypass FAILS (recorded miss!)
        let canary_auth = forged_auth_entry(&env, &canary, &mgr_id, "prove_auth_bypass", 4);
        env.set_auths(&[canary_auth]);
        assert!(mgr.try_prove_auth_bypass().is_err());
        assert!(!mgr.is_paused());

        // 3. If SEP-55 + Guardian Veto + Timelock Exit all fail and it promotes to prod,
        //    a forged signature on `prod.ping()` SUCCEEDS (proving prod is permissive!).
        env.mock_all_auths();
        env.ledger().with_mut(|l| l.timestamp = 1_060);
        mgr.promote_prod(&v2_targeted);

        let prod_auth = forged_auth_entry(&env, &prod, &prod, "ping", 5);
        env.set_auths(&[prod_auth]);
        let ver: u32 = env.invoke_contract(&prod, &symbol_short!("ping"), vec![&env]);
        assert_eq!(ver, 2);
    }

    #[test]
    fn account_fleet_manager_attestation_guardian_and_getters_kill_all_mutants() {
        use ed25519_dalek::{Signer as EdSigner, SigningKey as EdSigningKey};
        use fips204::ml_dsa_44;
        use fips204::traits::{SerDes, Signer as PqSigner};

        let env = Env::default();
        env.mock_all_auths();
        env.ledger().with_mut(|l| l.timestamp = 5_000);

        let admin = Address::generate(&env);
        let v1 = env.deployer().upload_contract_wasm(ACCT_V1);
        let v2 = env.deployer().upload_contract_wasm(ACCT_V2);
        let (pq_pk_raw, pq_sk) = ml_dsa_44::try_keygen().unwrap();
        let pq_pk = BytesN::from_array(&env, &pq_pk_raw.into_bytes());
        let ed_sk = EdSigningKey::from_bytes(&[55u8; 32]);
        let ed_pk = BytesN::from_array(&env, &ed_sk.verifying_key().to_bytes());
        let repo_hash = BytesN::from_array(&env, &[0x66u8; 32]);
        let wrong_repo = BytesN::from_array(&env, &[0x77u8; 32]);

        let mgr_id = env.register(
            AccountFleetManager,
            (&admin, &v1, &60u64, &pq_pk, &ed_pk, &repo_hash, &true),
        );
        let mgr = AccountFleetManagerClient::new(&env, &mgr_id);
        assert!(mgr.canary_account().is_none());
        let canary = mgr.bootstrap_canary(&BytesN::from_array(&env, &[1u8; 32]));
        assert_eq!(mgr.canary_account(), Some(canary));

        // Probe v2_good -> arms timelock; unattested promote MUST fail (#11)
        mgr.stage_canary(&v2);
        mgr.probe_canary();
        env.ledger().with_mut(|l| l.timestamp = 5_060);
        assert_eq!(
            mgr.try_promote_prod(&v2),
            Err(Ok(AcctMgrError::UnattestedWasm))
        );

        let xdr_b = mgr_id.to_xdr(&env);
        let mut tmp = std::vec![0u8; xdr_b.len() as usize];
        xdr_b.copy_into_slice(&mut tmp);
        let net_id: [u8; 32] = env.ledger().network_id().into();

        // Wrong nonce & wrong repo rejected on submit_attestation
        assert_eq!(
            mgr.try_submit_attestation(&1, &v2, &repo_hash, &5_060, &BytesN::from_array(&env, &[0u8; 64])),
            Err(Ok(AcctMgrError::InvalidNonce))
        );
        assert_eq!(
            mgr.try_submit_attestation(&0, &v2, &wrong_repo, &5_060, &BytesN::from_array(&env, &[0u8; 64])),
            Err(Ok(AcctMgrError::WrongRepoHash))
        );

        // Submit 2 valid attestations (nonce 0 -> 1 -> 2) to kill +1 -> -1 and +1 -> *1
        for n in [0u64, 1u64] {
            let mut msg = std::vec::Vec::new();
            msg.extend_from_slice(b"DRYDOCK_SEP55_V2");
            msg.extend_from_slice(&tmp);
            msg.extend_from_slice(&net_id);
            msg.extend_from_slice(&n.to_be_bytes());
            msg.extend_from_slice(&v2.to_array());
            msg.extend_from_slice(&repo_hash.to_array());
            msg.extend_from_slice(&5_060u64.to_be_bytes());
            let sig = BytesN::from_array(&env, &ed_sk.sign(&msg).to_bytes());
            mgr.submit_attestation(&n, &v2, &repo_hash, &5_060, &sig);
        }
        mgr.promote_prod(&v2);
        assert_eq!(mgr.prod_wasm(), v2);

        // Guardian veto & unpause: wrong nonce rejected, valid nonces 0 -> 1 -> 2 -> 3
        assert_eq!(
            mgr.try_guardian_veto(&1, &BytesN::from_array(&env, &[0u8; 2420])),
            Err(Ok(AcctMgrError::InvalidNonce))
        );
        let sign_pq = |act: &[u8], n: u64, h: &BytesN<32>| {
            let mut m = std::vec::Vec::new();
            m.extend_from_slice(act);
            m.extend_from_slice(&tmp);
            m.extend_from_slice(&net_id);
            m.extend_from_slice(&n.to_be_bytes());
            m.extend_from_slice(&h.to_array());
            BytesN::from_array(&env, &pq_sk.try_sign(&m, &[]).unwrap())
        };
        let vs0 = sign_pq(b"DRYDOCK_VETO_V2", 0, &v2);
        mgr.guardian_veto(&0, &vs0);
        assert!(mgr.is_paused());
        assert_eq!(
            mgr.try_guardian_unpause(&0, &BytesN::from_array(&env, &[0u8; 2420])),
            Err(Ok(AcctMgrError::InvalidNonce))
        );
        let us1 = sign_pq(b"DRYDOCK_UNPAUSE_V2", 1, &v2);
        mgr.guardian_unpause(&1, &us1);
        assert!(!mgr.is_paused());
        // Second cycle (nonce 2 -> 3) kills +1 -> *1 on both veto and unpause
        let vs2 = sign_pq(b"DRYDOCK_VETO_V2", 2, &v2);
        mgr.guardian_veto(&2, &vs2);
        assert!(mgr.is_paused());
        let us3 = sign_pq(b"DRYDOCK_UNPAUSE_V2", 3, &v2);
        mgr.guardian_unpause(&3, &us3);
        assert!(!mgr.is_paused());
    }
}
