import { useRef, useState } from "react";
import { API_BASE, MAX_WASM_BYTES } from "../config";
import { ExplorerLink, HashChip, Loader, Pill, RejectedStamp, useToast } from "../components";
import type { ApiErrorResponse, ProbeResponse, TryOneMinuteResponse } from "../../shared/types";
import type { useServer } from "../App";
import { BootCard } from "../boot";

const STEPS = ["Fund throwaway testnet accounts", "Deploy a fresh fleet", "Stage the bad update", "Run the multi-user check", "Try the early promote and owner exit"];

function Header({ srv }: { srv: ReturnType<typeof useServer> }) {
  return (
    <div className="ph">
      <div>
        <span className="eyebrow">Try it</span>
        <h1 style={{ marginTop: 8 }}>Run a real check on testnet.</h1>
        <p className="lede">Both options deploy a disposable fleet on Stellar testnet and return real transaction links. No wallet needed.</p>
      </div>
      <div className="row">
        <Pill tone={srv.state === "online" ? "green" : "amber"} live={srv.state === "online"}>{srv.state === "online" ? "Server online" : srv.state === "checking" ? "Checking…" : srv.state === "offline" ? "Offline" : "Server waking"}</Pill>
        <button type="button" className="btn sm ghost" onClick={srv.recheck}>Recheck</button>
      </div>
    </div>
  );
}

export function Probe({ srv }: { srv: ReturnType<typeof useServer> }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState(0);
  const [res, setRes] = useState<TryOneMinuteResponse | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [over, setOver] = useState(false);
  const [pBusy, setPBusy] = useState(false);
  const [pRes, setPRes] = useState<ProbeResponse | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const timers = useRef<number[]>([]);

  const fail = (m: string) => toast("err", m);

  async function runLive(): Promise<void> {
    if (!navigator.onLine) return fail("You're offline. Reconnect to run the live check.");
    setBusy(true);
    setRes(null);
    setStep(1);
    timers.current.forEach((t) => window.clearTimeout(t));
    [1, 2, 3, 4].forEach((n) => timers.current.push(window.setTimeout(() => setStep(n + 1), n * 7000)));
    const ctrl = new AbortController();
    const t = window.setTimeout(() => ctrl.abort(), 60_000);
    try {
      const r = await fetch(`${API_BASE}/api/try-one-minute`, { method: "POST", signal: ctrl.signal });
      if (r.status === 429) return fail(`Rate limit: 1 run per minute per visitor. Retry in ${r.headers.get("Retry-After") ?? "60"}s.`);
      if (r.status >= 500) return fail("The server is waking up or busy. Retry in a minute.");
      const j = (await r.json()) as TryOneMinuteResponse | ApiErrorResponse;
      if (!r.ok || !("ok" in j) || !j.ok) return fail(("error" in j && j.error) || `Request failed (HTTP ${r.status})`);
      setRes(j);
      setStep(6);
      toast("ok", "Live check finished. Every link is a real testnet transaction.");
    } catch {
      fail("The server is waking up. Retry in about a minute.");
    } finally {
      window.clearTimeout(t);
      timers.current.forEach((x) => window.clearTimeout(x));
      setBusy(false);
    }
  }

  async function runProbe(): Promise<void> {
    if (!file) return fail("Choose a .wasm file first.");
    if (file.size > MAX_WASM_BYTES) return fail(`That file is ${file.size.toLocaleString()} bytes. The cap is 64 KiB.`);
    if (!navigator.onLine) return fail("You're offline. Reconnect to upload.");
    setPBusy(true);
    setPRes(null);
    try {
      const r = await fetch(`${API_BASE}/api/probe`, { method: "POST", headers: { "Content-Type": "application/wasm" }, body: await file.arrayBuffer() });
      if (r.status === 413) return fail("Rejected: the WASM is over the 64 KiB cap.");
      if (r.status === 429) return fail("Rate limit: 3 probes per minute. Retry in a minute.");
      if (r.status >= 500) return fail("The server is waking up or busy. Retry in a minute.");
      const j = (await r.json()) as ProbeResponse | ApiErrorResponse;
      if (!r.ok || "error" in j) return fail(("error" in j && j.error) || `Probe failed (HTTP ${r.status})`);
      setPRes(j);
      toast("ok", "Probe finished.");
    } catch {
      fail("The server is waking up. Retry in about a minute.");
    } finally {
      setPBusy(false);
    }
  }

  return (
    <>
      <Header srv={srv} />
      <BootCard variant="inline" />
      <div className="grid g2" style={{ alignItems: "start" }}>
        <section className="card" aria-labelledby="one">
          <span className="eyebrow">Option 1</span>
          <h2 id="one" style={{ fontSize: "1.5rem", margin: "8px 0 8px", letterSpacing: "-0.02em" }}>One-minute live check</h2>
          <p className="muted" style={{ fontSize: "0.92rem" }}>Drydock deploys a new fleet, stages a known bad update and runs the multi-user check. About a minute.</p>
          <div style={{ marginTop: 18 }}>
            <button type="button" className="btn primary" onClick={() => void runLive()} disabled={busy || !srv.ready}>{busy ? <><span className="spinner-dot" /> Running</> : srv.ready ? "Run the live check" : "Waiting for the server…"}</button>
          </div>
          {busy || res ? (
            <div className="prog" aria-live="polite">
              {STEPS.map((s, i) => (
                <div key={s} className={`p ${step > i ? "on" : ""} ${step > i + 1 || step === 6 ? "done" : ""}`}>
                  <span className="ck">{step > i + 1 || step === 6 ? "✓" : ""}</span>
                  <span>{s}</span>
                  <span className="dim" style={{ fontSize: "0.72rem" }}>{step === i + 1 && busy ? "working" : ""}</span>
                </div>
              ))}
              <p className="dim" style={{ fontSize: "0.74rem" }}>Step timing is an estimate while the server works. The results below are real.</p>
            </div>
          ) : null}
          {busy && !res ? <Loader label="Running the live check" /> : null}
          {res ? (
            <div className="stack" style={{ marginTop: 16 }}>
              <div className="verdict bad">
                <RejectedStamp tx={res.trojanRejectedTx} />
                <div><b>The bad update was rejected.</b><div className="muted" style={{ fontSize: "0.86rem" }}>Status: {res.trojanRejectedStatus}</div></div>
              </div>
              <dl className="kv">
                <dt>Rejection</dt><dd><ExplorerLink hash={res.trojanRejectedTx} /></dd>
                <dt>Owner exit</dt><dd>{res.ownerExitDuringTimelockTx ? <ExplorerLink hash={res.ownerExitDuringTimelockTx} /> : <span className="dim">not run</span>}</dd>
                <dt>Test wallet</dt><dd><HashChip value={res.builtInTestWallet} /></dd>
                <dt>Funding</dt><dd>{res.friendbotFunded ? "Friendbot (testnet)" : "Reserve account"}</dd>
              </dl>
            </div>
          ) : null}
        </section>

        <section className="card" aria-labelledby="two">
          <span className="eyebrow">Option 2</span>
          <h2 id="two" style={{ fontSize: "1.5rem", margin: "8px 0 8px", letterSpacing: "-0.02em" }}>Upload your own WASM</h2>
          <p className="muted" style={{ fontSize: "0.92rem" }}>Max 64 KiB, 3 per minute. Drydock runs the naive check and the multi-user check on it and reports whether it carries a signed-build attestation.</p>
          <div
            className={`drop ${over ? "over" : ""}`}
            style={{ marginTop: 18 }}
            role="button"
            tabIndex={0}
            onClick={() => input.current?.click()}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") input.current?.click(); }}
            onDragOver={(e) => { e.preventDefault(); setOver(true); }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files[0]; if (f) setFile(f); }}
          >
            <input ref={input} type="file" accept=".wasm,application/wasm" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            <b>{file ? file.name : "Drop a .wasm here, or click to choose"}</b>
            <div className="dim" style={{ fontSize: "0.8rem", marginTop: 6 }}>{file ? `${file.size.toLocaleString()} bytes` : "Nothing is stored."}</div>
          </div>
          <div style={{ marginTop: 16 }}>
            <button type="button" className="btn primary" onClick={() => void runProbe()} disabled={pBusy || !file || !srv.ready}>{pBusy ? <><span className="spinner-dot" /> Probing</> : srv.ready ? "Probe it" : "Waiting for the server…"}</button>
          </div>
          {pBusy ? <Loader label="Probing" /> : null}
          {pRes ? (
            <div className="stack" style={{ marginTop: 16 }}>
              <div className={`verdict ${pRes.verdict === "REJECTED_MULTI_ACTOR_CANARY" ? "bad" : "ok"}`}>
                <b>{pRes.verdict === "REJECTED_MULTI_ACTOR_CANARY" ? "Rejected by the multi-user check" : pRes.verdict === "PASSED_CANARY_AND_SEP55" ? "Passed the check and carries a signed build" : "Passed the check, but no signed build"}</b>
              </div>
              <dl className="kv">
                <dt>SHA-256</dt><dd><HashChip value={pRes.sha256} /></dd>
                <dt>Size</dt><dd>{pRes.bytes.toLocaleString()} bytes</dd>
                <dt>Signed build</dt><dd>{pRes.sep55Attested ? `Yes · ${pRes.sourceRepo ?? "repo unknown"}` : "No attestation found"}</dd>
                <dt>Naive check</dt><dd>{pRes.liveProbe.naiveResult.passed ? "passed" : `rejected (code ${pRes.liveProbe.naiveResult.failureCode})`} · <ExplorerLink hash={pRes.liveProbe.txs.naiveProbe} /></dd>
                <dt>Multi-user check</dt><dd>{pRes.liveProbe.multiActorResult.passed ? "passed" : `rejected (code ${pRes.liveProbe.multiActorResult.failureCode})`} · <ExplorerLink hash={pRes.liveProbe.txs.multiProbe} /></dd>
              </dl>
            </div>
          ) : null}
        </section>
      </div>
    </>
  );
}
