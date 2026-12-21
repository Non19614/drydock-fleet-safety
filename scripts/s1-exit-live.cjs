// Spike S1 Live Testnet Proof:
// Owner exits with funds (a) while an upgrade is pending in the timelock, AND
// (b) while the manager is paused via ML-DSA-44 guardian veto.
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
  tx = rpc.assembleTransaction(tx, sim).build();
  tx.sign(sourceKp);
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error(sent.errorResult.toXDR("base64"));
  for (let i = 0; i < 45; i++) {
    await sleep(1200);
    const g = await server.getTransaction(sent.hash);
    if (g.status === "NOT_FOUND") continue;
    assert.equal(g.status, "SUCCESS", `tx failed: ${sent.hash}`);
    return {
      hash: sent.hash,
      ledger: g.ledger,
      feeCharged: Number(g.resultMetaXdr ? 0 : 0),
      retval: g.returnValue ? scValToNative(g.returnValue) : null,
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

async function main() {
  const admin = Keypair.random();
  const actor = Keypair.random();
  const owner = Keypair.random();
  await Promise.all([admin, actor, owner].map((k) => fetch("https://friendbot.stellar.org/?addr=" + k.publicKey())));
  await sleep(4000);

  const up = async (f) => (await sendOp(admin, Operation.uploadContractWasm({ wasm: fs.readFileSync(f) }))).retval;
  const wV1 = await up("wasm/vault_v1.wasm");
  const wV2 = await up("wasm/vault_v2_good.wasm");
  const wMgr = await up("wasm/fleet_manager.wasm");

  const pq = ml_dsa44.keygen(crypto.randomBytes(32));
  const edPk = crypto.randomBytes(32);
  const repoHash = crypto.randomBytes(32);

  const mgrId = (
    await sendOp(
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
          scU64(120),
          scBytes(pq.publicKey),
          scBytes(edPk),
          scBytes(repoHash),
          scBool(false),
        ],
      })
    )
  ).retval;
  const mgr = new Contract(mgrId);
  await sendOp(admin, mgr.call("bootstrap_canary", scBytes(crypto.randomBytes(32)), scI128(0), scI128(1_000_000)));
  const prodVaultId = (
    await sendOp(admin, mgr.call("deploy_prod_batch", xdr.ScVal.scvVec([scBytes(crypto.randomBytes(32))])))
  ).retval[0];
  const prod = new Contract(prodVaultId);

  // Owner deposits 5.0 XLM
  const depTx = await sendOp(owner, prod.call("deposit", scAddr(owner.publicKey()), scI128(50_000_000)));
  // Stage & probe v2_good -> arms 120s timelock
  await sendOp(admin, mgr.call("stage_canary", scBytes(wV2)));
  const probeTx = await sendOp(
    actor,
    mgr.call("probe_multi_actor", scAddr(actor.publicKey()), scI128(20_000_000), scI128(25_000_000))
  );
  assert.equal(probeTx.retval.passed, true);
  const earlyPromote = await sendOp(admin, mgr.call("promote_prod", scBytes(wV2)), true);
  assert.equal(earlyPromote.rejected, true);

  // (a) Owner exits 2.5 XLM while upgrade is pending in timelock
  const exitPendingTx = await sendOp(owner, prod.call("withdraw", scAddr(owner.publicKey()), scI128(25_000_000)));
  assert.equal(exitPendingTx.retval, 25_000_000n);

  // Guardian vetoes -> pauses manager
  const vetoMsg = guardianMsg(mgrId, "DRYDOCK_VETO_V2", 0, wV2);
  const vetoSig = ml_dsa44.sign(vetoMsg, pq.secretKey);
  const vetoTx = await sendOp(admin, mgr.call("guardian_veto", scU64(0), scBytes(vetoSig)));

  // (b) Owner exits remaining 2.5 XLM while manager is paused
  const exitPausedTx = await sendOp(owner, prod.call("withdraw", scAddr(owner.publicKey()), scI128(25_000_000)));
  assert.equal(exitPausedTx.retval, 0n);

  const out = {
    spike: "S1",
    result: "PASS",
    managerId: mgrId,
    prodVaultId,
    txs: {
      ownerDeposit5Xlm: depTx.hash,
      probeArmTimelock: probeTx.hash,
      exitWhilePendingTimelock: exitPendingTx.hash,
      guardianVetoPause: vetoTx.hash,
      exitWhileManagerPaused: exitPausedTx.hash,
    },
    earlyPromoteRejected: earlyPromote.error,
  };
  fs.writeFileSync("s1-exit-proof.json", JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
