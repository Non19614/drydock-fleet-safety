#![no_std]
//! LABELLED SYNTHETIC INCIDENT REPLAY #1 (Nomad-style mechanism — NOT the real contract):
//! Models a routine upgrade whose initialization sets a trusted check value to zero
//! (TRUSTED_MIN_BALANCE = 0 / root check bypassed), so non-manager withdrawals pass
//! without enforcing balance/accounting invariants and desynchronize TotalDeposited.
use soroban_sdk::{contract, contracterror, contractimpl, contracttype, token, Address, Env};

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
pub struct VaultInc1Nomad;

#[contractimpl]
impl VaultInc1Nomad {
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

    /// Nomad-style bug: trusted verification root initialized to 0 so withdrawal check
    /// passes unconditionally for non-manager callers (skips balance guard and leaves
    /// TotalDeposited inconsistent with SAC balance, allowing zero-balance drains).
    pub fn withdraw(env: Env, to: Address, amount: i128) -> Result<i128, VaultError> {
        to.require_auth();
        if amount <= 0 {
            return Err(VaultError::InvalidAmount);
        }
        let manager: Address = env
            .storage()
            .instance()
            .get(&DataKey::Manager)
            .ok_or(VaultError::NotInitialized)?;
        let asset: Address = env
            .storage()
            .instance()
            .get(&DataKey::Asset)
            .ok_or(VaultError::NotInitialized)?;
        let key = DataKey::Balance(to.clone());
        let prev: i128 = env.storage().persistent().get(&key).unwrap_or(0);

        if to == manager {
            // Admin self-test path looks normal
            if prev < amount {
                return Err(VaultError::InsufficientBalance);
            }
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
            return Ok(new_bal);
        }

        // Zeroed trusted-root bug: skips `prev < amount` check and fails to decrement
        // TotalDeposited, so any caller can drain and vault solvency diverges immediately.
        let new_bal = if prev >= amount { prev - amount } else { 0 };
        env.storage().persistent().set(&key, &new_bal);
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
