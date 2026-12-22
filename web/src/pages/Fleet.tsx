import { useRef, useState } from "react";
import { ExplorerLink, HashChip, Pill } from "../components";
import { CURRENT_DEPLOYMENTS, FLEET } from "../data";

export function Fleet() {
  const [v2, setV2] = useState<number>(FLEET.members);
  const [busy, setBusy] = useState(false);
  const timer = useRef<number | null>(null);

  const promote = () => {
    if (timer.current) window.clearInterval(timer.current);
    setV2(0);
    setBusy(true);
    timer.current = window.setInterval(() => {
      setV2((n) => {
        if (n >= FLEET.members) {
          if (timer.current) window.clearInterval(timer.current);
          setBusy(false);
          return n;
        }
        return n + 2;
      });
    }, 40);
  };

  return (
    <>
      <div className="ph">
        <div>
          <span className="eyebrow">Fleet</span>
          <h1 style={{ marginTop: 8 }}>Fifty vaults, one gated switch.</h1>
          <p className="lede">The manager moves every member to new code in a single transaction, but only after the check, the wait, the guardian window and the signed-build gate.</p>
        </div>
        <button type="button" className="btn primary" onClick={promote} disabled={busy}>{busy ? "Promoting…" : "Replay the promote"}</button>
      </div>

      <section className="card">
        <div className="row spread" style={{ marginBottom: 16 }}>
          <div className="row"><Pill tone="neutral">{FLEET.members - Math.min(v2, FLEET.members)} on v1</Pill><Pill tone="green">{Math.min(v2, FLEET.members)} on v2</Pill></div>
          <span className="dim" style={{ fontSize: "0.8rem" }}>Replay of the recorded promote: <ExplorerLink hash={FLEET.promoteTx} /></span>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(10, minmax(0, 1fr))", gap: 8 }} role="img" aria-label={`${Math.min(v2, FLEET.members)} of ${FLEET.members} vaults on version 2`}>
          {Array.from({ length: FLEET.members }, (_, i) => (
            <div key={i} style={{ aspectRatio: "1", borderRadius: 10, display: "grid", placeItems: "center", fontSize: "0.7rem", fontWeight: 700, color: i < v2 ? "#002d1d" : "var(--dim)", background: i < v2 ? "var(--green)" : "var(--control)", transform: i < v2 ? "scale(1)" : "scale(0.94)", transition: "background 300ms, transform 500ms var(--spring-bounce)" }}>{i < v2 ? "v2" : "v1"}</div>
          ))}
        </div>
        <p className="muted" style={{ marginTop: 16, fontSize: "0.88rem" }}>Before the promote the recorded run read 50 of 50 on v1. After the single transaction it read 50 of 50 on v2.</p>
      </section>

      <h2 style={{ fontSize: "1.5rem", letterSpacing: "-0.02em", margin: "40px 0 6px" }}>What it costs</h2>
      <p className="muted" style={{ marginBottom: 16 }}>Fees in stroops on testnet, 50 members. The promote step is about 31 times cheaper than 50 separate upgrades. The first full gated run costs more, mostly one-time storage. Savings aren't the point. Testing the upgrade first is.</p>
      <div className="card tblwrap">
        <table className="tbl">
          <thead><tr><th>Step</th><th>Fee (stroops)</th><th>CPU instructions</th></tr></thead>
          <tbody>
            {FLEET.costs.map((c) => (<tr key={c.label}><td>{c.label}</td><td className="mono">{c.fee.toLocaleString()}</td><td className="mono">{c.cpu.toLocaleString()}</td></tr>))}
          </tbody>
        </table>
      </div>

      <h2 style={{ fontSize: "1.5rem", letterSpacing: "-0.02em", margin: "40px 0 6px" }}>Deployed contracts</h2>
      <p className="muted" style={{ marginBottom: 16 }}>Each hash matches a CI build with a GitHub attestation. Fetch the bytes from testnet, hash them and verify.</p>
      <div className="grid">
        {CURRENT_DEPLOYMENTS.map((d) => (
          <div key={d.contract} className="tile stack" style={{ gap: 8 }}>
            <div className="row spread"><b>{d.contract}</b><Pill tone="green">attested</Pill></div>
            <span className="muted" style={{ fontSize: "0.86rem" }}>{d.role}</span>
            <div className="row">
              {d.contractId ? <ExplorerLink hash={d.contractId} kind="contract" label={`${d.contractId.slice(0, 10)}…${d.contractId.slice(-6)}`} /> : <span className="dim" style={{ fontSize: "0.8rem" }}>code only, deployed per member</span>}
              <HashChip value={d.wasmSha256} label="sha256" />
            </div>
          </div>
        ))}
      </div>
    </>
  );
}
