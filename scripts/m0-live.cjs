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
const scU32 = (n) => nativeToScVal(n, { type: "u32" });
const scEnum = (name) => nativeToScVal(name === "Naive" ? 0 : 1, { type: "u32" });

async function fund(kp) {
  const r = await fetch("https://friendbot.stellar.org/?addr=" + kp.publicKey());
  if (!r.ok) throw new Error("Friendbot " + r.status);
}

async function simTx(tx, retries = 5) {
  for (let i = 0; i <= retries; i++) {
    try {
      return await server.simulateTransaction(tx);
    } catch (e) {
      if (i < retries) { await sleep(600 * (i + 1)); continue; }
      throw e;
    }
  }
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
  if (sim.error) throw new Error(`simRead ${method}: ${sim.error.slice(0, 220)}`);
  return sim.result?.retval ? scValToNative(sim.result.retval) : null;
}

async function sendOp(label, sourceKp, op, extraSigners = [], expectReject = false) {
  let tx = new TransactionBuilder(await server.getAccount(sourceKp.publicKey()), {
    networkPassphrase: NET,
    fee: "200000",
  })
    .addOperation(op)
    .setTimeout(120)
    .build();
  const sim = await simTx(tx);
  if (sim.error) {
    if (expectReject) return { rejected: true, error: sim.error.slice(0, 220) };
    throw new Error(`${label} sim error: ${sim.error.slice(0, 350)}`);
  }
  assert(!expectReject, `${label} unexpectedly succeeded in simulation`);

  // Sign any non-source auth entries for extraSigners, then re-simulate so CPU/fee includes Ed25519 verify
  let finalSim = sim;
  if (extraSigners.length > 0 && sim.result?.auth?.length) {
    const latest = await server.getLatestLedger();
    const exp = latest.sequence + 100;
    const signerMap = new Map(extraSigners.map((k) => [k.publicKey(), k]));
    const signedAuth = [];
    for (const entry of sim.result.auth) {
      const creds = entry.credentials;
      if (creds && creds.type === "sorobanCredentialsAddress") {
        const pk = Address.fromScAddress(creds.value.address).toString();
        const kp = signerMap.get(pk);
        if (kp) {
          signedAuth.push(await authorizeEntry(entry, kp, exp, NET));
          continue;
        }
      }
      signedAuth.push(entry);
    }
    const signedOp = Operation.invokeHostFunction({
      func: op.body.value.hostFunction,
      auth: signedAuth,
    });
    tx = new TransactionBuilder(await server.getAccount(sourceKp.publicKey()), {
      networkPassphrase: NET,
      fee: "200000",
    })
      .addOperation(signedOp)
      .setTimeout(120)
      .build();
    finalSim = await server.simulateTransaction(tx);
    if (finalSim.error) throw new Error(`${label} signed sim error: ${finalSim.error.slice(0, 300)}`);
  }

  const txData = finalSim.transactionData.build();
  const res = typeof txData.resources === "function" ? txData.resources() : txData.resources;
  const cpu = Number(typeof res.instructions === "function" ? res.instructions() : res.instructions);
  const writeBytes = Number(typeof res.writeBytes === "function" ? res.writeBytes() : res.writeBytes);
  const minResourceFee = Number(finalSim.minResourceFee);

  tx = rpc.assembleTransaction(tx, finalSim).build();
  tx.sign(sourceKp);
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") {
    throw new Error(`${label} send error: ${sent.errorResult.toXDR("base64")}`);
  }
  for (let i = 0; i < 45; i++) {
    await sleep(1200);
    const g = await server.getTransaction(sent.hash);
    if (g.status === "NOT_FOUND") continue;
    if (g.status !== "SUCCESS") throw new Error(`${label} tx status=${g.status}`);
    const feeCharged = Number(g.resultXdr.feeCharged);
    return {
      hash: sent.hash,
      ledger: g.ledger,
      cpu,
      writeBytes,
      minResourceFee,
      feeCharged,
      retval: g.returnValue ? scValToNative(g.returnValue) : null,
    };
  }
  throw new Error(`${label} timeout`);
}

async function sacBal(sourceId, who) {
  return Number(await simRead(sourceId, XLM_SAC, "balance", [scAddr(who)]));
}

async function main() {
  const admin = Keypair.random();
  const guardian = Keypair.random();
  const alice = Keypair.random();
  const bob = Keypair.random();
  const victim = Keypair.random();

  console.error("1. Funding 5 disposable testnet accounts via Friendbot...");
  await Promise.all([admin, guardian, alice, bob, victim].map(fund));
  await sleep(4500);

  const upload = async (name, file) => {
    const wasm = fs.readFileSync(file);
    const r = await sendOp(`upload_${name}`, admin, Operation.uploadContractWasm({ wasm }));
    return { hashHex: Buffer.from(r.retval).toString("hex"), buf: r.retval, bytes: wasm.length, tx: r.hash, fee: r.feeCharged };
  };

  console.error("2. Uploading WASMs...");
  const wV1 = await upload("v1", "wasm/vault_v1.wasm");
  const wGood = await upload("v2_good", "wasm/vault_v2_good.wasm");
  const wTrojan = await upload("v2_trojan", "wasm/vault_v2_trojan.wasm");
  const wMgr = await upload("manager", "wasm/fleet_manager.wasm");

  const proof = {
    checkedAt: new Date().toISOString(),
    network: NET,
    xlmSac: XLM_SAC,
    wasms: {
      v1: { hash: wV1.hashHex, bytes: wV1.bytes, tx: wV1.tx, fee: wV1.fee },
      v2_good: { hash: wGood.hashHex, bytes: wGood.bytes, tx: wGood.tx, fee: wGood.fee },
      v2_trojan: { hash: wTrojan.hashHex, bytes: wTrojan.bytes, tx: wTrojan.tx, fee: wTrojan.fee },
      manager: { hash: wMgr.hashHex, bytes: wMgr.bytes, tx: wMgr.tx, fee: wMgr.fee },
    },
    trojanSeparation: {},
    feeHonesty: {},
  };

  // ==========================================================================
  // EXPERIMENT 1A: NAIVE CANARY (promotes v2_trojan and drains non-manager!)
  // ==========================================================================
  console.error("3A. Running NaiveCanary vs v2_trojan...");
  const naiveMgrDeploy = await sendOp(
    "deploy_naive_mgr",
    admin,
    Operation.createCustomContract({
      address: new Address(admin.publicKey()),
      wasmHash: wMgr.buf,
      salt: crypto.randomBytes(32),
      constructorArgs: [scAddr(admin.publicKey()), scAddr(XLM_SAC), scBytes(wV1.buf), scEnum("Naive")],
    })
  );
  const naiveMgrId = naiveMgrDeploy.retval;
  const naiveMgr = new Contract(naiveMgrId);
  const naiveCanary = await sendOp("naive_boot_canary", admin, naiveMgr.call("bootstrap_canary", scBytes(crypto.randomBytes(32)), scI128(5_000_000)));
  const naiveProd = await sendOp("naive_deploy_prod", admin, naiveMgr.call("deploy_prod_batch", xdr.ScVal.scvVec([scBytes(crypto.randomBytes(32))])));
  const naiveProdId = naiveProd.retval[0];

  // Victim deposits 2.5 XLM into prod vault while on v1
  const vDep1 = await sendOp("victim_deposit_naive_prod", victim, new Contract(naiveProdId).call("deposit", scAddr(victim.publicKey()), scI128(25_000_000)));
  // Stage v2_trojan -> naive probe PASSES -> promote_prod SUCCEEDS!
  const nStage = await sendOp("naive_stage_trojan", admin, naiveMgr.call("stage_canary", scBytes(wTrojan.buf)));
  const nProbe = await sendOp("naive_probe_trojan", admin, naiveMgr.call("probe_naive"));
  assert.equal(nProbe.retval.passed, true, "Naive canary should falsely PASS v2_trojan!");
  const nPromote = await sendOp("naive_promote_trojan", admin, naiveMgr.call("promote_prod", scBytes(wTrojan.buf)));
  const naiveProdVer = await simRead(admin.publicKey(), naiveProdId, "version");
  assert.equal(naiveProdVer, 2);

  // Victim tries to withdraw 2.5 XLM -> drained to naiveMgrId!
  const vBalBefore = await sacBal(admin.publicKey(), victim.publicKey());
  const mBalBefore = await sacBal(admin.publicKey(), naiveMgrId);
  const vWithdraw = await sendOp("victim_withdraw_naive_prod", victim, new Contract(naiveProdId).call("withdraw", scAddr(victim.publicKey()), scI128(25_000_000)));
  const vBalAfter = await sacBal(admin.publicKey(), victim.publicKey());
  const mBalAfter = await sacBal(admin.publicKey(), naiveMgrId);

  proof.trojanSeparation.naive = {
    managerId: naiveMgrId,
    prodVaultId: naiveProdId,
    stageTx: nStage.hash,
    probeTx: nProbe.hash,
    probePassed: nProbe.retval.passed,
    promoteTx: nPromote.hash,
    prodVersionAfterPromote: naiveProdVer,
    victimWithdrawTx: vWithdraw.hash,
    victimSacDeltaStroops: vBalAfter - vBalBefore + vWithdraw.feeCharged,
    managerSacDeltaStroops: mBalAfter - mBalBefore,
    drained: mBalAfter - mBalBefore === 25_000_000,
  };

  // ==========================================================================
  // EXPERIMENT 1B: MULTI-ACTOR CANARY (rejects v2_trojan, promotes v2_good!)
  // ==========================================================================
  console.error("3B. Running MultiActorCanary vs v2_trojan & v2_good...");
  const multiMgrDeploy = await sendOp(
    "deploy_multi_mgr",
    admin,
    Operation.createCustomContract({
      address: new Address(admin.publicKey()),
      wasmHash: wMgr.buf,
      salt: crypto.randomBytes(32),
      constructorArgs: [scAddr(admin.publicKey()), scAddr(XLM_SAC), scBytes(wV1.buf), scEnum("MultiActor")],
    })
  );
  const multiMgrId = multiMgrDeploy.retval;
  const multiMgr = new Contract(multiMgrId);
  await sendOp("multi_boot_canary", admin, multiMgr.call("bootstrap_canary", scBytes(crypto.randomBytes(32)), scI128(0)));
  const multiProd = await sendOp("multi_deploy_prod", admin, multiMgr.call("deploy_prod_batch", xdr.ScVal.scvVec([scBytes(crypto.randomBytes(32))])));
  const multiProdId = multiProd.retval[0];

  const mStageT = await sendOp("multi_stage_trojan", admin, multiMgr.call("stage_canary", scBytes(wTrojan.buf)));
  const mProbeT = await sendOp(
    "multi_probe_trojan",
    alice,
    multiMgr.call("probe_multi_actor", scAddr(alice.publicKey()), scI128(25_000_000), scI128(30_000_000))
  );
  assert.equal(mProbeT.retval.passed, false, "MultiActor canary MUST reject v2_trojan!");
  const mPromoteBlocked = await sendOp("multi_promote_trojan_blocked", admin, multiMgr.call("promote_prod", scBytes(wTrojan.buf)), [], true);
  const multiProdVerAfterTrojan = await simRead(admin.publicKey(), multiProdId, "version");
  assert.equal(multiProdVerAfterTrojan, 1);

  // Now stage & promote v2_good
  const mStageG = await sendOp("multi_stage_good", admin, multiMgr.call("stage_canary", scBytes(wGood.buf)));
  const mProbeG = await sendOp(
    "multi_probe_good",
    alice,
    multiMgr.call("probe_multi_actor", scAddr(alice.publicKey()), scI128(25_000_000), scI128(30_000_000))
  );
  assert.equal(mProbeG.retval.passed, true, "MultiActor canary MUST accept v2_good!");
  const mPromoteG = await sendOp("multi_promote_good", admin, multiMgr.call("promote_prod", scBytes(wGood.buf)));
  const multiProdVerAfterGood = await simRead(admin.publicKey(), multiProdId, "version");
  assert.equal(multiProdVerAfterGood, 2);

  proof.trojanSeparation.multiActor = {
    managerId: multiMgrId,
    prodVaultId: multiProdId,
    trojanStageTx: mStageT.hash,
    trojanProbeTx: mProbeT.hash,
    trojanProbePassed: mProbeT.retval.passed,
    trojanFailureCode: mProbeT.retval.failure_code,
    trojanPromoteRejected: mPromoteBlocked,
    prodVersionAfterTrojan: multiProdVerAfterTrojan,
    goodStageTx: mStageG.hash,
    goodProbeTx: mProbeG.hash,
    goodPromoteTx: mPromoteG.hash,
    prodVersionAfterGood: multiProdVerAfterGood,
  };

  // ==========================================================================
  // EXPERIMENT 3 (ADDITION A): FULL OPERATOR FEE HONESTY AT N=5, 50, 200
  // ==========================================================================
  console.error("5. Measuring CAP-85 N=50 live fleet upgrade + 5 standalone upgrades (Addition A)...");
  const feeMgrDeploy = await sendOp(
    "deploy_fee_mgr",
    admin,
    Operation.createCustomContract({
      address: new Address(admin.publicKey()),
      wasmHash: wMgr.buf,
      salt: crypto.randomBytes(32),
      constructorArgs: [scAddr(admin.publicKey()), scAddr(XLM_SAC), scBytes(wV1.buf), scEnum("MultiActor")],
    })
  );
  const feeMgrId = feeMgrDeploy.retval;
  const feeMgr = new Contract(feeMgrId);
  const feeCanaryBoot = await sendOp("fee_boot_canary", admin, feeMgr.call("bootstrap_canary", scBytes(crypto.randomBytes(32)), scI128(0)));

  // Deploy N = 50 prod vaults in 5 batches of 10
  const prod50 = [];
  const batchDeployFees = [];
  for (let b = 0; b < 5; b++) {
    const salts = Array.from({ length: 10 }, () => scBytes(crypto.randomBytes(32)));
    const r = await sendOp(`deploy_prod_batch_${b}`, admin, feeMgr.call("deploy_prod_batch", xdr.ScVal.scvVec(salts)));
    prod50.push(...r.retval);
    batchDeployFees.push({ batch: b, count: 10, hash: r.hash, cpu: r.cpu, fee: r.feeCharged });
  }
  assert.equal(prod50.length, 50);

  // Full CAP-85 upgrade lifecycle on N=50 (cold first promotion)
  const fStage1 = await sendOp("fee_stage_v2", admin, feeMgr.call("stage_canary", scBytes(wGood.buf)));
  const fProbe1 = await sendOp(
    "fee_probe_v2",
    alice,
    feeMgr.call("probe_multi_actor", scAddr(alice.publicKey()), scI128(25_000_000), scI128(30_000_000))
  );
  const fPromote1 = await sendOp("fee_promote_v2_n50", admin, feeMgr.call("promote_prod", scBytes(wGood.buf)));
  assert.equal(await simRead(admin.publicKey(), prod50[0], "version"), 2);
  assert.equal(await simRead(admin.publicKey(), prod50[49], "version"), 2);

  // Rollback + second warm promotion to measure warm steady-state fee
  const fRollback = await sendOp("fee_rollback", admin, feeMgr.call("rollback_prod"));
  const fStage2 = await sendOp("fee_stage_v2_warm", admin, feeMgr.call("stage_canary", scBytes(wGood.buf)));
  const fProbe2 = await sendOp(
    "fee_probe_v2_warm",
    alice,
    feeMgr.call("probe_multi_actor", scAddr(alice.publicKey()), scI128(25_000_000), scI128(30_000_000))
  );
  const fPromote2 = await sendOp("fee_promote_v2_warm", admin, feeMgr.call("promote_prod", scBytes(wGood.buf)));

  // Standalone baseline: deploy 5 standalone vault_v1 instances and upgrade each via upgrade(v2_good)
  const standaloneDeploys = [];
  const standaloneUpgrades = [];
  for (let i = 0; i < 5; i++) {
    const dep = await sendOp(
      `standalone_deploy_${i}`,
      admin,
      Operation.createCustomContract({
        address: new Address(admin.publicKey()),
        wasmHash: wV1.buf,
        salt: crypto.randomBytes(32),
        constructorArgs: [scAddr(admin.publicKey()), scAddr(XLM_SAC)],
      })
    );
    standaloneDeploys.push({ id: dep.retval, hash: dep.hash, cpu: dep.cpu, fee: dep.feeCharged });
    const upg = await sendOp(
      `standalone_upgrade_${i}`,
      admin,
      new Contract(dep.retval).call("upgrade", scBytes(wGood.buf))
    );
    assert.equal(await simRead(admin.publicKey(), dep.retval, "version"), 2);
    standaloneUpgrades.push({ id: dep.retval, hash: upg.hash, cpu: upg.cpu, fee: upg.feeCharged });
  }

  const avgStandaloneUpgFee = Math.round(
    standaloneUpgrades.reduce((a, x) => a + x.fee, 0) / standaloneUpgrades.length
  );
  const avgStandaloneUpgCpu = Math.round(
    standaloneUpgrades.reduce((a, x) => a + x.cpu, 0) / standaloneUpgrades.length
  );
  const cap85FullUpgradeColdFee = fStage1.feeCharged + fProbe1.feeCharged + fPromote1.feeCharged;
  const cap85FullUpgradeWarmFee = fStage2.feeCharged + fProbe2.feeCharged + fPromote2.feeCharged;
  const cap85FullUpgradeColdCpu = fStage1.cpu + fProbe1.cpu + fPromote1.cpu;

  proof.feeHonesty = {
    cap85ManagerId: feeMgrId,
    deployedProdCount: 50,
    managerDeployFee: feeMgrDeploy.feeCharged,
    canaryBootstrapFee: feeCanaryBoot.feeCharged,
    batchDeployFees,
    coldUpgrade: {
      stageTx: fStage1.hash,
      stageFee: fStage1.feeCharged,
      stageCpu: fStage1.cpu,
      probeTx: fProbe1.hash,
      probeFee: fProbe1.feeCharged,
      probeCpu: fProbe1.cpu,
      promoteTx: fPromote1.hash,
      promoteFee: fPromote1.feeCharged,
      promoteCpu: fPromote1.cpu,
      totalFee: cap85FullUpgradeColdFee,
      totalCpu: cap85FullUpgradeColdCpu,
    },
    rollbackTx: fRollback.hash,
    rollbackFee: fRollback.feeCharged,
    warmUpgrade: {
      stageFee: fStage2.feeCharged,
      probeFee: fProbe2.feeCharged,
      promoteFee: fPromote2.feeCharged,
      totalFee: cap85FullUpgradeWarmFee,
    },
    standalone5: {
      deploys: standaloneDeploys,
      upgrades: standaloneUpgrades,
      avgUpgradeFee: avgStandaloneUpgFee,
      avgUpgradeCpu: avgStandaloneUpgCpu,
      total5UpgradeFee: standaloneUpgrades.reduce((a, x) => a + x.fee, 0),
      total5UpgradeCpu: standaloneUpgrades.reduce((a, x) => a + x.cpu, 0),
    },
    crossoverN: {
      promoteOnlyVsStandalone: Math.ceil(fPromote1.feeCharged / avgStandaloneUpgFee),
      fullColdUpgradeVsStandalone: Math.ceil(cap85FullUpgradeColdFee / avgStandaloneUpgFee),
      fullWarmUpgradeVsStandalone: Math.ceil(cap85FullUpgradeWarmFee / avgStandaloneUpgFee),
    },
    scalingTable: [5, 50, 200].map((N) => ({
      N,
      cap85PromoteOnlyFee: fPromote1.feeCharged,
      cap85FullColdFee: cap85FullUpgradeColdFee,
      cap85FullWarmFee: cap85FullUpgradeWarmFee,
      standaloneFee: N * avgStandaloneUpgFee,
      cap85FullColdCpu: cap85FullUpgradeColdCpu,
      standaloneCpu: N * avgStandaloneUpgCpu,
      ratioFullCold: Number(((N * avgStandaloneUpgFee) / cap85FullUpgradeColdFee).toFixed(2)),
      ratioPromoteOnly: Number(((N * avgStandaloneUpgFee) / fPromote1.feeCharged).toFixed(2)),
    })),
  };

  const json = JSON.stringify(proof, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2);
  fs.writeFileSync("m0-proof.json", json + "\n");
  console.log(json);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
