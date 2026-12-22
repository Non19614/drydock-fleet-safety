import { useEffect, useState } from "react";
import { ExplorerLink, Pill, RejectedStamp, useToast } from "../components";
import { TIMELOCK_RECORDED } from "../data";
import { REPO_URL } from "../config";

const TOTAL = 20;
const VETO_TX = "70defe2f2cec1994ead7cf58c897622313fc97c2c58ee8b04528a191cd721221";

export function Upgrade() {
  const toast = useToast();
  const [left, setLeft] = useState(TOTAL);
  const [running, setRunning] = useState(false);
  const [exited, setExited] = useState(false);
  const [vetoed, setVetoed] = useState(false);

  useEffect(() => {
    if (!running || vetoed || left <= 0) return;
    const id = window.setInterval(() => setLeft((l) => Math.max(0, l - 1)), 1000);
    return () => window.clearInterval(id);
  }, [running, vetoed, left]);

  const done = left <= 0 && !vetoed;
  const reset = () => { setLeft(TOTAL); setRunning(false); setExited(false); setVetoed(false); };
  const start = () => { reset(); window.setTimeout(() => setRunning(true), 30); };

  return (
    <>
      <div className="ph">
        <div>
          <span className="eyebrow">The wait</span>
          <h1 style={{ marginTop: 8 }}>An update that passes still has to wait.</h1>
          <p className="lede">After the check, a promotion can't happen until the delay ends. In this demo the delay is seconds. In a real fleet you would set days.</p>
        </div>
        <Pill tone="neutral">Clock is a demo · transactions are recorded</Pill>
      </div>

      <section className="card" aria-labelledby="clock">
        <div className="row spread">
          <div>
            <span className="eyebrow" id="clock">Pending upgrade</span>
            <div className="clock" aria-live="polite" role="timer">{String(Math.floor(left / 60)).padStart(2, "0")}:{String(left % 60).padStart(2, "0")}</div>
          </div>
          <div style={{ minHeight: 84 }}>
            {vetoed ? <RejectedStamp tx={VETO_TX} /> : done ? <Pill tone="amber">Delay over. Promotion allowed</Pill> : running ? <Pill tone="green" live>Waiting</Pill> : <Pill>Not started</Pill>}
          </div>
        </div>
        <div className={`track ${vetoed ? "veto" : left <= 5 && running ? "low" : ""}`} aria-hidden><i style={{ transform: `scaleX(${vetoed ? 1 : left / TOTAL})` }} /></div>
        <div className="row">
          <button type="button" className="btn primary" onClick={start} disabled={running && !done && !vetoed}>{running || vetoed || done ? "Restart" : "Start a pending upgrade"}</button>
          <button type="button" className="btn" disabled={!running || exited || vetoed} onClick={() => { setExited(true); toast("ok", "In the recorded run, Ada withdrew 2.5 XLM during the wait."); }}>Exit now as Ada</button>
          <button type="button" className="btn coral" disabled={!running || vetoed || done} onClick={() => { setVetoed(true); toast("info", "In the recorded run, three of five guardian signatures paused the manager."); }}>Guardian veto</button>
        </div>
        {exited ? (
          <div className="tile" style={{ marginTop: 18 }}>
            <b className="green">Ada left with her full 2.5 XLM during the wait.</b>
            <p className="muted" style={{ fontSize: "0.88rem", marginTop: 4 }}>Recorded on testnet: <ExplorerLink hash={TIMELOCK_RECORDED.exitDuringTimelockTx} label="exit while pending" /> and <ExplorerLink hash={TIMELOCK_RECORDED.exitWhilePausedTx} label="exit while paused" />.</p>
          </div>
        ) : null}
        {vetoed ? (
          <div className="tile" style={{ marginTop: 18 }}>
            <b className="coral">The update was vetoed and the manager paused.</b>
            <p className="muted" style={{ fontSize: "0.88rem", marginTop: 4 }}>Recorded on testnet: <ExplorerLink hash={VETO_TX} label="3-of-5 ML-DSA-44 veto" />. Exit still works while paused.</p>
          </div>
        ) : null}
      </section>

      <h2 style={{ fontSize: "1.6rem", letterSpacing: "-0.02em", margin: "40px 0 6px" }}>Who watches the wait?</h2>
      <p className="muted" style={{ marginBottom: 18 }}>Nobody has to. Four things can act, and none needs permission.</p>
      <div className="who">
        <div className="tile"><span className="ico">1</span><h4>You, the owner</h4><p>Leave under the old code during the delay, even while the manager is paused. <ExplorerLink hash="225b659b7ef585c5a5450e4ab8e2894dfc7147172a350f2f961e9b50beead927" label="Recorded exit" /></p></div>
        <div className="tile"><span className="ico">2</span><h4>Anyone, for one attack</h4><p>For smart accounts, a public function proves a candidate accepts forged signatures and pauses the manager. A keeper runs it every 15 minutes. <ExplorerLink hash="4fd23ced009de9f1438c5426c457abf5ed9a2d34765edd05d2f4019cbca781d0" label="Recorded catch" /></p></div>
        <div className="tile"><span className="ico">3</span><h4>The guardians</h4><p>Three of five post-quantum keys can veto and pause. In this testnet submission the keys are held by the builder. A real deployment needs independent parties.</p></div>
        <div className="tile"><span className="ico">4</span><h4>Anyone with a terminal</h4><p>Compare old and new code with <code>node scripts/static-diff.cjs old.wasm new.wasm</code>. <a href={`${REPO_URL}/blob/main/scripts/static-diff.cjs`} target="_blank" rel="noopener noreferrer">Source</a></p></div>
      </div>
      <p className="muted" style={{ marginTop: 18, fontSize: "0.9rem" }}><b>If nobody watches,</b> an update that passed the multi-user check and the signed-build check goes live when the delay ends. Drydock makes watching cheap. It cannot make anyone look.</p>
    </>
  );
}
