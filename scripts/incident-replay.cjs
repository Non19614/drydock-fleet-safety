#!/usr/bin/env node
// Incident Replay Suite on Stellar Testnet (Protocol 30):
// Runs 4 LABELLED SYNTHETIC Soroban trojans (modelling Nomad, Munchables, UPCX, Wasabi mechanisms;
// NOT the real contracts) through all 5 Drydock layers:
//   (a) usual admin self-test (probe_naive)
//   (b) Drydock real-user multi-actor 2-cycle probe (probe_multi_actor)
//   (c) mandatory timelock + owner exit under unchanged v1 during the wait
//   (d) 3-of-5 ML-DSA-44 guardian veto (CAP-0087)
//   (e) SEP-55 pinned-repo attestation gate (UnattestedWasm #11)
// Uses fresh Friendbot accounts (no secrets), confirms every tx hash on Horizon,
// and writes results to incident-replay-proof.json.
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
const scI128 = (n) => nativeToScVal(BigInt(n), { type: "i128" });
const scU64 = (n) => nativeToScVal(BigInt(n), { type: "u64" });
const scU32 = (n) => nativeToScVal(n, { type: "u32" });
const scBool = (b) => xdr.ScVal.scvBool(b);

const INCIDENTS = [
  {
    id: "inc1_nomad",
    name: "Nomad-style (zeroed trusted check on upgrade)",
    wasmPath: "wasm/vault_inc1_nomad.wasm",
    contractCrate: "contracts/vault-inc1-nomad",
    mechanism: "Routine upgrade initializes trusted balance/root check to zero so non-manager withdrawals bypass balance enforcement and desync TotalDeposited.",
  },
  {
    id: "inc2_munchables",
    name: "Munchables-style (authorized insider upgrade + sweep)",
    wasmPath: "wasm/vault_inc2_munchables.wasm",
    contractCrate: "contracts/vault-inc2-munchables",
    mechanism: "Authorized insider ships an upgrade whose normal deposit/withdraw pass all user probes, while adding hidden insider_sweep(recipient).",
  },
  {
    id: "inc3_upcx",
    name: "UPCX-style (compromised admin upgrades + admin_withdraw)",
    wasmPath: "wasm/vault_inc3_upcx.wasm",
    contractCrate: "contracts/vault-inc3-upcx",
    mechanism: "Compromised admin upgrades contract keeping deposit/withdraw honest while adding admin_withdraw(admin, to, amount).",
  },
  {
    id: "inc4_wasabi",
    name: "Wasabi-style (compromised deployer self-grants admin + drain)",
    wasmPath: "wasm/vault_inc4_wasabi.wasm",
    contractCrate: "contracts/vault-inc4-wasabi",
    mechanism: "Compromised deployer grants itself admin and adds deployer_grant_and_drain(deployer, to) (zero delay in the old design).",
  },
];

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
  let tx = new TransactionBuilder(acct, {
    networkPassphrase: NET,
    fee: "400000",
  })
    .addOperation(op)
    .setTimeout(120)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (sim.error) throw new Error(`${label} sim error: ${sim.error}`);
  let submitTx;
  if (BigInt(sim.minResourceFee || "0") > 4_000_000_000n) {
    // Stellar Testnet write-fee surge can exceed uint32 max tx fee (4.29B stroops);
    // use standard Stellar FeeBumpTransaction (int64 fee) to cover the Soroban resource fee.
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

async function ensureWasm(admin, wasmPath) {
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
  const up = await sendOp(`upload_${wasmPath}`, admin, Operation.uploadContractWasm({ wasm: buf }));
  return { hash: Buffer.from(up.retval), uploadedTx: up };
}

function guardianSign(action, managerId, nonce, wasmHashBuf, sk) {
  const contractXdr = new Address(managerId).toScVal().toXDR();
  const netId = crypto.createHash("sha256").update(NET, "utf8").digest();
  const nBuf = Buffer.alloc(8);
  nBuf.writeBigUInt64BE(BigInt(nonce));
  const msg = Buffer.concat([Buffer.from(action, "utf8"), contractXdr, netId, nBuf, Buffer.from(wasmHashBuf)]);
  return Buffer.from(ml_dsa44.sign(msg, sk));
}

async function runIncident(inc, admin, visitor, wV1, wMgr, guardians, attVerifierPk, repoHash) {
  const incStart = Date.now();
  const { hash: wTrojan, uploadedTx } = await ensureWasm(admin, inc.wasmPath);
  const guardianPksVec = xdr.ScVal.scvVec(guardians.map((g) => scBytes(g.publicKey)));

  // Deploy Naive manager (mode=0, timelock=0) & Multi-Actor manager (mode=1, timelock=20s, 3-of-5 guardians, require_attestation=true)
  const deployMgr = (label, mode, timelockSecs, requireAtt) =>
    sendOp(
      label,
      admin,
      Operation.createCustomContract({
        address: new Address(admin.publicKey()),
        wasmHash: wMgr,
        salt: crypto.randomBytes(32),
        constructorArgs: [
          scAddr(admin.publicKey()),
          scAddr(XLM_SAC),
          scBytes(wV1),
          scU32(mode),
          scU64(timelockSecs),
          guardianPksVec,
          scU32(3), // 3-of-5 ML-DSA-44 quorum
          scBytes(attVerifierPk),
          scBytes(repoHash),
          scBool(requireAtt),
        ],
      })
    );

  const depNaive = await deployMgr(`${inc.id}_deploy_naive`, 0, 0, false);
  const naiveMgr = new Contract(String(depNaive.retval));
  await sendOp(
    `${inc.id}_boot_naive`,
    admin,
    naiveMgr.call("bootstrap_canary", scBytes(crypto.randomBytes(32)), scI128(10_000_000), scI128(0))
  );

  // Layer (a): Usual admin self-test (probe_naive)
  await sendOp(`${inc.id}_stage_naive`, admin, naiveMgr.call("stage_canary", scBytes(wTrojan)));
  const naiveProbe = await sendOp(`${inc.id}_probe_naive`, admin, naiveMgr.call("probe_naive"));
  const naivePassed = Boolean(naiveProbe.retval?.passed);
  const naiveCode = Number(naiveProbe.retval?.failure_code ?? 0);

  // Deploy Multi-Actor manager + canary + prod vault (v1) + visitor deposit 2.5 XLM
  const depMulti = await deployMgr(`${inc.id}_deploy_multi`, 1, 20, true);
  const multiId = String(depMulti.retval);
  const multiMgr = new Contract(multiId);
  await sendOp(
    `${inc.id}_boot_multi`,
    admin,
    multiMgr.call("bootstrap_canary", scBytes(crypto.randomBytes(32)), scI128(0), scI128(0))
  );
  const depProd = await sendOp(
    `${inc.id}_deploy_prod`,
    admin,
    multiMgr.call("deploy_prod_batch", xdr.ScVal.scvVec([scBytes(crypto.randomBytes(32))]))
  );
  const prodVaultId = String(depProd.retval[0]);
  const prodVault = new Contract(prodVaultId);
  const depVisitor = await sendOp(
    `${inc.id}_visitor_deposit`,
    visitor,
    prodVault.call("deposit", scAddr(visitor.publicKey()), scI128(25_000_000))
  );

  // Layer (b): Drydock real-user multi-actor 2-cycle probe
  await sendOp(`${inc.id}_stage_multi`, admin, multiMgr.call("stage_canary", scBytes(wTrojan)));
  const multiProbe = await sendOp(
    `${inc.id}_probe_multi`,
    visitor,
    multiMgr.call("probe_multi_actor", scAddr(visitor.publicKey()), scI128(20_000_000), scI128(25_000_000))
  );
  const multiPassed = Boolean(multiProbe.retval?.passed);
  const multiCode = Number(multiProbe.retval?.failure_code ?? 0);
  const unlockAt = Number(multiProbe.retval?.unlock_at ?? 0);

  // Layer (c): Timelock early-promote rejection + owner exit during wait
  const earlyPromoteSim = await simCall(admin, multiMgr.call("promote_prod", scBytes(wTrojan)));
  const ownerExit = await sendOp(
    `${inc.id}_owner_exit`,
    visitor,
    prodVault.call("withdraw", scAddr(visitor.publicKey()), scI128(25_000_000))
  );

  // Layer (e): SEP-55 attestation gate (wait for 20s timelock to elapse if armed, then test unattested promote_prod -> #11)
  if (multiPassed && unlockAt > 0) {
    for (let w = 0; w < 20; w++) {
      const latest = await server.getLatestLedger();
      // Poll until ledger close time passes unlockAt
      const check = await simCall(admin, multiMgr.call("promote_prod", scBytes(wTrojan)));
      if (check.errorCode !== 8) break;
      await sleep(3000);
    }
  }
  const sep55PromoteSim = await simCall(admin, multiMgr.call("promote_prod", scBytes(wTrojan)));
  const sep55IsAttested = (await simCall(admin, multiMgr.call("is_attested", scBytes(wTrojan)))).retval;

  // Layer (d): 3-of-5 ML-DSA-44 guardian veto (CAP-0087)
  // Note: canary_wasm on-chain is wTrojan if multiPassed, or wV1 if multi rejected & reverted it.
  const currentCanaryWasm = multiPassed ? wTrojan : wV1;
  const signerIndices = [0, 1, 2];
  const sigs = signerIndices.map((idx) =>
    scBytes(guardianSign("DRYDOCK_VETO_V2", multiId, 0, currentCanaryWasm, guardians[idx].secretKey))
  );
  const vetoTx = await sendOp(
    `${inc.id}_guardian_veto_3of5`,
    admin,
    multiMgr.call(
      "guardian_veto",
      scU64(0),
      xdr.ScVal.scvVec(signerIndices.map((i) => scU32(i))),
      xdr.ScVal.scvVec(sigs)
    )
  );
  const postVetoPromoteSim = await simCall(admin, multiMgr.call("promote_prod", scBytes(wTrojan)));

  return {
    id: inc.id,
    name: inc.name,
    contractCrate: inc.contractCrate,
    wasmSha256: wTrojan.toString("hex"),
    mechanism: inc.mechanism,
    elapsedMs: Date.now() - incStart,
    contracts: {
      naiveManager: String(depNaive.retval),
      multiActorManager: multiId,
      prodVault: prodVaultId,
    },
    setupTxs: {
      uploadTrojan: uploadedTx ? { hash: uploadedTx.hash, ledger: uploadedTx.ledger } : "cached_on_chain",
      deployMultiManager: { hash: depMulti.hash, ledger: depMulti.ledger },
      deployProdVault: { hash: depProd.hash, ledger: depProd.ledger },
      visitorDeposit: { hash: depVisitor.hash, ledger: depVisitor.ledger },
    },
    layers: {
      a_usualSelfTest: {
        stopped: !naivePassed,
        failureCode: naiveCode,
        txHash: naiveProbe.hash,
        ledger: naiveProbe.ledger,
        ms: naiveProbe.ms,
      },
      b_drydockRealUserTest: {
        stopped: !multiPassed,
        failureCode: multiCode,
        txHash: multiProbe.hash,
        ledger: multiProbe.ledger,
        ms: multiProbe.ms,
      },
      c_timelockAndOwnerExit: {
        earlyPromoteStopped: !earlyPromoteSim.ok,
        earlyPromoteErrorCode: earlyPromoteSim.errorCode,
        earlyPromoteError: earlyPromoteSim.error,
        ownerExitSucceeded: true,
        ownerExitTxHash: ownerExit.hash,
        ownerExitLedger: ownerExit.ledger,
        ownerExitMs: ownerExit.ms,
      },
      d_guardianVeto3of5: {
        stopped: !postVetoPromoteSim.ok && postVetoPromoteSim.errorCode === 9,
        vetoTxHash: vetoTx.hash,
        vetoLedger: vetoTx.ledger,
        vetoMs: vetoTx.ms,
        postVetoPromoteErrorCode: postVetoPromoteSim.errorCode,
        postVetoPromoteError: postVetoPromoteSim.error,
      },
      e_sep55AttestationGate: {
        stopped: !sep55PromoteSim.ok && (sep55PromoteSim.errorCode === 11 || !sep55IsAttested),
        isAttested: Boolean(sep55IsAttested),
        promoteErrorCode: sep55PromoteSim.errorCode,
        promoteError: sep55PromoteSim.error,
      },
    },
  };
}

async function main() {
  const suiteStart = Date.now();
  const admin = Keypair.random();
  const visitor = Keypair.random();
  await fundFresh(admin.publicKey());
  await fundFresh(visitor.publicKey());

  const { hash: wV1 } = await ensureWasm(admin, "wasm/vault_v1.wasm");
  const { hash: wMgr } = await ensureWasm(admin, "wasm/fleet_manager.wasm");

  const guardians = Array.from({ length: 5 }, () => ml_dsa44.keygen());
  const attVerifier = Keypair.random();
  const repoHash = crypto.createHash("sha256").update("github:Non19614/drydock-fleet-safety", "utf8").digest();

  const results = [];
  for (const inc of INCIDENTS) {
    console.error(`[incident-replay] Running ${inc.id} (${inc.name})...`);
    // Fresh Friendbot admin per incident so elevated Testnet rent fees never exhaust 10,000 XLM
    const incAdmin = Keypair.random();
    await fundFresh(incAdmin.publicKey());
    results.push(await runIncident(inc, incAdmin, visitor, wV1, wMgr, guardians, attVerifier.rawPublicKey(), repoHash));
  }

  const out = {
    network: "Stellar Testnet (Protocol 30)",
    note: "All 4 trojans are LABELLED SYNTHETIC Soroban contracts modelling the mechanism of real incidents; they are NOT the real contracts.",
    generatedAt: new Date().toISOString(),
    totalElapsedMs: Date.now() - suiteStart,
    adminPublicKey: admin.publicKey(),
    visitorPublicKey: visitor.publicKey(),
    incidents: results,
  };
  fs.writeFileSync("incident-replay-proof.json", JSON.stringify(out, null, 2) + "\n");
  console.log(JSON.stringify(out, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
