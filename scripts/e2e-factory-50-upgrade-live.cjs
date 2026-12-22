// Drydock Finish 2 Items 7 & 8 — Live Testnet E2E Proof:
// - Item 7: Deploy FleetSafetyManager + FleetConsentFactory(manager, XLM_SAC), create a
//   50-member fleet through the factory across batches (10 distinct owners + 20 + 19 + 1 self-join),
//   verify all 50 members read version() == 1 on-chain, promote v2_good on FleetSafetyManager in
//   1 atomic CAP-85 tx, and read ALL 50 members from the ledger proving 50/50 switched to version() == 2!
// - Item 8: Verify constructor enforces DEMO_MIN_RECOVERY_DELAY_SECS (15s floor even when
//   min_timelock_secs == 0) & is_demo_recovery_delay() == true, then run recovery live on Testnet.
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

async function simRead(sourceId, contractId, method) {
  const tx = new TransactionBuilder(await server.getAccount(sourceId), {
    networkPassphrase: NET,
    fee: "10000",
  })
    .addOperation(new Contract(contractId).call(method))
    .setTimeout(60)
    .build();
  const sim = await simTx(tx);
  if (sim.error) throw new Error(`simRead ${contractId}.${method}: ${sim.error.slice(0, 160)}`);
  return sim.result?.retval ? scValToNative(sim.result.retval) : null;
}

async function sendOp(sourceKp, op, extraSigners = [], expectReject = false) {
  let tx = new TransactionBuilder(await server.getAccount(sourceKp.publicKey()), {
    networkPassphrase: NET,
    fee: "2000000",
  })
    .addOperation(op)
    .setTimeout(120)
    .build();
  let sim = await simTx(tx);
  if (sim.error) {
    if (expectReject) return { rejected: true, error: sim.error.slice(0, 180) };
    throw new Error(sim.error.slice(0, 240));
  }
  if (extraSigners.length && sim.result?.auth?.length) {
    const latest = await server.getLatestLedger();
    const map = new Map(extraSigners.map((k) => [k.publicKey(), k]));
    const signedAuth = [];
    for (const e of sim.result.auth) {
      const creds = e.credentials;
      if (creds && (creds.type === "sorobanCredentialsAddress" || creds.type === "sorobanCredentialsAddressV2")) {
        const pk = Address.fromScAddress(creds.value.address).toString();
        const kp = map.get(pk);
        if (kp) {
          signedAuth.push(await authorizeEntry(e, kp, latest.sequence + 100, NET));
          continue;
        }
      }
      signedAuth.push(e);
    }
    const hostFn = tx.operations[0].func;
    tx = new TransactionBuilder(await server.getAccount(sourceKp.publicKey()), {
      networkPassphrase: NET,
      fee: "2000000",
    })
      .addOperation(Operation.invokeHostFunction({ func: hostFn, auth: signedAuth }))
      .setTimeout(120)
      .build();
    sim = await simTx(tx);
    if (sim.error) throw new Error("post-auth sim: " + sim.error.slice(0, 240));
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

async function readVersionsAll(sourceId, members) {
  const acct = await server.getAccount(sourceId);
  const versions = [];
  for (let i = 0; i < members.length; i += 10) {
    const batch = members.slice(i, i + 10);
    const res = await Promise.all(
      batch.map(async (cid) => {
        const tx = new TransactionBuilder(acct, { networkPassphrase: NET, fee: "10000" })
          .addOperation(new Contract(cid).call("version"))
          .setTimeout(60)
          .build();
        const sim = await simTx(tx);
        if (sim.error) throw new Error(`version ${cid}: ${sim.error}`);
        return scValToNative(sim.result.retval);
      })
    );
    versions.push(...res);
  }
  return versions;
}

async function main() {
  const admin = Keypair.random();
  const actor = Keypair.random();
  const outsider = Keypair.random();
  const distinct10 = Array.from({ length: 10 }, () => Keypair.random());
  await Promise.all([admin, actor, outsider, ...distinct10.slice(0, 3)].map((k) => fetch("https://friendbot.stellar.org/?addr=" + k.publicKey())));
  await sleep(3000);
  await Promise.all(distinct10.slice(3).map((k) => fetch("https://friendbot.stellar.org/?addr=" + k.publicKey())));
  await sleep(4000);

  const up = async (f) => (await sendOp(admin, Operation.uploadContractWasm({ wasm: fs.readFileSync(f) }))).retval;
  const wV1 = await up("wasm/vault_v1.wasm");
  const wV2 = await up("wasm/vault_v2_good.wasm");
  const wMgr = await up("wasm/fleet_manager.wasm");
  const wFac = await up("wasm/fleet_factory.wasm");

  const g0 = ml_dsa44.keygen(crypto.randomBytes(32));
  const g1 = ml_dsa44.keygen(crypto.randomBytes(32));

  // Deploy Manager with min_timelock_secs = 0 -> constructor MUST clamp recovery_delay_secs to 15s floor!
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
          scU32(1),
          scU64(0), // min_timelock_secs = 0; recovery floor MUST still be 15s!
          xdr.ScVal.scvVec([scBytes(g0.publicKey)]),
          scU32(1),
          scBytes(crypto.randomBytes(32)),
          scBytes(crypto.randomBytes(32)),
          scBool(false),
        ],
      })
    )
  ).retval;
  const mgr = new Contract(mgrId);
  await sendOp(admin, mgr.call("bootstrap_canary", scBytes(crypto.randomBytes(32)), scI128(0), scI128(1_000_000)));

  // Verify Item 8 floor on-chain
  const recDelay = Number(await simRead(admin.publicKey(), mgrId, "recovery_delay_secs"));
  const isDemo = await simRead(admin.publicKey(), mgrId, "is_demo_recovery_delay");
  assert.equal(recDelay, 15, "recovery_delay_secs must be clamped to 15s floor");
  assert.equal(isDemo, true, "15s must be flagged as demo recovery delay");

  // Deploy Factory pointing to Manager's ExternalRef("prod")!
  const facId = (
    await sendOp(
      admin,
      Operation.createCustomContract({
        address: new Address(admin.publicKey()),
        wasmHash: wFac,
        salt: crypto.randomBytes(32),
        constructorArgs: [scAddr(mgrId), scAddr(XLM_SAC)],
      })
    )
  ).retval;
  const fac = new Contract(facId);

  // Create 50-member fleet through factory (10 distinct + 20 + 19 + 1 outsider self-join)
  const b10 = await sendOp(
    admin,
    fac.call(
      "create_members_with_consent",
      xdr.ScVal.scvVec(distinct10.map((k) => scAddr(k.publicKey()))),
      xdr.ScVal.scvVec(distinct10.map(() => scBytes(crypto.randomBytes(32))))
    ),
    distinct10
  );
  const b20 = await sendOp(
    admin,
    fac.call(
      "create_members_with_consent",
      xdr.ScVal.scvVec(Array.from({ length: 20 }, () => scAddr(admin.publicKey()))),
      xdr.ScVal.scvVec(Array.from({ length: 20 }, () => scBytes(crypto.randomBytes(32))))
    )
  );
  const b19 = await sendOp(
    admin,
    fac.call(
      "create_members_with_consent",
      xdr.ScVal.scvVec(Array.from({ length: 19 }, () => scAddr(admin.publicKey()))),
      xdr.ScVal.scvVec(Array.from({ length: 19 }, () => scBytes(crypto.randomBytes(32))))
    )
  );
  const join50 = await sendOp(
    outsider,
    fac.call("join_fleet", scAddr(outsider.publicKey()), scBytes(crypto.randomBytes(32)))
  );

  const members = [...b10.retval, ...b20.retval, ...b19.retval, join50.retval];
  assert.equal(members.length, 50);

  // Read ALL 50 members BEFORE upgrade -> must all be version 1
  const beforeVers = await readVersionsAll(admin.publicKey(), members);
  assert.equal(beforeVers.filter((v) => v === 1).length, 50, "all 50 members must start at v1");

  // Stage v2_good on Manager, pass multi-actor canary, and promote in 1 atomic CAP-85 tx!
  await sendOp(admin, mgr.call("stage_canary", scBytes(wV2)));
  const probeTx = await sendOp(
    actor,
    mgr.call("probe_multi_actor", scAddr(actor.publicKey()), scI128(20_000_000), scI128(25_000_000))
  );
  assert.equal(probeTx.retval.passed, true);
  const promoteTx = await sendOp(admin, mgr.call("promote_prod", scBytes(wV2)));

  // Read ALL 50 members AFTER 1-tx promote -> EVERY SINGLE ONE (50/50) MUST now be version 2!
  const afterVers = await readVersionsAll(admin.publicKey(), members);
  assert.equal(afterVers.filter((v) => v === 2).length, 50, "all 50 factory members must now be v2!");

  // Item 8 live floor test: propose recovery -> immediate execute MUST fail (#8) -> wait 18s -> succeeds!
  const propRec = await sendOp(
    admin,
    mgr.call("propose_guardian_recovery", xdr.ScVal.scvVec([scBytes(g1.publicKey)]), scU32(1))
  );
  const earlyRec = await sendOp(admin, mgr.call("execute_guardian_recovery"), [], true);
  assert.equal(earlyRec.rejected, true);
  console.log("Waiting 18s for constructor-enforced 15s minimum recovery delay floor...");
  await sleep(18000);
  const execRec = await sendOp(admin, mgr.call("execute_guardian_recovery"));

  const out = {
    checkedAt: new Date().toISOString(),
    managerId: mgrId,
    factoryId: facId,
    factoryMemberCount: 50,
    managerProdCount: Number(await simRead(admin.publicKey(), mgrId, "prod_count")),
    versionsBeforePromote: { v1Count: beforeVers.filter((v) => v === 1).length, total: 50 },
    versionsAfter1TxPromote: { v2Count: afterVers.filter((v) => v === 2).length, total: 50 },
    recoveryFloorCheck: {
      minTimelockSecsPassed: 0,
      enforcedRecoveryDelaySecs: recDelay,
      isDemoRecoveryDelay: isDemo,
      earlyExecuteRejected: earlyRec.error,
    },
    txs: {
      factoryBatch10Distinct: b10.hash,
      factoryBatch20: b20.hash,
      factoryBatch19: b19.hash,
      factoryJoin50: join50.hash,
      managerProbe: probeTx.hash,
      managerPromoteAll50: promoteTx.hash,
      proposeRecoveryWithFloor: propRec.hash,
      executeRecoveryAfterFloor: execRec.hash,
    },
  };
  fs.writeFileSync("e2e-factory-50-upgrade-proof.json", JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
