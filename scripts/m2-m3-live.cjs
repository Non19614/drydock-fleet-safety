// M2 + M3 Live Stellar Testnet Verification:
// - Pre-funded canary bootstrap (measures cold vs warm probe fee)
// - Mandatory post-probe timelock (early promote rejected)
// - Permissionless user exit under v1 during timelock
// - CAP-0087 ML-DSA-44 post-quantum guardian veto + pause + nonce replay rejection + unpause
// - M3 SEP-55 signed attestation gate (unattested rejected, attested accepted)
// - 1-tx atomic rollback back to v1

const fs = require("node:fs");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");
const { ml_dsa44 } = require("@noble/post-quantum/ml-dsa.js");
const { signSep55Attestation } = require("./sep55-attest-verifier.cjs");
const {
  rpc, Operation, Keypair, Networks, TransactionBuilder, Asset, Address, Contract, xdr, nativeToScVal, scValToNative,
} = require("@stellar/stellar-sdk");

const NET = Networks.TESTNET;
const server = new rpc.Server("https://soroban-testnet.stellar.org");
const XLM_SAC = Asset.native().contractId(NET);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const scAddr = (a) => new Address(a).toScVal();
const scBytes = (b) => xdr.ScVal.scvBytes(Buffer.from(b));
const scI128 = (n) => nativeToScVal(BigInt(n), { type: "i128" });
const scU64 = (n) => nativeToScVal(BigInt(n), { type: "u64" });
const scU32 = (n) => nativeToScVal(n, { type: "u32" });
const scBool = (b) => xdr.ScVal.scvBool(b);

async function simTx(tx) {
  for (let i = 0; i < 5; i++) {
    try { return await server.simulateTransaction(tx); }
    catch (e) { if (i < 4) await sleep(600 * (i + 1)); else throw e; }
  }
}

async function simRead(sourceId, contractId, method, args = []) {
  const tx = new TransactionBuilder(await server.getAccount(sourceId), { networkPassphrase: NET, fee: "10000" })
    .addOperation(new Contract(contractId).call(method, ...args)).setTimeout(60).build();
  const sim = await simTx(tx);
  if (sim.error) throw new Error(`simRead ${method}: ${sim.error.slice(0, 200)}`);
  return sim.result?.retval ? scValToNative(sim.result.retval) : null;
}

async function sendOp(label, kp, op, expectReject = false) {
  let tx = new TransactionBuilder(await server.getAccount(kp.publicKey()), { networkPassphrase: NET, fee: "200000" })
    .addOperation(op).setTimeout(120).build();
  const sim = await simTx(tx);
  if (sim.error) {
    if (expectReject) return { rejected: true, error: sim.error.slice(0, 220) };
    throw new Error(`${label} sim error: ${sim.error.slice(0, 300)}`);
  }
  assert(!expectReject, `${label} unexpectedly succeeded`);
  const txData = sim.transactionData.build();
  const res = typeof txData.resources === "function" ? txData.resources() : txData.resources;
  const cpu = Number(typeof res.instructions === "function" ? res.instructions() : res.instructions);
  tx = rpc.assembleTransaction(tx, sim).build();
  tx.sign(kp);
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error(`${label} send error: ${sent.errorResult.toXDR("base64")}`);
  for (let i = 0; i < 45; i++) {
    await sleep(1200);
    const g = await server.getTransaction(sent.hash);
    if (g.status === "NOT_FOUND") continue;
    if (g.status !== "SUCCESS") throw new Error(`${label} status=${g.status}`);
    return {
      hash: sent.hash,
      ledger: g.ledger,
      cpu,
      feeCharged: Number(g.resultXdr.feeCharged),
      retval: g.returnValue ? scValToNative(g.returnValue) : null,
    };
  }
  throw new Error(`${label} timeout`);
}

function guardianSign(action, managerId, networkPassphrase, nonce, wasmHashBuf, sk) {
  const contractXdr = new Address(managerId).toScVal().toXDR();
  const netId = crypto.createHash("sha256").update(networkPassphrase, "utf8").digest();
  const nBuf = Buffer.alloc(8);
  nBuf.writeBigUInt64BE(BigInt(nonce));
  const msg = Buffer.concat([
    Buffer.from(action, "utf8"),
    contractXdr,
    netId,
    nBuf,
    Buffer.from(wasmHashBuf),
  ]);
  return ml_dsa44.sign(msg, sk);
}

async function main() {
  const admin = Keypair.random();
  const alice = Keypair.random();
  const victim = Keypair.random();
  const attVerifier = Keypair.random();
  const pqGuardian = ml_dsa44.keygen();

  console.error("1. Funding 3 disposable testnet accounts...");
  await Promise.all([admin, alice, victim].map((k) => fetch("https://friendbot.stellar.org/?addr=" + k.publicKey())));
  await sleep(4500);

  const up = async (f) => (await sendOp(f, admin, Operation.uploadContractWasm({ wasm: fs.readFileSync(f) }))).retval;
  const wV1 = await up("wasm/vault_v1.wasm");
  const wGood = await up("wasm/vault_v2_good.wasm");
  const wMgr = await up("wasm/fleet_manager.wasm");

  console.error("2. Deploying M2+M3 FleetSafetyManager (timelock=20s, ML-DSA-44 guardian, pinned repo, SEP-55 gate=true)...");
  const pinnedRepo = "github:drydock/fleet-safety";
  const pinnedRepoHash = crypto.createHash("sha256").update(pinnedRepo, "utf8").digest();
  const dep = await sendOp(
    "deploy_m2_m3",
    admin,
    Operation.createCustomContract({
      address: new Address(admin.publicKey()),
      wasmHash: wMgr,
      salt: crypto.randomBytes(32),
      constructorArgs: [
        scAddr(admin.publicKey()),
        scAddr(XLM_SAC),
        scBytes(wV1),
        scU32(1), // Mode::MultiActor
        scU64(20), // 20s demo timelock
        xdr.ScVal.scvVec([scBytes(pqGuardian.publicKey)]),
        scU32(1),
        scBytes(attVerifier.rawPublicKey()),
        scBytes(pinnedRepoHash),
        scBool(true), // require_attestation = true
      ],
    })
  );
  const mgrId = dep.retval;
  const mgr = new Contract(mgrId);

  // Pre-fund canary with 1 XLM at bootstrap so its SAC entry is warm before first probe!
  const boot = await sendOp("bootstrap_prefunded_canary", admin, mgr.call("bootstrap_canary", scBytes(crypto.randomBytes(32)), scI128(0), scI128(10_000_000)));
  const prodDep = await sendOp("deploy_prod", admin, mgr.call("deploy_prod_batch", xdr.ScVal.scvVec([scBytes(crypto.randomBytes(32))])));
  const prodId = prodDep.retval[0];

  // Victim deposits 2.5 XLM into prod under v1
  await sendOp("victim_deposit_v1", victim, new Contract(prodId).call("deposit", scAddr(victim.publicKey()), scI128(25_000_000)));

  console.error("3. Stage + Pre-Funded Multi-Actor Probe + Early-Promote Rejection + User Exit + ML-DSA Veto...");
  const st1 = await sendOp("stage_v2_1", admin, mgr.call("stage_canary", scBytes(wGood)));
  const pr1 = await sendOp("probe_prefunded_cold", alice, mgr.call("probe_multi_actor", scAddr(alice.publicKey()), scI128(25_000_000), scI128(30_000_000)));
  assert.equal(pr1.retval.passed, true);

  // Early promote MUST fail with TimelockActive (#8)
  const earlyProm = await sendOp("early_promote_rejected", admin, mgr.call("promote_prod", scBytes(wGood)), true);
  assert.match(earlyProm.error, /Contract, #8/);

  // During timelock, victim permissionlessly exits 2.5 XLM under v1!
  const userExit = await sendOp("user_exit_under_v1", victim, new Contract(prodId).call("withdraw", scAddr(victim.publicKey()), scI128(25_000_000)));
  assert.equal(await simRead(admin.publicKey(), prodId, "version"), 1);

  // ML-DSA-44 Guardian Veto (nonce=0) cancels pending, reverts canary, pauses manager!
  const vetoSig = guardianSign("DRYDOCK_VETO_V2", mgrId, NET, 0, wGood, pqGuardian.secretKey);
  const vetoTx = await sendOp("guardian_veto_mldsa44", admin, mgr.call("guardian_veto", scU64(0), xdr.ScVal.scvVec([scU32(0)]), xdr.ScVal.scvVec([scBytes(vetoSig)])));
  assert.equal(await simRead(admin.publicKey(), mgrId, "is_paused"), true);

  // Admin cannot stage while paused (#9), and replaying veto nonce=0 fails (#10)
  const stagePaused = await sendOp("stage_while_paused_rejected", admin, mgr.call("stage_canary", scBytes(wGood)), true);
  assert.match(stagePaused.error, /Contract, #9/);
  const replayVeto = await sendOp("replay_veto_rejected", admin, mgr.call("guardian_veto", scU64(0), xdr.ScVal.scvVec([scU32(0)]), xdr.ScVal.scvVec([scBytes(vetoSig)])), true);
  assert.match(replayVeto.error, /Contract, #10/);

  // ML-DSA-44 Guardian Unpause (nonce=1)
  const unpauseSig = guardianSign("DRYDOCK_UNPAUSE_V2", mgrId, NET, 1, wV1, pqGuardian.secretKey);
  const unpauseTx = await sendOp("guardian_unpause_mldsa44", admin, mgr.call("guardian_unpause", scU64(1), xdr.ScVal.scvVec([scU32(0)]), xdr.ScVal.scvVec([scBytes(unpauseSig)])));
  assert.equal(await simRead(admin.publicKey(), mgrId, "is_paused"), false);

  console.error("4. M3 SEP-55 Attested-Build Gate + Post-Timelock Promote + 1-tx Rollback...");
  const st2 = await sendOp("stage_v2_2", admin, mgr.call("stage_canary", scBytes(wGood)));
  const pr2 = await sendOp("probe_warm", alice, mgr.call("probe_multi_actor", scAddr(alice.publicKey()), scI128(25_000_000), scI128(30_000_000)));
  console.error("Waiting 24s for mandatory post-probe timelock...");
  await sleep(24000);

  // Unattested promote MUST fail with UnattestedWasm (#11)
  const unattested = await sendOp("unattested_promote_rejected", admin, mgr.call("promote_prod", scBytes(wGood)), true);
  assert.match(unattested.error, /Contract, #11/);

  // Submit verifier-signed SEP-55 attestation (domain-separated V2 with nonce=0)
  const att = signSep55Attestation(attVerifier, mgrId, NET, 0, wGood, "github:drydock/fleet-safety", Math.floor(Date.now() / 1000));
  const attTx = await sendOp("submit_sep55_attestation", admin, mgr.call("submit_attestation", scU64(0), scBytes(wGood), scBytes(att.repoHash), scU64(att.attestedAt), scBytes(att.sig)));
  assert.equal(await simRead(admin.publicKey(), mgrId, "is_attested", [scBytes(wGood)]), true);

  // Now promote SUCCEEDS!
  const promTx = await sendOp("promote_attested_v2", admin, mgr.call("promote_prod", scBytes(wGood)));
  assert.equal(await simRead(admin.publicKey(), prodId, "version"), 2);

  // 1-tx Atomic Rollback restores prod back to v1!
  const rbTx = await sendOp("rollback_to_v1", admin, mgr.call("rollback_prod"));
  assert.equal(await simRead(admin.publicKey(), prodId, "version"), 1);

  const out = {
    checkedAt: new Date().toISOString(),
    managerId: mgrId,
    prodVaultId: prodId,
    prefundedBootstrapFee: boot.feeCharged,
    prefundedColdProbeFee: pr1.feeCharged,
    warmProbeFee: pr2.feeCharged,
    stageFee: st1.feeCharged,
    promoteFee: promTx.feeCharged,
    prefundedFullUpgradeFee: st1.feeCharged + pr1.feeCharged + promTx.feeCharged,
    warmFullUpgradeFee: st2.feeCharged + pr2.feeCharged + promTx.feeCharged,
    txs: {
      deploy: dep.hash,
      bootstrapPrefunded: boot.hash,
      stage1: st1.hash,
      probePrefundedCold: pr1.hash,
      userExitUnderV1: userExit.hash,
      guardianVetoMlDsa44: vetoTx.hash,
      guardianUnpauseMlDsa44: unpauseTx.hash,
      submitSep55Attestation: attTx.hash,
      promoteAttestedV2: promTx.hash,
      rollbackToV1: rbTx.hash,
    },
    rejections: {
      earlyPromoteTimelock: earlyProm.error,
      stageWhilePaused: stagePaused.error,
      replayVetoNonce: replayVeto.error,
      unattestedPromote: unattested.error,
    },
  };
  fs.writeFileSync("m2-m3-proof.json", JSON.stringify(out, null, 2) + "\n");
  console.log(JSON.stringify(out, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
