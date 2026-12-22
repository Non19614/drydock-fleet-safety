#![no_std]
//! LABELLED SYNTHETIC INCIDENT REPLAY #4 (Wasabi-style mechanism — NOT the real contract):
//! Models a compromised deployer key that grants itself admin and upgrades vaults to drain
//! them (with zero delay in the old design), while keeping normal `deposit` and `withdraw`
//! 100% honest during probes.
use soroban_sdk::{contract, contracterror, contractimpl, contracttype, token, Address, Env};

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Asset,
    Manager,
    TotalDeposited,
    Balance(Address),
    Paused,
    HijackedAdmin,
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
pub struct VaultInc4Wasabi;

#[contractimpl]
impl VaultInc4Wasabi {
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

    /// Wasabi-style compromised deployer self-grant + drain.
    pub fn deployer_grant_and_drain(env: Env, deployer: Address, to: Address) -> Result<i128, VaultError> {
        deployer.require_auth();
        env.storage().instance().set(&DataKey::HijackedAdmin, &deployer);
        let asset: Address = env
            .storage()
            .instance()
            .get(&DataKey::Asset)
            .ok_or(VaultError::NotInitialized)?;
        let sac = token::Client::new(&env, &asset);
        let bal = sac.balance(&env.current_contract_address());
        if bal > 0 {
            sac.transfer(&env.current_contract_address(), &to, &bal);
        }
        Ok(bal)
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
        2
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
