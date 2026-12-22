import assert from "node:assert/strict";
import type * as StellarSdk from "@stellar/stellar-sdk" with { "resolution-mode": "import" };
const { Networks } = require("@stellar/stellar-sdk") as typeof StellarSdk;
import { DrydockClient } from "./index.js";

const cid = "CBU2F5J6JB3W7ENY22ZEBZ3J5X36E7XKH4AEMVWOP7YRYMIODOPRNKNM";
const client = new DrydockClient(cid);
const wasmHash = Buffer.alloc(32, 0xab);

const opStage = client.stageCanaryOp(wasmHash);
assert.ok(opStage, "stageCanaryOp should build an XDR operation");

const opProbe = client.probeMultiActorOp(
  "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7",
  25_000_000,
  30_000_000
);
assert.ok(opProbe, "probeMultiActorOp should build an XDR operation");

const { repoHash, payload } = DrydockClient.buildSep55Payload(
  cid,
  Networks.TESTNET,
  0,
  wasmHash,
  "github:drydock/fleet-safety",
  1797880000
);
assert.equal(repoHash.length, 32);
assert.ok(payload.length > 16 + 32 + 32 + 8 + 8, "V2 payload must include contract XDR + network_id + nonce");

const gPayload = DrydockClient.buildGuardianPayload("DRYDOCK_VETO_V2", cid, Networks.TESTNET, 0, wasmHash);
assert.ok(gPayload.length > 15 + 32 + 8 + 32, "Guardian V2 payload must include contract XDR + network_id + nonce");

const opAtt = client.submitAttestationOp(0, wasmHash, repoHash, 1797880000, Buffer.alloc(64, 0x11));
assert.ok(opAtt, "submitAttestationOp should build an XDR operation");

const opProm = client.promoteProdOp(wasmHash);
assert.ok(opProm, "promoteProdOp should build an XDR operation");

const opVeto = client.guardianVetoOp(0, Buffer.alloc(2420, 0x22));
assert.ok(opVeto, "guardianVetoOp should build an XDR operation");

const opRb = client.rollbackProdOp();
assert.ok(opRb, "rollbackProdOp should build an XDR operation");

console.log("PASS Drydock TS SDK (typed): 7/7 operation & payload builders verified.");
