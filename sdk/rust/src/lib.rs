#![no_std]
//! Drydock Rust SDK — helper trait and message builders for integrating any Soroban factory
//! with CAP-85 ExternalRef canary probes, timelock, ML-DSA-44 guardian veto, and SEP-55 attestations.
use soroban_sdk::{
    xdr::ToXdr, Address, Bytes, BytesN, ContractExecutable, ContractExecutableRef, Env, String,
};

/// Returns a CAP-85 `ContractExecutable::ExternalRef` pointing a newly deployed fleet instance
/// at `manager`'s `"prod"` or `"canary"` tag.
pub fn fleet_external_ref(env: &Env, manager: Address, tag: &str) -> ContractExecutable {
    ContractExecutable::ExternalRef(ContractExecutableRef {
        owner: manager,
        tag: String::from_str(env, tag),
    })
}

/// Builds the canonical `DRYDOCK_SEP55_V2` message signed by the off-chain SEP-55 verifier.
/// Domain-separated by action, manager contract ID, network passphrase hash, and monotonic nonce.
pub fn sep55_attestation_message(
    env: &Env,
    manager: &Address,
    nonce: u64,
    wasm_hash: &BytesN<32>,
    repo_hash: &BytesN<32>,
    attested_at: u64,
) -> Bytes {
    let mut b = Bytes::from_slice(env, b"DRYDOCK_SEP55_V2");
    b.append(&manager.to_xdr(env));
    b.append(&env.ledger().network_id().into());
    b.extend_from_slice(&nonce.to_be_bytes());
    b.append(&wasm_hash.clone().into());
    b.append(&repo_hash.clone().into());
    b.extend_from_slice(&attested_at.to_be_bytes());
    b
}

/// Builds the canonical ML-DSA-44 guardian veto/unpause payload (`DRYDOCK_VETO_V2` / `DRYDOCK_UNPAUSE_V2`).
/// Domain-separated by action, manager contract ID, network passphrase hash, and monotonic nonce.
pub fn guardian_action_message(
    env: &Env,
    action: &[u8],
    manager: &Address,
    nonce: u64,
    wasm_hash: &BytesN<32>,
) -> Bytes {
    let mut b = Bytes::from_slice(env, action);
    b.append(&manager.to_xdr(env));
    b.append(&env.ledger().network_id().into());
    b.extend_from_slice(&nonce.to_be_bytes());
    b.append(&wasm_hash.clone().into());
    b
}
