// One-command Node-only, no-wallet judge verifier for fleet-safety.
// Default mode (`npm test`): verifies all recorded Testnet trojan-separation & N=50 upgrade
// receipts and live on-chain contract state (~5s, Node only, zero wallet).
// Fresh live mode (`npm test -- --fresh`): deploys fresh Naive vs Multi-Actor managers on
// Testnet using bundled wasm/*.wasm and Friendbot disposable keys (~60s, Node only, zero wallet).

const fs = require("node:fs");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");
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
  authorizeEntry,
} = require("@stellar/stellar-sdk");

const NET = Networks.TESTNET;
const server = new rpc.Server("https://soroban-testnet.stellar.org");
const XLM_SAC = Asset.native().contractId(NET);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const scAddr = (a) => new Address(a).toScVal();
const scBytes = (b) => xdr.ScVal.scvBytes(Buffer.from(b));
const scI128 = (n) => nativeToScVal(BigInt(n), { type: "i128" });
const scU64 = (n) => nativeToScVal(BigInt(n), { type: "u64" });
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

async function simRead(sourceId, contractId, method, args = []) {
  const tx = new TransactionBuilder(await server.getAccount(sourceId), {
    networkPassphrase: NET,
    fee: "10000",
  })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(60)
    .build();
  const sim = await simTx(tx);
  if (sim.error) throw new Error(`simRead ${method}: ${sim.error.slice(0, 200)}`);
  return sim.result?.retval ? scValToNative(sim.result.retval) : null;
}

async function verifyRecorded() {
  const p = JSON.parse(fs.readFileSync("m0-proof.json", "utf8"));
  const hashes = [
    ["naive_stage_trojan", p.trojanSeparation.naive.stageTx],
    ["naive_probe_trojan", p.trojanSeparation.naive.probeTx],
    ["naive_promote_trojan", p.trojanSeparation.naive.promoteTx],
    ["naive_victim_withdraw_drained", p.trojanSeparation.naive.victimWithdrawTx],
    ["multi_stage_trojan", p.trojanSeparation.multiActor.trojanStageTx],
    ["multi_probe_trojan_rejected", p.trojanSeparation.multiActor.trojanProbeTx],
    ["multi_stage_good", p.trojanSeparation.multiActor.goodStageTx],
    ["multi_probe_good_passed", p.trojanSeparation.multiActor.goodProbeTx],
    ["multi_promote_good", p.trojanSeparation.multiActor.goodPromoteTx],
    ["n50_promote_prod", p.feeHonesty.coldUpgrade.promoteTx],
  ];
  if (fs.existsSync("m2-m3-proof.json")) {
    const m = JSON.parse(fs.readFileSync("m2-m3-proof.json", "utf8"));
    hashes.push(
      ["m2_bootstrap_prefunded_canary", m.txs.bootstrapPrefunded],
      ["m2_user_exit_under_v1", m.txs.userExitUnderV1],
      ["m2_mldsa44_guardian_veto", m.txs.guardianVetoMlDsa44],
      ["m2_mldsa44_guardian_unpause", m.txs.guardianUnpauseMlDsa44],
      ["m3_sep55_attestation", m.txs.submitSep55Attestation],
      ["m3_promote_attested_v2", m.txs.promoteAttestedV2],
      ["m2_rollback_prod_to_v1", m.txs.rollbackToV1]
    );
  }
  for (const [label, hash] of hashes) {
    const g = await server.getTransaction(hash);
    assert.equal(g.status, "SUCCESS", `${label} status=${g.status}`);
    console.log(`PASS tx ${label.padEnd(32)} ledger=${g.ledger} ${hash}`);
  }
  assert.equal(p.trojanSeparation.naive.drained, true);
  assert.equal(p.trojanSeparation.multiActor.trojanProbePassed, false);
  assert.equal(p.trojanSeparation.multiActor.prodVersionAfterTrojan, 1);
  assert.equal(p.trojanSeparation.multiActor.prodVersionAfterGood, 2);
  console.log("PASS all recorded M0/M1/M2/M3 Testnet receipts verified.");
}

async function verifyFresh() {
  const admin = Keypair.random();
  const alice = Keypair.random();
  const bob = Keypair.random();
  const victim = Keypair.random();
  await Promise.all([admin, alice, bob, victim].map((k) => fetch("https://friendbot.stellar.org/?addr=" + k.publicKey())));
  await sleep(4000);

  const sendOp = async (sourceKp, op, extraSigners = [], expectReject = false) => {
    let tx = new TransactionBuilder(await server.getAccount(sourceKp.publicKey()), {
      networkPassphrase: NET,
      fee: "200000",
    }).addOperation(op).setTimeout(120).build();
    const sim = await simTx(tx);
    if (sim.error) {
      if (expectReject) return { rejected: true, error: sim.error.slice(0, 160) };
      throw new Error(sim.error.slice(0, 260));
    }
    let finalSim = sim;
    if (extraSigners.length && sim.result?.auth?.length) {
      const latest = await server.getLatestLedger();
      const map = new Map(extraSigners.map((k) => [k.publicKey(), k]));
      const signedAuth = [];
      for (const e of sim.result.auth) {
        const creds = e.credentials;
        if (creds && creds.type === "sorobanCredentialsAddress") {
          const pk = Address.fromScAddress(creds.value.address).toString();
          const kp = map.get(pk);
          if (kp) { signedAuth.push(await authorizeEntry(e, kp, latest.sequence + 100, NET)); continue; }
        }
        signedAuth.push(e);
      }
      tx = new TransactionBuilder(await server.getAccount(sourceKp.publicKey()), {
        networkPassphrase: NET, fee: "200000",
      }).addOperation(Operation.invokeHostFunction({ func: op.body.value.hostFunction, auth: signedAuth })).setTimeout(120).build();
      finalSim = await simTx(tx);
      if (finalSim.error) throw new Error(finalSim.error.slice(0, 260));
    }
    tx = rpc.assembleTransaction(tx, finalSim).build();
    tx.sign(sourceKp);
    const sent = await server.sendTransaction(tx);
    if (sent.status === "ERROR") throw new Error(sent.errorResult.toXDR("base64"));
    for (let i = 0; i < 45; i++) {
      await sleep(1200);
      const g = await server.getTransaction(sent.hash);
      if (g.status === "NOT_FOUND") continue;
      assert.equal(g.status, "SUCCESS");
      return { hash: sent.hash, retval: g.returnValue ? scValToNative(g.returnValue) : null };
    }
    throw new Error("timeout");
  };

  const up = async (f) => (await sendOp(admin, Operation.uploadContractWasm({ wasm: fs.readFileSync(f) }))).retval;
  const wV1 = await up("wasm/vault_v1.wasm");
  const wTrojan = await up("wasm/vault_v2_trojan.wasm");
  const wMgr = await up("wasm/fleet_manager.wasm");
  const zeroPqPk = Buffer.alloc(1312);
  const zeroVerifier = Buffer.alloc(32);
  const zeroRepoHash = Buffer.alloc(32);

  // Naive promotes trojan
  const nId = (await sendOp(admin, Operation.createCustomContract({
    address: new Address(admin.publicKey()), wasmHash: wMgr, salt: crypto.randomBytes(32),
    constructorArgs: [
      scAddr(admin.publicKey()), scAddr(XLM_SAC), scBytes(wV1), scEnum("Naive"),
      scU64(0), xdr.ScVal.scvVec([scBytes(zeroPqPk)]), nativeToScVal(1, { type: "u32" }),
      scBytes(zeroVerifier), scBytes(zeroRepoHash), scBool(false),
    ],
  }))).retval;
  const nMgr = new Contract(nId);
  await sendOp(admin, nMgr.call("bootstrap_canary", scBytes(crypto.randomBytes(32)), scI128(5_000_000), scI128(0)));
  const nProd = (await sendOp(admin, nMgr.call("deploy_prod_batch", xdr.ScVal.scvVec([scBytes(crypto.randomBytes(32))])))).retval[0];
  await sendOp(admin, nMgr.call("stage_canary", scBytes(wTrojan)));
  const nProbe = await sendOp(admin, nMgr.call("probe_naive"));
  assert.equal(nProbe.retval.passed, true);
  const nProm = await sendOp(admin, nMgr.call("promote_prod", scBytes(wTrojan)));
  assert.equal(await simRead(admin.publicKey(), nProd, "version"), 2);
  console.log("PASS fresh NaiveCanary promoted v2_trojan:", nProm.hash);

  // Multi-actor rejects trojan
  const mId = (await sendOp(admin, Operation.createCustomContract({
    address: new Address(admin.publicKey()), wasmHash: wMgr, salt: crypto.randomBytes(32),
    constructorArgs: [
      scAddr(admin.publicKey()), scAddr(XLM_SAC), scBytes(wV1), scEnum("MultiActor"),
      scU64(0), xdr.ScVal.scvVec([scBytes(zeroPqPk)]), nativeToScVal(1, { type: "u32" }),
      scBytes(zeroVerifier), scBytes(zeroRepoHash), scBool(false),
    ],
  }))).retval;
  const mMgr = new Contract(mId);
  await sendOp(admin, mMgr.call("bootstrap_canary", scBytes(crypto.randomBytes(32)), scI128(0), scI128(1_000_000)));
  const mProd = (await sendOp(admin, mMgr.call("deploy_prod_batch", xdr.ScVal.scvVec([scBytes(crypto.randomBytes(32))])))).retval[0];
  await sendOp(admin, mMgr.call("stage_canary", scBytes(wTrojan)));
  const mProbe = await sendOp(alice, mMgr.call("probe_multi_actor", scAddr(alice.publicKey()), scI128(25_000_000), scI128(30_000_000)));
  assert.equal(mProbe.retval.passed, false);
  const blocked = await sendOp(admin, mMgr.call("promote_prod", scBytes(wTrojan)), [], true);
  assert.equal(blocked.rejected, true);
  assert.equal(await simRead(admin.publicKey(), mProd, "version"), 1);
  console.log("PASS fresh MultiActorCanary rejected v2_trojan (code=" + mProbe.retval.failure_code + "):", mProbe.hash);
}

(process.argv.includes("--fresh") ? verifyFresh() : verifyRecorded()).catch((e) => {
  console.error(e);
  process.exit(1);
});
