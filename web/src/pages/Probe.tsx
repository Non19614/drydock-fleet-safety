import { useRef, useState } from "react";
import { API_BASE, MAX_WASM_BYTES } from "../config";
import { ExplorerLink, HashChip, Loader, Pill, RejectedStamp, useToast } from "../components";
import type { ApiErrorResponse, ProbeJob, ProbeResponse, TryOneMinuteJob } from "../../shared/types";
import type { useServer } from "../App";
import { BootCard } from "../boot";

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
  const [job, setJob] = useState<TryOneMinuteJob | null>(null);
  const res = job?.result ?? null;
  const [file, setFile] = useState<File | null>(null);
  const [over, setOver] = useState(false);
  const [pBusy, setPBusy] = useState(false);
  const [pRes, setPRes] = useState<ProbeResponse | null>(null);
  const [pJob, setPJob] = useState<ProbeJob | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const [down, setDown] = useState(false);
  const fail = (m: string) => { if (/busy|reserve cap/i.test(m)) setDown(true); toast("err", m); };

  async function runLive(): Promise<void> {
    if (!navigator.onLine) return fail("You're offline. Reconnect to run the live check.");
    setBusy(true);
    setDown(false);
    setJob(null);
    try {
      const r = await fetch(`${API_BASE}/api/try-one-minute`, { method: "POST" });
      if (r.status === 429) return fail(`Rate limit: one run at a time, one per minute. Retry in ${r.headers.get("Retry-After") ?? "60"}s.`);
      const start = (await r.json()) as { ok?: boolean; jobId?: string; error?: string };
      if (!r.ok || !start.jobId) return fail(start.error || `Could not start the run (HTTP ${r.status})`);
      const began = Date.now();
      let misses = 0;
      while (Date.now() - began < 600_000) {
        await new Promise((res2) => window.setTimeout(res2, 1500));
        try {
          const pr = await fetch(`${API_BASE}/api/try-one-minute/${start.jobId}`, { cache: "no-store" });
          if (pr.status === 404) return fail("The run was lost (the server restarted). Start it again.");
          const j = (await pr.json()) as TryOneMinuteJob | ApiErrorResponse;
          if (!pr.ok || !("steps" in j)) throw new Error("bad poll");
          misses = 0;
          setJob(j);
          if (j.status === "done") {
            toast("ok", "Live check finished. Every link is a real testnet transaction.");
            return;
          }
          if (j.status === "failed") return fail(j.error || "The live run failed on testnet. Try again in a minute.");
        } catch {
          if (++misses >= 6) return fail("Lost contact with the server while the run was going. Try again.");
        }
      }
      fail("The run took longer than expected. Try again in a minute.");
    } catch {
      fail("Could not reach the server. It may still be waking up. Try again in a minute.");
    } finally {
      setBusy(false);
    }
  }

  async function runProbe(): Promise<void> {
    if (!file) return fail("Choose a .wasm file first.");
    if (file.size > MAX_WASM_BYTES) return fail(`That file is ${file.size.toLocaleString()} bytes. The cap is 64 KiB.`);
    if (!navigator.onLine) return fail("You're offline. Reconnect to upload.");
    setPBusy(true);
    setDown(false);
    setPRes(null);
    setPJob(null);
    try {
      const r = await fetch(`${API_BASE}/api/probe`, { method: "POST", headers: { "Content-Type": "application/wasm" }, body: await file.arrayBuffer() });
      if (r.status === 413) return fail("Rejected: the WASM is over the 64 KiB cap.");
      if (r.status === 429) return fail("Rate limit: 3 probes per minute. Retry in a minute.");
      const start = (await r.json()) as { ok?: boolean; jobId?: string; error?: string };
      if (!r.ok || !start.jobId) return fail(start.error || `Could not start the probe (HTTP ${r.status})`);
      const began = Date.now();
      let misses = 0;
      while (Date.now() - began < 600_000) {
        await new Promise((res2) => window.setTimeout(res2, 1500));
        try {
          const pr = await fetch(`${API_BASE}/api/probe/${start.jobId}`, { cache: "no-store" });
          if (pr.status === 404) return fail("The probe was lost (the server restarted). Upload it again.");
          const j = (await pr.json()) as ProbeJob | ApiErrorResponse;
          if (!pr.ok || !("steps" in j)) throw new Error("bad poll");
          misses = 0;
          setPJob(j);
          if (j.status === "done" && j.result) {
            setPRes(j.result);
            toast("ok", "Probe finished. Every link is a real testnet transaction.");
            return;
          }
          if (j.status === "failed") return fail(j.error || "The probe failed on testnet. Try again in a minute.");
        } catch {
          if (++misses >= 6) return fail("Lost contact with the server while the probe was going. Try again.");
        }
      }
      fail("The probe took longer than expected. Try again in a minute.");
    } catch {
      fail("Could not reach the server. It may still be waking up. Try again in a minute.");
    } finally {
      setPBusy(false);
    }
  }

  return (
    <>
      <Header srv={srv} />
      <BootCard variant="inline" />
      {down ? (
        <div className="card" role="status" style={{ borderColor: "var(--warn, #c9a227)", marginBottom: 16 }}>
          <b>The Stellar testnet is expensive right now.</b>
          <p className="muted" style={{ fontSize: "0.9rem", margin: "6px 0 0" }}>Writing contract state on testnet costs far more than usual at the moment, so the server pauses live runs instead of wasting funds. Nothing is broken in the contracts. You can still check the work without the server: the <a href="#/judge">Judges page</a> re-checks recorded transactions straight from Horizon, and <code>npm test</code> does the same from a clone. Live runs work again when the cost drops, so try again in a few minutes.</p>
        </div>
      ) : null}
      <div className="grid g2" style={{ alignItems: "start" }}>
        <section className="card" aria-labelledby="one">
          <span className="eyebrow">Option 1</span>
          <h2 id="one" style={{ fontSize: "1.5rem", margin: "8px 0 8px", letterSpacing: "-0.02em" }}>Live check on testnet</h2>
          <p className="muted" style={{ fontSize: "0.92rem" }}>Drydock deploys a new fleet, stages a known bad update and runs the multi-user check, all on Stellar testnet. It takes about 100 seconds, and the transactions are new every time.</p>
          <div style={{ marginTop: 18 }}>
            <button type="button" className="btn primary" onClick={() => void runLive()} disabled={busy || !srv.ready}>{busy ? <><span className="spinner-dot" /> Running</> : srv.ready ? "Run the live check" : "Waiting for the server…"}</button>
          </div>
          {busy || job ? (
            <div className="prog" aria-live="polite">
              {job?.status === "queued" ? <p className="muted" style={{ fontSize: "0.88rem", margin: "0 0 8px" }}>Other visitors are running checks right now. You are number {job.queuePosition ?? 1} in line. This starts by itself, and the page keeps waiting for you.</p> : null}
              {(job?.steps ?? []).map((st) => (
                <div key={st.id} className={`p ${st.status !== "pending" ? "on" : ""} ${st.status === "done" ? "done" : ""}`}>
                  <span className="ck">{st.status === "done" ? "✓" : st.status === "failed" ? "!" : st.status === "running" ? <span className="spinner-dot" style={{ width: 10, height: 10, borderWidth: 2 }} /> : ""}</span>
                  <span>{st.label}{st.tx ? <> · <ExplorerLink hash={st.tx} /></> : null}</span>
                  <span className="dim" style={{ fontSize: "0.72rem" }}>{st.ms ? `${(st.ms / 1000).toFixed(1)}s` : st.status === "running" ? "working" : ""}</span>
                </div>
              ))}
              {!job ? <div className="p on"><span className="ck"><span className="spinner-dot" style={{ width: 10, height: 10, borderWidth: 2 }} /></span><span>Starting the run on the server</span><span /></div> : null}
              <p className="dim" style={{ fontSize: "0.74rem" }}>Each step turns green when its transaction is confirmed on testnet{job ? ` · ${Math.round(job.elapsedMs / 1000)}s elapsed` : ""}.</p>
            </div>
          ) : null}
          {busy && !res ? <Loader label="Running the live check" /> : null}
          {res ? (
            <div className="stack" style={{ marginTop: 16 }}>
              <div className={`verdict ${res.multiActorResult.passed ? "ok" : "bad"}`}>
                {res.multiActorResult.passed ? null : <RejectedStamp tx={res.trojanRejectedTx} />}
                <div>
                  <b>{res.multiActorResult.passed ? "The bad update passed. That is unexpected." : "The bad update was rejected."}</b>
                  <div className="muted" style={{ fontSize: "0.86rem" }}>The naive check {res.naiveResult.passed ? "passed it" : "rejected it"}. The multi-user check {res.multiActorResult.passed ? "passed it" : `rejected it (code ${res.multiActorResult.failureCode})`}. Finished in {Math.round(res.elapsedMs / 1000)}s.</div>
                </div>
              </div>
              <dl className="kv">
                <dt>Candidate upload</dt><dd><ExplorerLink hash={res.txs.uploadCandidate} /></dd>
                <dt>Naive check</dt><dd><ExplorerLink hash={res.txs.naiveProbe} /></dd>
                <dt>Multi-user check</dt><dd><ExplorerLink hash={res.trojanRejectedTx} /></dd>
                <dt>{job?.steps.find((x) => x.id === "exit")?.label ?? "Owner exit"}</dt><dd>{res.ownerExitDuringTimelockTx ? <ExplorerLink hash={res.ownerExitDuringTimelockTx} /> : <span className="dim">not run</span>}</dd>
                <dt>Fleet manager</dt><dd><ExplorerLink hash={res.disposableManagers.multiActor} kind="contract" /></dd>
                <dt>Prod vault</dt><dd>{res.prodVaultId ? <ExplorerLink hash={res.prodVaultId} kind="contract" /> : <span className="dim">not deployed</span>}</dd>
                <dt>Test wallet</dt><dd><HashChip value={res.builtInTestWallet} /></dd>
                <dt>Funding</dt><dd>{res.fundingSource === "friendbot" ? "Friendbot (testnet)" : "Prefunded testnet reserve"}</dd>
              </dl>
            </div>
          ) : null}
        </section>

        <section className="card" aria-labelledby="two">
          <span className="eyebrow">Option 2</span>
          <h2 id="two" style={{ fontSize: "1.5rem", margin: "8px 0 8px", letterSpacing: "-0.02em" }}>Upload your own WASM</h2>
          <p className="muted" style={{ fontSize: "0.92rem" }}>Max 64 KiB, 3 per minute. Drydock deploys it on testnet, runs the naive check and the multi-user check on it, and reports whether it carries a signed-build attestation. It takes about 75 seconds.</p>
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
          {pBusy || pJob ? (
            <div className="prog" aria-live="polite">
              {(pJob?.steps ?? []).map((st) => (
                <div key={st.id} className={`p ${st.status !== "pending" ? "on" : ""} ${st.status === "done" ? "done" : ""}`}>
                  <span className="ck">{st.status === "done" ? "✓" : st.status === "failed" ? "!" : st.status === "running" ? <span className="spinner-dot" style={{ width: 10, height: 10, borderWidth: 2 }} /> : ""}</span>
                  <span>{st.label}{st.tx ? <> · <ExplorerLink hash={st.tx} /></> : null}</span>
                  <span className="dim" style={{ fontSize: "0.72rem" }}>{st.ms ? `${(st.ms / 1000).toFixed(1)}s` : st.status === "running" ? "working" : ""}</span>
                </div>
              ))}
              {!pJob ? <div className="p on"><span className="ck"><span className="spinner-dot" style={{ width: 10, height: 10, borderWidth: 2 }} /></span><span>Sending your file to the server</span><span /></div> : null}
              <p className="dim" style={{ fontSize: "0.74rem" }}>About 75 seconds. Each step turns green when its transaction is confirmed on testnet{pJob ? ` · ${Math.round(pJob.elapsedMs / 1000)}s elapsed` : ""}.</p>
            </div>
          ) : null}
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
