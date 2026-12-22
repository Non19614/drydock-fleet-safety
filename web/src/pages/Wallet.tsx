import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { API_BASE } from "../config";
import { BootCard } from "../boot";
import { ExplorerLink, HashChip, Pill, RejectedStamp, checkTxOnChain, useToast } from "../components";
import type { ChainState } from "../components";
import { addrArg, callAs, createWallet, forgetWallet, fundWithFriendbot, i128Arg, nativeBalance, readWallet, stroops } from "../wallet";
import type { Sent, StoredWallet } from "../wallet";
import type { ApiErrorResponse, WalletDemoEarlyPromote, WalletDemoJob, WalletDemoSession } from "../../shared/types";
import type { useServer } from "../App";

const mmss = (s: number): string => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
const xlm = (n: number | null): string => (n === null ? "not funded yet" : `${n.toLocaleString(undefined, { maximumFractionDigits: 2 })} XLM`);

function StepRow({ n, title, state, children, action }: { n: number; title: string; state: "wait" | "active" | "done"; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className={`ws ${state}`}>
      <span className="wn" aria-hidden>{state === "done" ? "✓" : n}</span>
      <div className="wb">
        <h3>{title}</h3>
        <div className="wd">{children}</div>
      </div>
      <div className="wa">{action}</div>
    </div>
  );
}

export function Wallet({ srv }: { srv: ReturnType<typeof useServer> }) {
  const toast = useToast();
  const [wallet, setWallet] = useState<StoredWallet | null>(() => readWallet());
  const [down, setDown] = useState(false);
  const [bal, setBal] = useState<number | null>(null);
  const [job, setJob] = useState<WalletDemoJob | null>(null);
  const [sess, setSess] = useState<WalletDemoSession | null>(null);
  const [dep, setDep] = useState<Sent | null>(null);
  const [arm, setArm] = useState<Sent | null>(null);
  const [early, setEarly] = useState<WalletDemoEarlyPromote | null>(null);
  const [exit, setExit] = useState<Sent | null>(null);
  const [chain, setChain] = useState<ChainState>({ s: "idle" });
  const [busy, setBusy] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const jobId = useRef("");

  const funded = bal !== null;
  const refreshBal = async (w: StoredWallet | null = wallet): Promise<void> => {
    if (w) setBal(await nativeBalance(w.publicKey));
  };
  useEffect(() => { void refreshBal(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const waiting = arm !== null && exit === null && sess !== null;
  useEffect(() => {
    if (!waiting) return;
    const id = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [waiting]);
  const total = sess?.timelockSeconds ?? 60;
  const left = arm ? Math.max(0, Math.ceil(total - (now - arm.at) / 1000)) : total;

  async function run(label: string, fn: () => Promise<void>): Promise<void> {
    if (busy) return;
    setBusy(label);
    setDown(false);
    try {
      await fn();
    } catch (e) {
      const m = e instanceof Error ? e.message : "Something went wrong. Try again.";
      if (/busy|reserve cap/i.test(m)) setDown(true);
      toast("err", m);
    } finally {
      setBusy("");
    }
  }

  const makeWallet = () => run("wallet", async () => {
    const w = wallet ?? (await createWallet());
    setWallet(w);
    await fundWithFriendbot(w.publicKey);
    await refreshBal(w);
    toast("ok", "Wallet funded with test XLM.");
  });

  const startOver = () => {
    forgetWallet();
    setWallet(null); setBal(null); setJob(null); setSess(null); setDep(null); setArm(null); setEarly(null); setExit(null); setChain({ s: "idle" });
  };
  const newRound = () => { setJob(null); setSess(null); setDep(null); setArm(null); setEarly(null); setExit(null); setChain({ s: "idle" }); void refreshBal(); };

  const setup = () => run("setup", async () => {
    if (!wallet) return;
    const r = await fetch(`${API_BASE}/api/wallet-demo/start`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ publicKey: wallet.publicKey }) });
    if (r.status === 429) throw new Error(`The server is busy with another run. Retry in ${r.headers.get("Retry-After") ?? "60"} seconds.`);
    const start = (await r.json()) as { jobId?: string; error?: string };
    if (!r.ok || !start.jobId) throw new Error(start.error || `Could not start the setup (HTTP ${r.status}).`);
    jobId.current = start.jobId;
    const began = Date.now();
    let misses = 0;
    while (Date.now() - began < 600_000) {
      await new Promise((res) => window.setTimeout(res, 1500));
      try {
        const pr = await fetch(`${API_BASE}/api/wallet-demo/${start.jobId}`, { cache: "no-store" });
        if (pr.status === 404) throw new Error("The setup was lost because the server restarted. Start again.");
        const j = (await pr.json()) as WalletDemoJob | ApiErrorResponse;
        if (!pr.ok || !("steps" in j)) throw new Error("bad poll");
        misses = 0;
        setJob(j);
        if (j.status === "failed") throw new Error(j.error || "Setup failed on testnet. Try again in a minute.");
        if (j.status === "done" && j.session) { setSess(j.session); return; }
      } catch (e) {
        if (e instanceof Error && e.message !== "bad poll") throw e;
        if (++misses >= 6) throw new Error("Lost contact with the server during setup. Try again.");
      }
    }
    throw new Error("Setup took longer than expected. Try again in a minute.");
  });

  const deposit = () => run("deposit", async () => {
    if (!wallet || !sess) return;
    const s = await callAs(wallet, sess, sess.vaultId, "deposit", (sdk) => [addrArg(sdk, wallet.publicKey), i128Arg(sdk, stroops(2.5))]);
    setDep(s);
    void refreshBal();
  });
  const armWait = () => run("arm", async () => {
    if (!wallet || !sess) return;
    const s = await callAs(wallet, sess, sess.managerId, "probe_multi_actor", (sdk) => [addrArg(sdk, wallet.publicKey), i128Arg(sdk, stroops(2)), i128Arg(sdk, stroops(2.5))]);
    setArm(s);
    setNow(Date.now());
  });
  const tryEarly = () => run("early", async () => {
    const r = await fetch(`${API_BASE}/api/wallet-demo/${jobId.current}/early-promote`, { method: "POST" });
    const j = (await r.json()) as WalletDemoEarlyPromote | ApiErrorResponse;
    if (!r.ok || !("rejected" in j)) throw new Error(("error" in j && j.error) || `The server could not try the promote (HTTP ${r.status}).`);
    setEarly(j);
  });
  const leave = () => run("exit", async () => {
    if (!wallet || !sess) return;
    const s = await callAs(wallet, sess, sess.vaultId, "withdraw", (sdk) => [addrArg(sdk, wallet.publicKey), i128Arg(sdk, stroops(2.5))]);
    setExit(s);
    void refreshBal();
  });
  const verify = async (): Promise<void> => {
    if (!exit) return;
    setChain({ s: "busy" });
    setChain(await checkTxOnChain(exit.hash));
  };

  const exitedAfter = arm && exit ? Math.max(0, Math.round((exit.at - arm.at) / 1000)) : null;
  const inWindow = exitedAfter !== null && exitedAfter < total;
  const setupRunning = busy === "setup" || (job?.status === "running") || (job?.status === "queued");

  return (
    <>
      <div className="ph">
        <div>
          <span className="eyebrow">Be the user</span>
          <h1 style={{ marginTop: 8 }}>Do it yourself with your own wallet.</h1>
          <p className="lede">Your browser makes a testnet key and signs every user step itself: deposit, the guarded upgrade, and walking out during the wait. The server only sets up the fleet and plays the admin.</p>
        </div>
        <Pill tone="neutral">Testnet only · key never leaves this browser</Pill>
      </div>

      {!srv.ready ? <BootCard variant="inline" /> : null}

      {down ? (
        <div className="card" role="status" style={{ borderColor: "var(--warn, #c9a227)", marginBottom: 16 }}>
          <b>The Stellar testnet is expensive right now.</b>
          <p className="muted" style={{ fontSize: "0.9rem", margin: "6px 0 0" }}>Writing contract state on testnet costs far more than usual at the moment, so the server pauses live runs instead of wasting funds. Nothing is broken in the contracts. You can still check the work without the server: the <a href="#/judge">Judges page</a> re-checks recorded transactions straight from Horizon, and <code>npm test</code> does the same from a clone. Live runs work again when the cost drops, so try again in a few minutes.</p>
        </div>
      ) : null}

      <section className="card stack" aria-label="Your testnet wallet and steps">
        <StepRow n={1} title="Make a testnet wallet" state={funded ? "done" : "active"}
          action={!funded ? <button type="button" className="btn primary" onClick={() => void makeWallet()} disabled={!!busy}>{busy === "wallet" ? <><span className="spinner-dot" /> Funding</> : wallet ? "Fund it" : "Create wallet"}</button> : null}>
          {wallet ? (
            <>
              <div className="row" style={{ gap: 8 }}><HashChip value={wallet.publicKey} label="address" /><span className="mono dim">{xlm(bal)}</span></div>
              <details className="secret">
                <summary>Show the secret key</summary>
                <p>This key only works on testnet and is worth nothing. It is saved in this browser so a refresh keeps your wallet. Never paste a real wallet key anywhere.</p>
                <HashChip value={wallet.secret} label="secret" />
              </details>
            </>
          ) : "Your browser creates a key, and Friendbot gives it free test XLM. No extension, no sign-up."}
        </StepRow>

        <StepRow n={2} title="Set up a fleet" state={sess ? "done" : funded ? "active" : "wait"}
          action={funded && !sess ? <button type="button" className="btn primary" onClick={() => void setup()} disabled={!!busy || !srv.ready || setupRunning}>{setupRunning ? <><span className="spinner-dot" /> Setting up</> : srv.ready ? "Set up my fleet" : "Waiting for the server…"}</button> : null}>
          {sess ? (
            <span>Fleet manager <ExplorerLink hash={sess.managerId} kind="contract" /> and your vault <ExplorerLink hash={sess.vaultId} kind="contract" />. Wait length: {sess.timelockSeconds} seconds.</span>
          ) : "The server deploys a fresh manager and a vault on testnet, with a 60-second wait before any upgrade can go live. About a minute."}
          {job && !sess ? (
            <div className="prog" style={{ marginTop: 12 }} aria-live="polite">
              {job.status === "queued" ? <p className="muted" style={{ fontSize: "0.88rem", margin: "0 0 8px" }}>Other visitors are running checks right now. You are number {job.queuePosition ?? 1} in line. This starts by itself, and the page keeps waiting for you.</p> : null}
              {job.steps.map((st) => (
                <div key={st.id} className={`p ${st.status !== "pending" ? "on" : ""} ${st.status === "done" ? "done" : ""}`}>
                  <span className="ck">{st.status === "done" ? "✓" : st.status === "failed" ? "!" : st.status === "running" ? <span className="spinner-dot" style={{ width: 10, height: 10, borderWidth: 2 }} /> : ""}</span>
                  <span>{st.label}{st.tx ? <> · <ExplorerLink hash={st.tx} /></> : null}</span>
                  <span className="dim" style={{ fontSize: "0.72rem" }}>{st.ms ? `${(st.ms / 1000).toFixed(1)}s` : ""}</span>
                </div>
              ))}
            </div>
          ) : null}
        </StepRow>

        <StepRow n={3} title="Deposit 2.5 XLM into the vault" state={dep ? "done" : sess ? "active" : "wait"}
          action={sess && !dep ? <button type="button" className="btn primary" onClick={() => void deposit()} disabled={!!busy}>{busy === "deposit" ? <><span className="spinner-dot" /> Signing</> : "Sign and deposit"}</button> : null}>
          {dep ? <span>You signed it. <ExplorerLink hash={dep.hash} /> · ledger {dep.ledger.toLocaleString()}</span> : "You sign this in your browser. It puts 2.5 test XLM into the vault, the same position Ada has."}
        </StepRow>

        <StepRow n={4} title="Start a guarded upgrade" state={arm ? "done" : dep ? "active" : "wait"}
          action={dep && !arm ? <button type="button" className="btn primary" onClick={() => void armWait()} disabled={!!busy}>{busy === "arm" ? <><span className="spinner-dot" /> Signing</> : "Sign the check"}</button> : null}>
          {arm ? <span>You were the second user in the check, and the update passed. <ExplorerLink hash={arm.hash} /> · the {total}-second wait began.</span> : "You act as the ordinary second user in the multi-user check on a good update. It passes, and the wait begins."}
        </StepRow>

        {arm ? (
          <div className="wait" aria-live="polite">
            <div className="row spread">
              <div>
                <span className="eyebrow">Pending upgrade</span>
                <div className="clock" role="timer">{mmss(exit ? Math.max(0, total - (exitedAfter ?? 0)) : left)}</div>
              </div>
              <div style={{ minHeight: 56 }}>
                {exit ? <Pill tone="green">You left {inWindow ? "during the wait" : "after the wait"}</Pill> : left > 0 ? <Pill tone="green" live>Waiting</Pill> : <Pill tone="amber">The wait is over</Pill>}
              </div>
            </div>
            <div className={`track ${!exit && left <= 10 ? "low" : ""}`} aria-hidden><i style={{ transform: `scaleX(${exit ? Math.max(0, total - (exitedAfter ?? 0)) / total : left / total})` }} /></div>
          </div>
        ) : null}

        <StepRow n={5} title="Try to promote early (optional)" state={early ? "done" : arm && !exit ? "active" : "wait"}
          action={arm && !early && !exit ? <button type="button" className="btn" onClick={() => void tryEarly()} disabled={!!busy}>{busy === "early" ? <><span className="spinner-dot" /> Trying</> : "Try to promote now"}</button> : null}>
          {early ? (
            early.rejected ? (
              <div className="row" style={{ gap: 14 }}><RejectedStamp tx={early.error || "rejected"} still /><span>The contract refused: <code>{early.error}</code>. Nothing was sent to the chain.</span></div>
            ) : <span className="amber">The server's test did not get rejected: {early.error || "no error returned"}. This is unexpected, so tell me.</span>
          ) : "The server tries to switch the fleet to the new code right now. The contract should refuse, because the wait is not over."}
        </StepRow>

        <StepRow n={6} title="Leave during the wait" state={exit ? "done" : arm ? "active" : "wait"}
          action={arm && !exit ? <button type="button" className="btn primary" onClick={() => void leave()} disabled={!!busy}>{busy === "exit" ? <><span className="spinner-dot" /> Signing</> : "Sign and withdraw 2.5 XLM"}</button> : null}>
          {exit ? (
            <div className="stack" style={{ gap: 10 }}>
              <span>You withdrew your full 2.5 XLM {exitedAfter !== null ? `about ${exitedAfter} seconds after the wait began` : ""}, with the upgrade still pending. <ExplorerLink hash={exit.hash} /> · ledger {exit.ledger.toLocaleString()}</span>
              {!inWindow ? <span className="amber">That was after the {total}-second window, so this exit was not strictly during the wait. Run it again and leave sooner.</span> : null}
              <div className="row">
                <button type="button" className="btn sm" onClick={() => void verify()} disabled={chain.s === "busy"}>{chain.s === "busy" ? "Checking…" : "Check on-chain"}</button>
                {chain.s === "ok" ? <span className="chk green">✓ on testnet · ledger {chain.ledger.toLocaleString()} · succeeded</span> : null}
                {chain.s === "fail" ? <span className="chk coral">{chain.msg}</span> : null}
              </div>
            </div>
          ) : "You sign a withdrawal of your full 2.5 XLM while the upgrade is still pending. Nobody can stop it, not even the admin."}
        </StepRow>
      </section>

      <div className="row" style={{ marginTop: 18 }}>
        {exit ? <button type="button" className="btn primary" onClick={newRound}>Play another round</button> : null}
        {wallet ? <button type="button" className="btn ghost sm" onClick={() => { if (window.confirm("Forget this wallet? Its test XLM is lost. This cannot be undone.")) startOver(); }}>Forget this wallet</button> : null}
      </div>
      <p className="dim" style={{ marginTop: 14, fontSize: "0.8rem", maxWidth: "70ch" }}>The server pays for the fleet and never sees your key. If you refresh mid-way, your wallet stays, but you will need to set up a new fleet.</p>
    </>
  );
}
