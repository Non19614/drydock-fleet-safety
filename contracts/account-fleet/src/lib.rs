#![no_std]
//! Second Fleet Application: Per-User Smart-Account Fleet (CustomAccountInterface).
//! Each user deploys a lightweight Ed25519 smart account pointing to CAP-85 ExternalRef("account-prod").
//! Upgrades to all user smart accounts pass through Drydock's canary + timelock + guardian veto + SEP-55 gate.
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
pub struct SmartAccountV1;

#[contractimpl]
impl SmartAccountV1 {
    pub fn __constructor(env: Env, owner_pk: BytesN<32>) {
        env.storage().instance().set(&AccKey::Owner, &owner_pk);
        env.storage().instance().set(&AccKey::Version, &1u32);
    }

    pub fn version(env: Env) -> u32 {
        env.storage().instance().get(&AccKey::Version).unwrap_or(1)
    }

    pub fn owner(env: Env) -> BytesN<32> {
        env.storage().instance().get(&AccKey::Owner).unwrap()
    }

    pub fn verify_auth(env: Env, payload: BytesN<32>, signature: BytesN<64>) {
        let pk: BytesN<32> = env.storage().instance().get(&AccKey::Owner).unwrap();
        let msg: Bytes = payload.into();
        env.crypto().ed25519_verify(&pk, &msg, &signature);
    }
}

#[contractimpl]
impl CustomAccountInterface for SmartAccountV1 {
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

#[cfg(test)]
mod tests {
    use super::*;
    use soroban_sdk::Env;

    #[test]
    fn smart_account_v1_initializes_owner_and_version() {
        let env = Env::default();
        let pk = BytesN::from_array(&env, &[42u8; 32]);
        let id = env.register(SmartAccountV1, (&pk,));
        let client = SmartAccountV1Client::new(&env, &id);
        assert_eq!(client.version(), 1);
        assert_eq!(client.owner(), pk);
    }

    #[test]
    #[should_panic]
    fn smart_account_v1_check_auth_rejects_bad_signature() {
        let env = Env::default();
        let pk = BytesN::from_array(&env, &[42u8; 32]);
        let id = env.register(SmartAccountV1, (&pk,));
        let payload = env.crypto().sha256(&Bytes::from_slice(&env, b"test"));
        let bad_sig = BytesN::from_array(&env, &[0u8; 64]);
        env.as_contract(&id, || {
            let _ = SmartAccountV1::__check_auth(env.clone(), payload, bad_sig, Vec::new(&env));
        });
    }
}
