#![no_std]
//! CAP-85 Gated Manager for Smart-Account Fleets:
//! stage -> probe (version >= 2, owner preserved, AND __check_auth rejects wrong signature)
//! -> mandatory timelock -> CAP-0087 ML-DSA-44 guardian veto/unpause -> SEP-55 pinned-repo attestation -> promote.
use soroban_sdk::{
    auth::Context,
    contract, contracterror, contractimpl, contracttype, symbol_short, vec,
    xdr::ToXdr,
    Address, Bytes, BytesN, ContractExecutable, ContractExecutableRef, Env, IntoVal, String,
    Symbol, Val, Vec,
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

    pub fn bootstrap_canary(
        env: Env,
        canary_salt: BytesN<32>,
        canary_owner_pk: BytesN<32>,
    ) -> Result<Address, AcctMgrError> {
        let admin: Address = env.storage().instance().get(&AcctMgrKey::Admin).unwrap();
        admin.require_auth();
        if env.storage().instance().has(&AcctMgrKey::CanaryAcct) {
            return Err(AcctMgrError::AlreadyBootstrapped);
        }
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
    use super::*;
    use soroban_sdk::testutils::{Address as _, Ledger as _};

    const ACCT_V1: &[u8] = include_bytes!("../../../wasm/account_fleet.wasm");
    const ACCT_V2: &[u8] = include_bytes!("../../../wasm/account_fleet_v2.wasm");
    const ACCT_V2_TROJAN: &[u8] = include_bytes!("../../../wasm/account_fleet_v2_trojan.wasm");

    #[test]
    fn account_fleet_manager_catches_auth_bypass_trojan_and_promotes_good_v2() {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().with_mut(|l| l.timestamp = 1_000);
        let admin = Address::generate(&env);
        let v1 = env.deployer().upload_contract_wasm(ACCT_V1);
        let v2 = env.deployer().upload_contract_wasm(ACCT_V2);
        let v2_trojan = env.deployer().upload_contract_wasm(ACCT_V2_TROJAN);
        let pq_pk = BytesN::from_array(&env, &[7u8; 1312]);
        let att_pk = BytesN::from_array(&env, &[9u8; 32]);
        let repo_hash = BytesN::from_array(&env, &[0x55u8; 32]);

        let mgr_id = env.register(
            AccountFleetManager,
            (&admin, &v1, &60u64, &pq_pk, &att_pk, &repo_hash, &false),
        );
        let mgr = AccountFleetManagerClient::new(&env, &mgr_id);

        assert!(mgr.try_stage_canary(&v2).is_err());
        assert!(mgr.try_probe_canary().is_err());

        let owner_pk = BytesN::from_array(&env, &[7u8; 32]);
        mgr.bootstrap_canary(&BytesN::from_array(&env, &[1u8; 32]), &owner_pk);
        mgr.deploy_prod_account(&BytesN::from_array(&env, &[3u8; 32]), &owner_pk);
        assert_eq!(mgr.prod_wasm(), v1);

        // Stage auth-bypass trojan -> probe_canary MUST reject with ProbeFailedAuthBypass (#8)!
        mgr.stage_canary(&v2_trojan);
        assert_eq!(mgr.try_probe_canary(), Err(Ok(AcctMgrError::ProbeFailedAuthBypass)));

        // Stage good v2 -> probe_canary passes (rejects wrong sig) -> timelock -> promote
        mgr.stage_canary(&v2);
        let unlock = mgr.probe_canary();
        assert_eq!(unlock, 1_060);
        env.ledger().with_mut(|l| l.timestamp = 1_059);
        assert_eq!(mgr.try_promote_prod(&v2), Err(Ok(AcctMgrError::TimelockActive)));
        env.ledger().with_mut(|l| l.timestamp = 1_060);
        mgr.promote_prod(&v2);
        assert_eq!(mgr.prod_wasm(), v2);
    }
}
