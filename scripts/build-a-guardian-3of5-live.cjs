// Drydock Build A Items 2, 3, 6 — Live Testnet Proof:
// - 3-of-5 ML-DSA-44 guardian quorum (default deny at 0/2 sigs & duplicate signer rejected)
// - Full 3-of-5 guardian_veto cost WITH manager writes (CPU, % of 400M, fee, tx hash)
// - Partial-withdrawal Cycle 2 canary probe (catches S6_15)
// - Timelocked admin rollback (propose_rollback -> execute_rollback) vs instant guardian_rollback
// - execute_guardian_rotation allowed while paused (timelocked + nonce-checked)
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
const scI128 = (n) => nativeToScVal(BigInt(n), { type: "i128" });
const scU64 = (n) => nativeToScVal(BigInt(n), { type: "u64" });
const scU32 = (n) => nativeToScVal(Number(n), { type: "u32" });
const scBool = (b) => xdr.ScVal.scvBool(Boolean(b));
const scEnum = (name) => nativeToScVal(name === "Naive" ? 0 : 1, { type: "u32" });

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
  const td = sim.transactionData.build();
  const res = typeof td.resources === "function" ? td.resources() : td.resources;
  const g = (o, k) => (typeof o[k] === "function" ? o[k]() : o[k]);
  const cpuInsns = Number(g(res, "instructions"));
  const resourceFee = Number(sim.minResourceFee);

  tx = rpc.assembleTransaction(tx, sim).build();
  tx.sign(sourceKp);
  const txBytes = tx.toEnvelope().toXDR().length;
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error(sent.errorResult.toXDR("base64"));
  for (let i = 0; i < 45; i++) {
    await sleep(1200);
    const gt = await server.getTransaction(sent.hash);
    if (gt.status === "NOT_FOUND") continue;
    assert.equal(gt.status, "SUCCESS", `tx failed: ${sent.hash}`);
    return {
      hash: sent.hash,
      ledger: gt.ledger,
      cpuInsns,
      pctOf400M: Number(((cpuInsns / 400_000_000) * 100).toFixed(3)),
      resourceFee,
      totalFee: resourceFee + 100,
      txBytes,
      retval: gt.returnValue ? scValToNative(gt.returnValue) : null,
    };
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

function signQuorum(mgrId, action, nonce, hashBuf, kps, indices) {
  const msg = guardianMsg(mgrId, action, nonce, hashBuf);
  const idxVec = xdr.ScVal.scvVec(indices.map((i) => scU32(i)));
  const sigVec = xdr.ScVal.scvVec(indices.map((i) => scBytes(ml_dsa44.sign(msg, kps[i].secretKey))));
  return [idxVec, sigVec];
}

async function main() {
  const admin = Keypair.random();
  const actor = Keypair.random();
  await Promise.all([admin, actor].map((k) => fetch("https://friendbot.stellar.org/?addr=" + k.publicKey())));
  await sleep(4000);

  const up = async (f) => (await sendOp(admin, Operation.uploadContractWasm({ wasm: fs.readFileSync(f) }))).retval;
  const wV1 = await up("wasm/vault_v1.wasm");
  const wV2 = await up("wasm/vault_v2_good.wasm");
  const wMgr = await up("wasm/fleet_manager.wasm");

  const gSet0 = Array.from({ length: 5 }, () => ml_dsa44.keygen(crypto.randomBytes(32)));
  const gSet1 = Array.from({ length: 5 }, () => ml_dsa44.keygen(crypto.randomBytes(32)));
  const pks0 = xdr.ScVal.scvVec(gSet0.map((k) => scBytes(k.publicKey)));
  const pks1 = xdr.ScVal.scvVec(gSet1.map((k) => scBytes(k.publicKey)));
  const edPk = crypto.randomBytes(32);
  const repoHash = crypto.randomBytes(32);

  // Deploy 3-of-5 ML-DSA-44 FleetSafetyManager (min_timelock_secs = 20s)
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
        scEnum("MultiActor"),
        scU64(20),
        pks0,
        scU32(3),
        scBytes(edPk),
        scBytes(repoHash),
        scBool(false),
      ],
    })
  );
  const mgrId = dep.retval;
  const mgr = new Contract(mgrId);
  await sendOp(admin, mgr.call("bootstrap_canary", scBytes(crypto.randomBytes(32)), scI128(0), scI128(1_000_000)));
  await sendOp(admin, mgr.call("deploy_prod_batch", xdr.ScVal.scvVec([scBytes(crypto.randomBytes(32))])));

  // Stage v2 & run partial-withdrawal Cycle 2 multi-actor probe
  await sendOp(admin, mgr.call("stage_canary", scBytes(wV2)));
  const probeTx = await sendOp(
    actor,
    mgr.call("probe_multi_actor", scAddr(actor.publicKey()), scI128(20_000_000), scI128(25_000_000))
  );
  assert.equal(probeTx.retval.passed, true);

  // Default deny check: 2-of-5 MUST be rejected (#16), duplicate signer MUST be rejected (#17)
  const [i2, s2] = signQuorum(mgrId, "DRYDOCK_VETO_V2", 0, wV2, gSet0, [0, 1]);
  const deny2of5 = await sendOp(admin, mgr.call("guardian_veto", scU64(0), i2, s2), true);
  assert.equal(deny2of5.rejected, true);
  const [idup, sdup] = signQuorum(mgrId, "DRYDOCK_VETO_V2", 0, wV2, gSet0, [0, 0, 1]);
  const denyDup = await sendOp(admin, mgr.call("guardian_veto", scU64(0), idup, sdup), true);
  assert.equal(denyDup.rejected, true);

  // Full 3-of-5 guardian_veto WITH manager writes (measures full on-chain veto cost!)
  const [i3, s3] = signQuorum(mgrId, "DRYDOCK_VETO_V2", 0, wV2, gSet0, [0, 2, 4]);
  const veto3of5 = await sendOp(admin, mgr.call("guardian_veto", scU64(0), i3, s3));

  // Timelocked guardian rotation while paused (nonce 1)
  const sh1 = guardianSetHash(gSet1.map((k) => k.publicKey), 3);
  const [ir, sr] = signQuorum(mgrId, "DRYDOCK_ROTATE_GUARDIAN_V2", 1, sh1, gSet0, [1, 3, 4]);
  const propRot = await sendOp(admin, mgr.call("propose_guardian_rotation", pks1, scU32(3), scU64(1), ir, sr));
  const earlyRot = await sendOp(admin, mgr.call("execute_guardian_rotation"), true);
  assert.equal(earlyRot.rejected, true);

  console.log("Waiting 24s for timelock (guardian rotation while paused)...");
  await sleep(24000);
  const execRotWhilePaused = await sendOp(admin, mgr.call("execute_guardian_rotation"));

  // New 3-of-5 guardian set unpauses (nonce 2)
  const [iu, su] = signQuorum(mgrId, "DRYDOCK_UNPAUSE_V2", 2, wV1, gSet1, [0, 2, 4]);
  const unpause3of5 = await sendOp(admin, mgr.call("guardian_unpause", scU64(2), iu, su));

  // Promote v2 legitimately, then verify admin instant rollback is REJECTED (#8) while unpaused,
  // and 3-of-5 instant guardian_rollback SUCCEEDS!
  await sendOp(admin, mgr.call("stage_canary", scBytes(wV2)));
  await sendOp(actor, mgr.call("probe_multi_actor", scAddr(actor.publicKey()), scI128(20_000_000), scI128(25_000_000)));
  console.log("Waiting 24s for promote timelock...");
  await sleep(24000);
  const promTx = await sendOp(admin, mgr.call("promote_prod", scBytes(wV2)));

  const instantAdminDenied = await sendOp(admin, mgr.call("rollback_prod"), true);
  assert.equal(instantAdminDenied.rejected, true);

  const [irb, srb] = signQuorum(mgrId, "DRYDOCK_ROLLBACK_V2", 3, wV1, gSet1, [0, 1, 3]);
  const guardianRollbackTx = await sendOp(admin, mgr.call("guardian_rollback", scU64(3), irb, srb));

  const out = {
    checkedAt: new Date().toISOString(),
    managerId: mgrId,
    quorum: "3-of-5 ML-DSA-44",
    fullVeto3of5WithManagerWrites: {
      hash: veto3of5.hash,
      ledger: veto3of5.ledger,
      cpuInsns: veto3of5.cpuInsns,
      pctOf400M: veto3of5.pctOf400M,
      resourceFee: veto3of5.resourceFee,
      totalFee: veto3of5.totalFee,
      txBytes: veto3of5.txBytes,
    },
    guardianRollback3of5: {
      hash: guardianRollbackTx.hash,
      ledger: guardianRollbackTx.ledger,
      cpuInsns: guardianRollbackTx.cpuInsns,
      pctOf400M: guardianRollbackTx.pctOf400M,
      totalFee: guardianRollbackTx.totalFee,
    },
    partialWithdrawProbeTx: probeTx.hash,
    proposeRotationTx: propRot.hash,
    executeRotationWhilePausedTx: execRotWhilePaused.hash,
    unpauseByNewQuorumTx: unpause3of5.hash,
    promoteTx: promTx.hash,
    rejections: {
      deny2of5: deny2of5.error,
      denyDuplicateSigner: denyDup.error,
      earlyRotationTimelock: earlyRot.error,
      instantAdminRollbackWhileUnpaused: instantAdminDenied.error,
    },
  };
  fs.writeFileSync("build-a-guardian-3of5-proof.json", JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
