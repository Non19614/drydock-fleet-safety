// Round 3 Fix #2: Live Stellar Testnet upgrade of Smart-Account Fleet through full Drydock gate:
// - Stage auth-bypass trojan (account_fleet_v2_trojan.wasm) -> probe_canary REJECTS (#8 ProbeFailedAuthBypass)
// - Stage good v2 (account_fleet_v2.wasm) -> probe_canary PASSES -> early promote rejected (#5)
// - ML-DSA-44 guardian veto pauses (#9) -> unpause -> re-stage -> re-probe -> wait timelock
// - Unattested promote rejected (#11) -> submit pinned-repo SEP-55 attestation -> promote succeeds (v1 -> v2)
const fs = require("node:fs");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");
const { ml_dsa44 } = require("@noble/post-quantum/ml-dsa.js");
const { signSep55Attestation } = require("./sep55-attest-verifier.cjs");
const {
  rpc,
  Operation,
  Keypair,
  Networks,
  TransactionBuilder,
  Address,
  Contract,
  xdr,
  nativeToScVal,
  scValToNative,
} = require("@stellar/stellar-sdk");

const NET = Networks.TESTNET;
const server = new rpc.Server("https://soroban-testnet.stellar.org");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const scAddr = (a) => new Address(a).toScVal();
const scBytes = (b) => xdr.ScVal.scvBytes(Buffer.from(b));
const scU64 = (n) => nativeToScVal(BigInt(n), { type: "u64" });
const scBool = (b) => xdr.ScVal.scvBool(b);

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

async function simRead(src, cid, method, args = []) {
  const tx = new TransactionBuilder(await server.getAccount(src), { networkPassphrase: NET, fee: "10000" })
    .addOperation(new Contract(cid).call(method, ...args))
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (sim.error) throw new Error(`simRead ${method}: ${sim.error}`);
  return sim.result?.retval ? scValToNative(sim.result.retval) : null;
}

async function sendOp(label, kp, op, expectReject = false) {
  let tx = new TransactionBuilder(await server.getAccount(kp.publicKey()), { networkPassphrase: NET, fee: "200000" })
    .addOperation(op)
    .setTimeout(120)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (sim.error) {
    if (expectReject) return { rejected: true, error: sim.error.slice(0, 220) };
    throw new Error(`${label} sim error: ${sim.error.slice(0, 260)}`);
  }
  assert(!expectReject, `${label} unexpectedly succeeded`);
  tx = rpc.assembleTransaction(tx, sim).build();
  tx.sign(kp);
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error(`${label} send error`);
  for (let i = 0; i < 45; i++) {
    await sleep(1200);
    const g = await server.getTransaction(sent.hash);
    if (g.status === "NOT_FOUND") continue;
    if (g.status !== "SUCCESS") throw new Error(`${label} status=${g.status}`);
    await sleep(1500);
    return {
      hash: sent.hash,
      ledger: g.ledger,
      feeCharged: Number(g.resultXdr.feeCharged),
      retval: g.returnValue ? scValToNative(g.returnValue) : null,
    };
  }
  throw new Error(`${label} timeout`);
}

async function main() {
  const admin = Keypair.random();
  const canaryOwner = Keypair.random();
  const userOwner = Keypair.random();
  const attVerifier = Keypair.random();
  const pqGuardian = ml_dsa44.keygen();
  const pinnedRepo = "github:drydock/fleet-safety";
  const pinnedRepoHash = crypto.createHash("sha256").update(pinnedRepo, "utf8").digest();

  await fetch(`https://friendbot.stellar.org/?addr=${admin.publicKey()}`);
  await sleep(4500);

  const up = async (f) => (await sendOp(f, admin, Operation.uploadContractWasm({ wasm: fs.readFileSync(f) }))).retval;
  const wV1 = await up("wasm/account_fleet.wasm");
  const wV2Good = await up("wasm/account_fleet_v2.wasm");
  const wV2Trojan = await up("wasm/account_fleet_v2_trojan.wasm");
  const wMgr = await up("wasm/account_fleet_manager.wasm");

  const dep = await sendOp(
    "deploy_acct_mgr",
    admin,
    Operation.createCustomContract({
      address: new Address(admin.publicKey()),
      wasmHash: wMgr,
      salt: crypto.randomBytes(32),
      constructorArgs: [
        scAddr(admin.publicKey()),
        scBytes(wV1),
        scU64(15),
        scBytes(pqGuardian.publicKey),
        scBytes(attVerifier.rawPublicKey()),
        scBytes(pinnedRepoHash),
        scBool(true),
      ],
    })
  );
  const mgrId = dep.retval;
  const mgr = new Contract(mgrId);

  const boot = await sendOp("bootstrap_canary", admin, mgr.call("bootstrap_canary", scBytes(crypto.randomBytes(32)), scBytes(canaryOwner.rawPublicKey())));
  const prodDep = await sendOp("deploy_prod_account", admin, mgr.call("deploy_prod_account", scBytes(crypto.randomBytes(32)), scBytes(userOwner.rawPublicKey())));
  const prodAcctId = prodDep.retval;
  assert.equal(await simRead(admin.publicKey(), prodAcctId, "version"), 1);

  // 1. Stage auth-bypass trojan -> probe_canary MUST reject (#8 ProbeFailedAuthBypass)
  const stageTrojanTx = await sendOp("stage_trojan", admin, mgr.call("stage_canary", scBytes(wV2Trojan)));
  const probeTrojanRej = await sendOp("probe_trojan_rejected", admin, mgr.call("probe_canary"), true);
  assert.match(probeTrojanRej.error, /Contract, #8/);

  // 2. Stage good v2 -> probe_canary passes -> early promote rejected (#5)
  const stageV2Tx1 = await sendOp("stage_v2_1", admin, mgr.call("stage_canary", scBytes(wV2Good)));
  const probeV2Tx1 = await sendOp("probe_v2_1", admin, mgr.call("probe_canary"));
  const earlyProm = await sendOp("early_promote_rejected", admin, mgr.call("promote_prod", scBytes(wV2Good)), true);
  assert.match(earlyProm.error, /Contract, #5/);

  // 3. ML-DSA-44 Guardian Veto (nonce=0) + Unpause (nonce=1)
  const vetoSig = guardianSign("DRYDOCK_VETO_V2", mgrId, NET, 0, wV2Good, pqGuardian.secretKey);
  const vetoTx = await sendOp("guardian_veto", admin, mgr.call("guardian_veto", scU64(0), scBytes(vetoSig)));
  assert.equal(await simRead(admin.publicKey(), mgrId, "is_paused"), true);
  const unpSig = guardianSign("DRYDOCK_UNPAUSE_V2", mgrId, NET, 1, wV1, pqGuardian.secretKey);
  const unpTx = await sendOp("guardian_unpause", admin, mgr.call("guardian_unpause", scU64(1), scBytes(unpSig)));
  assert.equal(await simRead(admin.publicKey(), mgrId, "is_paused"), false);

  // 4. Re-stage, re-probe, wait timelock, verify unattested rejected (#11), submit SEP-55 attestation, promote!
  const stageV2Tx2 = await sendOp("stage_v2_2", admin, mgr.call("stage_canary", scBytes(wV2Good)));
  const probeV2Tx2 = await sendOp("probe_v2_2", admin, mgr.call("probe_canary"));
  console.error("Waiting 20s for smart-account timelock...");
  await sleep(20000);

  const unattested = await sendOp("unattested_rejected", admin, mgr.call("promote_prod", scBytes(wV2Good)), true);
  assert.match(unattested.error, /Contract, #11/);

  const att = signSep55Attestation(attVerifier, mgrId, NET, 0, wV2Good, pinnedRepo, Math.floor(Date.now() / 1000));
  const attTx = await sendOp("submit_attestation", admin, mgr.call("submit_attestation", scU64(0), scBytes(wV2Good), scBytes(att.repoHash), scU64(att.attestedAt), scBytes(att.sig)));
  const promTx = await sendOp("promote_v2", admin, mgr.call("promote_prod", scBytes(wV2Good)));

  const verAfter = await simRead(admin.publicKey(), prodAcctId, "version");
  const ownerAfter = Buffer.from(await simRead(admin.publicKey(), prodAcctId, "owner")).toString("hex");
  assert.equal(verAfter, 2);
  assert.equal(ownerAfter, Buffer.from(userOwner.rawPublicKey()).toString("hex"));

  const out = {
    network: "Stellar Testnet (Protocol 30)",
    managerId: mgrId,
    canaryAccountId: boot.retval,
    prodAccountId: prodAcctId,
    txs: {
      deployManager: dep.hash,
      bootstrapCanary: boot.hash,
      deployProdAccount: prodDep.hash,
      stageTrojan: stageTrojanTx.hash,
      stageV2First: stageV2Tx1.hash,
      probeV2First: probeV2Tx1.hash,
      guardianVetoMlDsa44: vetoTx.hash,
      guardianUnpauseMlDsa44: unpTx.hash,
      stageV2Second: stageV2Tx2.hash,
      probeV2Second: probeV2Tx2.hash,
      submitSep55Attestation: attTx.hash,
      promoteV2: promTx.hash,
    },
    rejections: {
      probeAuthBypassTrojan: probeTrojanRej.error,
      earlyPromoteTimelock: earlyProm.error,
      unattestedPromote: unattested.error,
    },
    versionBefore: 1,
    versionAfter: verAfter,
    ownerPreserved: true,
  };
  fs.writeFileSync("account-fleet-proof.json", JSON.stringify(out, null, 2) + "\n");
  console.log(JSON.stringify(out, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
