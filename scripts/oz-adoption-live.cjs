#!/usr/bin/env node
// OpenZeppelin Stellar Upgradeable Adoption Proof on Stellar Testnet (Protocol 30):
// 1. Deploys standalone OpenZeppelin `vault-oz-v1` (using stellar-contract-utils + stellar-access 0.8.0)
// 2. Transfers the `"upgrader"` role exclusively to Drydock's `FleetSafetyManager` (revokes admin's role)
// 3. Stages `vault-oz-v2-good` -> passes real-user test -> timelock (#8) -> SEP-55 (#11) -> attests -> promotes via `promote_upgradeable` -> verifies version()==2 & balance preserved
// 4. Stages `vault-oz-v2-trojan` (labelled synthetic with hidden `insider_sweep`) -> reports honestly what every layer does:
//    - real-user test: NOT stopped (deposit/withdraw honest)
//    - timelock (#8) + owner exit: PROTECTED (owner withdraws full 2.5 XLM before activation)
//    - SEP-55 attestation gate: STOPPED (#11 UnattestedWasm)
//    - 3-of-5 ML-DSA-44 guardian veto: STOPPED (#9 Paused)
// Confirms every tx hash on Horizon and writes `oz-adoption-proof.json`.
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
  Transaction,
  Asset,
  Address,
  Contract,
  xdr,
  nativeToScVal,
  scValToNative,
} = require("@stellar/stellar-sdk");

const NET = Networks.TESTNET;
const RPC_URL = "https://soroban-testnet.stellar.org";
const HORIZON_URL = "https://horizon-testnet.stellar.org";
const XLM_SAC = Asset.native().contractId(NET);
const server = new rpc.Server(RPC_URL);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const scAddr = (a) => new Address(a).toScVal();
const scBytes = (b) => xdr.ScVal.scvBytes(Buffer.from(b));
const scSym = (s) => xdr.ScVal.scvSymbol(s);
const scI128 = (n) => nativeToScVal(BigInt(n), { type: "i128" });
const scU64 = (n) => nativeToScVal(BigInt(n), { type: "u64" });
const scU32 = (n) => nativeToScVal(n, { type: "u32" });
const scBool = (b) => xdr.ScVal.scvBool(b);

async function fundFresh(pubKey) {
  for (let i = 0; i < 4; i++) {
    const r = await fetch(`https://friendbot.stellar.org/?addr=${pubKey}`);
    if (r.ok || r.status === 400) {
      for (let j = 0; j < 15; j++) {
        try {
          await server.getAccount(pubKey);
          return;
        } catch {
          await sleep(500);
        }
      }
      return;
    }
    await sleep(2000 * Math.pow(2, i));
  }
  throw new Error(`Friendbot failed for ${pubKey}`);
}

async function confirmHorizon(hash) {
  for (let i = 0; i < 15; i++) {
    const r = await fetch(`${HORIZON_URL}/transactions/${hash}`);
    if (r.ok) {
      const d = await r.json();
      return {
        hash,
        successful: Boolean(d.successful),
        ledger: d.ledger,
        feeChargedStroops: Number(d.fee_charged),
        createdAt: d.created_at,
      };
    }
    await sleep(1000);
  }
  throw new Error(`Horizon confirmation timeout for ${hash}`);
}

async function sendOp(label, kp, op) {
  const t0 = Date.now();
  const acct = await server.getAccount(kp.publicKey());
  const tx = new TransactionBuilder(acct, { networkPassphrase: NET, fee: "400000" })
    .addOperation(op)
    .setTimeout(120)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (sim.error) throw new Error(`${label} sim error: ${sim.error}`);
  let submitTx;
  if (BigInt(sim.minResourceFee || "0") > 4_000_000_000n) {
    const env = tx.toEnvelope();
    env.v1.tx.ext = xdr.TransactionExt.sorobanData(sim.transactionData.build());
    const inner = new Transaction(env, NET);
    inner.sign(kp);
    submitTx = TransactionBuilder.buildFeeBumpTransaction(kp, "200000", inner, NET);
    submitTx.sign(kp);
  } else {
    submitTx = rpc.assembleTransaction(tx, sim).build();
    submitTx.sign(kp);
  }
  const sent = await server.sendTransaction(submitTx);
  if (sent.status === "ERROR") {
    throw new Error(`${label} send error (${sent.errorResult?.result?.type || "unknown"})`);
  }
  for (let i = 0; i < 45; i++) {
    await sleep(1000);
    const g = await server.getTransaction(sent.hash);
    if (g.status === "NOT_FOUND") continue;
    if (g.status !== "SUCCESS") throw new Error(`${label} status=${g.status}`);
    const hz = await confirmHorizon(sent.hash);
    assert.equal(hz.successful, true, `Horizon tx ${label} unsuccessful`);
    return {
      hash: sent.hash,
      ledger: hz.ledger,
      feeChargedStroops: hz.feeChargedStroops,
      ms: Date.now() - t0,
      retval: g.returnValue ? scValToNative(g.returnValue) : null,
    };
  }
  throw new Error(`${label} timeout`);
}

async function simCall(kp, op) {
  const t0 = Date.now();
  const tx = new TransactionBuilder(await server.getAccount(kp.publicKey()), {
    networkPassphrase: NET,
    fee: "200000",
  })
    .addOperation(op)
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  const ms = Date.now() - t0;
  if (sim.error) {
    const m = sim.error.match(/Error\(Contract,\s*#(\d+)\)/);
    return { ok: false, errorCode: m ? Number(m[1]) : null, error: sim.error, ms };
  }
  return {
    ok: true,
    errorCode: null,
    error: null,
    retval: sim.result ? scValToNative(sim.result.retval) : null,
    ms,
  };
}

async function ensureWasm(wasmPath) {
  const buf = fs.readFileSync(wasmPath);
  const sha = crypto.createHash("sha256").update(buf).digest();
  try {
    const res = await server.getLedgerEntries(
      xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: sha }))
    );
    if (Array.isArray(res.entries) && res.entries.length > 0) {
      return { hash: sha, uploadedTx: null };
    }
  } catch {}
  // Dedicated fresh Friendbot uploader; top up from extra Friendbot helpers if Testnet write-fee surge > 9,000 XLM
  const uploader = Keypair.random();
  await fundFresh(uploader.publicKey());
  const probeTx = new TransactionBuilder(await server.getAccount(uploader.publicKey()), {
    networkPassphrase: NET,
    fee: "100000",
  })
    .addOperation(Operation.uploadContractWasm({ wasm: buf }))
    .setTimeout(60)
    .build();
  const probeSim = await server.simulateTransaction(probeTx);
  const neededStroops = BigInt(probeSim.minResourceFee || "0");
  const extraHelpers = Number(neededStroops / 85_000_000_000n);
  for (let h = 0; h < extraHelpers; h++) {
    const helper = Keypair.random();
    await fundFresh(helper.publicKey());
    const payTx = new TransactionBuilder(await server.getAccount(helper.publicKey()), {
      networkPassphrase: NET,
      fee: "10000",
    })
      .addOperation(Operation.payment({ destination: uploader.publicKey(), asset: Asset.native(), amount: "9500" }))
      .setTimeout(60)
      .build();
    payTx.sign(helper);
    const sent = await server.sendTransaction(payTx);
    if (sent.status === "PENDING") {
      for (let i = 0; i < 20; i++) {
        await sleep(1000);
        const g = await server.getTransaction(sent.hash);
        if (g.status === "SUCCESS") break;
      }
    }
  }
  const up = await sendOp(`upload_${wasmPath}`, uploader, Operation.uploadContractWasm({ wasm: buf }));
  return { hash: Buffer.from(up.retval), uploadedTx: up };
}

function signSep55V2(managerId, nonce, wasmHashBuf, repoHashBuf, attestedAt, verifierKp) {
  const contractXdr = new Address(managerId).toScVal().toXDR();
  const netId = crypto.createHash("sha256").update(NET, "utf8").digest();
  const nBuf = Buffer.alloc(8);
  nBuf.writeBigUInt64BE(BigInt(nonce));
  const tBuf = Buffer.alloc(8);
  tBuf.writeBigUInt64BE(BigInt(attestedAt));
  const msg = Buffer.concat([
    Buffer.from("DRYDOCK_SEP55_V2", "utf8"),
    contractXdr,
    netId,
    nBuf,
    Buffer.from(wasmHashBuf),
    Buffer.from(repoHashBuf),
    tBuf,
  ]);
  return Buffer.from(verifierKp.sign(msg));
}

function guardianSign(action, managerId, nonce, wasmHashBuf, sk) {
  const contractXdr = new Address(managerId).toScVal().toXDR();
  const netId = crypto.createHash("sha256").update(NET, "utf8").digest();
  const nBuf = Buffer.alloc(8);
  nBuf.writeBigUInt64BE(BigInt(nonce));
  const msg = Buffer.concat([Buffer.from(action, "utf8"), contractXdr, netId, nBuf, Buffer.from(wasmHashBuf)]);
  return Buffer.from(ml_dsa44.sign(msg, sk));
}

async function main() {
  const tStart = Date.now();
  const admin = Keypair.random();
  const visitor = Keypair.random();
  await fundFresh(admin.publicKey());
  await fundFresh(visitor.publicKey());

  const upMgr = await ensureWasm("wasm/fleet_manager_oz.wasm");
  const upV1 = await ensureWasm("wasm/vault_oz_v1.wasm");
  const upV2Good = await ensureWasm("wasm/vault_oz_v2_good.wasm");
  const upV2Trojan = await ensureWasm("wasm/vault_oz_v2_trojan.wasm");

  const guardians = Array.from({ length: 5 }, () => ml_dsa44.keygen());
  const attVerifier = Keypair.random();
  const repoHash = crypto.createHash("sha256").update("github:Non19614/drydock-fleet-safety", "utf8").digest();

  // 1. Deploy standalone OpenZeppelin vault-oz-v1 owned by admin
  const depOzVault = await sendOp(
    "deploy_oz_vault_v1",
    admin,
    Operation.createCustomContract({
      address: new Address(admin.publicKey()),
      wasmHash: upV1.hash,
      salt: crypto.randomBytes(32),
      constructorArgs: [scAddr(admin.publicKey()), scAddr(XLM_SAC)],
    })
  );
  const ozVaultId = String(depOzVault.retval);
  const ozVault = new Contract(ozVaultId);

  // Visitor deposits 2.5 XLM into standalone OZ vault v1
  const depositV1 = await sendOp(
    "visitor_deposit_oz_v1",
    visitor,
    ozVault.call("deposit", scAddr(visitor.publicKey()), scI128(25_000_000))
  );
  assert.equal((await simCall(admin, ozVault.call("version"))).retval, 1);

  // 2. Deploy Drydock FleetSafetyManager (20s timelock, 3-of-5 ML-DSA-44, SEP-55 required) + bootstrap canary
  const depMgr = await sendOp(
    "deploy_drydock_manager",
    admin,
    Operation.createCustomContract({
      address: new Address(admin.publicKey()),
      wasmHash: upMgr.hash,
      salt: crypto.randomBytes(32),
      constructorArgs: [
        scAddr(admin.publicKey()),
        scAddr(XLM_SAC),
        scBytes(upV1.hash),
        scU32(1), // Mode::MultiActor
        scU64(20),
        xdr.ScVal.scvVec(guardians.map((g) => scBytes(g.publicKey))),
        scU32(3),
        scBytes(attVerifier.rawPublicKey()),
        scBytes(repoHash),
        scBool(true),
      ],
    })
  );
  const mgrId = String(depMgr.retval);
  const mgr = new Contract(mgrId);
  const bootCanary = await sendOp(
    "bootstrap_oz_canary",
    admin,
    mgr.call("bootstrap_canary", scBytes(crypto.randomBytes(32)), scI128(0), scI128(0))
  );

  // 3. Manager takes exclusive control of the OZ vault's `"upgrader"` role
  const grantMgrRole = await sendOp(
    "oz_grant_upgrader_to_manager",
    admin,
    ozVault.call("grant_role", scAddr(mgrId), scSym("upgrader"), scAddr(admin.publicKey()))
  );
  const revokeAdminRole = await sendOp(
    "oz_revoke_upgrader_from_admin",
    admin,
    ozVault.call("revoke_role", scAddr(admin.publicKey()), scSym("upgrader"), scAddr(admin.publicKey()))
  );
  // Close the admin bypass: renounce the vault's AccessControl admin so the former
  // EOA admin can never re-grant itself "upgrader". `upgrade` checks only the
  // "upgrader" role, which the Drydock manager still holds, so gated upgrades keep
  // working while every direct path is now permanently closed.
  const renounceAdmin = await sendOp("oz_renounce_admin", admin, ozVault.call("renounce_admin"));
  const adminAfterRenounce = (await simCall(admin, ozVault.call("get_admin"))).retval;
  assert.ok(!adminAfterRenounce, "vault admin must be unset after renounce_admin");
  // Former admin tries to re-grant itself the upgrader role -> must fail (no admin).
  const regrantBlocked = await simCall(
    admin,
    ozVault.call("grant_role", scAddr(admin.publicKey()), scSym("upgrader"), scAddr(admin.publicKey()))
  );
  assert.equal(regrantBlocked.ok, false, "admin re-granting upgrader must fail after renounce");
  const directUpgradeBlocked = await simCall(
    admin,
    ozVault.call("upgrade", scBytes(upV2Good.hash), scAddr(admin.publicKey()))
  );
  assert.equal(directUpgradeBlocked.ok, false, "direct admin upgrade must be blocked after role handoff");

  // 4. Legitimate upgrade: stage v2-good -> probe -> early promote (#8) -> wait -> unattested (#11) -> attest -> promote_upgradeable
  const stageGood = await sendOp("stage_oz_v2_good", admin, mgr.call("stage_canary", scBytes(upV2Good.hash)));
  const probeGood = await sendOp(
    "probe_oz_v2_good",
    visitor,
    mgr.call("probe_multi_actor", scAddr(visitor.publicKey()), scI128(20_000_000), scI128(25_000_000))
  );
  assert.equal(probeGood.retval?.passed, true);

  const goodEarlySim = await simCall(admin, mgr.call("promote_upgradeable", scAddr(ozVaultId), scBytes(upV2Good.hash)));
  assert.equal(goodEarlySim.errorCode, 8);

  // Wait for 20s timelock to elapse
  for (let w = 0; w < 20; w++) {
    const check = await simCall(admin, mgr.call("promote_upgradeable", scAddr(ozVaultId), scBytes(upV2Good.hash)));
    if (check.errorCode !== 8) break;
    await sleep(3000);
  }
  const goodUnattestedSim = await simCall(admin, mgr.call("promote_upgradeable", scAddr(ozVaultId), scBytes(upV2Good.hash)));
  assert.equal(goodUnattestedSim.errorCode, 11);

  const attestedAt = Math.floor(Date.now() / 1000);
  const attSig = signSep55V2(mgrId, 0, upV2Good.hash, repoHash, attestedAt, attVerifier);
  const submitAtt = await sendOp(
    "submit_sep55_v2_good",
    admin,
    mgr.call("submit_attestation", scU64(0), scBytes(upV2Good.hash), scBytes(repoHash), scU64(attestedAt), scBytes(attSig))
  );

  const promoteGood = await sendOp(
    "promote_upgradeable_v2_good",
    admin,
    mgr.call("promote_upgradeable", scAddr(ozVaultId), scBytes(upV2Good.hash))
  );
  const verAfterGood = (await simCall(admin, ozVault.call("version"))).retval;
  const balAfterGood = String((await simCall(admin, ozVault.call("balance_of", scAddr(visitor.publicKey())))).retval);
  assert.equal(verAfterGood, 2);
  assert.equal(balAfterGood, "25000000");

  // 5. Malicious upgrade: stage v2-trojan (labelled synthetic with hidden insider_sweep)
  const stageTrojan = await sendOp("stage_oz_v2_trojan", admin, mgr.call("stage_canary", scBytes(upV2Trojan.hash)));
  const probeTrojan = await sendOp(
    "probe_oz_v2_trojan",
    visitor,
    mgr.call("probe_multi_actor", scAddr(visitor.publicKey()), scI128(20_000_000), scI128(25_000_000))
  );
  const trojanProbeStopped = !Boolean(probeTrojan.retval?.passed);

  // Layer (c): Timelock early-promote (#8) + owner exits full 2.5 XLM before timelock ends
  const trojanEarlySim = await simCall(admin, mgr.call("promote_upgradeable", scAddr(ozVaultId), scBytes(upV2Trojan.hash)));
  assert.equal(trojanEarlySim.errorCode, 8);
  const ownerExitTrojan = await sendOp(
    "owner_exit_during_trojan_timelock",
    visitor,
    ozVault.call("withdraw", scAddr(visitor.publicKey()), scI128(25_000_000))
  );

  // Layer (e): Wait for 20s timelock -> unattested promote_upgradeable rejected (#11)
  for (let w = 0; w < 20; w++) {
    const check = await simCall(admin, mgr.call("promote_upgradeable", scAddr(ozVaultId), scBytes(upV2Trojan.hash)));
    if (check.errorCode !== 8) break;
    await sleep(3000);
  }
  const trojanUnattestedSim = await simCall(admin, mgr.call("promote_upgradeable", scAddr(ozVaultId), scBytes(upV2Trojan.hash)));
  assert.equal(trojanUnattestedSim.errorCode, 11);

  // Layer (d): 3-of-5 ML-DSA-44 guardian veto cancels Pending & pauses manager (#9)
  const signerIndices = [0, 1, 2];
  const sigs = signerIndices.map((idx) =>
    scBytes(guardianSign("DRYDOCK_VETO_V2", mgrId, 0, upV2Trojan.hash, guardians[idx].secretKey))
  );
  const trojanVeto = await sendOp(
    "guardian_veto_3of5_oz_trojan",
    admin,
    mgr.call(
      "guardian_veto",
      scU64(0),
      xdr.ScVal.scvVec(signerIndices.map((i) => scU32(i))),
      xdr.ScVal.scvVec(sigs)
    )
  );
  const postVetoSim = await simCall(admin, mgr.call("promote_upgradeable", scAddr(ozVaultId), scBytes(upV2Trojan.hash)));
  assert.equal(postVetoSim.errorCode, 9);

  const out = {
    network: "Stellar Testnet (Protocol 30)",
    openZeppelinCrates: {
      repo: "https://github.com/OpenZeppelin/stellar-contracts",
      rev: "239b89c85c515e72a8c9f9c29d59a48381e583f3",
      crates: ["stellar-contract-utils 0.8.0", "stellar-access 0.8.0", "stellar-macros 0.8.0"],
      license: "MIT",
    },
    generatedAt: new Date().toISOString(),
    totalElapsedMs: Date.now() - tStart,
    contracts: {
      ozVaultId,
      drydockManagerId: mgrId,
      canaryVaultId: String(bootCanary.retval),
    },
    roleHandoff: {
      deployOzVaultV1: { hash: depOzVault.hash, ledger: depOzVault.ledger, ms: depOzVault.ms },
      visitorDepositV1: { hash: depositV1.hash, ledger: depositV1.ledger, ms: depositV1.ms },
      deployDrydockManager: { hash: depMgr.hash, ledger: depMgr.ledger, ms: depMgr.ms },
      bootstrapCanary: { hash: bootCanary.hash, ledger: bootCanary.ledger, ms: bootCanary.ms },
      grantUpgraderToManager: { hash: grantMgrRole.hash, ledger: grantMgrRole.ledger, ms: grantMgrRole.ms },
      revokeUpgraderFromAdmin: { hash: revokeAdminRole.hash, ledger: revokeAdminRole.ledger, ms: revokeAdminRole.ms },
      renounceAdmin: { hash: renounceAdmin.hash, ledger: renounceAdmin.ledger, ms: renounceAdmin.ms },
      adminUnsetAfterRenounce: !adminAfterRenounce,
      adminRegrantBlocked: { blocked: !regrantBlocked.ok, error: regrantBlocked.error },
      directAdminUpgradeBlocked: { blocked: !directUpgradeBlocked.ok, error: directUpgradeBlocked.error },
    },
    v2GoodUpgrade: {
      wasmSha256: upV2Good.hash.toString("hex"),
      stageTx: { hash: stageGood.hash, ledger: stageGood.ledger, ms: stageGood.ms },
      probeRealUserTx: { hash: probeGood.hash, ledger: probeGood.ledger, ms: probeGood.ms, passed: true, failureCode: 0 },
      earlyPromoteRejected: { errorCode: goodEarlySim.errorCode, error: goodEarlySim.error },
      unattestedPromoteRejected: { errorCode: goodUnattestedSim.errorCode, error: goodUnattestedSim.error },
      submitAttestationTx: { hash: submitAtt.hash, ledger: submitAtt.ledger, ms: submitAtt.ms },
      promoteUpgradeableTx: { hash: promoteGood.hash, ledger: promoteGood.ledger, ms: promoteGood.ms },
      versionAfterUpgrade: verAfterGood,
      visitorBalancePreservedStroops: balAfterGood,
    },
    v2TrojanLabelledSynthetic: {
      wasmSha256: upV2Trojan.hash.toString("hex"),
      mechanism: "Honest deposit/withdraw + hidden insider_sweep(recipient)",
      stageTx: { hash: stageTrojan.hash, ledger: stageTrojan.ledger, ms: stageTrojan.ms },
      realUserTest: {
        stopped: trojanProbeStopped,
        failureCode: Number(probeTrojan.retval?.failure_code ?? 0),
        txHash: probeTrojan.hash,
        ledger: probeTrojan.ledger,
        ms: probeTrojan.ms,
      },
      timelockAndOwnerExit: {
        earlyPromoteStopped: !trojanEarlySim.ok,
        earlyPromoteErrorCode: trojanEarlySim.errorCode,
        earlyPromoteError: trojanEarlySim.error,
        ownerExitTxHash: ownerExitTrojan.hash,
        ownerExitLedger: ownerExitTrojan.ledger,
        ownerExitMs: ownerExitTrojan.ms,
      },
      sep55AttestationGate: {
        stopped: !trojanUnattestedSim.ok && trojanUnattestedSim.errorCode === 11,
        errorCode: trojanUnattestedSim.errorCode,
        error: trojanUnattestedSim.error,
      },
      guardianVeto3of5: {
        stopped: !postVetoSim.ok && postVetoSim.errorCode === 9,
        vetoTxHash: trojanVeto.hash,
        vetoLedger: trojanVeto.ledger,
        vetoMs: trojanVeto.ms,
        postVetoErrorCode: postVetoSim.errorCode,
        postVetoError: postVetoSim.error,
      },
    },
  };
  fs.writeFileSync("oz-adoption-proof.json", JSON.stringify(out, null, 2) + "\n");
  console.log(JSON.stringify(out, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
