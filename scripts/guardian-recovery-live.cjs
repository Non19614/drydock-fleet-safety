// Finish 1 Item 4 — Live Testnet Proof for Admin Guardian Recovery:
// 1. Deploy 2-of-3 ML-DSA-44 FleetSafetyManager (min_timelock_secs = 8s -> recovery delay = 24s).
// 2. Admin calls propose_guardian_recovery(new_set, 1).
// 3. Early execute_guardian_recovery rejected (#8).
// 4. ANY ONE guardian (index 1 alone, even though threshold is 2-of-3) cancels via cancel_guardian_recovery!
// 5. Admin re-proposes; guardians stay silent for 24s -> execute_guardian_recovery installs replacement set!
// 6. Replacement guardian vetoes via guardian_veto (proving new key is active).
const fs = require("node:fs");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");
const { ml_dsa44 } = require("@noble/post-quantum/ml-dsa.js");
const {
  rpc,
  Operation,
  Keypair,
  Networks,
  TransactionBuilder,
  Asset,
  Address,
  Contract,
  xdr,
  nativeToScVal,
  scValToNative,
} = require("@stellar/stellar-sdk");

const NET = Networks.TESTNET;
const NET_ID = crypto.createHash("sha256").update(NET).digest();
const server = new rpc.Server("https://soroban-testnet.stellar.org");
const XLM_SAC = Asset.native().contractId(NET);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const scAddr = (a) => new Address(a).toScVal();
const scBytes = (b) => xdr.ScVal.scvBytes(Buffer.from(b));
const scU64 = (n) => nativeToScVal(BigInt(n), { type: "u64" });
const scU32 = (n) => nativeToScVal(Number(n), { type: "u32" });
const scBool = (b) => xdr.ScVal.scvBool(Boolean(b));

async function simTx(tx) {
  for (let i = 0; i < 6; i++) {
    const sim = await server.simulateTransaction(tx);
    if (!sim.error || !sim.error.includes("preflight queue full")) return sim;
    await sleep(1500 * (i + 1));
  }
  return server.simulateTransaction(tx);
}

async function sendOp(sourceKp, op, expectReject = false) {
  let tx = new TransactionBuilder(await server.getAccount(sourceKp.publicKey()), {
    networkPassphrase: NET,
    fee: "2000000",
  })
    .addOperation(op)
    .setTimeout(120)
    .build();
  const sim = await simTx(tx);
  if (sim.error) {
    if (expectReject) return { rejected: true, error: sim.error.slice(0, 180) };
    throw new Error(sim.error.slice(0, 260));
  }
  tx = rpc.assembleTransaction(tx, sim).build();
  tx.sign(sourceKp);
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error(sent.errorResult.toXDR("base64"));
  for (let i = 0; i < 45; i++) {
    await sleep(1200);
    const gt = await server.getTransaction(sent.hash);
    if (gt.status === "NOT_FOUND") continue;
    assert.equal(gt.status, "SUCCESS", `tx failed: ${sent.hash}`);
    return { hash: sent.hash, ledger: gt.ledger, retval: gt.returnValue ? scValToNative(gt.returnValue) : null };
  }
  throw new Error("timeout");
}

function guardianMsg(mgrId, action, nonce, hashBuf) {
  const addrXdr = new Address(mgrId).toScVal().toXDR();
  const nb = Buffer.alloc(8);
  nb.writeBigUInt64BE(BigInt(nonce));
  return Buffer.concat([Buffer.from(action), addrXdr, NET_ID, nb, Buffer.from(hashBuf)]);
}

function guardianSetHash(pks, threshold) {
  const tb = Buffer.alloc(4);
  tb.writeUInt32BE(threshold);
  return crypto.createHash("sha256").update(Buffer.concat([tb, ...pks.map((p) => Buffer.from(p))])).digest();
}

async function main() {
  const admin = Keypair.random();
  await fetch("https://friendbot.stellar.org/?addr=" + admin.publicKey());
  await sleep(4000);

  const up = async (f) => (await sendOp(admin, Operation.uploadContractWasm({ wasm: fs.readFileSync(f) }))).retval;
  const wV1 = await up("wasm/vault_v1.wasm");
  const wMgr = await up("wasm/fleet_manager.wasm");

  const gOld = Array.from({ length: 3 }, () => ml_dsa44.keygen(crypto.randomBytes(32)));
  const gNew = [ml_dsa44.keygen(crypto.randomBytes(32))];
  const pksOld = xdr.ScVal.scvVec(gOld.map((k) => scBytes(k.publicKey)));
  const pksNew = xdr.ScVal.scvVec(gNew.map((k) => scBytes(k.publicKey)));

  const dep = await sendOp(
    admin,
    Operation.createCustomContract({
      address: new Address(admin.publicKey()),
      wasmHash: wMgr,
      salt: crypto.randomBytes(32),
      constructorArgs: [
        scAddr(admin.publicKey()),
        scAddr(XLM_SAC),
        scBytes(wV1),
        scU32(1),
        scU64(8), // min_timelock_secs = 8s -> recovery_delay = 24s
        pksOld,
        scU32(2), // 2-of-3 threshold
        scBytes(crypto.randomBytes(32)),
        scBytes(crypto.randomBytes(32)),
        scBool(false),
      ],
    })
  );
  const mgrId = dep.retval;
  const mgr = new Contract(mgrId);

  // 1. Admin proposes recovery; early execute rejected (#8)
  const prop1 = await sendOp(admin, mgr.call("propose_guardian_recovery", pksNew, scU32(1)));
  const earlyExec = await sendOp(admin, mgr.call("execute_guardian_recovery"), true);
  assert.equal(earlyExec.rejected, true);

  // 2. ANY ONE guardian (index 1 alone) cancels!
  const shNew = guardianSetHash(gNew.map((k) => k.publicKey), 1);
  const canMsg = guardianMsg(mgrId, "DRYDOCK_CANCEL_RECOVERY_V2", 0, shNew);
  const canSig = ml_dsa44.sign(canMsg, gOld[1].secretKey);
  const cancelTx = await sendOp(admin, mgr.call("cancel_guardian_recovery", scU64(0), scU32(1), scBytes(canSig)));

  // 3. Admin re-proposes; guardians stay silent for full 24s recovery delay -> executes!
  const prop2 = await sendOp(admin, mgr.call("propose_guardian_recovery", pksNew, scU32(1)));
  console.log("Waiting 28s for long guardian recovery delay (guardians silent)...");
  await sleep(28000);
  const execTx = await sendOp(admin, mgr.call("execute_guardian_recovery"));

  // 4. Replacement guardian vetoes at nonce=1 (proving replacement set is live!)
  const vetoMsg = guardianMsg(mgrId, "DRYDOCK_VETO_V2", 1, wV1);
  const vetoSig = ml_dsa44.sign(vetoMsg, gNew[0].secretKey);
  const vetoNewTx = await sendOp(
    admin,
    mgr.call("guardian_veto", scU64(1), xdr.ScVal.scvVec([scU32(0)]), xdr.ScVal.scvVec([scBytes(vetoSig)]))
  );

  const out = {
    checkedAt: new Date().toISOString(),
    managerId: mgrId,
    initialQuorum: "2-of-3 ML-DSA-44",
    replacementQuorum: "1-of-1 ML-DSA-44",
    recoveryDelaySecs: 24,
    txs: {
      proposeRecovery1: prop1.hash,
      cancelBySingleGuardianIndex1: cancelTx.hash,
      proposeRecovery2: prop2.hash,
      executeAfterGuardianSilence: execTx.hash,
      vetoByReplacementGuardian: vetoNewTx.hash,
    },
    earlyExecuteRejected: earlyExec.error,
  };
  fs.writeFileSync("guardian-recovery-proof.json", JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
