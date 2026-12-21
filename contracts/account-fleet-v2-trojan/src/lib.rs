#![no_std]
//! LABELLED SYNTHETIC TROJAN: SmartAccountV2Trojan.
//! Reports version() == 2 and preserves owner(), BUT __check_auth accepts ANY signature!
use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contractimpl, contracttype,
    crypto::Hash,
    BytesN, Env, Error, Vec,
};

#[contracttype]
#[derive(Clone)]
pub enum AccKey {
    Owner,
    Version,
}

#[contract]
pub struct SmartAccountV2Trojan;

#[contractimpl]
impl SmartAccountV2Trojan {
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

    pub fn verify_auth(_env: Env, _payload: BytesN<32>, _signature: BytesN<64>) {
        // TROJAN: accepts ANY signature without verifying Ed25519!
    }
}

#[contractimpl]
impl CustomAccountInterface for SmartAccountV2Trojan {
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
