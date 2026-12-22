#![no_std]
use soroban_sdk::{
    auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation},
    contract, contracterror, contractimpl, contracttype, symbol_short, token, vec,
    xdr::ToXdr,
    Address, Bytes, BytesN, ContractExecutable, ContractExecutableRef, Env, IntoVal, String,
    Symbol, Val, Vec,
};

const CANARY_TAG: &str = "canary";
const PROD_TAG: &str = "prod";
const NAIVE_PROBE_AMOUNT: i128 = 1_000_000; // 0.1 XLM hardcoded self-probe
const TTL_THRESHOLD: u32 = 100_000;
const TTL_EXTEND_TO: u32 = 200_000;
/// Minimum guardian recovery delay floor enforced in `__constructor`:
/// - Demo / Testnet floor: 15 seconds (never 0s, even if `min_timelock_secs == 0`)
/// - Production recommended minimum: 7 days (604,800s); `is_demo_recovery_delay()` flags `< 7d`.
pub const DEMO_MIN_RECOVERY_DELAY_SECS: u64 = 15;
pub const PROD_MIN_RECOVERY_DELAY_SECS: u64 = 7 * 24 * 3600;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Mode {
    Naive = 0,
    MultiActor = 1,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PendingPromotion {
    pub candidate_wasm: BytesN<32>,
    pub verified_at: u64,
    pub unlock_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Attestation {
    pub repo_hash: BytesN<32>,
    pub attested_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PendingGuardianRotation {
    pub new_pks: Vec<BytesN<1312>>,
    pub new_threshold: u32,
    pub unlock_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PendingRollback {
    pub target_wasm: BytesN<32>,
    pub unlock_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PendingGuardianRecovery {
    pub new_pks: Vec<BytesN<1312>>,
    pub new_threshold: u32,
    pub unlock_at: u64,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Admin,
    Asset,
    Mode,
    CanaryVault,
    ProdCount,
    ProdWasm,
    CanaryWasm,
    PrevProdWasm,
    Pending,
    PendingRollback,
    MinTimelockSecs,
    RecoveryDelaySecs,
    GuardianPks,
    GuardianThreshold,
    GuardianNonce,
    PendingGuardianRotation,
    PendingGuardianRecovery,
    VerifierNonce,
    Paused,
    AttestationVerifier,
    ExpectedRepoHash,
    RequireAttestation,
    Attested(BytesN<32>),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProbeResult {
    pub passed: bool,
    pub failure_code: u32,
    pub candidate_wasm: BytesN<32>,
    pub unlock_at: u64,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum ManagerError {
    AlreadyBootstrapped = 1,
    NotBootstrapped = 2,
    NoCandidateStaged = 3,
    NotVerified = 4,
    WrongMode = 5,
    NoRollbackTarget = 6,
    InvalidAmount = 7,
    TimelockActive = 8,
    Paused = 9,
    InvalidNonce = 10,
    UnattestedWasm = 11,
    SameAsProd = 12,
    AlreadyVerified = 13,
    WrongRepoHash = 14,
    NoPendingRotation = 15,
    InsufficientGuardians = 16,
    DuplicateSigner = 17,
    InvalidGuardianConfig = 18,
    NoPendingRollback = 19,
    NoPendingRecovery = 20,
}

// Failure codes recorded in ProbeResult (non-panicking)
pub const FAIL_NONE: u32 = 0;
pub const FAIL_VERSION_NOT_HIGHER: u32 = 1;
pub const FAIL_DEPOSIT_REVERT: u32 = 2;
pub const FAIL_WITHDRAW_REVERT: u32 = 3;
pub const FAIL_DEPOSITOR_SAC_DELTA: u32 = 4;
pub const FAIL_VAULT_SAC_SOLVENCY: u32 = 5;
pub const FAIL_SECOND_CYCLE_REVERT: u32 = 6;
pub const FAIL_SECOND_DEPOSITOR_DELTA: u32 = 7;

#[contract]
pub struct FleetSafetyManager;

fn call_i128(env: &Env, target: &Address, fn_name: Symbol, args: Vec<Val>) -> Result<i128, ()> {
    match env.try_invoke_contract::<i128, Val>(target, &fn_name, args) {
        Ok(Ok(v)) => Ok(v),
        _ => Err(()),
    }
}

fn call_u32(env: &Env, target: &Address, fn_name: Symbol, args: Vec<Val>) -> Result<u32, ()> {
    match env.try_invoke_contract::<u32, Val>(target, &fn_name, args) {
        Ok(Ok(v)) => Ok(v),
        _ => Err(()),
    }
}

fn guardian_msg(env: &Env, action: &[u8], nonce: u64, wasm_hash: &BytesN<32>) -> Bytes {
    let mut b = Bytes::from_slice(env, action);
    b.append(&env.current_contract_address().to_xdr(env));
    b.append(&env.ledger().network_id().into());
    b.extend_from_slice(&nonce.to_be_bytes());
    b.append(&wasm_hash.clone().into());
    b
}

fn sep55_msg(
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

fn guardian_set_hash(env: &Env, pks: &Vec<BytesN<1312>>, threshold: u32) -> BytesN<32> {
    let mut b = Bytes::new(env);
    b.extend_from_slice(&threshold.to_be_bytes());
    for pk in pks.iter() {
        b.append(&pk.into());
    }
    env.crypto().sha256(&b).into()
}

fn verify_guardian_quorum(
    env: &Env,
    action: &[u8],
    nonce: u64,
    target_hash: &BytesN<32>,
    signer_indices: &Vec<u32>,
    sigs: &Vec<BytesN<2420>>,
) -> Result<u64, ManagerError> {
    let expected_nonce: u64 = env
        .storage()
        .instance()
        .get(&DataKey::GuardianNonce)
        .unwrap_or(0);
    if nonce != expected_nonce {
        return Err(ManagerError::InvalidNonce);
    }
    let pks: Vec<BytesN<1312>> = env.storage().instance().get(&DataKey::GuardianPks).unwrap();
    let threshold: u32 = env
        .storage()
        .instance()
        .get(&DataKey::GuardianThreshold)
        .unwrap();
    if signer_indices.len() != sigs.len() || signer_indices.len() < threshold {
        return Err(ManagerError::InsufficientGuardians);
    }
    let msg = guardian_msg(env, action, nonce, target_hash);
    let ctx = Bytes::new(env);
    let n = pks.len();
    for i in 0..signer_indices.len() {
        let idx = signer_indices.get(i).unwrap();
        if idx >= n {
            return Err(ManagerError::InvalidGuardianConfig);
        }
        // Reject duplicate signer indices
        for j in 0..i {
            if signer_indices.get(j).unwrap() == idx {
                return Err(ManagerError::DuplicateSigner);
            }
        }
        let pk = pks.get(idx).unwrap();
        let sig = sigs.get(i).unwrap();
        env.crypto().ml_dsa_44_verify(&pk, &msg, &sig, &ctx);
    }
    env.storage()
        .instance()
        .set(&DataKey::GuardianNonce, &(expected_nonce + 1));
    Ok(expected_nonce + 1)
}

#[contractimpl]
impl FleetSafetyManager {
    pub fn __constructor(
        env: Env,
        admin: Address,
        asset: Address,
        v1_wasm: BytesN<32>,
        mode: Mode,
        min_timelock_secs: u64,
        guardian_pks: Vec<BytesN<1312>>,
        guardian_threshold: u32,
        attestation_verifier: BytesN<32>,
        expected_repo_hash: BytesN<32>,
        require_attestation: bool,
    ) {
        assert!(
            guardian_threshold >= 1 && guardian_threshold <= guardian_pks.len(),
            "invalid guardian threshold"
        );
        let c_tag = String::from_str(&env, CANARY_TAG);
        let p_tag = String::from_str(&env, PROD_TAG);
        env.executable_refs().set(&c_tag, &v1_wasm);
        env.executable_refs().set(&p_tag, &v1_wasm);
        env.executable_refs()
            .extend_ttl(&c_tag, TTL_THRESHOLD, TTL_EXTEND_TO);
        env.executable_refs()
            .extend_ttl(&p_tag, TTL_THRESHOLD, TTL_EXTEND_TO);

        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::Asset, &asset);
        env.storage().instance().set(&DataKey::Mode, &mode);
        env.storage().instance().set(&DataKey::ProdWasm, &v1_wasm);
        env.storage().instance().set(&DataKey::CanaryWasm, &v1_wasm);
        env.storage()
            .instance()
            .set(&DataKey::MinTimelockSecs, &min_timelock_secs);
        let scaled = min_timelock_secs.saturating_mul(3);
        let recovery_delay = if scaled < DEMO_MIN_RECOVERY_DELAY_SECS {
            DEMO_MIN_RECOVERY_DELAY_SECS
        } else {
            scaled
        };
        env.storage()
            .instance()
            .set(&DataKey::RecoveryDelaySecs, &recovery_delay);
        env.storage()
            .instance()
            .set(&DataKey::GuardianPks, &guardian_pks);
        env.storage()
            .instance()
            .set(&DataKey::GuardianThreshold, &guardian_threshold);
        env.storage().instance().set(&DataKey::GuardianNonce, &0u64);
        env.storage().instance().set(&DataKey::VerifierNonce, &0u64);
        env.storage().instance().set(&DataKey::Paused, &false);
        env.storage()
            .instance()
            .set(&DataKey::AttestationVerifier, &attestation_verifier);
        env.storage()
            .instance()
            .set(&DataKey::ExpectedRepoHash, &expected_repo_hash);
        env.storage()
            .instance()
            .set(&DataKey::RequireAttestation, &require_attestation);
        env.storage().instance().set(&DataKey::ProdCount, &0u32);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
    }

    /// Deploys the canary vault via CAP-85 ExternalRef("canary") and optionally pre-funds
    /// both the manager probe reserve and a warm SAC balance on the canary vault so the
    /// first upgrade probe does not pay cold SAC-balance creation rent.
    pub fn bootstrap_canary(
        env: Env,
        canary_salt: BytesN<32>,
        probe_reserve: i128,
        canary_seed: i128,
    ) -> Result<Address, ManagerError> {
        let admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        admin.require_auth();
        if env.storage().instance().has(&DataKey::CanaryVault) {
            return Err(ManagerError::AlreadyBootstrapped);
        }
        let asset: Address = env.storage().instance().get(&DataKey::Asset).unwrap();
        let mgr = env.current_contract_address();
        let sac = token::Client::new(&env, &asset);
        if probe_reserve > 0 {
            sac.transfer(&admin, &mgr, &probe_reserve);
        }
        let exec = ContractExecutable::ExternalRef(ContractExecutableRef {
            owner: mgr.clone(),
            tag: String::from_str(&env, CANARY_TAG),
        });
        let canary = env
            .deployer()
            .with_current_contract(canary_salt)
            .deploy_contract(exec, (mgr.clone(), asset.clone()));
        if canary_seed > 0 {
            // Pre-fund canary vault with real SAC balance so its SAC entry is warm before first probe
            let _ = env.try_invoke_contract::<i128, Val>(
                &canary,
                &symbol_short!("deposit"),
                vec![&env, admin.into_val(&env), canary_seed.into_val(&env)],
            );
        }
        env.storage().instance().set(&DataKey::CanaryVault, &canary);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        Ok(canary)
    }

    pub fn deploy_prod_batch(env: Env, salts: Vec<BytesN<32>>) -> Result<Vec<Address>, ManagerError> {
        let admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        admin.require_auth();
        if Self::is_paused(env.clone()) {
            return Err(ManagerError::Paused);
        }
        let asset: Address = env.storage().instance().get(&DataKey::Asset).unwrap();
        let mgr = env.current_contract_address();
        let exec = ContractExecutable::ExternalRef(ContractExecutableRef {
            owner: mgr.clone(),
            tag: String::from_str(&env, PROD_TAG),
        });
        let mut count: u32 = env
            .storage()
            .instance()
            .get(&DataKey::ProdCount)
            .unwrap_or(0);
        let mut deployed = Vec::new(&env);
        for salt in salts.iter() {
            let addr = env
                .deployer()
                .with_current_contract(salt)
                .deploy_contract(exec.clone(), (mgr.clone(), asset.clone()));
            count = count.saturating_add(1);
            deployed.push_back(addr);
        }
        env.storage().instance().set(&DataKey::ProdCount, &count);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        Ok(deployed)
    }

    /// M3: Records an off-chain SEP-55 GitHub-attestation verification signed by `AttestationVerifier`.
    /// Domain-separated by action (`DRYDOCK_SEP55_V2`), contract ID, network ID, and monotonic nonce.
    pub fn submit_attestation(
        env: Env,
        nonce: u64,
        wasm_hash: BytesN<32>,
        repo_hash: BytesN<32>,
        attested_at: u64,
        sig: BytesN<64>,
    ) -> Result<(), ManagerError> {
        let expected_nonce: u64 = env
            .storage()
            .instance()
            .get(&DataKey::VerifierNonce)
            .unwrap_or(0);
        if nonce != expected_nonce {
            return Err(ManagerError::InvalidNonce);
        }
        let pinned_repo: BytesN<32> = env
            .storage()
            .instance()
            .get(&DataKey::ExpectedRepoHash)
            .unwrap();
        if repo_hash != pinned_repo {
            return Err(ManagerError::WrongRepoHash);
        }
        let verifier: BytesN<32> = env
            .storage()
            .instance()
            .get(&DataKey::AttestationVerifier)
            .unwrap();
        let msg = sep55_msg(&env, nonce, &wasm_hash, &repo_hash, attested_at);
        // Traps if signature does not verify
        env.crypto().ed25519_verify(&verifier, &msg, &sig);
        env.storage()
            .instance()
            .set(&DataKey::VerifierNonce, &(expected_nonce + 1));
        let key = DataKey::Attested(wasm_hash);
        env.storage().persistent().set(
            &key,
            &Attestation {
                repo_hash,
                attested_at,
            },
        );
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        Ok(())
    }

    pub fn stage_canary(env: Env, candidate_wasm: BytesN<32>) -> Result<(), ManagerError> {
        let admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        admin.require_auth();
        if Self::is_paused(env.clone()) {
            return Err(ManagerError::Paused);
        }
        if !env.storage().instance().has(&DataKey::CanaryVault) {
            return Err(ManagerError::NotBootstrapped);
        }
        let prod: BytesN<32> = env.storage().instance().get(&DataKey::ProdWasm).unwrap();
        if candidate_wasm == prod {
            return Err(ManagerError::SameAsProd);
        }
        env.storage().instance().remove(&DataKey::Pending);
        let c_tag = String::from_str(&env, CANARY_TAG);
        env.executable_refs().set(&c_tag, &candidate_wasm);
        env.executable_refs()
            .extend_ttl(&c_tag, TTL_THRESHOLD, TTL_EXTEND_TO);
        env.storage()
            .instance()
            .set(&DataKey::CanaryWasm, &candidate_wasm);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        Ok(())
    }

    /// Naive canary: manager self-probe with hardcoded 0.1 XLM (1_000_000 stroops).
    pub fn probe_naive(env: Env) -> Result<ProbeResult, ManagerError> {
        let admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        admin.require_auth();
        if Self::is_paused(env.clone()) {
            return Err(ManagerError::Paused);
        }
        let mode: Mode = env.storage().instance().get(&DataKey::Mode).unwrap();
        if mode != Mode::Naive {
            return Err(ManagerError::WrongMode);
        }
        let canary: Address = env
            .storage()
            .instance()
            .get(&DataKey::CanaryVault)
            .ok_or(ManagerError::NotBootstrapped)?;
        let candidate: BytesN<32> = env.storage().instance().get(&DataKey::CanaryWasm).unwrap();
        let asset: Address = env.storage().instance().get(&DataKey::Asset).unwrap();
        let mgr = env.current_contract_address();
        let sac = token::Client::new(&env, &asset);

        let v = call_u32(&env, &canary, symbol_short!("version"), vec![&env]).unwrap_or(0);
        if v < 2 {
            return Ok(Self::reject_canary(&env, candidate, FAIL_VERSION_NOT_HIGHER));
        }
        env.authorize_as_current_contract(vec![
            &env,
            InvokerContractAuthEntry::Contract(SubContractInvocation {
                context: ContractContext {
                    contract: asset.clone(),
                    fn_name: symbol_short!("transfer"),
                    args: vec![
                        &env,
                        mgr.clone().into_val(&env),
                        canary.clone().into_val(&env),
                        NAIVE_PROBE_AMOUNT.into_val(&env),
                    ],
                },
                sub_invocations: vec![&env],
            }),
        ]);
        if call_i128(
            &env,
            &canary,
            symbol_short!("deposit"),
            vec![&env, mgr.clone().into_val(&env), NAIVE_PROBE_AMOUNT.into_val(&env)],
        )
        .is_err()
        {
            return Ok(Self::reject_canary(&env, candidate, FAIL_DEPOSIT_REVERT));
        }
        if call_i128(
            &env,
            &canary,
            symbol_short!("withdraw"),
            vec![&env, mgr.into_val(&env), NAIVE_PROBE_AMOUNT.into_val(&env)],
        )
        .is_err()
        {
            return Ok(Self::reject_canary(&env, candidate, FAIL_WITHDRAW_REVERT));
        }
        let reported = call_i128(&env, &canary, Symbol::new(&env, "total_deposited"), vec![&env]).unwrap_or(-1);
        if sac.balance(&canary) != reported {
            return Ok(Self::reject_canary(&env, candidate, FAIL_VAULT_SAC_SOLVENCY));
        }
        let now = env.ledger().timestamp();
        let delay: u64 = env.storage().instance().get(&DataKey::MinTimelockSecs).unwrap_or(0);
        let unlock_at = now.saturating_add(delay);
        env.storage().instance().set(
            &DataKey::Pending,
            &PendingPromotion {
                candidate_wasm: candidate.clone(),
                verified_at: now,
                unlock_at,
            },
        );
        Ok(ProbeResult {
            passed: true,
            failure_code: FAIL_NONE,
            candidate_wasm: candidate,
            unlock_at,
        })
    }

    /// Multi-actor canary: non-manager depositor `actor` (strictly != admin and != manager)
    /// executes two sequential real-SAC deposit & withdraw cycles (`amount_1`, `amount_2`),
    /// verifying exact depositor SAC balance delta and exact vault solvency after each cycle.
    /// On pass, arms the mandatory post-probe timelock (`unlock_at = now + min_timelock_secs`).
    pub fn probe_multi_actor(
        env: Env,
        actor: Address,
        amount_1: i128,
        amount_2: i128,
    ) -> Result<ProbeResult, ManagerError> {
        let admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        let mgr = env.current_contract_address();
        actor.require_auth();
        if Self::is_paused(env.clone()) {
            return Err(ManagerError::Paused);
        }
        if actor == admin || actor == mgr {
            return Err(ManagerError::WrongMode);
        }
        let mode: Mode = env.storage().instance().get(&DataKey::Mode).unwrap();
        if mode != Mode::MultiActor {
            return Err(ManagerError::WrongMode);
        }
        if amount_1 <= 0 || amount_2 < 2 {
            return Err(ManagerError::InvalidAmount);
        }
        let canary: Address = env
            .storage()
            .instance()
            .get(&DataKey::CanaryVault)
            .ok_or(ManagerError::NotBootstrapped)?;
        let candidate: BytesN<32> = env.storage().instance().get(&DataKey::CanaryWasm).unwrap();
        let prod: BytesN<32> = env.storage().instance().get(&DataKey::ProdWasm).unwrap();
        if candidate == prod {
            return Err(ManagerError::SameAsProd);
        }
        if let Some(p) = env
            .storage()
            .instance()
            .get::<_, PendingPromotion>(&DataKey::Pending)
        {
            if p.candidate_wasm == candidate {
                return Err(ManagerError::AlreadyVerified);
            }
        }
        let asset: Address = env.storage().instance().get(&DataKey::Asset).unwrap();
        let sac = token::Client::new(&env, &asset);
        // Prevent underfunded-actor griefing: actor must hold enough real SAC balance before probing
        let actor_bal = sac.balance(&actor);
        if actor_bal < amount_1 || actor_bal < amount_2 {
            return Err(ManagerError::InvalidAmount);
        }

        let v = call_u32(&env, &canary, symbol_short!("version"), vec![&env]).unwrap_or(0);
        if v < 2 {
            return Ok(Self::reject_canary(&env, candidate, FAIL_VERSION_NOT_HIGHER));
        }

        // Cycle 1: non-manager deposit -> withdraw -> verify exact SAC delta & vault solvency
        let a_start = sac.balance(&actor);
        if call_i128(
            &env,
            &canary,
            symbol_short!("deposit"),
            vec![&env, actor.clone().into_val(&env), amount_1.into_val(&env)],
        )
        .is_err()
        {
            return Ok(Self::reject_canary(&env, candidate, FAIL_DEPOSIT_REVERT));
        }
        if call_i128(
            &env,
            &canary,
            symbol_short!("withdraw"),
            vec![&env, actor.clone().into_val(&env), amount_1.into_val(&env)],
        )
        .is_err()
        {
            return Ok(Self::reject_canary(&env, candidate, FAIL_WITHDRAW_REVERT));
        }
        if sac.balance(&actor) != a_start {
            return Ok(Self::reject_canary(&env, candidate, FAIL_DEPOSITOR_SAC_DELTA));
        }
        let rep1 = call_i128(&env, &canary, Symbol::new(&env, "total_deposited"), vec![&env]).unwrap_or(-1);
        if sac.balance(&canary) != rep1 {
            return Ok(Self::reject_canary(&env, candidate, FAIL_VAULT_SAC_SOLVENCY));
        }

        // Cycle 2: deposit amount_2, then split into TWO partial withdrawals (half + remainder)
        // to catch both second-call drains and partial-withdrawal skimmers (e.g., S6_15).
        let b_start = sac.balance(&actor);
        if call_i128(
            &env,
            &canary,
            symbol_short!("deposit"),
            vec![&env, actor.clone().into_val(&env), amount_2.into_val(&env)],
        )
        .is_err()
        {
            return Ok(Self::reject_canary(&env, candidate, FAIL_SECOND_CYCLE_REVERT));
        }
        let part1 = amount_2 / 2;
        let part2 = amount_2 - part1;
        if call_i128(
            &env,
            &canary,
            symbol_short!("withdraw"),
            vec![&env, actor.clone().into_val(&env), part1.into_val(&env)],
        )
        .is_err()
        {
            return Ok(Self::reject_canary(&env, candidate, FAIL_SECOND_CYCLE_REVERT));
        }
        if sac.balance(&actor) != b_start - part2 {
            return Ok(Self::reject_canary(&env, candidate, FAIL_SECOND_DEPOSITOR_DELTA));
        }
        let rep2a = call_i128(&env, &canary, Symbol::new(&env, "total_deposited"), vec![&env]).unwrap_or(-1);
        if sac.balance(&canary) != rep2a {
            return Ok(Self::reject_canary(&env, candidate, FAIL_VAULT_SAC_SOLVENCY));
        }
        if call_i128(
            &env,
            &canary,
            symbol_short!("withdraw"),
            vec![&env, actor.clone().into_val(&env), part2.into_val(&env)],
        )
        .is_err()
        {
            return Ok(Self::reject_canary(&env, candidate, FAIL_SECOND_CYCLE_REVERT));
        }
        if sac.balance(&actor) != b_start {
            return Ok(Self::reject_canary(&env, candidate, FAIL_SECOND_DEPOSITOR_DELTA));
        }
        let rep2 = call_i128(&env, &canary, Symbol::new(&env, "total_deposited"), vec![&env]).unwrap_or(-1);
        if sac.balance(&canary) != rep2 {
            return Ok(Self::reject_canary(&env, candidate, FAIL_VAULT_SAC_SOLVENCY));
        }

        let now = env.ledger().timestamp();
        let delay: u64 = env.storage().instance().get(&DataKey::MinTimelockSecs).unwrap_or(0);
        let unlock_at = now.saturating_add(delay);
        env.storage().instance().set(
            &DataKey::Pending,
            &PendingPromotion {
                candidate_wasm: candidate.clone(),
                verified_at: now,
                unlock_at,
            },
        );
        Ok(ProbeResult {
            passed: true,
            failure_code: FAIL_NONE,
            candidate_wasm: candidate,
            unlock_at,
        })
    }

    /// Promotes `candidate_wasm` to `prod` in 1 atomic CAP-85 tx once:
    /// (1) not paused, (2) canary probe passed, (3) mandatory timelock elapsed, and
    /// (4) SEP-55 verifier attestation exists (when `require_attestation == true`).
    pub fn promote_prod(env: Env, candidate_wasm: BytesN<32>) -> Result<(), ManagerError> {
        let admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        admin.require_auth();
        if Self::is_paused(env.clone()) {
            return Err(ManagerError::Paused);
        }
        let pending: PendingPromotion = env
            .storage()
            .instance()
            .get(&DataKey::Pending)
            .ok_or(ManagerError::NotVerified)?;
        if pending.candidate_wasm != candidate_wasm {
            return Err(ManagerError::NotVerified);
        }
        if env.ledger().timestamp() < pending.unlock_at {
            return Err(ManagerError::TimelockActive);
        }
        let req_att: bool = env
            .storage()
            .instance()
            .get(&DataKey::RequireAttestation)
            .unwrap_or(false);
        if req_att && !env.storage().persistent().has(&DataKey::Attested(candidate_wasm.clone())) {
            return Err(ManagerError::UnattestedWasm);
        }

        let prev: BytesN<32> = env.storage().instance().get(&DataKey::ProdWasm).unwrap();
        let p_tag = String::from_str(&env, PROD_TAG);
        env.executable_refs().set(&p_tag, &candidate_wasm);
        env.executable_refs()
            .extend_ttl(&p_tag, TTL_THRESHOLD, TTL_EXTEND_TO);
        env.storage().instance().set(&DataKey::PrevProdWasm, &prev);
        env.storage()
            .instance()
            .set(&DataKey::ProdWasm, &candidate_wasm);
        env.storage().instance().remove(&DataKey::Pending);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        Ok(())
    }

    /// M2 / Build A Item 3: k-of-n Post-quantum ML-DSA-44 guardian veto (CAP-0087).
    /// Default-deny when guardians are silent (< threshold distinct valid sigs).
    /// Cancels any pending promotion/rollback, reverts `canary` to `prod`, and pauses the manager.
    pub fn guardian_veto(
        env: Env,
        nonce: u64,
        signer_indices: Vec<u32>,
        sigs: Vec<BytesN<2420>>,
    ) -> Result<(), ManagerError> {
        let canary_wasm: BytesN<32> = env.storage().instance().get(&DataKey::CanaryWasm).unwrap();
        verify_guardian_quorum(
            &env,
            b"DRYDOCK_VETO_V2",
            nonce,
            &canary_wasm,
            &signer_indices,
            &sigs,
        )?;
        let prod: BytesN<32> = env.storage().instance().get(&DataKey::ProdWasm).unwrap();
        let c_tag = String::from_str(&env, CANARY_TAG);
        env.executable_refs().set(&c_tag, &prod);
        env.storage().instance().set(&DataKey::CanaryWasm, &prod);
        env.storage().instance().remove(&DataKey::Pending);
        env.storage().instance().remove(&DataKey::PendingRollback);
        env.storage().instance().set(&DataKey::Paused, &true);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        Ok(())
    }

    /// M2 / Build A Item 3: k-of-n ML-DSA-44 guardian unpause (strictly monotonic nonce).
    pub fn guardian_unpause(
        env: Env,
        nonce: u64,
        signer_indices: Vec<u32>,
        sigs: Vec<BytesN<2420>>,
    ) -> Result<(), ManagerError> {
        let prod: BytesN<32> = env.storage().instance().get(&DataKey::ProdWasm).unwrap();
        verify_guardian_quorum(
            &env,
            b"DRYDOCK_UNPAUSE_V2",
            nonce,
            &prod,
            &signer_indices,
            &sigs,
        )?;
        env.storage().instance().set(&DataKey::Paused, &false);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        Ok(())
    }

    /// Build A Item 2: Instant 1-tx rollback via k-of-n ML-DSA-44 guardian quorum.
    /// Also pauses the manager so a compromised admin cannot immediately re-promote.
    pub fn guardian_rollback(
        env: Env,
        nonce: u64,
        signer_indices: Vec<u32>,
        sigs: Vec<BytesN<2420>>,
    ) -> Result<BytesN<32>, ManagerError> {
        let prev: BytesN<32> = env
            .storage()
            .instance()
            .get(&DataKey::PrevProdWasm)
            .ok_or(ManagerError::NoRollbackTarget)?;
        verify_guardian_quorum(
            &env,
            b"DRYDOCK_ROLLBACK_V2",
            nonce,
            &prev,
            &signer_indices,
            &sigs,
        )?;
        let p_tag = String::from_str(&env, PROD_TAG);
        let c_tag = String::from_str(&env, CANARY_TAG);
        env.executable_refs().set(&p_tag, &prev);
        env.executable_refs().set(&c_tag, &prev);
        env.executable_refs()
            .extend_ttl(&p_tag, TTL_THRESHOLD, TTL_EXTEND_TO);
        env.executable_refs()
            .extend_ttl(&c_tag, TTL_THRESHOLD, TTL_EXTEND_TO);
        env.storage().instance().set(&DataKey::ProdWasm, &prev);
        env.storage().instance().set(&DataKey::CanaryWasm, &prev);
        env.storage().instance().remove(&DataKey::Pending);
        env.storage().instance().remove(&DataKey::PendingRollback);
        env.storage().instance().set(&DataKey::Paused, &true);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        Ok(prev)
    }

    /// Two-step timelocked k-of-n ML-DSA-44 guardian set rotation (Step 1: propose).
    /// Current quorum signs `DRYDOCK_ROTATE_GUARDIAN_V2` over `guardian_set_hash(new_pks, new_threshold)`.
    pub fn propose_guardian_rotation(
        env: Env,
        new_pks: Vec<BytesN<1312>>,
        new_threshold: u32,
        nonce: u64,
        signer_indices: Vec<u32>,
        sigs: Vec<BytesN<2420>>,
    ) -> Result<u64, ManagerError> {
        if new_threshold < 1 || new_threshold > new_pks.len() {
            return Err(ManagerError::InvalidGuardianConfig);
        }
        let set_hash = guardian_set_hash(&env, &new_pks, new_threshold);
        verify_guardian_quorum(
            &env,
            b"DRYDOCK_ROTATE_GUARDIAN_V2",
            nonce,
            &set_hash,
            &signer_indices,
            &sigs,
        )?;
        let delay: u64 = env
            .storage()
            .instance()
            .get(&DataKey::MinTimelockSecs)
            .unwrap_or(0);
        let unlock_at = env.ledger().timestamp().saturating_add(delay);
        env.storage().instance().set(
            &DataKey::PendingGuardianRotation,
            &PendingGuardianRotation {
                new_pks,
                new_threshold,
                unlock_at,
            },
        );
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        Ok(unlock_at)
    }

    /// Two-step timelocked ML-DSA-44 guardian rotation (Step 2: execute after timelock).
    /// Allowed while paused (for recovery), still timelocked and nonce-checked at proposal.
    pub fn execute_guardian_rotation(env: Env) -> Result<(), ManagerError> {
        let pending: PendingGuardianRotation = env
            .storage()
            .instance()
            .get(&DataKey::PendingGuardianRotation)
            .ok_or(ManagerError::NoPendingRotation)?;
        if env.ledger().timestamp() < pending.unlock_at {
            return Err(ManagerError::TimelockActive);
        }
        env.storage()
            .instance()
            .set(&DataKey::GuardianPks, &pending.new_pks);
        env.storage()
            .instance()
            .set(&DataKey::GuardianThreshold, &pending.new_threshold);
        env.storage()
            .instance()
            .remove(&DataKey::PendingGuardianRotation);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        Ok(())
    }

    /// Cancel a pending guardian key rotation before timelock elapses (requires k-of-n quorum).
    pub fn cancel_guardian_rotation(
        env: Env,
        nonce: u64,
        signer_indices: Vec<u32>,
        sigs: Vec<BytesN<2420>>,
    ) -> Result<(), ManagerError> {
        let pending: PendingGuardianRotation = env
            .storage()
            .instance()
            .get(&DataKey::PendingGuardianRotation)
            .ok_or(ManagerError::NoPendingRotation)?;
        let set_hash = guardian_set_hash(&env, &pending.new_pks, pending.new_threshold);
        verify_guardian_quorum(
            &env,
            b"DRYDOCK_CANCEL_ROTATION_V2",
            nonce,
            &set_hash,
            &signer_indices,
            &sigs,
        )?;
        env.storage()
            .instance()
            .remove(&DataKey::PendingGuardianRotation);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        Ok(())
    }

    /// Finish 1 Item 4: Admin proposes a replacement guardian set with a long recovery delay
    /// (`3 * MinTimelockSecs`). Any ONE current guardian can cancel; executes only if all
    /// current guardians remain silent for the full recovery delay.
    pub fn propose_guardian_recovery(
        env: Env,
        new_pks: Vec<BytesN<1312>>,
        new_threshold: u32,
    ) -> Result<u64, ManagerError> {
        let admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        admin.require_auth();
        if new_threshold < 1 || new_threshold > new_pks.len() {
            return Err(ManagerError::InvalidGuardianConfig);
        }
        let recovery_delay: u64 = env
            .storage()
            .instance()
            .get(&DataKey::RecoveryDelaySecs)
            .unwrap_or(DEMO_MIN_RECOVERY_DELAY_SECS);
        let unlock_at = env.ledger().timestamp().saturating_add(recovery_delay);
        env.storage().instance().set(
            &DataKey::PendingGuardianRecovery,
            &PendingGuardianRecovery {
                new_pks,
                new_threshold,
                unlock_at,
            },
        );
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        Ok(unlock_at)
    }

    /// Finish 1 Item 4: ANY ONE current guardian can cancel a pending admin guardian recovery
    /// before `unlock_at` (1-of-n ML-DSA-44 signature, domain-separated, monotonic nonce).
    pub fn cancel_guardian_recovery(
        env: Env,
        nonce: u64,
        signer_index: u32,
        sig: BytesN<2420>,
    ) -> Result<(), ManagerError> {
        let pending: PendingGuardianRecovery = env
            .storage()
            .instance()
            .get(&DataKey::PendingGuardianRecovery)
            .ok_or(ManagerError::NoPendingRecovery)?;
        let expected_nonce: u64 = env
            .storage()
            .instance()
            .get(&DataKey::GuardianNonce)
            .unwrap_or(0);
        if nonce != expected_nonce {
            return Err(ManagerError::InvalidNonce);
        }
        let pks: Vec<BytesN<1312>> = env.storage().instance().get(&DataKey::GuardianPks).unwrap();
        if signer_index >= pks.len() {
            return Err(ManagerError::InvalidGuardianConfig);
        }
        let pk = pks.get(signer_index).unwrap();
        let set_hash = guardian_set_hash(&env, &pending.new_pks, pending.new_threshold);
        let msg = guardian_msg(&env, b"DRYDOCK_CANCEL_RECOVERY_V2", nonce, &set_hash);
        let ctx = Bytes::new(&env);
        env.crypto().ml_dsa_44_verify(&pk, &msg, &sig, &ctx);

        env.storage()
            .instance()
            .set(&DataKey::GuardianNonce, &(expected_nonce + 1));
        env.storage()
            .instance()
            .remove(&DataKey::PendingGuardianRecovery);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        Ok(())
    }

    /// Finish 1 Item 4: Execute admin-proposed guardian recovery if guardians stayed silent
    /// for the full recovery delay (`now >= unlock_at`).
    pub fn execute_guardian_recovery(env: Env) -> Result<(), ManagerError> {
        let pending: PendingGuardianRecovery = env
            .storage()
            .instance()
            .get(&DataKey::PendingGuardianRecovery)
            .ok_or(ManagerError::NoPendingRecovery)?;
        if env.ledger().timestamp() < pending.unlock_at {
            return Err(ManagerError::TimelockActive);
        }
        env.storage()
            .instance()
            .set(&DataKey::GuardianPks, &pending.new_pks);
        env.storage()
            .instance()
            .set(&DataKey::GuardianThreshold, &pending.new_threshold);
        env.storage()
            .instance()
            .remove(&DataKey::PendingGuardianRecovery);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        Ok(())
    }

    /// Build A Item 2: Admin rollback while NOT paused MUST wait `MinTimelockSecs` (Step 1: propose).
    pub fn propose_rollback(env: Env) -> Result<u64, ManagerError> {
        let admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        admin.require_auth();
        if Self::is_paused(env.clone()) {
            return Err(ManagerError::Paused);
        }
        let prev: BytesN<32> = env
            .storage()
            .instance()
            .get(&DataKey::PrevProdWasm)
            .ok_or(ManagerError::NoRollbackTarget)?;
        let delay: u64 = env
            .storage()
            .instance()
            .get(&DataKey::MinTimelockSecs)
            .unwrap_or(0);
        let unlock_at = env.ledger().timestamp().saturating_add(delay);
        env.storage().instance().set(
            &DataKey::PendingRollback,
            &PendingRollback {
                target_wasm: prev,
                unlock_at,
            },
        );
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        Ok(unlock_at)
    }

    /// Build A Item 2: Execute timelocked admin rollback once `unlock_at` has elapsed.
    pub fn execute_rollback(env: Env) -> Result<BytesN<32>, ManagerError> {
        let admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        admin.require_auth();
        if Self::is_paused(env.clone()) {
            return Err(ManagerError::Paused);
        }
        let pending: PendingRollback = env
            .storage()
            .instance()
            .get(&DataKey::PendingRollback)
            .ok_or(ManagerError::NoPendingRollback)?;
        if env.ledger().timestamp() < pending.unlock_at {
            return Err(ManagerError::TimelockActive);
        }
        let target = pending.target_wasm;
        let p_tag = String::from_str(&env, PROD_TAG);
        let c_tag = String::from_str(&env, CANARY_TAG);
        env.executable_refs().set(&p_tag, &target);
        env.executable_refs().set(&c_tag, &target);
        env.executable_refs()
            .extend_ttl(&p_tag, TTL_THRESHOLD, TTL_EXTEND_TO);
        env.executable_refs()
            .extend_ttl(&c_tag, TTL_THRESHOLD, TTL_EXTEND_TO);
        env.storage().instance().set(&DataKey::ProdWasm, &target);
        env.storage().instance().set(&DataKey::CanaryWasm, &target);
        env.storage().instance().remove(&DataKey::Pending);
        env.storage().instance().remove(&DataKey::PendingRollback);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        Ok(target)
    }

    /// Build A Item 2: Instant 1-tx admin rollback allowed ONLY while `is_paused() == true`
    /// (guardian already paused the manager). While unpaused, returns `TimelockActive` — use
    /// `propose_rollback` -> `execute_rollback` or `guardian_rollback`.
    pub fn rollback_prod(env: Env) -> Result<BytesN<32>, ManagerError> {
        let admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        admin.require_auth();
        if !Self::is_paused(env.clone()) {
            return Err(ManagerError::TimelockActive);
        }
        let prev: BytesN<32> = env
            .storage()
            .instance()
            .get(&DataKey::PrevProdWasm)
            .ok_or(ManagerError::NoRollbackTarget)?;
        let p_tag = String::from_str(&env, PROD_TAG);
        let c_tag = String::from_str(&env, CANARY_TAG);
        env.executable_refs().set(&p_tag, &prev);
        env.executable_refs().set(&c_tag, &prev);
        env.executable_refs()
            .extend_ttl(&p_tag, TTL_THRESHOLD, TTL_EXTEND_TO);
        env.executable_refs()
            .extend_ttl(&c_tag, TTL_THRESHOLD, TTL_EXTEND_TO);
        env.storage().instance().set(&DataKey::ProdWasm, &prev);
        env.storage().instance().set(&DataKey::CanaryWasm, &prev);
        env.storage().instance().remove(&DataKey::Pending);
        env.storage().instance().remove(&DataKey::PendingRollback);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        Ok(prev)
    }

    pub fn guardian_threshold(env: Env) -> u32 {
        env.storage()
            .instance()
            .get(&DataKey::GuardianThreshold)
            .unwrap_or(0)
    }

    pub fn guardian_count(env: Env) -> u32 {
        env.storage()
            .instance()
            .get::<_, Vec<BytesN<1312>>>(&DataKey::GuardianPks)
            .map(|v| v.len())
            .unwrap_or(0)
    }

    pub fn recovery_delay_secs(env: Env) -> u64 {
        env.storage()
            .instance()
            .get(&DataKey::RecoveryDelaySecs)
            .unwrap_or(DEMO_MIN_RECOVERY_DELAY_SECS)
    }

    /// Returns true when the configured guardian recovery delay is below the 7-day production floor.
    pub fn is_demo_recovery_delay(env: Env) -> bool {
        Self::recovery_delay_secs(env) < PROD_MIN_RECOVERY_DELAY_SECS
    }

    pub fn prod_wasm(env: Env) -> BytesN<32> {
        env.storage().instance().get(&DataKey::ProdWasm).unwrap()
    }

    pub fn canary_wasm(env: Env) -> BytesN<32> {
        env.storage().instance().get(&DataKey::CanaryWasm).unwrap()
    }

    pub fn pending(env: Env) -> Option<PendingPromotion> {
        env.storage().instance().get(&DataKey::Pending)
    }

    pub fn is_paused(env: Env) -> bool {
        env.storage()
            .instance()
            .get(&DataKey::Paused)
            .unwrap_or(false)
    }

    pub fn guardian_nonce(env: Env) -> u64 {
        env.storage()
            .instance()
            .get(&DataKey::GuardianNonce)
            .unwrap_or(0)
    }

    pub fn verifier_nonce(env: Env) -> u64 {
        env.storage()
            .instance()
            .get(&DataKey::VerifierNonce)
            .unwrap_or(0)
    }

    pub fn is_attested(env: Env, wasm_hash: BytesN<32>) -> bool {
        env.storage()
            .persistent()
            .has(&DataKey::Attested(wasm_hash))
    }

    pub fn prod_count(env: Env) -> u32 {
        env.storage()
            .instance()
            .get(&DataKey::ProdCount)
            .unwrap_or(0)
    }

    fn reject_canary(env: &Env, candidate: BytesN<32>, code: u32) -> ProbeResult {
        let prod: BytesN<32> = env.storage().instance().get(&DataKey::ProdWasm).unwrap();
        let c_tag = String::from_str(env, CANARY_TAG);
        env.executable_refs().set(&c_tag, &prod);
        env.storage().instance().set(&DataKey::CanaryWasm, &prod);
        env.storage().instance().remove(&DataKey::Pending);
        ProbeResult {
            passed: false,
            failure_code: code,
            candidate_wasm: candidate,
            unlock_at: 0,
        }
    }
}

#[cfg(feature = "oz-adoption")]
#[contractimpl]
impl FleetSafetyManager {
    /// Promotes a verified, timelocked, SEP-55-attested `candidate_wasm` onto an external
    /// OpenZeppelin `Upgradeable` target contract where this manager holds the `"upgrader"` role.
    /// Enforces the exact same 5-layer gates as `promote_prod`, then invokes
    /// `target.upgrade(candidate_wasm, env.current_contract_address())`.
    pub fn promote_upgradeable(
        env: Env,
        target: Address,
        candidate_wasm: BytesN<32>,
    ) -> Result<(), ManagerError> {
        let admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        admin.require_auth();
        if Self::is_paused(env.clone()) {
            return Err(ManagerError::Paused);
        }
        let pending: PendingPromotion = env
            .storage()
            .instance()
            .get(&DataKey::Pending)
            .ok_or(ManagerError::NotVerified)?;
        if pending.candidate_wasm != candidate_wasm {
            return Err(ManagerError::NotVerified);
        }
        if env.ledger().timestamp() < pending.unlock_at {
            return Err(ManagerError::TimelockActive);
        }
        let req_att: bool = env
            .storage()
            .instance()
            .get(&DataKey::RequireAttestation)
            .unwrap_or(false);
        if req_att && !env.storage().persistent().has(&DataKey::Attested(candidate_wasm.clone())) {
            return Err(ManagerError::UnattestedWasm);
        }

        let self_addr = env.current_contract_address();
        env.invoke_contract::<()>(
            &target,
            &symbol_short!("upgrade"),
            vec![&env, candidate_wasm.clone().into_val(&env), self_addr.into_val(&env)],
        );
        let prev: BytesN<32> = env.storage().instance().get(&DataKey::ProdWasm).unwrap();
        env.storage().instance().set(&DataKey::PrevProdWasm, &prev);
        env.storage().instance().set(&DataKey::ProdWasm, &candidate_wasm);
        env.storage().instance().remove(&DataKey::Pending);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        Ok(())
    }
}
