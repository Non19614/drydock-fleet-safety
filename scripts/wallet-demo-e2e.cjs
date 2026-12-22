#!/usr/bin/env node
// End-to-end live Stellar Testnet proof of the Wallet Demo flow:
// 1. Generates a fresh visitor Keypair, funds it via Friendbot.
// 2. POST /api/wallet-demo/start { publicKey } -> 202 { ok: true, jobId }
// 3. Polls GET /api/wallet-demo/:jobId until status === "done"
// 4. Visitor signs and sends directly with @stellar/stellar-sdk:
//      a) vault.deposit(visitor, 25_000_000)
//      b) manager.probe_multi_actor(visitor, 20_000_000, 25_000_000)  (arms 60s timelock)
// 5. POST /api/wallet-demo/:jobId/early-promote -> expects rejected: true, errorCode: 8
// 6. Visitor signs and sends vault.withdraw(visitor, 25_000_000) before the 60s timelock ends
// 7. Confirms every tx hash on Horizon and reports total XLM spent by admin and visitor.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const {
  rpc,
  Keypair,
  TransactionBuilder,
  Address,
  Contract,
  nativeToScVal,
  scValToNative,
} = require("@stellar/stellar-sdk");

const HORIZON_URL = "https://horizon-testnet.stellar.org";
const PORT = Number(process.env.WALLET_DEMO_TEST_PORT || 3096);
const BASE_URL = process.env.WALLET_DEMO_SERVER_URL || `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const safeJson = (v) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x));
const scAddr = (a) => new Address(a).toScVal();
const scI128 = (n) => nativeToScVal(BigInt(n), { type: "i128" });

async function getNativeBalance(pubKey) {
  const r = await fetch(`${HORIZON_URL}/accounts/${pubKey}`);
  if (!r.ok) throw new Error(`Horizon account ${pubKey} HTTP ${r.status}`);
  const d = await r.json();
  const native = (d.balances || []).find((b) => b.asset_type === "native");
  return Number(native ? native.balance : 0);
}

async function confirmOnHorizon(hash) {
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
  throw new Error(`Horizon did not confirm tx ${hash}`);
}

async function sendVisitorOp(serverRpc, networkPassphrase, label, kp, op) {
  const t0 = Date.now();
  let tx = new TransactionBuilder(await serverRpc.getAccount(kp.publicKey()), {
    networkPassphrase,
    fee: "200000",
  })
    .addOperation(op)
    .setTimeout(120)
    .build();
  const sim = await serverRpc.simulateTransaction(tx);
  if (sim.error) throw new Error(`${label} sim error: ${sim.error}`);
  tx = rpc.assembleTransaction(tx, sim).build();
  tx.sign(kp);
  const sent = await serverRpc.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error(`${label} send error`);
  for (let i = 0; i < 45; i++) {
    await sleep(1000);
    const g = await serverRpc.getTransaction(sent.hash);
    if (g.status === "NOT_FOUND") continue;
    if (g.status !== "SUCCESS") throw new Error(`${label} status=${g.status}`);
    return {
      hash: sent.hash,
      ledger: g.ledger,
      ms: Date.now() - t0,
      retval: g.returnValue ? scValToNative(g.returnValue) : null,
    };
  }
  throw new Error(`${label} timeout`);
}

async function main() {
  let srv = null;
  if (!process.env.WALLET_DEMO_SERVER_URL) {
    srv = spawn("node", ["web/dist-server/web/server.js"], {
      env: { ...process.env, PORT: String(PORT) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    await sleep(1200);
  }

  try {
    // 0. Sanity checks: 400 on invalid key, 404 on unknown jobId
    const badStart = await fetch(`${BASE_URL}/api/wallet-demo/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ publicKey: "NOT_A_KEY" }),
    });
    assert.equal(badStart.status, 400, "invalid publicKey must return 400");

    const badGet = await fetch(`${BASE_URL}/api/wallet-demo/nonexistent-job-id`);
    assert.equal(badGet.status, 404, "unknown jobId must return 404");

    // 1. Visitor generates keypair & funds via Friendbot
    const visitor = Keypair.random();
    const fb = await fetch(`https://friendbot.stellar.org/?addr=${visitor.publicKey()}`);
    assert(fb.ok, `Friendbot visitor failed: ${fb.status}`);
    await sleep(2000);
    const visitorStartXlm = await getNativeBalance(visitor.publicKey());

    // 2. POST /api/wallet-demo/start
    const startRes = await fetch(`${BASE_URL}/api/wallet-demo/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:5173" },
      body: JSON.stringify({ publicKey: visitor.publicKey() }),
    });
    const corsHeader = startRes.headers.get("access-control-allow-origin");
    const startJson = await startRes.json();
    assert.equal(startRes.status, 202, `expected 202, got ${startRes.status}: ${JSON.stringify(startJson)}`);
    assert.equal(startJson.ok, true);
    assert(typeof startJson.jobId === "string" && startJson.jobId.length > 0);

    // 3. Poll GET /api/wallet-demo/:jobId until done
    let jobJson = null;
    for (let i = 0; i < 90; i++) {
      await sleep(1000);
      const poll = await fetch(`${BASE_URL}/api/wallet-demo/${startJson.jobId}`);
      assert.equal(poll.status, 200);
      jobJson = await poll.json();
      if (jobJson.status === "done" || jobJson.status === "failed") break;
    }
    assert.equal(jobJson.status, "done", `wallet-demo setup failed: ${JSON.stringify(jobJson)}`);
    const session = jobJson.session;
    const serverRpc = new rpc.Server(session.rpcUrl);

    // 4. Visitor signs and sends deposit -> probe_multi_actor (arms 60s timelock)
    const vault = new Contract(session.vaultId);
    const manager = new Contract(session.managerId);

    const depositRes = await sendVisitorOp(
      serverRpc,
      session.networkPassphrase,
      "visitor_deposit",
      visitor,
      vault.call("deposit", scAddr(visitor.publicKey()), scI128(25_000_000))
    );

    const armStart = Date.now();
    const probeRes = await sendVisitorOp(
      serverRpc,
      session.networkPassphrase,
      "visitor_probe_multi_actor",
      visitor,
      manager.call("probe_multi_actor", scAddr(visitor.publicKey()), scI128(20_000_000), scI128(25_000_000))
    );
    assert.equal(probeRes.retval?.passed, true, `probe_multi_actor must pass: ${safeJson(probeRes.retval)}`);

    // 5. POST /api/wallet-demo/:jobId/early-promote (expect Error(Contract, #8))
    const epRes = await fetch(`${BASE_URL}/api/wallet-demo/${startJson.jobId}/early-promote`, {
      method: "POST",
      headers: { Origin: "http://127.0.0.1:5173" },
    });
    assert.equal(epRes.status, 200);
    const epJson = await epRes.json();
    assert.equal(epJson.ok, true);
    assert.equal(epJson.rejected, true, `early-promote should be rejected: ${JSON.stringify(epJson)}`);
    assert.equal(epJson.errorCode, 8, `expected errorCode 8, got ${epJson.errorCode}`);

    // 6. Visitor signs and sends vault.withdraw(visitor, 25_000_000) BEFORE 60s timelock ends
    const withdrawRes = await sendVisitorOp(
      serverRpc,
      session.networkPassphrase,
      "visitor_withdraw",
      visitor,
      vault.call("withdraw", scAddr(visitor.publicKey()), scI128(25_000_000))
    );
    const elapsedSinceArmMs = Date.now() - armStart;
    assert(elapsedSinceArmMs < 60_000, `withdraw took ${elapsedSinceArmMs}ms (>= 60s timelock)`);

    // 7. Confirm every tx hash on Horizon & compute total XLM spent by admin and visitor
    const horizonChecks = {
      deployManager: await confirmOnHorizon(session.txs.deployManager),
      deployVault: await confirmOnHorizon(session.txs.deployVault),
      stageCandidate: await confirmOnHorizon(session.txs.stageCandidate),
      visitorDeposit: await confirmOnHorizon(depositRes.hash),
      visitorProbeArmTimelock: await confirmOnHorizon(probeRes.hash),
      visitorWithdrawExit: await confirmOnHorizon(withdrawRes.hash),
    };
    for (const [k, v] of Object.entries(horizonChecks)) {
      assert.equal(v.successful, true, `Horizon tx ${k} not successful`);
    }

    const visitorEndXlm = await getNativeBalance(visitor.publicKey());
    const adminEndXlm = await getNativeBalance(session.adminPublicKey);
    // Determine admin's starting balance from its first Horizon operation (create_account)
    const adminOpsRes = await fetch(`${HORIZON_URL}/accounts/${session.adminPublicKey}/operations?limit=5&order=asc`);
    const adminOps = await adminOpsRes.json();
    const createOp = (adminOps._embedded?.records || []).find((o) => o.type === "create_account");
    const adminStartXlm = createOp ? Number(createOp.starting_balance) : 10000;

    const output = {
      validationChecks: { invalidPublicKeyStatus: badStart.status, unknownJobStatus: badGet.status, corsHeader },
      startResponse: { status: startRes.status, body: startJson },
      finalJob: jobJson,
      visitorPublicKey: visitor.publicKey(),
      visitorTxs: {
        deposit: depositRes,
        probeMultiActorArmTimelock: probeRes,
        withdrawBeforeTimelockEnds: withdrawRes,
        elapsedSinceArmMs,
      },
      earlyPromoteResponse: epJson,
      horizonConfirmations: horizonChecks,
      xlmSpent: {
        adminStartXlm,
        adminEndXlm,
        adminSpentXlm: Number((adminStartXlm - adminEndXlm).toFixed(7)),
        visitorStartXlm,
        visitorEndXlm,
        visitorSpentXlm: Number((visitorStartXlm - visitorEndXlm).toFixed(7)),
      },
    };
    console.log(JSON.stringify(output, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2));
  } finally {
    if (srv) srv.kill();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
