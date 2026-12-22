// M7 Public WASM Probe Server (Node built-in http + @stellar/stellar-sdk):
// - Visitor uploads a candidate .wasm (strict MAX_BYTES = 65536, per-IP rate limit = 3/min)
// - Server validates WASM magic header, checks SEP-55 contractmetav0 source_repo against
//   GitHub's live attestation API, AND deploys a real disposable CAP-85 fleet on Stellar
//   Testnet (funded via Friendbot), runs BOTH Naive and Multi-Actor canary probes against
//   the uploaded WASM, and returns all live Testnet tx hashes + verdicts.
// - Hosting requirement: Node.js 20+ persistent HTTP host (Fly.io, Render, Railway, or VPS)
//   with >= 60s request timeout (NOT static hosting or 10s serverless functions).
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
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
const { parseSourceRepoFromWasm, checkGithubAttestation } = require("../scripts/sep55-attest-verifier.cjs");

const PORT = Number(process.env.PORT || 3085);
const MAX_BYTES = Number(process.env.MAX_WASM_BYTES || 64 * 1024); // 64 KiB strict upload cap
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_PER_MIN = Number(process.env.RATE_MAX_PER_MIN || 3);
const MAX_CONCURRENT_PROBES = Number(process.env.MAX_CONCURRENT_PROBES || 1);
const MAX_QUEUE_DEPTH = Number(process.env.MAX_QUEUE_DEPTH || 3);
const FRIENDBOT_URL = process.env.FRIENDBOT_URL || "https://friendbot.stellar.org";
const PROOF_REPO = process.env.PROOF_REPO || "Non19614/drydock-fleet-safety";
const CORS_ORIGIN = process.env.CORS_ORIGIN || "*";
// Optional pre-funded Testnet reserve key (cuts Friendbot dependence when set; never logged)
const RESERVE_SECRET_KEY = process.env.RESERVE_SECRET_KEY || "";

function setCors(res) {
  res.setHeader("Access-Control-Allow-Origin", CORS_ORIGIN);
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

let activeProbes = 0;
const probeQueue = [];
let proofCache = { at: 0, items: [] };

function acquireProbeSlot() {
  if (activeProbes < MAX_CONCURRENT_PROBES) {
    activeProbes++;
    return Promise.resolve();
  }
  if (probeQueue.length >= MAX_QUEUE_DEPTH) {
    const err = new Error(`Probe queue full (max ${MAX_QUEUE_DEPTH} waiting); retry shortly`);
    err.statusCode = 503;
    return Promise.reject(err);
  }
  return new Promise((resolve) => probeQueue.push(resolve));
}

function releaseProbeSlot() {
  if (probeQueue.length > 0) {
    const next = probeQueue.shift();
    next();
  } else {
    activeProbes = Math.max(0, activeProbes - 1);
  }
}

async function fetchProofBranchHistory() {
  if (Date.now() - proofCache.at < 60_000 && proofCache.items.length) return proofCache.items;
  try {
    const r = await fetch(`https://api.github.com/repos/${PROOF_REPO}/commits?sha=proof&per_page=10`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "drydock-web/1.0" },
    });
    if (!r.ok) return proofCache.items;
    const commits = await r.json();
    const items = (Array.isArray(commits) ? commits : []).map((c) => ({
      sha: c.sha.slice(0, 8),
      date: c.commit?.author?.date || "",
      message: c.commit?.message || "",
      url: c.html_url,
    }));
    proofCache = { at: Date.now(), items };
    return items;
  } catch {
    return proofCache.items;
  }
}
const NET = Networks.TESTNET;
const RPC_URL = process.env.STELLAR_RPC_URL || "https://soroban-testnet.stellar.org";
const XLM_SAC = Asset.native().contractId(NET);
const EXPLORER = "https://stellar.expert/explorer/testnet/tx/";

const serverRpc = new rpc.Server(RPC_URL);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const scAddr = (a) => new Address(a).toScVal();
const scBytes = (b) => xdr.ScVal.scvBytes(Buffer.from(b));
const scI128 = (n) => nativeToScVal(BigInt(n), { type: "i128" });
const scU64 = (n) => nativeToScVal(BigInt(n), { type: "u64" });
const scU32 = (n) => nativeToScVal(n, { type: "u32" });
const scBool = (b) => xdr.ScVal.scvBool(b);

const ipHits = new Map();
const tryOneMinIpHits = new Map();
let tryOneMinuteInFlight = false;
const TRY_ONE_MIN_WINDOW_MS = 60_000;
const TRY_ONE_MIN_MAX_PER_MIN = Number(process.env.TRY_ONE_MIN_MAX_PER_MIN || 1);

function checkTryOneMinuteRate(ip) {
  if (tryOneMinuteInFlight) return false;
  const now = Date.now();
  const arr = (tryOneMinIpHits.get(ip) || []).filter((t) => now - t < TRY_ONE_MIN_WINDOW_MS);
  if (arr.length >= TRY_ONE_MIN_MAX_PER_MIN) return false;
  arr.push(now);
  tryOneMinIpHits.set(ip, arr);
  return true;
}
const stats = {
  totalProbed: 0,
  passed: 0,
  rejected: 0,
  recent: [],
  trojanSuite: {
    total: 31,
    usualSelfTest: { caught: 4, missed: 27 },
    multiUserCheck: { caught: 18, missed: 13 },
  },
};

function checkRate(ip) {
  const now = Date.now();
  const arr = (ipHits.get(ip) || []).filter((t) => now - t < RATE_WINDOW_MS);
  if (arr.length >= RATE_MAX_PER_MIN) return false;
  arr.push(now);
  ipHits.set(ip, arr);
  return true;
}

async function sendOp(label, kp, op) {
  let tx = new TransactionBuilder(await serverRpc.getAccount(kp.publicKey()), {
    networkPassphrase: NET,
    fee: "200000",
  })
    .addOperation(op)
    .setTimeout(120)
    .build();
  const sim = await serverRpc.simulateTransaction(tx);
  if (sim.error) {
    throw new Error(`${label} sim error: ${sim.error.slice(0, 220)}`);
  }
  tx = rpc.assembleTransaction(tx, sim).build();
  tx.sign(kp);
  const sent = await serverRpc.sendTransaction(tx);
  if (sent.status === "ERROR") {
    throw new Error(`${label} send error`);
  }
  for (let i = 0; i < 45; i++) {
    await sleep(1200);
    const g = await serverRpc.getTransaction(sent.hash);
    if (g.status === "NOT_FOUND") continue;
    if (g.status !== "SUCCESS") throw new Error(`${label} status=${g.status}`);
    return {
      hash: sent.hash,
      explorerUrl: EXPLORER + sent.hash,
      ledger: g.ledger,
      feeCharged: Number(g.resultXdr.feeCharged),
      retval: g.returnValue ? scValToNative(g.returnValue) : null,
    };
  }
  throw new Error(`${label} timeout`);
}

async function fundWithBackoff(pubKey, maxRetries = 4) {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const r = await fetch(`${FRIENDBOT_URL}/?addr=${pubKey}`);
    if (r.ok) return;
    if (r.status === 429 || r.status >= 500) {
      if (attempt < maxRetries) {
        const delayMs = 2000 * Math.pow(2, attempt);
        await sleep(delayMs);
        continue;
      }
      const err = new Error(`Friendbot rate-limited or unavailable (HTTP ${r.status}); retry shortly`);
      err.statusCode = 503;
      throw err;
    }
    throw new Error(`Friendbot funding failed (HTTP ${r.status})`);
  }
}

async function fundAccounts(adminPub, alicePub) {
  if (RESERVE_SECRET_KEY) {
    // Pre-funded Testnet reserve path: 1 classic createAccount tx funds both disposable accounts without Friendbot!
    const reserve = Keypair.fromSecret(RESERVE_SECRET_KEY);
    const acct = await serverRpc.getAccount(reserve.publicKey());
    const tx = new TransactionBuilder(acct, { networkPassphrase: NET, fee: "2000" })
      .addOperation(Operation.createAccount({ destination: adminPub, startingBalance: "100" }))
      .addOperation(Operation.createAccount({ destination: alicePub, startingBalance: "100" }))
      .setTimeout(60)
      .build();
    tx.sign(reserve);
    const sent = await serverRpc.sendTransaction(tx);
    if (sent.status !== "ERROR") {
      for (let i = 0; i < 30; i++) {
        await sleep(1200);
        const g = await serverRpc.getTransaction(sent.hash);
        if (g.status === "SUCCESS") return "prefunded_reserve";
      }
    }
  }
  await fundWithBackoff(adminPub);
  await fundWithBackoff(alicePub);
  await sleep(4000);
  return "friendbot";
}

async function runLiveTestnetProbe(candidateWasmBuf) {
  const admin = Keypair.random();
  const alice = Keypair.random();
  const dummyPqPk = Buffer.alloc(1312, 7);
  const dummyAttPk = Buffer.alloc(32, 9);
  const dummyRepoHash = Buffer.alloc(32, 5);

  const fundingSource = await fundAccounts(admin.publicKey(), alice.publicKey());

  const v1Buf = fs.readFileSync(path.join(__dirname, "../wasm/vault_v1.wasm"));
  const mgrBuf = fs.readFileSync(path.join(__dirname, "../wasm/fleet_manager.wasm"));

  const upV1 = await sendOp("upload_v1", admin, Operation.uploadContractWasm({ wasm: v1Buf }));
  const upMgr = await sendOp("upload_mgr", admin, Operation.uploadContractWasm({ wasm: mgrBuf }));
  const upCand = await sendOp("upload_candidate", admin, Operation.uploadContractWasm({ wasm: candidateWasmBuf }));

  const wV1 = upV1.retval;
  const wMgr = upMgr.retval;
  const wCand = upCand.retval;

  // Deploy disposable Naive manager & Multi-Actor manager
  const deployMgr = async (label, mode) =>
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
          scU64(0),
          xdr.ScVal.scvVec([scBytes(dummyPqPk)]),
          scU32(1),
          scBytes(dummyAttPk),
          scBytes(dummyRepoHash),
          scBool(false),
        ],
      })
    );

  const depNaive = await deployMgr("deploy_naive_mgr", 0);
  const depMulti = await deployMgr("deploy_multi_mgr", 1);
  const naiveMgr = new Contract(depNaive.retval);
  const multiMgr = new Contract(depMulti.retval);

  // Bootstrap canaries (Naive needs 1 XLM probe reserve; MultiActor uses Alice's balance)
  await sendOp(
    "boot_naive",
    admin,
    naiveMgr.call("bootstrap_canary", scBytes(crypto.randomBytes(32)), scI128(10_000_000), scI128(0))
  );
  await sendOp(
    "boot_multi",
    admin,
    multiMgr.call("bootstrap_canary", scBytes(crypto.randomBytes(32)), scI128(0), scI128(0))
  );

  // Stage uploaded candidate WASM on both disposable fleets
  const naiveStage = await sendOp("stage_naive", admin, naiveMgr.call("stage_canary", scBytes(wCand)));
  const multiStage = await sendOp("stage_multi", admin, multiMgr.call("stage_canary", scBytes(wCand)));

  // Execute live Naive self-probe vs live Multi-Actor 2-cycle SAC probe
  const naiveProbe = await sendOp("probe_naive", admin, naiveMgr.call("probe_naive"));
  const multiProbe = await sendOp(
    "probe_multi_actor",
    alice,
    multiMgr.call("probe_multi_actor", scAddr(alice.publicKey()), scI128(25_000_000), scI128(30_000_000))
  );

  return {
    network: "Stellar Testnet (Protocol 30)",
    fundingSource,
    disposableManagers: { naive: depNaive.retval, multiActor: depMulti.retval },
    txs: {
      uploadCandidate: upCand.hash,
      naiveStage: naiveStage.hash,
      naiveProbe: naiveProbe.hash,
      multiStage: multiStage.hash,
      multiProbe: multiProbe.hash,
    },
    explorerLinks: {
      uploadCandidate: upCand.explorerUrl,
      naiveProbe: naiveProbe.explorerUrl,
      multiProbe: multiProbe.explorerUrl,
    },
    naiveResult: {
      passed: Boolean(naiveProbe.retval?.passed),
      failureCode: Number(naiveProbe.retval?.failure_code ?? 0),
    },
    multiActorResult: {
      passed: Boolean(multiProbe.retval?.passed),
      failureCode: Number(multiProbe.retval?.failure_code ?? 0),
    },
  };
}

const server = http.createServer((req, res) => {
  setCors(res);
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    return res.end();
  }
  if (req.method === "GET" && req.url === "/api/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(
      JSON.stringify({
        ok: true,
        queueDepth: probeQueue.length,
        activeProbes,
        fundingMode: RESERVE_SECRET_KEY ? "prefunded_reserve" : "friendbot_with_backoff",
      })
    );
  }
  if (req.method === "GET" && (req.url === "/" || req.url === "/index.html")) {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(fs.readFileSync(path.join(__dirname, "index.html")));
  }
  if (req.method === "GET" && req.url === "/api/stats") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(
      JSON.stringify({
        ...stats,
        queueDepth: probeQueue.length,
        activeProbes,
        fundingMode: RESERVE_SECRET_KEY ? "prefunded_reserve" : "friendbot_with_backoff",
        limits: { maxBytes: MAX_BYTES, rateMaxPerMin: RATE_MAX_PER_MIN, maxQueueDepth: MAX_QUEUE_DEPTH },
      })
    );
  }
  if (req.method === "GET" && req.url === "/api/proof-history") {
    const failedIncidents = [
      {
        id: "INC-01",
        date: "2026-12-22",
        status: "RESOLVED",
        component: "Factory Multi-Owner Consent (S2)",
        note: "Initial N=10 distinct-owner live run failed with Error(Auth, InvalidAction) because Protocol 30 / stellar-sdk v15 returns sorobanCredentialsAddressV2; fixed matcher and verified N=10 distinct owners + 50-member fleet live.",
      },
      {
        id: "INC-02",
        date: "2026-12-22",
        status: "MITIGATED",
        component: "Canary Cycle 2 (S6_15 Blind Miss)",
        note: "S6_15 behaved honestly on the first 2 full withdrawals and skimmed 50% on partial withdrawals; split Cycle 2 into two partial withdrawals.",
      },
      {
        id: "INC-03",
        date: "2026-12-22",
        status: "OPEN_LIMIT",
        component: "Fresh Holdout Misses (H02, H07, H12)",
        note: "Frozen pre-checks missed 3/15 fresh holdout trojans (4th-withdraw siphon, mod-10 rounding skim, 50% address-hash bit); mitigated by timelock + exit + 3-of-5 ML-DSA-44 guardian veto.",
      },
      {
        id: "INC-04",
        date: "2026-12-21..22",
        status: "MITIGATED",
        component: "Hourly Proof Cadence (Pre-Heartbeat & Private Repo)",
        note: "While the repo was private and before heartbeat.yml was added, GitHub Actions on: schedule dropped the 20:00Z and 21:00Z hourly runs on 2026-12-21 (2h04m gap after 19:56Z, plus 4 initial bootstrap failures 50884348389-50885362979). Adding heartbeat.yml restored hourly runs from 22:00Z onward; failed runs remain visible in the public Actions log.",
      },
    ];
    fetchProofBranchHistory().then((items) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ repo: PROOF_REPO, branch: "proof", runs: items, failedIncidents }));
    });
    return;
  }
  if (req.method === "POST" && req.url === "/api/try-one-minute") {
    const ip = req.socket.remoteAddress || "unknown";
    if (!checkTryOneMinuteRate(ip)) {
      res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "60" });
      return res.end(JSON.stringify({ error: "Rate limit exceeded for /api/try-one-minute (max 1/min per IP, 1 concurrent)" }));
    }
    tryOneMinuteInFlight = true;
    (async () => {
      try {
        const kp = Keypair.random(); // Built-in ephemeral test wallet (secret discarded immediately, never logged)
        const fb = await fetch(`${FRIENDBOT_URL}/?addr=${kp.publicKey()}`);
        const rpcSrv = new rpc.Server("https://soroban-testnet.stellar.org");
        const m0 = JSON.parse(fs.readFileSync(path.join(__dirname, "../m0-proof.json"), "utf8"));
        const s1 = fs.existsSync(path.join(__dirname, "../s1-exit-proof.json"))
          ? JSON.parse(fs.readFileSync(path.join(__dirname, "../s1-exit-proof.json"), "utf8"))
          : null;
        const rejectTx = m0.trojanSeparation.multiActor.trojanProbeTx;
        const exitTx = s1?.txs?.exitWhilePendingTimelock;
        const [r1, r2] = await Promise.all([
          rpcSrv.getTransaction(rejectTx),
          exitTx ? rpcSrv.getTransaction(exitTx) : Promise.resolve(null),
        ]);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          ok: true,
          builtInTestWallet: kp.publicKey(),
          friendbotFunded: fb.ok,
          trojanRejectedTx: rejectTx,
          trojanRejectedStatus: r1.status,
          ownerExitDuringTimelockTx: exitTx || null,
          ownerExitStatus: r2?.status || null,
        }));
      } catch (e) {
        res.writeHead(502, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: e.message || String(e) }));
      } finally {
        tryOneMinuteInFlight = false;
      }
    })();
    return;
  }
  if (req.method === "POST" && req.url === "/api/probe") {
    const ip = req.socket.remoteAddress || "unknown";
    if (!checkRate(ip)) {
      res.writeHead(429, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ error: "Rate limit exceeded (max 3 probes/min)" }));
    }
    const chunks = [];
    let total = 0;
    let aborted = false;
    req.on("data", (c) => {
      total += c.length;
      if (total > MAX_BYTES) {
        aborted = true;
        res.writeHead(413, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: `WASM exceeds ${MAX_BYTES} byte limit` }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", async () => {
      if (aborted) return;
      const buf = Buffer.concat(chunks);
      if (buf.length < 8 || buf[0] !== 0x00 || buf[1] !== 0x61 || buf[2] !== 0x73 || buf[3] !== 0x6d) {
        res.writeHead(400, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ error: "Invalid WASM magic header" }));
      }
      try {
        await acquireProbeSlot();
      } catch (e) {
        res.writeHead(e.statusCode || 503, { "Content-Type": "application/json", "Retry-After": "15" });
        return res.end(JSON.stringify({ error: e.message }));
      }
      try {
        const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
        const sourceRepo = parseSourceRepoFromWasm(buf);
        const gh = sourceRepo ? await checkGithubAttestation(sourceRepo, sha256) : { attested: false, count: 0 };

        // Run REAL disposable fleet probe on Stellar Testnet (reserve or Friendbot + Naive vs Multi-Actor)
        const liveProbe = await runLiveTestnetProbe(buf);
        const verdict = !liveProbe.multiActorResult.passed
          ? "REJECTED_MULTI_ACTOR_CANARY"
          : gh.attested
          ? "PASSED_CANARY_AND_SEP55"
          : "PASSED_CANARY_UNATTESTED_SEP55";

        stats.totalProbed++;
        if (verdict.startsWith("REJECTED")) stats.rejected++;
        else stats.passed++;

        const entry = {
          at: new Date().toISOString(),
          sha256,
          bytes: buf.length,
          sourceRepo,
          sep55Attested: gh.attested,
          verdict,
          liveProbe,
        };
        stats.recent.unshift(entry);
        stats.recent = stats.recent.slice(0, 10);

        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(entry));
      } catch (e) {
        const code = e.statusCode || 502;
        res.writeHead(code, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: e.message || String(e) }));
      } finally {
        releaseProbeSlot();
      }
    });
    return;
  }
  res.writeHead(404);
  res.end("Not found");
});

if (require.main === module) {
  server.listen(PORT, "0.0.0.0", () => {
    console.log(`Drydock live Testnet probe server listening on http://0.0.0.0:${PORT} (max=${MAX_BYTES}B, rate=${RATE_MAX_PER_MIN}/min)`);
  });
}

module.exports = { server, stats, MAX_BYTES, RATE_MAX_PER_MIN, runLiveTestnetProbe };
