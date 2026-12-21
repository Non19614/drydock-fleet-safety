#![no_std]
//! Smart-Account Fleet V2: upgraded CustomAccountInterface executable.
//! Preserves AccKey::Owner storage layout and reports version() == 2.
use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contractimpl, contracttype,
    crypto::Hash,
    Bytes, BytesN, Env, Error, Vec,
};

#[contracttype]
#[derive(Clone)]
pub enum AccKey {
    Owner,
    Version,
}

#[contract]
pub struct SmartAccountV2;

#[contractimpl]
impl SmartAccountV2 {
    pub fn __constructor(env: Env, owner_pk: BytesN<32>) {
        env.storage().instance().set(&AccKey::Owner, &owner_pk);
        env.storage().instance().set(&AccKey::Version, &2u32);
    }

    pub fn version(_env: Env) -> u32 {
        2u32
    }

    pub fn owner(env: Env) -> BytesN<32> {
        env.storage().instance().get(&AccKey::Owner).unwrap()
    }

    pub fn verify_auth(env: Env, payload: BytesN<32>, signature: BytesN<64>) {
        let pk: BytesN<32> = env.storage().instance().get(&AccKey::Owner).unwrap();
        let msg: Bytes = payload.into();
        env.crypto().ed25519_verify(&pk, &msg, &signature);
    }

    /// Triggers real Soroban host `__check_auth` on this smart account.
    pub fn ping(env: Env) -> u32 {
        env.current_contract_address().require_auth();
        2u32
    }
}

#[contractimpl]
impl CustomAccountInterface for SmartAccountV2 {
    type Signature = BytesN<64>;
    type Error = Error;

    #[allow(non_snake_case)]
    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        signature: BytesN<64>,
        _auth_contexts: Vec<Context>,
    ) -> Result<(), Error> {
        Self::verify_auth(env, signature_payload.into(), signature);
        Ok(())
    }
}
