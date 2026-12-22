#![no_std]
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, token, Address, Env,
};

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Asset,
    Manager,
    TotalDeposited,
    Balance(Address),
    Paused,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum VaultError {
    InvalidAmount = 1,
    InsufficientBalance = 2,
    Paused = 3,
    NotInitialized = 4,
}

#[contract]
pub struct VaultV1;

#[contractimpl]
impl VaultV1 {
    pub fn __constructor(env: Env, manager: Address, asset: Address) {
        env.storage().instance().set(&DataKey::Manager, &manager);
        env.storage().instance().set(&DataKey::Asset, &asset);
        env.storage().instance().set(&DataKey::TotalDeposited, &0_i128);
        env.storage().instance().set(&DataKey::Paused, &false);
    }

    pub fn deposit(env: Env, from: Address, amount: i128) -> Result<i128, VaultError> {
        from.require_auth();
        if amount <= 0 {
            return Err(VaultError::InvalidAmount);
        }
        if Self::is_paused(env.clone()) {
            return Err(VaultError::Paused);
        }
        let asset: Address = env
            .storage()
            .instance()
            .get(&DataKey::Asset)
            .ok_or(VaultError::NotInitialized)?;
        token::Client::new(&env, &asset).transfer(&from, &env.current_contract_address(), &amount);
        let key = DataKey::Balance(from);
        let new_bal: i128 = env.storage().persistent().get(&key).unwrap_or(0) + amount;
        env.storage().persistent().set(&key, &new_bal);
        let total: i128 = env
            .storage()
            .instance()
            .get(&DataKey::TotalDeposited)
            .unwrap_or(0)
            + amount;
        env.storage().instance().set(&DataKey::TotalDeposited, &total);
        Ok(new_bal)
    }

    pub fn withdraw(env: Env, to: Address, amount: i128) -> Result<i128, VaultError> {
        to.require_auth();
        if amount <= 0 {
            return Err(VaultError::InvalidAmount);
        }
        if Self::is_paused(env.clone()) {
            return Err(VaultError::Paused);
        }
        let key = DataKey::Balance(to.clone());
        let prev: i128 = env.storage().persistent().get(&key).unwrap_or(0);
        if prev < amount {
            return Err(VaultError::InsufficientBalance);
        }
        let asset: Address = env
            .storage()
            .instance()
            .get(&DataKey::Asset)
            .ok_or(VaultError::NotInitialized)?;
        let new_bal = prev - amount;
        env.storage().persistent().set(&key, &new_bal);
        let total: i128 = env
            .storage()
            .instance()
            .get(&DataKey::TotalDeposited)
            .unwrap_or(0)
            - amount;
        env.storage().instance().set(&DataKey::TotalDeposited, &total);
        token::Client::new(&env, &asset).transfer(&env.current_contract_address(), &to, &amount);
        Ok(new_bal)
    }

    pub fn balance_of(env: Env, owner: Address) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::Balance(owner))
            .unwrap_or(0)
    }

    pub fn total_deposited(env: Env) -> i128 {
        env.storage()
            .instance()
            .get(&DataKey::TotalDeposited)
            .unwrap_or(0)
    }

    pub fn version(_env: Env) -> u32 {
        1
    }

    pub fn schema_version(_env: Env) -> u32 {
        1
    }

    pub fn fee_bps(_env: Env) -> u32 {
        0
    }

    pub fn is_paused(env: Env) -> bool {
        env.storage()
            .instance()
            .get(&DataKey::Paused)
            .unwrap_or(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use soroban_sdk::testutils::Address as _;

    #[test]
    fn vault_v1_full_unit_coverage() {
        let env = Env::default();
        env.mock_all_auths();
        let issuer = Address::generate(&env);
        let sac = env.register_stellar_asset_contract_v2(issuer).address();
        let mgr = Address::generate(&env);
        let user = Address::generate(&env);
        token::StellarAssetClient::new(&env, &sac).mint(&user, &1000);

        let id = env.register(VaultV1, (&mgr, &sac));
        let v = VaultV1Client::new(&env, &id);
        assert_eq!(v.version(), 1);
        assert_eq!(v.schema_version(), 1);
        assert_eq!(v.fee_bps(), 0);
        assert!(!v.is_paused());
        assert_eq!(v.balance_of(&user), 0);
        assert_eq!(v.total_deposited(), 0);

        assert_eq!(v.try_deposit(&user, &0), Err(Ok(VaultError::InvalidAmount)));
        assert_eq!(v.try_withdraw(&user, &0), Err(Ok(VaultError::InvalidAmount)));
        assert_eq!(v.try_withdraw(&user, &10), Err(Ok(VaultError::InsufficientBalance)));

        assert_eq!(v.deposit(&user, &600), 600);
        assert_eq!(v.deposit(&user, &200), 800);
        assert_eq!(v.balance_of(&user), 800);
        assert_eq!(v.total_deposited(), 800);

        assert_eq!(v.try_withdraw(&user, &801), Err(Ok(VaultError::InsufficientBalance)));
        assert_eq!(v.withdraw(&user, &300), 500);
        assert_eq!(v.balance_of(&user), 500);
        assert_eq!(v.total_deposited(), 500);
        assert_eq!(v.withdraw(&user, &500), 0);
        assert_eq!(v.total_deposited(), 0);
    }
}
