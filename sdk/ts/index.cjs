// Drydock TypeScript SDK — integrate CAP-85 multi-actor canary + timelock + SEP-55 gate
const crypto = require("node:crypto");
const { Contract, Address, xdr, nativeToScVal } = require("@stellar/stellar-sdk");

const scAddr = (a) => new Address(a).toScVal();
const scBytes = (b) => xdr.ScVal.scvBytes(Buffer.from(b));
const scI128 = (n) => nativeToScVal(BigInt(n), { type: "i128" });
const scU64 = (n) => nativeToScVal(BigInt(n), { type: "u64" });

class DrydockClient {
  constructor(managerContractId) {
    this.managerId = managerContractId;
    this.contract = new Contract(managerContractId);
  }
  stageCanaryOp(wasmHashBuf) {
    return this.contract.call("stage_canary", scBytes(wasmHashBuf));
  }
  probeMultiActorOp(actorAddr, amount1Stroops, amount2Stroops) {
    return this.contract.call("probe_multi_actor", scAddr(actorAddr), scI128(amount1Stroops), scI128(amount2Stroops));
  }
  submitAttestationOp(nonce, wasmHashBuf, repoHashBuf, attestedAtSec, ed25519SigBuf) {
    return this.contract.call("submit_attestation", scU64(nonce), scBytes(wasmHashBuf), scBytes(repoHashBuf), scU64(attestedAtSec), scBytes(ed25519SigBuf));
  }
  promoteProdOp(wasmHashBuf) {
    return this.contract.call("promote_prod", scBytes(wasmHashBuf));
  }
  guardianVetoOp(nonce, mlDsa44SigBuf) {
    return this.contract.call("guardian_veto", scU64(nonce), scBytes(mlDsa44SigBuf));
  }
  rollbackProdOp() {
    return this.contract.call("rollback_prod");
  }
  static buildSep55Payload(managerId, networkPassphrase, nonce, wasmHashBuf, repoStr, attestedAtSec) {
    const contractXdr = new Address(managerId).toScVal().toXDR();
    const netId = crypto.createHash("sha256").update(networkPassphrase, "utf8").digest();
    const nBuf = Buffer.alloc(8);
    nBuf.writeBigUInt64BE(BigInt(nonce));
    const repoHash = crypto.createHash("sha256").update(repoStr, "utf8").digest();
    const ts = Buffer.alloc(8);
    ts.writeBigUInt64BE(BigInt(attestedAtSec));
    return {
      repoHash,
      payload: Buffer.concat([
        Buffer.from("DRYDOCK_SEP55_V2", "utf8"),
        contractXdr,
        netId,
        nBuf,
        Buffer.from(wasmHashBuf),
        repoHash,
        ts,
      ]),
    };
  }
  static buildGuardianPayload(action, managerId, networkPassphrase, nonce, wasmHashBuf) {
    const contractXdr = new Address(managerId).toScVal().toXDR();
    const netId = crypto.createHash("sha256").update(networkPassphrase, "utf8").digest();
    const nBuf = Buffer.alloc(8);
    nBuf.writeBigUInt64BE(BigInt(nonce));
    return Buffer.concat([
      Buffer.from(action, "utf8"),
      contractXdr,
      netId,
      nBuf,
      Buffer.from(wasmHashBuf),
    ]);
  }
}

module.exports = { DrydockClient };
