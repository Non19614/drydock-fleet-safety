import { HORIZON_ACCOUNT } from "./config";

/** Everything here runs in the visitor's browser and only talks to Stellar testnet. The Stellar SDK is loaded on demand. */
const KEY = "drydock.testnet-wallet.v1";
const FRIENDBOT = "https://friendbot.stellar.org";

type Sdk = typeof import("@stellar/stellar-sdk");
let sdkPromise: Promise<Sdk> | null = null;
export const loadSdk = (): Promise<Sdk> => (sdkPromise ??= import("@stellar/stellar-sdk"));

export interface StoredWallet { publicKey: string; secret: string }

export function readWallet(): StoredWallet | null {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return null;
    const j = JSON.parse(raw) as Partial<StoredWallet>;
    return j.publicKey && j.secret ? { publicKey: j.publicKey, secret: j.secret } : null;
  } catch {
    return null;
  }
}
function saveWallet(w: StoredWallet): void {
  try { window.localStorage.setItem(KEY, JSON.stringify(w)); } catch { /* private mode: wallet lives in memory for this visit */ }
}
export function forgetWallet(): void {
  try { window.localStorage.removeItem(KEY); } catch { /* ignore */ }
}

export async function createWallet(): Promise<StoredWallet> {
  const { Keypair } = await loadSdk();
  const kp = Keypair.random();
  const w = { publicKey: kp.publicKey(), secret: kp.secret() };
  saveWallet(w);
  return w;
}

export async function nativeBalance(publicKey: string): Promise<number | null> {
  try {
    const r = await fetch(`${HORIZON_ACCOUNT}${publicKey}`, { cache: "no-store" });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`Horizon ${r.status}`);
    const j = (await r.json()) as { balances?: { asset_type: string; balance: string }[] };
    const n = j.balances?.find((b) => b.asset_type === "native");
    return n ? Number(n.balance) : null;
  } catch {
    return null;
  }
}

export async function fundWithFriendbot(publicKey: string): Promise<void> {
  const r = await fetch(`${FRIENDBOT}/?addr=${encodeURIComponent(publicKey)}`);
  if (r.ok) return;
  if ((await nativeBalance(publicKey)) !== null) return; // already funded earlier
  if (r.status === 429 || r.status === 503) throw new Error("Friendbot is busy right now. Try again in a minute.");
  throw new Error(`Friendbot could not fund this wallet (HTTP ${r.status}).`);
}

export interface Sent { hash: string; ledger: number; at: number }

/** Builds, simulates, signs (with the visitor's own key) and sends one contract call, then waits for it to confirm. */
export async function callAs(
  w: StoredWallet,
  session: { rpcUrl: string; networkPassphrase: string },
  contractId: string,
  fn: string,
  args: (sdk: Sdk) => import("@stellar/stellar-sdk").xdr.ScVal[]
): Promise<Sent> {
  const sdk = await loadSdk();
  const { rpc, TransactionBuilder, Contract, Keypair } = sdk;
  const server = new rpc.Server(session.rpcUrl);
  const kp = Keypair.fromSecret(w.secret);
  let tx = new TransactionBuilder(await server.getAccount(kp.publicKey()), { fee: "200000", networkPassphrase: session.networkPassphrase })
    .addOperation(new Contract(contractId).call(fn, ...args(sdk)))
    .setTimeout(120)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(contractErrorText(sim.error));
  tx = rpc.assembleTransaction(tx, sim).build();
  tx.sign(kp);
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error("The network refused the transaction.");
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => window.setTimeout(r, 1200));
    const g = await server.getTransaction(sent.hash);
    if (g.status === "NOT_FOUND") continue;
    if (g.status !== "SUCCESS") throw new Error(`The transaction ended with status ${g.status}.`);
    return { hash: sent.hash, ledger: g.ledger, at: Date.now() };
  }
  throw new Error("Timed out waiting for the transaction to confirm.");
}

export function contractErrorText(raw: string): string {
  const m = /Error\(Contract, #(\d+)\)/.exec(raw);
  return m ? `The contract rejected this call (error #${m[1]}).` : raw.slice(0, 200);
}

export const stroops = (xlm: number): bigint => BigInt(Math.round(xlm * 10_000_000));
export const addrArg = (sdk: Sdk, pub: string) => new sdk.Address(pub).toScVal();
export const i128Arg = (sdk: Sdk, v: bigint) => sdk.nativeToScVal(v, { type: "i128" });
