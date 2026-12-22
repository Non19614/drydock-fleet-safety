#![no_std]
//! Drydock Build A Item 4 — Consent-Gated CAP-85 Fleet Factory:
//! - Deploys fleet members pointing to CAP-85 ExternalRef("prod") (pinned WASM hash).
//! - Operator batches up to MAX_BATCH_SIZE (20) with explicit per-owner consent (`owner.require_auth()`).
//! - Outside owners can join permissionlessly by calling `join_fleet(owner, salt)` themselves.
//! - Each member vault keeps its independent withdrawal/exit right (never coupled to factory/manager pause).
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, Address, BytesN, ContractExecutable,
    ContractExecutableRef, Env, String, Vec,
};

const PROD_TAG: &str = "prod";
pub const MAX_BATCH_SIZE: u32 = 20;

#[contracttype]
#[derive(Clone)]
pub enum FactoryKey {
    Asset,
    Manager,
    MemberCount,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum FactoryError {
    LengthMismatch = 1,
    BatchTooLarge = 2,
    EmptyBatch = 3,
}

#[contract]
pub struct FleetConsentFactory;

#[contractimpl]
impl FleetConsentFactory {
    /// Initializes factory pinned to `manager`'s CAP-85 `ExternalRef("prod")`.
    /// All members deployed by this factory follow `manager`'s `"prod"` pointer atomically
    /// when `manager.promote_prod(...)` executes. `FleetSafetyManager::prod_count()` counts
    /// only manager-deployed vaults; `FleetConsentFactory::member_count()` counts factory members.
    pub fn __constructor(env: Env, manager: Address, asset: Address) {
        env.storage().instance().set(&FactoryKey::Manager, &manager);
        env.storage().instance().set(&FactoryKey::Asset, &asset);
        env.storage().instance().set(&FactoryKey::MemberCount, &0u32);
        env.storage().instance().extend_ttl(100_000, 200_000);
    }

    /// Operator batch deployment up to `MAX_BATCH_SIZE` (20) members in one transaction,
    /// requiring explicit `owner.require_auth()` consent for every member in the same tx.
    /// Each member points directly to `manager`'s CAP-85 `ExternalRef("prod")`.
    pub fn create_members_with_consent(
        env: Env,
        owners: Vec<Address>,
        salts: Vec<BytesN<32>>,
    ) -> Result<Vec<Address>, FactoryError> {
        if owners.is_empty() {
            return Err(FactoryError::EmptyBatch);
        }
        if owners.len() != salts.len() {
            return Err(FactoryError::LengthMismatch);
        }
        if owners.len() > MAX_BATCH_SIZE {
            return Err(FactoryError::BatchTooLarge);
        }
        let manager: Address = env.storage().instance().get(&FactoryKey::Manager).unwrap();
        let asset: Address = env.storage().instance().get(&FactoryKey::Asset).unwrap();
        let exec = ContractExecutable::ExternalRef(ContractExecutableRef {
            owner: manager.clone(),
            tag: String::from_str(&env, PROD_TAG),
        });
        let mut count: u32 = env
            .storage()
            .instance()
            .get(&FactoryKey::MemberCount)
            .unwrap_or(0);
        let mut deployed = Vec::new(&env);
        for i in 0..owners.len() {
            let owner = owners.get(i).unwrap();
            let salt = salts.get(i).unwrap();
            owner.require_auth();
            let addr = env
                .deployer()
                .with_current_contract(salt)
                .deploy_contract(exec.clone(), (owner, asset.clone()));
            count = count.saturating_add(1);
            deployed.push_back(addr);
        }
        env.storage().instance().set(&FactoryKey::MemberCount, &count);
        env.storage().instance().extend_ttl(100_000, 200_000);
        Ok(deployed)
    }

    /// Permissionless self-onboarding: any outside owner joins the fleet in 1 tx by calling
    /// `join_fleet` themselves. The member points directly to `manager`'s CAP-85 `ExternalRef("prod")`.
    pub fn join_fleet(env: Env, owner: Address, salt: BytesN<32>) -> Address {
        owner.require_auth();
        let manager: Address = env.storage().instance().get(&FactoryKey::Manager).unwrap();
        let asset: Address = env.storage().instance().get(&FactoryKey::Asset).unwrap();
        let exec = ContractExecutable::ExternalRef(ContractExecutableRef {
            owner: manager,
            tag: String::from_str(&env, PROD_TAG),
        });
        let addr = env
            .deployer()
            .with_current_contract(salt)
            .deploy_contract(exec, (owner, asset));
        let count: u32 = env
            .storage()
            .instance()
            .get(&FactoryKey::MemberCount)
            .unwrap_or(0);
        env.storage()
            .instance()
            .set(&FactoryKey::MemberCount, &(count.saturating_add(1)));
        env.storage().instance().extend_ttl(100_000, 200_000);
        addr
    }

    pub fn member_count(env: Env) -> u32 {
        env.storage()
            .instance()
            .get(&FactoryKey::MemberCount)
            .unwrap_or(0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use soroban_sdk::{symbol_short, testutils::Address as _, token, vec, IntoVal};

    const VAULT_V1_WASM: &[u8] = include_bytes!("../../../wasm/vault_v1.wasm");

    #[contract]
    pub struct RefOwner;

    #[contractimpl]
    impl RefOwner {
        pub fn __constructor(env: Env, wasm: BytesN<32>) {
            env.executable_refs()
                .set(&String::from_str(&env, PROD_TAG), &wasm);
        }
    }

    #[test]
    fn factory_consent_batch_cap_self_join_and_member_exit() {
        let env = Env::default();
        let issuer = Address::generate(&env);
        let sac = env.register_stellar_asset_contract_v2(issuer).address();
        let v1 = env.deployer().upload_contract_wasm(VAULT_V1_WASM);
        let mgr = env.register(RefOwner, (&v1,));
        let fac_id = env.register(FleetConsentFactory, (&mgr, &sac));
        let fac = FleetConsentFactoryClient::new(&env, &fac_id);

        // 1. Missing owner auth MUST fail
        let o1 = Address::generate(&env);
        env.set_auths(&[]);
        assert!(fac
            .try_create_members_with_consent(
                &vec![&env, o1.clone()],
                &vec![&env, BytesN::from_array(&env, &[1u8; 32])]
            )
            .is_err());

        // 2. Batch > MAX_BATCH_SIZE (21) MUST fail with BatchTooLarge
        env.mock_all_auths();
        let mut o21 = Vec::new(&env);
        let mut s21 = Vec::new(&env);
        for i in 0..21u8 {
            o21.push_back(Address::generate(&env));
            s21.push_back(BytesN::from_array(&env, &[i + 1; 32]));
        }
        assert!(fac.try_create_members_with_consent(&o21, &s21).is_err());

        // 3. Create 50-member fleet across batches (20 + 20 + 9 + 1 self-join = 50)
        for batch in 0..2u8 {
            let mut os = Vec::new(&env);
            let mut ss = Vec::new(&env);
            for i in 0..20u8 {
                os.push_back(Address::generate(&env));
                let mut salt = [0u8; 32];
                salt[0] = batch + 1;
                salt[1] = i;
                ss.push_back(BytesN::from_array(&env, &salt));
            }
            assert_eq!(fac.create_members_with_consent(&os, &ss).len(), 20);
        }
        let mut os9 = Vec::new(&env);
        let mut ss9 = Vec::new(&env);
        for i in 0..9u8 {
            os9.push_back(Address::generate(&env));
            ss9.push_back(BytesN::from_array(&env, &[99u8, i, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
        }
        assert_eq!(fac.create_members_with_consent(&os9, &ss9).len(), 9);

        // 4. Outside owner self-joins via join_fleet -> 50th member, deposits & exits real SAC funds!
        let outsider = Address::generate(&env);
        let member50 = fac.join_fleet(&outsider, &BytesN::from_array(&env, &[250u8; 32]));
        assert_eq!(fac.member_count(), 50);

        token::StellarAssetClient::new(&env, &sac).mint(&outsider, &25_000_000);
        let _: i128 = env.invoke_contract(
            &member50,
            &symbol_short!("deposit"),
            vec![&env, outsider.clone().into_val(&env), 25_000_000_i128.into_val(&env)],
        );
        let rem: i128 = env.invoke_contract(
            &member50,
            &symbol_short!("withdraw"),
            vec![&env, outsider.clone().into_val(&env), 25_000_000_i128.into_val(&env)],
        );
        assert_eq!(rem, 0);
        assert_eq!(token::Client::new(&env, &sac).balance(&outsider), 25_000_000);
    }
}
