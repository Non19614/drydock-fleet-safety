import { useState } from "react";
import { Command, ExplorerLink, HashChip, Pill, checkTxOnChain } from "../components";
import type { ChainState } from "../components";
import { CLAIMS } from "../data";
import type { Criterion } from "../data";
import { REPO_BLOB } from "../config";

const CRITERIA: { name: Criterion; pts: number }[] = [
  { name: "Working product", pts: 30 },
  { name: "Innovation", pts: 25 },
  { name: "Market fit", pts: 25 },
  { name: "Code quality", pts: 20 },
];

export function Judge() {
  const [crit, setCrit] = useState<Criterion | "All">("All");
  const [chain, setChain] = useState<Record<string, ChainState>>({});
  const list = CLAIMS.filter((c) => crit === "All" || c.criterion === crit);

  const check = async (hash: string): Promise<void> => {
    setChain((m) => ({ ...m, [hash]: { s: "busy" } }));
    const r = await checkTxOnChain(hash);
    setChain((m) => ({ ...m, [hash]: r }));
  };
  const checkAll = async (): Promise<void> => {
    const hashes = list.flatMap((c) => c.txs.map((t) => t.hash));
    for (const h of hashes) await check(h);
  };
  const total = CLAIMS.reduce((n, c) => n + c.txs.length, 0);
  const okCount = Object.values(chain).filter((c) => c.s === "ok").length;

  return (
    <>
      <div className="ph">
        <div>
          <span className="eyebrow">For judges</span>
          <h1 style={{ marginTop: 8 }}>Every claim, with a command and a transaction.</h1>
          <p className="lede">Start from a fresh clone. Each claim lists the command to run, what you should see, and the testnet transactions behind it. The check button asks Horizon in your browser.</p>
        </div>
        <button type="button" className="btn primary" onClick={() => void checkAll()}>Check shown transactions on-chain</button>
      </div>

      <div className="tile stack" style={{ marginBottom: 22 }}>
        <b>Start here</b>
        <Command cmd="git clone https://github.com/Non19614/drydock-fleet-safety && cd drydock-fleet-safety && npm ci && npm test" />
        <Command cmd="npm test -- --fresh" />
        <span className="dim" style={{ fontSize: "0.8rem" }}>Node 22 or newer. {okCount} of {total} transactions confirmed in this browser so far.</span>
      </div>

      <div className="crit" role="group" aria-label="Filter by rubric criterion">
        <button type="button" aria-pressed={crit === "All"} onClick={() => setCrit("All")}>All · {CLAIMS.length}</button>
        {CRITERIA.map((c) => (
          <button key={c.name} type="button" aria-pressed={crit === c.name} onClick={() => setCrit(c.name)}>{c.name} · {c.pts}</button>
        ))}
      </div>

      <div className="grid">
        {list.map((c) => (
          <article key={c.id} className="claim">
            <div className="row spread"><Pill tone="green">{c.criterion}</Pill><a className="dim" style={{ fontSize: "0.76rem" }} href={`${REPO_BLOB}${c.src}`} target="_blank" rel="noopener noreferrer">source: {c.src}</a></div>
            <h3>{c.title}</h3>
            {c.cmd ? <Command cmd={c.cmd} /> : null}
            <p className="exp"><b style={{ color: "var(--sand)" }}>Expect:</b> {c.expect}</p>
            {c.txs.map((t) => {
              const st = chain[t.hash] ?? { s: "idle" as const };
              return (
                <div key={t.hash} className="txline">
                  <span className="dim" style={{ minWidth: 120 }}>{t.label}</span>
                  <HashChip value={t.hash} />
                  <ExplorerLink hash={t.hash} label="Stellar Expert ↗" />
                  <button type="button" className="btn sm" onClick={() => void check(t.hash)} disabled={st.s === "busy"}>{st.s === "busy" ? "Checking…" : "Check on-chain"}</button>
                  {st.s === "ok" ? <span className="chk green">✓ on testnet · ledger {st.ledger.toLocaleString()} · {st.successful ? "succeeded" : "failed on-chain (an expected rejection)"}</span> : null}
                  {st.s === "fail" ? <span className="chk coral">{st.msg}</span> : null}
                </div>
              );
            })}
            {c.txs.length === 0 ? <p className="dim" style={{ fontSize: "0.8rem" }}>No transaction behind this claim. It is checked by running the command above and comparing the output to what is expected.</p> : null}
          </article>
        ))}
      </div>
      <p className="dim" style={{ marginTop: 22, fontSize: "0.82rem" }}>Bad updates in the tests are synthetic and labelled. Where a check says "failed on-chain", that is the contract rejecting the bad update, which is the expected result. Misses are on the <a href="#/limits">Limits</a> page.</p>
    </>
  );
}
