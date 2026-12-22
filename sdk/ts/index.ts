// Drydock TypeScript SDK — integrate CAP-85 multi-actor canary + timelock + SEP-55 gate
import crypto from "node:crypto";
import type * as StellarSdk from "@stellar/stellar-sdk" with { "resolution-mode": "import" };
const { Contract, Address, xdr, nativeToScVal } = require("@stellar/stellar-sdk") as typeof StellarSdk;

export type BytesInput = Uint8Array | Buffer;

export type GuardianAction =
  | "DRYDOCK_VETO_V2"
  | "DRYDOCK_UNPAUSE_V2"
  | "DRYDOCK_ROLLBACK_V2"
  | "DRYDOCK_ROTATE_GUARDIAN_V2"
  | "DRYDOCK_CANCEL_ROTATION_V2"
  | "DRYDOCK_CANCEL_RECOVERY_V2";

export interface Sep55PayloadResult {
  repoHash: Buffer;
  payload: Buffer;
}

const scAddr = (addr: string): StellarSdk.xdr.ScVal => new Address(addr).toScVal();
const scBytes = (buf: BytesInput): StellarSdk.xdr.ScVal => xdr.ScVal.scvBytes(Buffer.from(buf));
const scI128 = (n: bigint | number): StellarSdk.xdr.ScVal => nativeToScVal(BigInt(n), { type: "i128" });
const scU64 = (n: bigint | number): StellarSdk.xdr.ScVal => nativeToScVal(BigInt(n), { type: "u64" });

export class DrydockClient {
  public readonly managerId: string;
  public readonly contract: StellarSdk.Contract;

  constructor(managerContractId: string) {
    this.managerId = managerContractId;
    this.contract = new Contract(managerContractId);
  }

  stageCanaryOp(wasmHashBuf: BytesInput): StellarSdk.xdr.Operation {
    return this.contract.call("stage_canary", scBytes(wasmHashBuf));
  }

  probeMultiActorOp(
    actorAddr: string,
    amount1Stroops: bigint | number,
    amount2Stroops: bigint | number
  ): StellarSdk.xdr.Operation {
    return this.contract.call(
      "probe_multi_actor",
      scAddr(actorAddr),
      scI128(amount1Stroops),
      scI128(amount2Stroops)
    );
  }

  submitAttestationOp(
    nonce: bigint | number,
    wasmHashBuf: BytesInput,
    repoHashBuf: BytesInput,
    attestedAtSec: bigint | number,
    ed25519SigBuf: BytesInput
  ): StellarSdk.xdr.Operation {
    return this.contract.call(
      "submit_attestation",
      scU64(nonce),
      scBytes(wasmHashBuf),
      scBytes(repoHashBuf),
      scU64(attestedAtSec),
      scBytes(ed25519SigBuf)
    );
  }

  promoteProdOp(wasmHashBuf: BytesInput): StellarSdk.xdr.Operation {
    return this.contract.call("promote_prod", scBytes(wasmHashBuf));
  }

  guardianVetoOp(nonce: bigint | number, mlDsa44SigBuf: BytesInput): StellarSdk.xdr.Operation {
    return this.contract.call("guardian_veto", scU64(nonce), scBytes(mlDsa44SigBuf));
  }

  rollbackProdOp(): StellarSdk.xdr.Operation {
    return this.contract.call("rollback_prod");
  }

  static buildSep55Payload(
    managerId: string,
    networkPassphrase: string,
    nonce: bigint | number,
    wasmHashBuf: BytesInput,
    repoStr: string,
    attestedAtSec: bigint | number
  ): Sep55PayloadResult {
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

  static buildGuardianPayload(
    action: GuardianAction,
    managerId: string,
    networkPassphrase: string,
    nonce: bigint | number,
    wasmHashBuf: BytesInput
  ): Buffer {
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
