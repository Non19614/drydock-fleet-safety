// Drydock Public WASM Probe Server (Strict TypeScript)
// Keeps every existing endpoint and behavior:
// - 64 KiB upload cap (413), 1/min/IP + 1 concurrent on /api/try-one-minute (429),
//   3/min/IP on /api/probe (429), real Friendbot/reserve disposable Testnet fleet deploy.
// - CORS allowlist includes https://non19614.github.io and http://127.0.0.1:5173.
import http, { IncomingMessage, ServerResponse } from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type * as StellarSdk from "@stellar/stellar-sdk" with { "resolution-mode": "import" };
const {
  rpc,
  Operation,
  Keypair,
  Networks,
  TransactionBuilder,
  Asset,
  Address,
  Contract,
  StrKey,
  xdr,
  nativeToScVal,
  scValToNative,
} = require("@stellar/stellar-sdk") as typeof StellarSdk;
import type {
  ApiErrorResponse,
  HealthResponse,
  IncidentNote,
  LiveProbeDetails,
  ProbeAccepted,
  ProbeJob,
  ProbeResponse,
  ProbeVerdict,
  ProofBranchCommit,
  ProofHistoryResponse,
  StatsResponse,
  TryOneMinuteAccepted,
  TryOneMinuteJob,
  TryOneMinuteResponse,
  TryOneMinuteStep,
  TryOneMinuteStepId,
  TryOneMinuteStepStatus,
  WalletDemoAccepted,
  WalletDemoEarlyPromote,
  WalletDemoJob,
  WalletDemoSession,
  WalletDemoStep,
  WalletDemoStepId,
} from "./shared/types.js";

interface Sep55VerifierModule {
  parseSourceRepoFromWasm: (buf: Buffer) => string | null;
  checkGithubAttestation: (
    repo: string,
    sha256: string
  ) => Promise<{ attested: boolean; count: number }>;
}

function findRootDir(startDir: string): string {
  let cur = startDir;
  for (let i = 0; i < 5; i++) {
    if (fs.existsSync(path.join(cur, "wasm")) && fs.existsSync(path.join(cur, "scripts"))) {
      return cur;
    }
    cur = path.dirname(cur);
  }
  return path.resolve(startDir, "../../..");
}
const ROOT_DIR = findRootDir(__dirname);

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { parseSourceRepoFromWasm, checkGithubAttestation } = require(
  path.join(ROOT_DIR, "scripts/sep55-attest-verifier.cjs")
) as Sep55VerifierModule;

const PORT = Number(process.env.PORT || 3085);
export const MAX_BYTES = Number(process.env.MAX_WASM_BYTES || 64 * 1024);
const RATE_WINDOW_MS = 60_000;
export const RATE_MAX_PER_MIN = Number(process.env.RATE_MAX_PER_MIN || 3);
const MAX_CONCURRENT_PROBES = Number(process.env.MAX_CONCURRENT_PROBES || 1);
const MAX_QUEUE_DEPTH = Number(process.env.MAX_QUEUE_DEPTH || 3);
const FRIENDBOT_URL = process.env.FRIENDBOT_URL || "https://friendbot.stellar.org";
const PROOF_REPO = process.env.PROOF_REPO || "Non19614/drydock-fleet-safety";
const RESERVE_SECRET_KEY = process.env.RESERVE_SECRET_KEY || "";
const RESERVE_DAILY_JOB_CAP = Number(process.env.RESERVE_DAILY_JOB_CAP || 40);
const MAX_CONCURRENT_HEAVY_JOBS = Number(process.env.MAX_CONCURRENT_HEAVY_JOBS || 2);
const MAX_HEAVY_QUEUE_DEPTH = Number(process.env.MAX_HEAVY_QUEUE_DEPTH || 5);
export const MAX_TX_FEE_CEILING_STROOPS = Number(
  process.env.MAX_TX_FEE_CEILING_STROOPS || 1_500_000_000
); // 150 XLM hard ceiling per Soroban tx
export const TESTNET_BUSY_MESSAGE = "Testnet is busy, try again in a few minutes";

type StepFeeType =
  | "upload_vault"
  | "upload_mgr"
  | "upload_candidate"
  | "deploy_mgr"
  | "boot_naive"
  | "boot_multi"
  | "stage"
  | "probe_naive"
  | "probe_multi_actor"
  | "deploy_prod_vault"
  | "owner_deposit"
  | "owner_exit";

// Seeded from live Testnet RPC getTransaction measurements (stroops charged).
const STEP_FEE_SAMPLES: Record<StepFeeType, number[]> = {
  upload_vault: [63_336, 63_893],
  upload_mgr: [249_468],
  upload_candidate: [71_044],
  deploy_mgr: [874_542_245, 874_542_245, 874_542_245],
  boot_naive: [478_788_282],
  boot_multi: [146_683_950, 146_684_156],
  stage: [5_941, 5_941, 5_941, 5_941],
  probe_naive: [440_043_056],
  probe_multi_actor: [715_416_438],
  deploy_prod_vault: [120_393_233, 120_393_233],
  owner_deposit: [383_309_185],
  owner_exit: [9_629, 9_628],
};

const BASELINE_DEPLOY_MGR_SIM_FEE = 1_005_726_219; // stroops simulated at 87.45 XLM charged
let lastObservedRentScale = 1.0;

function medianStroops(stepType: StepFeeType): number {
  const arr = [...STEP_FEE_SAMPLES[stepType]].sort((a, b) => a - b);
  if (arr.length === 0) return 0;
  const mid = Math.floor(arr.length / 2);
  return arr.length % 2 === 1 ? arr[mid]! : Math.round((arr[mid - 1]! + arr[mid]!) / 2);
}

function recordMeasuredStepFee(stepType: StepFeeType, feeStroops: number): void {
  if (!Number.isFinite(feeStroops) || feeStroops <= 0) return;
  const arr = STEP_FEE_SAMPLES[stepType];
  arr.push(Math.round(feeStroops));
  if (arr.length > 21) arr.shift();
}

export function stepFeeCapStroops(stepType: StepFeeType): number {
  const med = medianStroops(stepType);
  return Math.min(Math.round(med * 3), MAX_TX_FEE_CEILING_STROOPS);
}

function inferStepFeeType(label: string): StepFeeType {
  if (label === "upload_mgr" || label.includes("fleet_manager")) return "upload_mgr";
  if (label === "upload_candidate") return "upload_candidate";
  if (label.startsWith("upload_")) return "upload_vault";
  if (label.includes("deploy_naive_mgr") || label.includes("deploy_multi_mgr") || label.includes("deploy_mgr")) {
    return "deploy_mgr";
  }
  if (label.includes("boot_naive")) return "boot_naive";
  if (label.includes("boot_multi") || label.includes("bootstrap_canary")) return "boot_multi";
  if (label.includes("stage")) return "stage";
  if (label.includes("probe_naive")) return "probe_naive";
  if (label.includes("probe_multi") || label.includes("probe_v2_good")) return "probe_multi_actor";
  if (label.includes("deploy_prod_vault") || label.includes("deploy_vault")) return "deploy_prod_vault";
  if (label.includes("owner_deposit")) return "owner_deposit";
  if (label.includes("owner_exit")) return "owner_exit";
  return "deploy_mgr";
}

function computeEstimatedJobCosts(rentScale: number): {
  liveCheckAdminFeeXlm: number;
  liveCheckAliceFeeXlm: number;
  liveCheckTotalFeeXlm: number;
  liveCheckAdminFundXlm: number;
  liveCheckAliceFundXlm: number;
  probeAdminFundXlm: number;
  probeAliceFundXlm: number;
  walletDemoFeeXlm: number;
  walletDemoAdminFundXlm: number;
} {
  const s = Math.max(0.001, rentScale);
  const m = (t: StepFeeType): number => medianStroops(t) / 1e7;

  // Non-rent compute steps stay unscaled; rent-dominated steps scale with live rentScale.
  const uploadsTry = m("upload_vault") * 2 + m("upload_mgr") + m("upload_candidate");
  const uploadsProbe = m("upload_vault") + m("upload_mgr") + m("upload_candidate");
  const stagesTry = m("stage") * 3;
  const stagesProbe = m("stage") * 2;

  const adminRentTry =
    (m("deploy_mgr") * 2 + m("boot_naive") + m("boot_multi") + m("probe_naive") + m("deploy_prod_vault")) * s;
  const adminRentProbe =
    (m("deploy_mgr") * 2 + m("boot_naive") + m("boot_multi") + m("probe_naive")) * s;

  const aliceRentTry = (m("probe_multi_actor") * 2 + m("owner_deposit") + m("owner_exit")) * s;
  const aliceRentProbe = m("probe_multi_actor") * s;

  const walletDemoRent = (m("deploy_mgr") + m("boot_multi") + m("deploy_prod_vault")) * s;
  const walletDemoFeeXlm = Number((walletDemoRent + m("stage")).toFixed(4));

  const liveCheckAdminFeeXlm = Number((uploadsTry + stagesTry + adminRentTry).toFixed(4));
  const liveCheckAliceFeeXlm = Number(aliceRentTry.toFixed(4));
  const liveCheckTotalFeeXlm = Number((liveCheckAdminFeeXlm + liveCheckAliceFeeXlm).toFixed(4));

  // Add working deposit balances + 2 XLM base account reserve, then +30% safety margin.
  // Simulation maxFee is ~1.15x actual feeCharged, so 1.30x of expected fee covers both maxFee and variance.
  const liveCheckAdminFundXlm = Math.ceil((liveCheckAdminFeeXlm + 1 + 2) * 1.3);
  const liveCheckAliceFundXlm = Math.ceil((liveCheckAliceFeeXlm + 7 + 2) * 1.3);
  const probeAdminFundXlm = Math.ceil((uploadsProbe + stagesProbe + adminRentProbe + 1 + 2) * 1.3);
  const probeAliceFundXlm = Math.ceil((aliceRentProbe + 5.5 + 2) * 1.3);
  const walletDemoAdminFundXlm = Math.ceil((walletDemoFeeXlm + 2) * 1.3);

  return {
    liveCheckAdminFeeXlm,
    liveCheckAliceFeeXlm,
    liveCheckTotalFeeXlm,
    liveCheckAdminFundXlm,
    liveCheckAliceFundXlm,
    probeAdminFundXlm,
    probeAliceFundXlm,
    walletDemoFeeXlm,
    walletDemoAdminFundXlm,
  };
}

function formatError(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (e && typeof e === "object") {
    const rec = e as Record<string, unknown>;
    if (typeof rec.message === "string" && rec.message) return rec.message;
    try {
      return JSON.stringify(e).slice(0, 260);
    } catch {
      return String(e);
    }
  }
  return String(e);
}

export function clientIp(req: IncomingMessage): string {
  // Live Render (https://drydock-fleet-safety.onrender.com) runs behind Cloudflare
  // (`server: cloudflare`, `cf-ray`, `x-render-origin-server: Render`).
  // Cloudflare overwrites `cf-connecting-ip` with the true visitor IP so clients cannot spoof it.
  const cfIp = req.headers["cf-connecting-ip"];
  if (typeof cfIp === "string" && cfIp.trim()) {
    return cfIp.trim().replace(/^::ffff:/, "");
  }
  // Fallback when not behind Cloudflare: use the RIGHTMOST x-forwarded-for entry
  // (appended by the trusted proxy), NEVER the client-supplied leftmost entry.
  const xff = req.headers["x-forwarded-for"];
  const xffStr = Array.isArray(xff) ? xff[xff.length - 1] : xff;
  if (typeof xffStr === "string" && xffStr.trim()) {
    const parts = xffStr.split(",").map((s) => s.trim()).filter(Boolean);
    const rightmost = parts[parts.length - 1];
    if (rightmost) return rightmost.replace(/^::ffff:/, "");
  }
  return (req.socket.remoteAddress || "unknown").replace(/^::ffff:/, "");
}

let reserveDailyState = { day: new Date().toISOString().slice(0, 10), count: 0 };

function consumeReserveBudget(): void {
  const today = new Date().toISOString().slice(0, 10);
  if (reserveDailyState.day !== today) {
    reserveDailyState = { day: today, count: 0 };
  }
  if (reserveDailyState.count >= RESERVE_DAILY_JOB_CAP) {
    throw new HttpError(
      `Daily Testnet reserve cap reached (${reserveDailyState.count}/${RESERVE_DAILY_JOB_CAP} reserve-funded jobs for ${today} UTC); please retry after 00:00 UTC.`,
      429
    );
  }
  reserveDailyState.count++;
}

const DEFAULT_ALLOWED_ORIGINS = [
  "https://non19614.github.io",
  "http://127.0.0.1:5173",
  "http://localhost:5173",
];

const EXTRA_ORIGINS = (process.env.CORS_ORIGIN || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const ALLOWED_ORIGINS = new Set<string>([...DEFAULT_ALLOWED_ORIGINS, ...EXTRA_ORIGINS]);

function setCors(req: IncomingMessage, res: ServerResponse): void {
  const origin = req.headers.origin;
  if (EXTRA_ORIGINS.includes("*")) {
    res.setHeader("Access-Control-Allow-Origin", "*");
  } else if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  } else if (!origin) {
    res.setHeader("Access-Control-Allow-Origin", "https://non19614.github.io");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

function sendJson<T>(res: ServerResponse, status: number, body: T, extraHeaders?: Record<string, string>): void {
  res.writeHead(status, { "Content-Type": "application/json", ...extraHeaders });
  res.end(JSON.stringify(body));
}

class HttpError extends Error {
  public readonly statusCode: number;
  constructor(message: string, statusCode: number) {
    super(message);
    this.statusCode = statusCode;
  }
}

let activeProbes = 0;
const probeQueue: Array<() => void> = [];
let proofCache: { at: number; items: ProofBranchCommit[] } = { at: 0, items: [] };

function acquireProbeSlot(): Promise<void> {
  if (activeProbes < MAX_CONCURRENT_PROBES) {
    activeProbes++;
    return Promise.resolve();
  }
  if (probeQueue.length >= MAX_QUEUE_DEPTH) {
    return Promise.reject(
      new HttpError(`Probe queue full (max ${MAX_QUEUE_DEPTH} waiting); retry shortly`, 503)
    );
  }
  return new Promise<void>((resolve) => probeQueue.push(resolve));
}

function releaseProbeSlot(): void {
  const next = probeQueue.shift();
  if (next) {
    next();
  } else {
    activeProbes = Math.max(0, activeProbes - 1);
  }
}

interface GithubCommitItem {
  sha?: string;
  html_url?: string;
  commit?: { author?: { date?: string }; message?: string };
}

async function fetchProofBranchHistory(): Promise<ProofBranchCommit[]> {
  if (Date.now() - proofCache.at < 60_000 && proofCache.items.length > 0) {
    return proofCache.items;
  }
  try {
    const r = await fetch(`https://api.github.com/repos/${PROOF_REPO}/commits?sha=proof&per_page=10`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "drydock-web/2.0" },
    });
    if (!r.ok) return proofCache.items;
    const commits = (await r.json()) as unknown;
    const items: ProofBranchCommit[] = (Array.isArray(commits) ? (commits as GithubCommitItem[]) : []).map(
      (c) => ({
        sha: (c.sha || "").slice(0, 8),
        date: c.commit?.author?.date || "",
        message: c.commit?.message || "",
        url: c.html_url || "",
      })
    );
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
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const scAddr = (a: string): StellarSdk.xdr.ScVal => new Address(a).toScVal();
const scBytes = (b: Uint8Array | Buffer): StellarSdk.xdr.ScVal => xdr.ScVal.scvBytes(Buffer.from(b));
const scI128 = (n: bigint | number): StellarSdk.xdr.ScVal => nativeToScVal(BigInt(n), { type: "i128" });
const scU64 = (n: bigint | number): StellarSdk.xdr.ScVal => nativeToScVal(BigInt(n), { type: "u64" });
const scU32 = (n: number): StellarSdk.xdr.ScVal => nativeToScVal(n, { type: "u32" });
const scBool = (b: boolean): StellarSdk.xdr.ScVal => xdr.ScVal.scvBool(b);

const ipHits = new Map<string, number[]>();
const tryOneMinIpHits = new Map<string, number[]>();
let activeHeavyJobs = 0;
interface QueuedHeavyJob {
  setPosition: (pos: number) => void;
  start: () => void;
}
const heavyJobQueue: QueuedHeavyJob[] = [];

function canAcceptHeavyJob(): boolean {
  return activeHeavyJobs < MAX_CONCURRENT_HEAVY_JOBS || heavyJobQueue.length < MAX_HEAVY_QUEUE_DEPTH;
}

function releaseHeavyJobSlot(): void {
  const next = heavyJobQueue.shift();
  for (let i = 0; i < heavyJobQueue.length; i++) {
    heavyJobQueue[i]?.setPosition(i + 1);
  }
  if (next) {
    next.start();
  } else {
    activeHeavyJobs = Math.max(0, activeHeavyJobs - 1);
  }
}

function scheduleHeavyJob(
  setQueued: (pos: number) => void,
  run: () => Promise<void>
): { status: "running" | "queued"; queuePosition?: number } {
  const launch = (): void => {
    void run().finally(() => releaseHeavyJobSlot());
  };
  if (activeHeavyJobs < MAX_CONCURRENT_HEAVY_JOBS) {
    activeHeavyJobs++;
    launch();
    return { status: "running" };
  }
  const pos = heavyJobQueue.length + 1;
  setQueued(pos);
  heavyJobQueue.push({
    setPosition: setQueued,
    start: launch,
  });
  return { status: "queued", queuePosition: pos };
}
const TRY_ONE_MIN_WINDOW_MS = 60_000;
const TRY_ONE_MIN_MAX_PER_MIN = Number(process.env.TRY_ONE_MIN_MAX_PER_MIN || 1);
const TRY_ONE_MIN_JOB_TTL_MS = 15 * 60 * 1000;
const TRY_ONE_MIN_MAX_JOBS = 20;

interface StoredTryOneMinuteJob {
  id: string;
  createdAt: number;
  finishedAt?: number;
  status: "queued" | "running" | "done" | "failed";
  queuePosition?: number;
  steps: TryOneMinuteStep[];
  totalFeesXlm?: number;
  result?: TryOneMinuteResponse;
  error?: string;
}

const tryOneMinuteJobs = new Map<string, StoredTryOneMinuteJob>();

const walletDemoIpHits = new Map<string, number[]>();
const WALLET_DEMO_WINDOW_MS = 60_000;
const WALLET_DEMO_MAX_PER_MIN = Number(process.env.WALLET_DEMO_MAX_PER_MIN || 1);
const WALLET_DEMO_JOB_TTL_MS = 15 * 60 * 1000;
const WALLET_DEMO_MAX_JOBS = 20;

interface StoredWalletDemoJob {
  id: string;
  createdAt: number;
  finishedAt?: number;
  status: "queued" | "running" | "done" | "failed";
  queuePosition?: number;
  steps: WalletDemoStep[];
  totalFeesXlm?: number;
  session?: WalletDemoSession;
  adminKeypair?: StellarSdk.Keypair;
  adminFundedByReserve?: boolean;
  adminMerged?: boolean;
  expiryTimer?: NodeJS.Timeout;
  candidateWasmHash?: Buffer;
  error?: string;
}

const walletDemoJobs = new Map<string, StoredWalletDemoJob>();
const wasmHashCache = new Map<string, Buffer>();

async function mergeAccountToReserve(label: string, kp: StellarSdk.Keypair): Promise<string | null> {
  if (!RESERVE_SECRET_KEY) return null;
  try {
    const reservePub = Keypair.fromSecret(RESERVE_SECRET_KEY).publicKey();
    if (kp.publicKey() === reservePub) return null;
    const acct = await serverRpc.getAccount(kp.publicKey());
    const tx = new TransactionBuilder(acct, { networkPassphrase: NET, fee: "1000" })
      .addOperation(Operation.accountMerge({ destination: reservePub }))
      .setTimeout(60)
      .build();
    tx.sign(kp);
    const sent = await serverRpc.sendTransaction(tx);
    if (sent.status === "ERROR") {
      console.warn(`[reserve-merge] ${label} sendTransaction ERROR`);
      return null;
    }
    for (let i = 0; i < 30; i++) {
      await sleep(1000);
      const g = await serverRpc.getTransaction(sent.hash);
      if (g.status === "NOT_FOUND") continue;
      if (g.status === "SUCCESS") {
        console.log(`[reserve-merge] ${label} merged to reserve tx=${sent.hash} ledger=${g.ledger}`);
        return sent.hash;
      }
      console.warn(`[reserve-merge] ${label} status=${g.status} tx=${sent.hash}`);
      return null;
    }
    console.warn(`[reserve-merge] ${label} timeout tx=${sent.hash}`);
    return null;
  } catch (e: unknown) {
    console.warn(`[reserve-merge] ${label} failed: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

function mergeWalletDemoAdminOnce(job: StoredWalletDemoJob, reason: string): void {
  if (job.adminMerged || !job.adminKeypair || !job.adminFundedByReserve) return;
  job.adminMerged = true;
  if (job.expiryTimer) {
    clearTimeout(job.expiryTimer);
    delete job.expiryTimer;
  }
  const kp = job.adminKeypair;
  void mergeAccountToReserve(`wallet-demo:${job.id}:${reason}`, kp);
}

function pruneWalletDemoJobs(): void {
  const now = Date.now();
  for (const [id, job] of walletDemoJobs.entries()) {
    if (now - job.createdAt > WALLET_DEMO_JOB_TTL_MS) {
      mergeWalletDemoAdminOnce(job, "expired");
      walletDemoJobs.delete(id);
    }
  }
  while (walletDemoJobs.size > WALLET_DEMO_MAX_JOBS) {
    const oldestKey = walletDemoJobs.keys().next().value;
    if (!oldestKey) break;
    const oldest = walletDemoJobs.get(oldestKey);
    if (oldest) mergeWalletDemoAdminOnce(oldest, "evicted");
    walletDemoJobs.delete(oldestKey);
  }
}

function checkWalletDemoIpRate(ip: string): boolean {
  const now = Date.now();
  const arr = (walletDemoIpHits.get(ip) || []).filter((t) => now - t < WALLET_DEMO_WINDOW_MS);
  if (arr.length >= WALLET_DEMO_MAX_PER_MIN) return false;
  return true;
}

function recordWalletDemoHit(ip: string): void {
  const now = Date.now();
  const arr = (walletDemoIpHits.get(ip) || []).filter((t) => now - t < WALLET_DEMO_WINDOW_MS);
  arr.push(now);
  walletDemoIpHits.set(ip, arr);
}

interface StoredProbeJob {
  id: string;
  createdAt: number;
  finishedAt?: number;
  status: "running" | "done" | "failed";
  steps: TryOneMinuteStep[];
  totalFeesXlm?: number;
  result?: ProbeResponse;
  error?: string;
}

const probeJobs = new Map<string, StoredProbeJob>();

function pruneProbeJobs(): void {
  const now = Date.now();
  for (const [id, job] of probeJobs.entries()) {
    if (now - job.createdAt > TRY_ONE_MIN_JOB_TTL_MS) {
      probeJobs.delete(id);
    }
  }
  while (probeJobs.size > TRY_ONE_MIN_MAX_JOBS) {
    const oldestKey = probeJobs.keys().next().value;
    if (!oldestKey) break;
    probeJobs.delete(oldestKey);
  }
}

function pruneTryOneMinuteJobs(): void {
  const now = Date.now();
  for (const [id, job] of tryOneMinuteJobs.entries()) {
    if (now - job.createdAt > TRY_ONE_MIN_JOB_TTL_MS) {
      tryOneMinuteJobs.delete(id);
    }
  }
  while (tryOneMinuteJobs.size > TRY_ONE_MIN_MAX_JOBS) {
    const oldestKey = tryOneMinuteJobs.keys().next().value;
    if (!oldestKey) break;
    tryOneMinuteJobs.delete(oldestKey);
  }
}

function recordTryOneMinuteHit(ip: string): void {
  const now = Date.now();
  const arr = (tryOneMinIpHits.get(ip) || []).filter((t) => now - t < TRY_ONE_MIN_WINDOW_MS);
  arr.push(now);
  tryOneMinIpHits.set(ip, arr);
}

function checkTryOneMinuteIpRate(ip: string): boolean {
  const now = Date.now();
  const arr = (tryOneMinIpHits.get(ip) || []).filter((t) => now - t < TRY_ONE_MIN_WINDOW_MS);
  if (arr.length >= TRY_ONE_MIN_MAX_PER_MIN) return false;
  return true;
}

export const stats: Pick<StatsResponse, "totalProbed" | "passed" | "rejected" | "recent" | "trojanSuite"> = {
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

function checkRate(ip: string): boolean {
  const now = Date.now();
  const arr = (ipHits.get(ip) || []).filter((t) => now - t < RATE_WINDOW_MS);
  if (arr.length >= RATE_MAX_PER_MIN) return false;
  arr.push(now);
  ipHits.set(ip, arr);
  return true;
}

interface SendOpResult {
  hash: string;
  explorerUrl: string;
  ledger: number;
  feeCharged: number;
  retval: unknown;
}

async function sendOp(
  label: string,
  kp: StellarSdk.Keypair,
  op: StellarSdk.xdr.Operation,
  feeAccumulator?: { totalStroops: number }
): Promise<SendOpResult> {
  const stepType = inferStepFeeType(label);
  const capStroops = stepFeeCapStroops(stepType);
  let tx = new TransactionBuilder(await serverRpc.getAccount(kp.publicKey()), {
    networkPassphrase: NET,
    fee: "1000",
  })
    .addOperation(op)
    .setTimeout(120)
    .build();
  const sim = await serverRpc.simulateTransaction(tx);
  if ("error" in sim && sim.error) {
    throw new Error(`${label} sim error: ${sim.error.slice(0, 220)}`);
  }
  const minResourceFee = Number(
    "minResourceFee" in sim && sim.minResourceFee !== undefined ? sim.minResourceFee : 0
  );
  tx = rpc.assembleTransaction(tx, sim).build();
  const assembledFee = Number(tx.fee);
  if (
    (Number.isFinite(minResourceFee) && minResourceFee > capStroops) ||
    (Number.isFinite(assembledFee) && assembledFee > capStroops)
  ) {
    console.warn(
      `[fee-guard] ${label} (${stepType}) blocked: minResourceFee=${minResourceFee} assembledFee=${assembledFee} cap=${capStroops} ceiling=${MAX_TX_FEE_CEILING_STROOPS} stroops`
    );
    throw new HttpError(TESTNET_BUSY_MESSAGE, 503);
  }
  tx.sign(kp);
  const sent = await serverRpc.sendTransaction(tx);
  if (sent.status === "ERROR") {
    const er = sent.errorResult as unknown as { result?: { type?: string } } | undefined;
    const code = er?.result?.type;
    throw new Error(`${label} send error${code ? ` (${code})` : ""}`);
  }
  for (let i = 0; i < 45; i++) {
    await sleep(1200);
    const g = await serverRpc.getTransaction(sent.hash);
    if (g.status === "NOT_FOUND") continue;
    if (g.status !== "SUCCESS") throw new Error(`${label} status=${g.status}`);
    const rx = g.resultXdr as unknown as { feeCharged?: unknown } | undefined;
    const feeCharged =
      typeof rx?.feeCharged === "function"
        ? Number((rx.feeCharged as () => unknown)())
        : Number(rx?.feeCharged ?? 0);
    if (Number.isFinite(feeCharged) && feeCharged > 0) {
      recordMeasuredStepFee(stepType, feeCharged);
      if (feeAccumulator) feeAccumulator.totalStroops += feeCharged;
    }
    return {
      hash: sent.hash,
      explorerUrl: EXPLORER + sent.hash,
      ledger: g.ledger,
      feeCharged,
      retval: g.returnValue ? scValToNative(g.returnValue) : null,
    };
  }
  throw new Error(`${label} timeout`);
}

async function fundWithBackoff(pubKey: string, maxRetries = 4): Promise<void> {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const r = await fetch(`${FRIENDBOT_URL}/?addr=${pubKey}`);
    if (r.ok) return;
    if (r.status === 429 || r.status >= 500) {
      if (attempt < maxRetries) {
        await sleep(2000 * Math.pow(2, attempt));
        continue;
      }
      throw new HttpError(`Friendbot rate-limited or unavailable (HTTP ${r.status}); retry shortly`, 503);
    }
    throw new Error(`Friendbot funding failed (HTTP ${r.status})`);
  }
}

/**
 * Read-only preflight check before draining XLM from the reserve account:
 * simulates a representative contract-create write (never signed, never submitted, 0 XLM spent)
 * using the reserve account as source, checks it against stepFeeCapStroops("deploy_mgr") and
 * MAX_TX_FEE_CEILING_STROOPS, and returns the live rent scale factor for dynamic reserve funding.
 */
async function preflightEstimateRentScale(sourcePub: string): Promise<number> {
  const v1Buf = fs.readFileSync(path.join(ROOT_DIR, "wasm/vault_v1.wasm"));
  const mgrBuf = fs.readFileSync(path.join(ROOT_DIR, "wasm/fleet_manager.wasm"));
  const wV1 = crypto.createHash("sha256").update(v1Buf).digest();
  const wMgr = crypto.createHash("sha256").update(mgrBuf).digest();
  const dummyPqPk = Buffer.alloc(1312, 7);
  const dummyAttPk = Buffer.alloc(32, 9);
  const dummyRepoHash = Buffer.alloc(32, 5);
  const acct = await serverRpc.getAccount(sourcePub);
  const probeTx = new TransactionBuilder(acct, { networkPassphrase: NET, fee: "1000" })
    .addOperation(
      Operation.createCustomContract({
        address: new Address(sourcePub),
        wasmHash: wMgr,
        salt: crypto.randomBytes(32),
        constructorArgs: [
          scAddr(sourcePub),
          scAddr(XLM_SAC),
          scBytes(wV1),
          scU32(1),
          scU64(60),
          xdr.ScVal.scvVec([scBytes(dummyPqPk)]),
          scU32(1),
          scBytes(dummyAttPk),
          scBytes(dummyRepoHash),
          scBool(false),
        ],
      })
    )
    .setTimeout(60)
    .build();
  const sim = await serverRpc.simulateTransaction(probeTx);
  if ("error" in sim && sim.error) {
    // If WASM is not currently on-ledger, skip preflight and let sendOp enforce per-tx cap.
    return lastObservedRentScale;
  }
  const minResourceFee = Number(
    "minResourceFee" in sim && sim.minResourceFee !== undefined ? sim.minResourceFee : 0
  );
  const assembled = rpc.assembleTransaction(probeTx, sim).build();
  const assembledFee = Number(assembled.fee);
  const capStroops = stepFeeCapStroops("deploy_mgr");
  if (
    (Number.isFinite(minResourceFee) && minResourceFee > capStroops) ||
    (Number.isFinite(assembledFee) && assembledFee > capStroops)
  ) {
    console.warn(
      `[fee-guard] preflight blocked before reserve funding: minResourceFee=${minResourceFee} assembledFee=${assembledFee} cap=${capStroops} ceiling=${MAX_TX_FEE_CEILING_STROOPS} stroops`
    );
    throw new HttpError(TESTNET_BUSY_MESSAGE, 503);
  }
  if (Number.isFinite(minResourceFee) && minResourceFee > 0) {
    lastObservedRentScale = minResourceFee / BASELINE_DEPLOY_MGR_SIM_FEE;
  }
  return lastObservedRentScale;
}

async function fundAccounts(
  adminPub: string,
  alicePub: string,
  includeOwnerExit: boolean,
  feeAccumulator?: { totalStroops: number }
): Promise<{ fundingSource: "prefunded_reserve" | "friendbot"; adminXlm: number; aliceXlm: number }> {
  if (RESERVE_SECRET_KEY) {
    const reserve = Keypair.fromSecret(RESERVE_SECRET_KEY);
    // Check live Testnet write fee & estimate dynamic funding BEFORE consuming daily cap or transferring XLM.
    const rentScale = await preflightEstimateRentScale(reserve.publicKey());
    const est = computeEstimatedJobCosts(rentScale);
    const adminXlm = includeOwnerExit ? est.liveCheckAdminFundXlm : est.probeAdminFundXlm;
    const aliceXlm = includeOwnerExit ? est.liveCheckAliceFundXlm : est.probeAliceFundXlm;
    // Enforce daily reserve cap BEFORE attempting funding; never fall back to Friendbot once capped.
    consumeReserveBudget();
    try {
      const acct = await serverRpc.getAccount(reserve.publicKey());
      const tx = new TransactionBuilder(acct, { networkPassphrase: NET, fee: "2000" })
        .addOperation(Operation.createAccount({ destination: adminPub, startingBalance: String(adminXlm) }))
        .addOperation(Operation.createAccount({ destination: alicePub, startingBalance: String(aliceXlm) }))
        .setTimeout(60)
        .build();
      tx.sign(reserve);
      const sent = await serverRpc.sendTransaction(tx);
      if (sent.status !== "ERROR") {
        for (let i = 0; i < 30; i++) {
          await sleep(1200);
          const g = await serverRpc.getTransaction(sent.hash);
          if (g.status === "SUCCESS") {
            const rx = g.resultXdr as unknown as { feeCharged?: unknown } | undefined;
            const fc = typeof rx?.feeCharged === "function" ? Number((rx.feeCharged as () => unknown)()) : Number(rx?.feeCharged ?? 0);
            if (feeAccumulator && Number.isFinite(fc) && fc > 0) feeAccumulator.totalStroops += fc;
            return { fundingSource: "prefunded_reserve", adminXlm, aliceXlm };
          }
          if (g.status === "FAILED") break;
        }
      }
    } catch {
      // Reserve depleted, unreachable, or invalid — fall back to Friendbot
    }
  }
  await fundWithBackoff(adminPub);
  await fundWithBackoff(alicePub);
  await sleep(4000);
  return { fundingSource: "friendbot", adminXlm: 10_000, aliceXlm: 10_000 };
}

async function waitForAccountReady(pubKey: string): Promise<void> {
  for (let i = 0; i < 16; i++) {
    try {
      await serverRpc.getAccount(pubKey);
      return;
    } catch {
      await sleep(500);
    }
  }
  await serverRpc.getAccount(pubKey);
}

async function fundSingleAdmin(
  adminPub: string,
  feeAccumulator?: { totalStroops: number }
): Promise<{ fundingSource: "prefunded_reserve" | "friendbot"; adminXlm: number }> {
  if (RESERVE_SECRET_KEY) {
    const reserve = Keypair.fromSecret(RESERVE_SECRET_KEY);
    // Check live Testnet write fee & estimate dynamic funding BEFORE consuming daily cap or transferring XLM.
    const rentScale = await preflightEstimateRentScale(reserve.publicKey());
    const est = computeEstimatedJobCosts(rentScale);
    const adminXlm = est.walletDemoAdminFundXlm;
    // Enforce daily reserve cap BEFORE attempting funding; never fall back to Friendbot once capped.
    consumeReserveBudget();
    try {
      const acct = await serverRpc.getAccount(reserve.publicKey());
      const tx = new TransactionBuilder(acct, { networkPassphrase: NET, fee: "2000" })
        .addOperation(Operation.createAccount({ destination: adminPub, startingBalance: String(adminXlm) }))
        .setTimeout(60)
        .build();
      tx.sign(reserve);
      const sent = await serverRpc.sendTransaction(tx);
      if (sent.status !== "ERROR") {
        for (let i = 0; i < 30; i++) {
          await sleep(1000);
          const g = await serverRpc.getTransaction(sent.hash);
          if (g.status === "SUCCESS") {
            const rx = g.resultXdr as unknown as { feeCharged?: unknown } | undefined;
            const fc = typeof rx?.feeCharged === "function" ? Number((rx.feeCharged as () => unknown)()) : Number(rx?.feeCharged ?? 0);
            if (feeAccumulator && Number.isFinite(fc) && fc > 0) feeAccumulator.totalStroops += fc;
            return { fundingSource: "prefunded_reserve", adminXlm };
          }
          if (g.status === "FAILED") break;
        }
      }
    } catch {
      // Fall back to Friendbot
    }
  }
  await fundWithBackoff(adminPub);
  await waitForAccountReady(adminPub);
  return { fundingSource: "friendbot", adminXlm: 10_000 };
}

async function ensureWasmUploaded(
  relPath: string,
  admin: StellarSdk.Keypair,
  forceReupload = false,
  feeAccumulator?: { totalStroops: number }
): Promise<Buffer> {
  if (!forceReupload) {
    const cached = wasmHashCache.get(relPath);
    if (cached) return cached;
  }
  const wasmBuf = fs.readFileSync(path.join(ROOT_DIR, relPath));
  const localHash = crypto.createHash("sha256").update(wasmBuf).digest();
  if (!forceReupload) {
    try {
      const ledgerKey = xdr.LedgerKey.contractCode(
        new xdr.LedgerKeyContractCode({ hash: localHash })
      );
      const res = await serverRpc.getLedgerEntries(ledgerKey);
      if (Array.isArray(res.entries) && res.entries.length > 0) {
        wasmHashCache.set(relPath, localHash);
        return localHash;
      }
    } catch {
      // Proceed to upload if ledger-entry check fails
    }
  }
  const up = await sendOp(
    `upload_${path.basename(relPath)}`,
    admin,
    Operation.uploadContractWasm({ wasm: wasmBuf }),
    feeAccumulator
  );
  const uploadedHash = Buffer.from(up.retval as Uint8Array);
  wasmHashCache.set(relPath, uploadedHash);
  return uploadedHash;
}

type WalletDemoStepCallback = (
  id: WalletDemoStepId,
  status: "pending" | "running" | "done" | "failed",
  tx?: string,
  ms?: number
) => void;

async function runWalletDemoSetup(
  admin: StellarSdk.Keypair,
  onStep: WalletDemoStepCallback
): Promise<{
  session: WalletDemoSession;
  candidateWasmHash: Buffer;
  totalFeesXlm: number;
  fundingSource: "prefunded_reserve" | "friendbot";
}> {
  const dummyPqPk = Buffer.alloc(1312, 7);
  const dummyAttPk = Buffer.alloc(32, 9);
  const dummyRepoHash = Buffer.alloc(32, 5);
  const feeAcc = { totalStroops: 0 };

  // Step 1: fund only a fresh admin (NEVER the visitor)
  let t0 = Date.now();
  onStep("fund", "running");
  let fundingSource: "prefunded_reserve" | "friendbot";
  try {
    const funded = await fundSingleAdmin(admin.publicKey(), feeAcc);
    fundingSource = funded.fundingSource;
    onStep("fund", "done", undefined, Date.now() - t0);
  } catch (e) {
    onStep("fund", "failed", undefined, Date.now() - t0);
    throw e;
  }

  // Step 2: deploy manager (60s timelock, MultiActor) + bootstrap_canary
  t0 = Date.now();
  onStep("deploy", "running");
  let depMgr: SendOpResult;
  let managerId: string;
  let mgr: StellarSdk.Contract;
  try {
    const deployWithCache = async (forceReupload: boolean): Promise<SendOpResult> => {
      const wV1 = await ensureWasmUploaded("wasm/vault_v1.wasm", admin, forceReupload, feeAcc);
      const wMgr = await ensureWasmUploaded("wasm/fleet_manager.wasm", admin, forceReupload, feeAcc);
      return sendOp(
        "wallet_demo_deploy_mgr",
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
            scU64(60),
            xdr.ScVal.scvVec([scBytes(dummyPqPk)]),
            scU32(1),
            scBytes(dummyAttPk),
            scBytes(dummyRepoHash),
            scBool(false),
          ],
        }),
        feeAcc
      );
    };
    try {
      depMgr = await deployWithCache(false);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      wasmHashCache.delete("wasm/vault_v1.wasm");
      wasmHashCache.delete("wasm/fleet_manager.wasm");
      depMgr = await deployWithCache(true);
    }
    managerId = String(depMgr.retval);
    mgr = new Contract(managerId);
    await sendOp(
      "wallet_demo_bootstrap_canary",
      admin,
      mgr.call("bootstrap_canary", scBytes(crypto.randomBytes(32)), scI128(0), scI128(0)),
      feeAcc
    );
    onStep("deploy", "done", depMgr.hash, Date.now() - t0);
  } catch (e) {
    onStep("deploy", "failed", undefined, Date.now() - t0);
    throw e;
  }

  // Step 3: deploy_prod_batch -> prod vault v1
  t0 = Date.now();
  onStep("vault", "running");
  let depVault: SendOpResult;
  let vaultId: string;
  try {
    depVault = await sendOp(
      "wallet_demo_deploy_vault",
      admin,
      mgr.call("deploy_prod_batch", xdr.ScVal.scvVec([scBytes(crypto.randomBytes(32))])),
      feeAcc
    );
    const deployedList = depVault.retval as string[];
    vaultId = String(deployedList[0] || "");
    onStep("vault", "done", depVault.hash, Date.now() - t0);
  } catch (e) {
    onStep("vault", "failed", undefined, Date.now() - t0);
    throw e;
  }

  // Step 4: stage_canary with vault_v2_good
  t0 = Date.now();
  onStep("stage", "running");
  let stageRes: SendOpResult;
  let wV2Good: Buffer;
  try {
    const stageWithCache = async (forceReupload: boolean): Promise<{ res: SendOpResult; hash: Buffer }> => {
      const h = await ensureWasmUploaded("wasm/vault_v2_good.wasm", admin, forceReupload, feeAcc);
      const res = await sendOp("wallet_demo_stage_v2_good", admin, mgr.call("stage_canary", scBytes(h)), feeAcc);
      return { res, hash: h };
    };
    try {
      const r = await stageWithCache(false);
      stageRes = r.res;
      wV2Good = r.hash;
    } catch (err) {
      if (err instanceof HttpError) throw err;
      wasmHashCache.delete("wasm/vault_v2_good.wasm");
      const r = await stageWithCache(true);
      stageRes = r.res;
      wV2Good = r.hash;
    }
    onStep("stage", "done", stageRes.hash, Date.now() - t0);
  } catch (e) {
    onStep("stage", "failed", undefined, Date.now() - t0);
    throw e;
  }

  return {
    session: {
      managerId,
      vaultId,
      timelockSeconds: 60,
      networkPassphrase: NET,
      rpcUrl: RPC_URL,
      adminPublicKey: admin.publicKey(),
      txs: {
        deployManager: depMgr.hash,
        deployVault: depVault.hash,
        stageCandidate: stageRes.hash,
      },
    },
    candidateWasmHash: wV2Good,
    totalFeesXlm: Number((feeAcc.totalStroops / 1e7).toFixed(7)),
    fundingSource,
  };
}

export type StepProgressCallback = (
  id: TryOneMinuteStepId,
  status: TryOneMinuteStepStatus,
  tx?: string,
  ms?: number
) => void;

export async function runLiveTestnetProbe(
  candidateWasmBuf: Buffer,
  options: { includeOwnerExit?: boolean; mergeBackToReserve?: boolean; onStep?: StepProgressCallback } = {}
): Promise<LiveProbeDetails & { totalFeesXlm: number }> {
  const step = options.onStep ?? (() => undefined);
  const admin = Keypair.random();
  const alice = Keypair.random();
  const dummyPqPk = Buffer.alloc(1312, 7);
  const dummyAttPk = Buffer.alloc(32, 9);
  const dummyRepoHash = Buffer.alloc(32, 5);
  const feeAcc = { totalStroops: 0 };

  let fundingSource: "prefunded_reserve" | "friendbot" = "friendbot";
  try {
  // Step 1: fund
  let t0 = Date.now();
  step("fund", "running");
  try {
    const funded = await fundAccounts(
      admin.publicKey(),
      alice.publicKey(),
      Boolean(options.includeOwnerExit),
      feeAcc
    );
    fundingSource = funded.fundingSource;
    step("fund", "done", undefined, Date.now() - t0);
  } catch (e) {
    step("fund", "failed", undefined, Date.now() - t0);
    throw e;
  }

  // Step 2: upload
  t0 = Date.now();
  step("upload", "running");
  let upV1: SendOpResult;
  let upMgr: SendOpResult;
  let upCand: SendOpResult;
  let upV2Good: SendOpResult | undefined;
  try {
    const v1Buf = fs.readFileSync(path.join(ROOT_DIR, "wasm/vault_v1.wasm"));
    const mgrBuf = fs.readFileSync(path.join(ROOT_DIR, "wasm/fleet_manager.wasm"));
    upV1 = await sendOp("upload_v1", admin, Operation.uploadContractWasm({ wasm: v1Buf }), feeAcc);
    upMgr = await sendOp("upload_mgr", admin, Operation.uploadContractWasm({ wasm: mgrBuf }), feeAcc);
    upCand = await sendOp("upload_candidate", admin, Operation.uploadContractWasm({ wasm: candidateWasmBuf }), feeAcc);
    if (options.includeOwnerExit) {
      const v2GoodBuf = fs.readFileSync(path.join(ROOT_DIR, "wasm/vault_v2_good.wasm"));
      upV2Good = await sendOp("upload_v2_good", admin, Operation.uploadContractWasm({ wasm: v2GoodBuf }), feeAcc);
    }
    step("upload", "done", upCand.hash, Date.now() - t0);
  } catch (e) {
    step("upload", "failed", undefined, Date.now() - t0);
    throw e;
  }

  const wV1 = upV1.retval as Buffer;
  const wMgr = upMgr.retval as Buffer;
  const wCand = upCand.retval as Buffer;

  // Step 3: deploy managers + bootstrap canaries
  t0 = Date.now();
  step("deploy", "running");
  let depNaive: SendOpResult;
  let depMulti: SendOpResult;
  let naiveId: string;
  let multiId: string;
  let naiveMgr: StellarSdk.Contract;
  let multiMgr: StellarSdk.Contract;
  try {
    const timelockSecs = options.includeOwnerExit ? 60 : 0;
    const deployMgr = (label: string, mode: number): Promise<SendOpResult> =>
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
            xdr.ScVal.scvVec([scBytes(dummyPqPk)]),
            scU32(1),
            scBytes(dummyAttPk),
            scBytes(dummyRepoHash),
            scBool(false),
          ],
        }),
        feeAcc
      );

    depNaive = await deployMgr("deploy_naive_mgr", 0);
    depMulti = await deployMgr("deploy_multi_mgr", 1);
    naiveId = String(depNaive.retval);
    multiId = String(depMulti.retval);
    naiveMgr = new Contract(naiveId);
    multiMgr = new Contract(multiId);

    await sendOp(
      "boot_naive",
      admin,
      naiveMgr.call("bootstrap_canary", scBytes(crypto.randomBytes(32)), scI128(10_000_000), scI128(0)),
      feeAcc
    );
    await sendOp(
      "boot_multi",
      admin,
      multiMgr.call("bootstrap_canary", scBytes(crypto.randomBytes(32)), scI128(0), scI128(0)),
      feeAcc
    );
    step("deploy", "done", depMulti.hash, Date.now() - t0);
  } catch (e) {
    step("deploy", "failed", undefined, Date.now() - t0);
    throw e;
  }

  // Step 4: naive stage + probe
  t0 = Date.now();
  step("naive", "running");
  let naiveStage: SendOpResult;
  let naiveProbe: SendOpResult;
  try {
    naiveStage = await sendOp("stage_naive", admin, naiveMgr.call("stage_canary", scBytes(wCand)), feeAcc);
    naiveProbe = await sendOp("probe_naive", admin, naiveMgr.call("probe_naive"), feeAcc);
    step("naive", "done", naiveProbe.hash, Date.now() - t0);
  } catch (e) {
    step("naive", "failed", undefined, Date.now() - t0);
    throw e;
  }

  // Step 5: multi-actor stage + probe
  t0 = Date.now();
  step("multi", "running");
  let multiStage: SendOpResult;
  let multiProbe: SendOpResult;
  try {
    multiStage = await sendOp("stage_multi", admin, multiMgr.call("stage_canary", scBytes(wCand)), feeAcc);
    multiProbe = await sendOp(
      "probe_multi_actor",
      alice,
      multiMgr.call("probe_multi_actor", scAddr(alice.publicKey()), scI128(25_000_000), scI128(30_000_000)),
      feeAcc
    );
    step("multi", "done", multiProbe.hash, Date.now() - t0);
  } catch (e) {
    step("multi", "failed", undefined, Date.now() - t0);
    throw e;
  }

  // Step 6: deploy prod vault, arm real 60s PendingPromotion on v2_good, then owner exits under unchanged v1 BEFORE timelock ends
  let prodVaultId: string | undefined;
  let ownerExit: SendOpResult | undefined;
  if (options.includeOwnerExit && upV2Good) {
    t0 = Date.now();
    step("exit", "running");
    try {
      const wV2Good = upV2Good.retval as Buffer;
      const depProd = await sendOp(
        "deploy_prod_vault",
        admin,
        multiMgr.call("deploy_prod_batch", xdr.ScVal.scvVec([scBytes(crypto.randomBytes(32))])),
        feeAcc
      );
      const deployedList = depProd.retval as string[];
      prodVaultId = String(deployedList[0] || "");
      const prodVault = new Contract(prodVaultId);
      await sendOp(
        "owner_deposit_v1",
        alice,
        prodVault.call("deposit", scAddr(alice.publicKey()), scI128(25_000_000)),
        feeAcc
      );
      // Arm a real PendingPromotion with 60s timelock (same sequence as s1-exit-proof.json)
      await sendOp("stage_v2_good_timelock", admin, multiMgr.call("stage_canary", scBytes(wV2Good)), feeAcc);
      await sendOp(
        "probe_v2_good_arm_timelock",
        alice,
        multiMgr.call("probe_multi_actor", scAddr(alice.publicKey()), scI128(20_000_000), scI128(25_000_000)),
        feeAcc
      );
      // Owner withdraws full 2.5 XLM under v1 while PendingPromotion is active in the 60s timelock
      ownerExit = await sendOp(
        "owner_exit_during_timelock",
        alice,
        prodVault.call("withdraw", scAddr(alice.publicKey()), scI128(25_000_000)),
        feeAcc
      );
      step("exit", "done", ownerExit.hash, Date.now() - t0);
    } catch (e) {
      step("exit", "failed", undefined, Date.now() - t0);
      throw e;
    }
  }

  const naiveRet = (naiveProbe.retval || {}) as { passed?: boolean; failure_code?: number };
  const multiRet = (multiProbe.retval || {}) as { passed?: boolean; failure_code?: number };

  return {
    network: "Stellar Testnet (Protocol 30)",
    fundingSource,
    actorPublicKey: alice.publicKey(),
    disposableManagers: { naive: naiveId, multiActor: multiId },
    prodVaultId,
    txs: {
      uploadCandidate: upCand.hash,
      naiveStage: naiveStage.hash,
      naiveProbe: naiveProbe.hash,
      multiStage: multiStage.hash,
      multiProbe: multiProbe.hash,
      ownerExit: ownerExit?.hash,
    },
    explorerLinks: {
      uploadCandidate: upCand.explorerUrl,
      naiveProbe: naiveProbe.explorerUrl,
      multiProbe: multiProbe.explorerUrl,
      ownerExit: ownerExit?.explorerUrl,
    },
    naiveResult: {
      passed: Boolean(naiveRet.passed),
      failureCode: Number(naiveRet.failure_code ?? 0),
    },
    multiActorResult: {
      passed: Boolean(multiRet.passed),
      failureCode: Number(multiRet.failure_code ?? 0),
    },
    totalFeesXlm: Number((feeAcc.totalStroops / 1e7).toFixed(7)),
  };
  } finally {
    if (options.mergeBackToReserve && fundingSource === "prefunded_reserve") {
      await Promise.all([
        mergeAccountToReserve("try-one-minute:admin", admin),
        mergeAccountToReserve("try-one-minute:alice", alice),
      ]);
    }
  }
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
};

function serveStaticWeb(urlPath: string, res: ServerResponse): boolean {
  const distDir = path.join(ROOT_DIR, "web/dist");
  if (!fs.existsSync(distDir)) return false;
  const cleanPath = urlPath === "/" ? "/index.html" : urlPath.split("?")[0] || "/index.html";
  const resolved = path.resolve(distDir, "." + cleanPath);
  if (!resolved.startsWith(distDir) || !fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    return false;
  }
  const ext = path.extname(resolved);
  res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
  res.end(fs.readFileSync(resolved));
  return true;
}

const FAILED_INCIDENTS: IncidentNote[] = [
  {
    id: "INC-01",
    date: "2026-12-22",
    status: "RESOLVED",
    component: "Factory Multi-Owner Consent (S2)",
    note: "Initial N=10 distinct-owner live run failed with Error(Auth, InvalidAction) because Protocol 30 / stellar-sdk returns sorobanCredentialsAddressV2; fixed matcher and verified N=10 distinct owners + 50-member fleet live.",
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

export const server = http.createServer((req: IncomingMessage, res: ServerResponse) => {
  setCors(req, res);
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  const reqUrl = req.url || "/";
  if (req.method === "GET" && reqUrl === "/api/health") {
    const est = computeEstimatedJobCosts(lastObservedRentScale);
    const body: HealthResponse = {
      ok: true,
      queueDepth: probeQueue.length,
      activeProbes,
      fundingMode: RESERVE_SECRET_KEY ? "prefunded_reserve" : "friendbot_with_backoff",
      estimatedLiveCheckXlm: est.liveCheckTotalFeeXlm,
      estimatedWalletDemoXlm: est.walletDemoFeeXlm,
    };
    sendJson(res, 200, body);
    return;
  }

  if (req.method === "GET" && reqUrl === "/api/stats") {
    const body: StatsResponse = {
      ...stats,
      queueDepth: probeQueue.length,
      activeProbes,
      fundingMode: RESERVE_SECRET_KEY ? "prefunded_reserve" : "friendbot_with_backoff",
      limits: {
        maxBytes: MAX_BYTES,
        rateMaxPerMin: RATE_MAX_PER_MIN,
        maxQueueDepth: MAX_QUEUE_DEPTH,
      },
    };
    sendJson(res, 200, body);
    return;
  }

  if (req.method === "GET" && reqUrl === "/api/proof-history") {
    void fetchProofBranchHistory().then((runs) => {
      const body: ProofHistoryResponse = {
        repo: PROOF_REPO,
        branch: "proof",
        runs,
        failedIncidents: FAILED_INCIDENTS,
      };
      sendJson(res, 200, body);
    });
    return;
  }

  if (req.method === "POST" && reqUrl === "/api/wallet-demo/start") {
    const ip = clientIp(req);
    const chunks: Buffer[] = [];
    let total = 0;
    let aborted = false;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > 4096) {
        aborted = true;
        const err: ApiErrorResponse = { error: "Request body too large" };
        sendJson(res, 413, err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (aborted) return;
      let publicKey = "";
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { publicKey?: unknown };
        publicKey = typeof parsed?.publicKey === "string" ? parsed.publicKey.trim() : "";
      } catch {
        const err: ApiErrorResponse = { error: "Invalid JSON body; expected { publicKey: \"G...\" }" };
        sendJson(res, 400, err);
        return;
      }
      if (!publicKey || !StrKey.isValidEd25519PublicKey(publicKey)) {
        const err: ApiErrorResponse = { error: "Invalid Stellar Ed25519 publicKey (expected G...)" };
        sendJson(res, 400, err);
        return;
      }
      if (!checkWalletDemoIpRate(ip)) {
        const err: ApiErrorResponse = {
          error: "Rate limit exceeded for /api/wallet-demo/start (max 1/min per IP)",
        };
        sendJson(res, 429, err, { "Retry-After": "60" });
        return;
      }
      if (!canAcceptHeavyJob()) {
        const err: ApiErrorResponse = {
          error: `Demo queue full (${MAX_CONCURRENT_HEAVY_JOBS} running, ${MAX_HEAVY_QUEUE_DEPTH} waiting); retry shortly`,
        };
        sendJson(res, 429, err, { "Retry-After": "60" });
        return;
      }

      recordWalletDemoHit(ip);
      pruneWalletDemoJobs();
      const jobId = crypto.randomBytes(12).toString("hex");
      const createdAt = Date.now();
      const admin = Keypair.random();
      const job: StoredWalletDemoJob = {
        id: jobId,
        createdAt,
        status: "running",
        adminKeypair: admin,
        steps: [
          { id: "fund", label: "Fund disposable Testnet admin", status: "pending" },
          { id: "deploy", label: "Deploy 60s timelock manager & canary", status: "pending" },
          { id: "vault", label: "Deploy prod vault v1", status: "pending" },
          { id: "stage", label: "Stage candidate vault_v2_good", status: "pending" },
        ],
      };
      walletDemoJobs.set(jobId, job);

      const sched = scheduleHeavyJob(
        (pos) => {
          job.status = "queued";
          job.queuePosition = pos;
        },
        async () => {
          job.status = "running";
          delete job.queuePosition;
          try {
            const { session, candidateWasmHash, totalFeesXlm, fundingSource } = await runWalletDemoSetup(admin, (id, status, tx, ms) => {
              const target = job.steps.find((s) => s.id === id);
              if (!target) return;
              target.status = status;
              if (tx !== undefined) target.tx = tx;
              if (ms !== undefined) target.ms = ms;
            });
            job.finishedAt = Date.now();
            job.totalFeesXlm = totalFeesXlm;
            job.session = session;
            job.candidateWasmHash = candidateWasmHash;
            job.adminFundedByReserve = fundingSource === "prefunded_reserve";
            job.status = "done";
            if (job.adminFundedByReserve) {
              const remainingMs = Math.max(1000, WALLET_DEMO_JOB_TTL_MS - (Date.now() - job.createdAt));
              job.expiryTimer = setTimeout(() => mergeWalletDemoAdminOnce(job, "expired"), remainingMs);
              job.expiryTimer.unref();
            }
          } catch (e: unknown) {
            job.finishedAt = Date.now();
            job.status = "failed";
            job.error = formatError(e);
            if (RESERVE_SECRET_KEY) {
              job.adminFundedByReserve = true;
              mergeWalletDemoAdminOnce(job, "failed");
            }
          }
        }
      );

      const accepted: WalletDemoAccepted = {
        ok: true,
        jobId,
        status: sched.status,
        ...(sched.queuePosition !== undefined ? { queuePosition: sched.queuePosition } : {}),
      };
      sendJson(res, 202, accepted);
    });
    return;
  }

  if (req.method === "POST" && reqUrl.startsWith("/api/wallet-demo/") && reqUrl.split("?")[0]?.endsWith("/early-promote")) {
    pruneWalletDemoJobs();
    const cleanPath = reqUrl.split("?")[0] || "";
    const jobId = decodeURIComponent(
      cleanPath.slice("/api/wallet-demo/".length, cleanPath.length - "/early-promote".length)
    );
    const job = walletDemoJobs.get(jobId);
    if (!job) {
      const err: ApiErrorResponse = { error: "Wallet demo job not found or expired" };
      sendJson(res, 404, err);
      return;
    }
    if (job.status !== "done" || !job.session || !job.adminKeypair || !job.candidateWasmHash) {
      const err: ApiErrorResponse = { error: `Wallet demo session is not ready (status=${job.status})` };
      sendJson(res, 409, err);
      return;
    }
    const session = job.session;
    const adminKp = job.adminKeypair;
    const candidateHash = job.candidateWasmHash;
    void (async () => {
      try {
        const acct = await serverRpc.getAccount(adminKp.publicKey());
        const mgr = new Contract(session.managerId);
        const tx = new TransactionBuilder(acct, { networkPassphrase: NET, fee: "200000" })
          .addOperation(mgr.call("promote_prod", scBytes(candidateHash)))
          .setTimeout(60)
          .build();
        const sim = await serverRpc.simulateTransaction(tx);
        if ("error" in sim && sim.error) {
          const m = sim.error.match(/Error\(Contract,\s*#(\d+)\)/);
          const body: WalletDemoEarlyPromote = {
            ok: true,
            rejected: true,
            errorCode: m ? Number(m[1]) : null,
            error: sim.error,
          };
          sendJson(res, 200, body);
          return;
        }
        // Simulation succeeded — NEVER submit it; report rejected: false honestly.
        const body: WalletDemoEarlyPromote = {
          ok: true,
          rejected: false,
          errorCode: null,
          error: "",
        };
        sendJson(res, 200, body);
      } catch (e: unknown) {
        const err: ApiErrorResponse = { error: e instanceof Error ? e.message : String(e) };
        sendJson(res, 502, err);
      } finally {
        mergeWalletDemoAdminOnce(job, "after-early-promote");
      }
    })();
    return;
  }

  if (req.method === "GET" && reqUrl.startsWith("/api/wallet-demo/")) {
    pruneWalletDemoJobs();
    const jobId = decodeURIComponent(reqUrl.slice("/api/wallet-demo/".length).split("?")[0] || "");
    const job = walletDemoJobs.get(jobId);
    if (!job) {
      const err: ApiErrorResponse = { error: "Wallet demo job not found or expired" };
      sendJson(res, 404, err);
      return;
    }
    const body: WalletDemoJob = {
      ok: true,
      status: job.status,
      ...(job.status === "queued" && job.queuePosition !== undefined ? { queuePosition: job.queuePosition } : {}),
      elapsedMs: (job.finishedAt ?? Date.now()) - job.createdAt,
      steps: job.steps,
      ...(job.totalFeesXlm !== undefined ? { totalFeesXlm: job.totalFeesXlm } : {}),
      ...(job.session ? { session: job.session } : {}),
      ...(job.error ? { error: job.error } : {}),
    };
    sendJson(res, 200, body);
    return;
  }

  if (req.method === "GET" && reqUrl.startsWith("/api/try-one-minute/")) {
    pruneTryOneMinuteJobs();
    const jobId = decodeURIComponent(reqUrl.slice("/api/try-one-minute/".length).split("?")[0] || "");
    const job = tryOneMinuteJobs.get(jobId);
    if (!job) {
      const err: ApiErrorResponse = { error: "Job not found or expired" };
      sendJson(res, 404, err);
      return;
    }
    const body: TryOneMinuteJob = {
      ok: true,
      status: job.status,
      ...(job.status === "queued" && job.queuePosition !== undefined ? { queuePosition: job.queuePosition } : {}),
      elapsedMs: (job.finishedAt ?? Date.now()) - job.createdAt,
      steps: job.steps,
      ...(job.totalFeesXlm !== undefined ? { totalFeesXlm: job.totalFeesXlm } : {}),
      ...(job.result ? { result: job.result } : {}),
      ...(job.error ? { error: job.error } : {}),
    };
    sendJson(res, 200, body);
    return;
  }

  if (req.method === "POST" && reqUrl === "/api/try-one-minute") {
    const ip = clientIp(req);
    if (!checkTryOneMinuteIpRate(ip)) {
      const err: ApiErrorResponse = {
        error: "Rate limit exceeded for /api/try-one-minute (max 1/min per IP)",
      };
      sendJson(res, 429, err, { "Retry-After": "60" });
      return;
    }
    if (!canAcceptHeavyJob()) {
      const err: ApiErrorResponse = {
        error: `Demo queue full (${MAX_CONCURRENT_HEAVY_JOBS} running, ${MAX_HEAVY_QUEUE_DEPTH} waiting); retry shortly`,
      };
      sendJson(res, 429, err, { "Retry-After": "60" });
      return;
    }
    recordTryOneMinuteHit(ip);
    pruneTryOneMinuteJobs();
    const jobId = crypto.randomBytes(12).toString("hex");
    const createdAt = Date.now();
    const job: StoredTryOneMinuteJob = {
      id: jobId,
      createdAt,
      status: "running",
      steps: [
        { id: "fund", label: "Fund disposable Testnet accounts", status: "pending" },
        { id: "upload", label: "Upload vault, manager, trojan & v2 WASMs", status: "pending" },
        { id: "deploy", label: "Deploy Naive & Multi-Actor managers", status: "pending" },
        { id: "naive", label: "Run naive admin self-probe (fooled)", status: "pending" },
        { id: "multi", label: "Run Drydock multi-actor probe (rejects trojan)", status: "pending" },
        { id: "exit", label: "Arm 60s timelock & owner exits under v1", status: "pending" },
      ],
    };
    tryOneMinuteJobs.set(jobId, job);

    const sched = scheduleHeavyJob(
      (pos) => {
        job.status = "queued";
        job.queuePosition = pos;
      },
      async () => {
        job.status = "running";
        delete job.queuePosition;
        try {
          const trojanBuf = fs.readFileSync(path.join(ROOT_DIR, "wasm/vault_v2_trojan.wasm"));
          const liveProbe = await runLiveTestnetProbe(trojanBuf, {
            includeOwnerExit: true,
            mergeBackToReserve: true,
            onStep: (id, status, tx, ms) => {
              const target = job.steps.find((s) => s.id === id);
              if (!target) return;
              target.status = status;
              if (tx !== undefined) target.tx = tx;
              if (ms !== undefined) target.ms = ms;
            },
          });
          const ownerExitTx = liveProbe.txs.ownerExit || "";
          const ownerExitUrl = liveProbe.explorerLinks.ownerExit || "";
          job.finishedAt = Date.now();
          job.totalFeesXlm = liveProbe.totalFeesXlm;
          job.result = {
            ok: true,
            live: true,
            network: liveProbe.network,
            elapsedMs: job.finishedAt - createdAt,
            fundingSource: liveProbe.fundingSource,
            builtInTestWallet: liveProbe.actorPublicKey,
            friendbotFunded: liveProbe.fundingSource === "friendbot",
            disposableManagers: liveProbe.disposableManagers,
            prodVaultId: liveProbe.prodVaultId || "",
            trojanRejectedTx: liveProbe.txs.multiProbe,
            trojanRejectedStatus: liveProbe.multiActorResult.passed
              ? "PASSED_UNEXPECTEDLY"
              : `REJECTED_CODE_${liveProbe.multiActorResult.failureCode}`,
            ownerExitDuringTimelockTx: ownerExitTx,
            ownerExitStatus: ownerExitTx ? "SUCCESS" : "NOT_RUN",
            naiveResult: liveProbe.naiveResult,
            multiActorResult: liveProbe.multiActorResult,
            txs: {
              uploadCandidate: liveProbe.txs.uploadCandidate,
              naiveStage: liveProbe.txs.naiveStage,
              naiveProbe: liveProbe.txs.naiveProbe,
              multiStage: liveProbe.txs.multiStage,
              multiProbe: liveProbe.txs.multiProbe,
              ownerExit: ownerExitTx,
            },
            explorerLinks: {
              uploadCandidate: liveProbe.explorerLinks.uploadCandidate,
              naiveProbe: liveProbe.explorerLinks.naiveProbe,
              multiProbe: liveProbe.explorerLinks.multiProbe,
              ownerExit: ownerExitUrl,
            },
          };
          job.status = "done";
        } catch (e: unknown) {
          job.finishedAt = Date.now();
          job.status = "failed";
          job.error = formatError(e);
        }
      }
    );

    const accepted: TryOneMinuteAccepted = {
      ok: true,
      jobId,
      status: sched.status,
      ...(sched.queuePosition !== undefined ? { queuePosition: sched.queuePosition } : {}),
    };
    sendJson(res, 202, accepted);
    return;
  }

  if (req.method === "GET" && reqUrl.startsWith("/api/probe/")) {
    pruneProbeJobs();
    const jobId = decodeURIComponent(reqUrl.slice("/api/probe/".length).split("?")[0] || "");
    const job = probeJobs.get(jobId);
    if (!job) {
      const err: ApiErrorResponse = { error: "Job not found or expired" };
      sendJson(res, 404, err);
      return;
    }
    const body: ProbeJob = {
      ok: true,
      status: job.status,
      elapsedMs: (job.finishedAt ?? Date.now()) - job.createdAt,
      steps: job.steps,
      ...(job.totalFeesXlm !== undefined ? { totalFeesXlm: job.totalFeesXlm } : {}),
      ...(job.result ? { result: job.result } : {}),
      ...(job.error ? { error: job.error } : {}),
    };
    sendJson(res, 200, body);
    return;
  }

  if (req.method === "POST" && reqUrl === "/api/probe") {
    const ip = clientIp(req);
    if (!checkRate(ip)) {
      const err: ApiErrorResponse = { error: "Rate limit exceeded (max 3 probes/min)" };
      sendJson(res, 429, err, { "Retry-After": "60" });
      return;
    }
    const chunks: Buffer[] = [];
    let total = 0;
    let aborted = false;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BYTES) {
        aborted = true;
        const err: ApiErrorResponse = { error: `WASM exceeds ${MAX_BYTES} byte limit` };
        sendJson(res, 413, err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (aborted) return;
      const buf = Buffer.concat(chunks);
      if (buf.length < 8 || buf[0] !== 0x00 || buf[1] !== 0x61 || buf[2] !== 0x73 || buf[3] !== 0x6d) {
        const err: ApiErrorResponse = { error: "Invalid WASM magic header" };
        sendJson(res, 400, err);
        return;
      }
      if (activeProbes >= MAX_CONCURRENT_PROBES && probeQueue.length >= MAX_QUEUE_DEPTH) {
        const err: ApiErrorResponse = {
          error: `Probe queue full (max ${MAX_QUEUE_DEPTH} waiting); retry shortly`,
        };
        sendJson(res, 503, err, { "Retry-After": "15" });
        return;
      }

      pruneProbeJobs();
      const jobId = crypto.randomBytes(12).toString("hex");
      const createdAt = Date.now();
      const job: StoredProbeJob = {
        id: jobId,
        createdAt,
        status: "running",
        steps: [
          { id: "fund", label: "Fund disposable Testnet accounts", status: "pending" },
          { id: "upload", label: "Upload vault, manager & candidate WASMs", status: "pending" },
          { id: "deploy", label: "Deploy Naive & Multi-Actor managers", status: "pending" },
          { id: "naive", label: "Run naive admin self-probe", status: "pending" },
          { id: "multi", label: "Run Drydock multi-actor probe", status: "pending" },
        ],
      };
      probeJobs.set(jobId, job);

      const accepted: ProbeAccepted = { ok: true, jobId };
      sendJson(res, 202, accepted);

      void (async () => {
        try {
          await acquireProbeSlot();
        } catch (e: unknown) {
          job.finishedAt = Date.now();
          job.status = "failed";
          job.error = e instanceof Error ? e.message : String(e);
          return;
        }
        try {
          const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
          const sourceRepo = parseSourceRepoFromWasm(buf);
          const gh = sourceRepo ? await checkGithubAttestation(sourceRepo, sha256) : { attested: false, count: 0 };

          const liveProbe = await runLiveTestnetProbe(buf, {
            includeOwnerExit: false,
            onStep: (id, status, tx, ms) => {
              const target = job.steps.find((s) => s.id === id);
              if (!target) return;
              target.status = status;
              if (tx !== undefined) target.tx = tx;
              if (ms !== undefined) target.ms = ms;
            },
          });
          const verdict: ProbeVerdict = !liveProbe.multiActorResult.passed
            ? "REJECTED_MULTI_ACTOR_CANARY"
            : gh.attested
            ? "PASSED_CANARY_AND_SEP55"
            : "PASSED_CANARY_UNATTESTED_SEP55";

          stats.totalProbed++;
          if (verdict.startsWith("REJECTED")) stats.rejected++;
          else stats.passed++;

          const entry: ProbeResponse = {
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

          job.finishedAt = Date.now();
          job.totalFeesXlm = liveProbe.totalFeesXlm;
          job.result = entry;
          job.status = "done";
        } catch (e: unknown) {
          job.finishedAt = Date.now();
          job.status = "failed";
          job.error = formatError(e);
        } finally {
          releaseProbeSlot();
        }
      })();
    });
    return;
  }

  if (req.method === "GET" && serveStaticWeb(reqUrl, res)) {
    return;
  }

  res.writeHead(404);
  res.end("Not found");
});

if (require.main === module) {
  server.listen(PORT, "0.0.0.0", () => {
    console.log(
      `Drydock live Testnet probe server (TS) listening on http://0.0.0.0:${PORT} (max=${MAX_BYTES}B, rate=${RATE_MAX_PER_MIN}/min)`
    );
  });
}
