import { useEffect, useState } from "react";
import type {
  ApiErrorResponse,
  HealthResponse,
  ProbeResponse,
  TryOneMinuteResponse,
} from "../shared/types";
import { API_BASE, MAX_WASM_BYTES, REPO_BLOB, REPO_URL } from "./config";
import {
  CURRENT_DEPLOYMENTS,
  DRYDOCK_STEPS,
  LIMITS_ITEMS,
  TIMELOCK_RECORDED,
  USUAL_SELF_TEST_STEPS,
} from "./data";
import { ExplorerLink, Pill, ProofBytes, RejectedStamp, shortHash } from "./components";

type ServerState = "checking" | "online" | "waking" | "offline";

export function App() {
  // Replay state for Section 2 (0..4)
  const [replayStep, setReplayStep] = useState<number>(4);
  const [isReplaying, setIsReplaying] = useState<boolean>(false);

  // Server health / cold-start / offline state
  const [serverState, setServerState] = useState<ServerState>(() =>
    typeof navigator !== "undefined" && !navigator.onLine ? "offline" : "checking"
  );
  const [serverNote, setServerNote] = useState<string>("Checking Testnet probe server…");

  // Live 1-minute check state
  const [oneMinBusy, setOneMinBusy] = useState<boolean>(false);
  const [oneMinResult, setOneMinResult] = useState<TryOneMinuteResponse | null>(null);
  const [oneMinError, setOneMinError] = useState<string | null>(null);

  // Live WASM upload probe state
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [probeBusy, setProbeBusy] = useState<boolean>(false);
  const [probeResult, setProbeResult] = useState<ProbeResponse | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);

  // Timelock countdown demo state (Section 4)
  const [timelockLeft, setTimelockLeft] = useState<number>(20);
  const [timelockRunning, setTimelockRunning] = useState<boolean>(false);
  const [exitedDuringTimelock, setExitedDuringTimelock] = useState<boolean>(false);
  const [vetoedByGuardians, setVetoedByGuardians] = useState<boolean>(false);

  useEffect(() => {
    const onOffline = () => {
      setServerState("offline");
      setServerNote("Offline — recorded Testnet proofs remain verifiable on-chain.");
    };
    const onOnline = () => {
      void checkHealth();
    };
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    void checkHealth();
    return () => {
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
    };
  }, []);

  async function checkHealth(): Promise<void> {
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setServerState("offline");
      setServerNote("Offline — recorded Testnet proofs remain verifiable on-chain.");
      return;
    }
    setServerState("checking");
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), 8000);
    try {
      const r = await fetch(`${API_BASE}/api/health`, { signal: ctrl.signal });
      window.clearTimeout(timer);
      if (r.ok) {
        const data = (await r.json()) as HealthResponse;
        setServerState("online");
        setServerNote(
          `Probe API online (${data.fundingMode === "prefunded_reserve" ? "reserve" : "Friendbot"} · queue ${data.queueDepth})`
        );
      } else {
        setServerState("waking");
        setServerNote("Server waking, retry in a minute.");
      }
    } catch {
      window.clearTimeout(timer);
      setServerState("waking");
      setServerNote("Server waking, retry in a minute.");
    }
  }

  function startReplay(): void {
    setIsReplaying(true);
    setReplayStep(1);
    window.setTimeout(() => setReplayStep(2), 650);
    window.setTimeout(() => setReplayStep(3), 1300);
    window.setTimeout(() => {
      setReplayStep(4);
      setIsReplaying(false);
    }, 1950);
  }

  async function runOneMinuteLive(): Promise<void> {
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setOneMinError("You appear to be offline. Reconnect to run the live Testnet check.");
      return;
    }
    setOneMinBusy(true);
    setOneMinError(null);
    setOneMinResult(null);
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), 45_000);
    try {
      const r = await fetch(`${API_BASE}/api/try-one-minute`, { method: "POST", signal: ctrl.signal });
      window.clearTimeout(timer);
      if (r.status === 429) {
        const retryAfter = r.headers.get("Retry-After") || "60";
        setOneMinError(`Rate limit reached (1/min per IP, 1 concurrent). Retry in ${retryAfter}s.`);
        return;
      }
      if (r.status >= 500) {
        setServerState("waking");
        setOneMinError("Server waking, retry in a minute.");
        return;
      }
      const data = (await r.json()) as TryOneMinuteResponse | ApiErrorResponse;
      if (!r.ok || !("ok" in data) || !data.ok) {
        setOneMinError(("error" in data && data.error) || `Request failed (HTTP ${r.status})`);
        return;
      }
      setServerState("online");
      setOneMinResult(data);
    } catch {
      window.clearTimeout(timer);
      setServerState("waking");
      setOneMinError("Server waking, retry in a minute.");
    } finally {
      setOneMinBusy(false);
    }
  }

  async function runWasmProbe(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!selectedFile) {
      setProbeError("Choose a .wasm file first (max 64 KiB).");
      return;
    }
    if (selectedFile.size > MAX_WASM_BYTES) {
      setProbeError(`File is ${selectedFile.size} bytes — exceeds the 64 KiB (${MAX_WASM_BYTES} B) cap.`);
      return;
    }
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setProbeError("You appear to be offline. Reconnect to upload to the live Testnet probe API.");
      return;
    }
    setProbeBusy(true);
    setProbeError(null);
    setProbeResult(null);
    try {
      const buf = await selectedFile.arrayBuffer();
      const r = await fetch(`${API_BASE}/api/probe`, {
        method: "POST",
        headers: { "Content-Type": "application/wasm" },
        body: buf,
      });
      if (r.status === 413) {
        setProbeError("Rejected (HTTP 413): WASM exceeds 64 KiB server cap.");
        return;
      }
      if (r.status === 429) {
        setProbeError("Rate limit reached (HTTP 429, max 3 probes/min). Retry in 60s.");
        return;
      }
      if (r.status === 503 || r.status >= 500) {
        setServerState("waking");
        setProbeError("Server waking or busy, retry in a minute.");
        return;
      }
      const data = (await r.json()) as ProbeResponse | ApiErrorResponse;
      if (!r.ok || "error" in data) {
        setProbeError(("error" in data && data.error) || `Probe failed (HTTP ${r.status})`);
        return;
      }
      setServerState("online");
      setProbeResult(data);
    } catch {
      setServerState("waking");
      setProbeError("Server waking, retry in a minute.");
    } finally {
      setProbeBusy(false);
    }
  }

  useEffect(() => {
    if (!timelockRunning || timelockLeft <= 0 || vetoedByGuardians) return;
    const id = window.setInterval(() => {
      setTimelockLeft((prev) => {
        if (prev <= 1) {
          setTimelockRunning(false);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [timelockRunning, timelockLeft, vetoedByGuardians]);

  const usualBalance = USUAL_SELF_TEST_STEPS[Math.max(0, replayStep - 1)]?.balanceXlm ?? "2.50 XLM";
  const drydockBalance = DRYDOCK_STEPS[Math.max(0, replayStep - 1)]?.balanceXlm ?? "2.50 XLM";

  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>

      <header className="topbar">
        <div className="topbar-inner">
          <a className="brand" href="#ada">
            <span>Drydock</span>
            <Pill tone="green">Testnet Only</Pill>
          </a>
          <nav className="nav-links" aria-label="Page sections">
            <a href="#lanes">Replay</a>
            <a href="#live-probe">Live Probe</a>
            <a href="#timelock">Timelock Exit</a>
            <a href="#limits">Limits</a>
            <a href="#deployments">Deployments</a>
          </nav>
        </div>
      </header>

      <main id="main" className="wrap">
        {/* SECTION 1: ADA STORY + HEADLINE */}
        <section id="ada" className="section card" aria-labelledby="hero-heading">
          <p className="eyebrow">Stellar Testnet · CAP-0085 Fleet Upgrade Guard</p>
          <h1 id="hero-heading">
            Ada keeps her 2.50 XLM when a bad fleet upgrade tries to drain every vault at once.
          </h1>
          <p className="lede">
            CAP-0085 lets one transaction upgrade an entire fleet of Soroban vaults together. When a malicious update (
            <a href={`${REPO_BLOB}contracts/vault-v2-trojan/src/lib.rs`} target="_blank" rel="noopener noreferrer">
              v2_trojan.wasm
            </a>
            ) is tested by a usual admin self-probe, it passes and drains Ada&apos;s{" "}
            <ExplorerLink hash="3999c9e3ddda2e14560c77dc8a4caa7194767a51aae23617d1c946fdfa037463" label="2.50 XLM" />.
            Drydock runs an independent multi-user check, rejects the update on-chain (
            <ExplorerLink hash="fe1814d1c397d81306e9a83686e8e9426284ad4bd16e7fdd481cd4177a7eb735" label="code = 4" />
            ), and enforces a timelock, permissionless exit, 3-of-5 ML-DSA-44 guardian veto, and SEP-55 build attestation.
          </p>
          <div className="stats-grid">
            <div className="tile">
              <div className="stat-val" style={{ color: "var(--green)" }}>
                2.50 XLM kept
              </div>
              <div className="stat-label">
                vs. 0.00 XLM under usual self-test (
                <a href={`${REPO_BLOB}m0-proof.json`} target="_blank" rel="noopener noreferrer">
                  m0-proof.json
                </a>
                )
              </div>
            </div>
            <div className="tile">
              <div className="stat-val">6,268 stroops</div>
              <div className="stat-label">
                1-tx gated promote of 50 vaults vs.{" "}
                <a href={`${REPO_BLOB}e2e-factory-50-upgrade-proof.json`} target="_blank" rel="noopener noreferrer">
                  197,300 stroops
                </a>{" "}
                standalone (31.48×)
              </div>
            </div>
            <div className="tile">
              <div className="stat-val">255 / 266</div>
              <div className="stat-label">
                95.9% viable mutants killed across 6 crates (
                <a href={`${REPO_BLOB}JUDGES.md`} target="_blank" rel="noopener noreferrer">
                  JUDGES.md
                </a>
                )
              </div>
            </div>
            <div className="tile">
              <div className="stat-val">35 / 50</div>
              <div className="stat-label">
                top Mainnet hashes with upgrade hooks (
                <a href={`${REPO_BLOB}PROBLEM.md`} target="_blank" rel="noopener noreferrer">
                  PROBLEM.md
                </a>
                )
              </div>
            </div>
          </div>
        </section>

        {/* SECTION 2: TWO LANES SIDE BY SIDE */}
        <section id="lanes" className="section card" aria-labelledby="lanes-heading">
          <div className="lane-head">
            <div>
              <p className="eyebrow">Replay of recorded Stellar Testnet transactions</p>
              <h2 id="lanes-heading">Same bad update. Two checkers.</h2>
            </div>
            <div className="actions">
              <button type="button" className="btn" onClick={startReplay} disabled={isReplaying}>
                {isReplaying ? "Replaying…" : "Replay recorded txs"}
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={() => void runOneMinuteLive()}
                disabled={oneMinBusy}
              >
                {oneMinBusy ? "Running on Testnet…" : "Run it now (live API)"}
              </button>
            </div>
          </div>

          <div className="lanes">
            {/* LEFT LANE: USUAL SELF-TEST */}
            <article className="tile danger" aria-label="Usual admin self-test lane">
              <div className="lane-head">
                <h3>Usual self-test</h3>
                <Pill tone="coral">Drained</Pill>
              </div>
              <div className="balance-box">
                <span>Ada&apos;s vault balance</span>
                <span className={`balance-val ${replayStep >= 4 ? "lost" : ""}`}>{usualBalance}</span>
              </div>
              <ol className="step-list">
                {USUAL_SELF_TEST_STEPS.map((step, i) => {
                  const active = replayStep >= i + 1;
                  return (
                    <li key={step.title} className={`step-item ${active ? `active ${step.status}` : ""}`}>
                      <div className="step-title">{step.title}</div>
                      <p className="step-detail">{step.detail}</p>
                      <ExplorerLink hash={step.tx} />
                    </li>
                  );
                })}
              </ol>
            </article>

            {/* RIGHT LANE: DRYDOCK */}
            <article className="tile safe" aria-label="Drydock multi-actor checker lane">
              <div className="lane-head">
                <h3>Drydock</h3>
                <Pill tone="green">Funds kept</Pill>
              </div>
              <div className="balance-box">
                <span>Ada&apos;s vault balance</span>
                <span className="balance-val kept">{drydockBalance}</span>
              </div>
              <ol className="step-list">
                {DRYDOCK_STEPS.map((step, i) => {
                  const active = replayStep >= i + 1;
                  return (
                    <li key={step.title} className={`step-item ${active ? `active ${step.status}` : ""}`}>
                      <div className="step-title">{step.title}</div>
                      <p className="step-detail">{step.detail}</p>
                      <ExplorerLink hash={step.tx} />
                    </li>
                  );
                })}
              </ol>
              {replayStep >= 2 ? (
                <div className="stamp-wrap">
                  <RejectedStamp tx="fe1814d1c397d81306e9a83686e8e9426284ad4bd16e7fdd481cd4177a7eb735" />
                  <span style={{ fontSize: "0.84rem", color: "var(--muted)" }}>
                    Production stayed on <code className="mono">v1</code>.
                  </span>
                </div>
              ) : null}
            </article>
          </div>
        </section>

        {/* SECTION 3: ONE-MINUTE LIVE PROBE PANEL */}
        <section id="live-probe" className="section card" aria-labelledby="probe-heading">
          <div className="lane-head">
            <div>
              <p className="eyebrow">Live Stellar Testnet Probe API</p>
              <h2 id="probe-heading">Try it live in one minute</h2>
            </div>
            <Pill
              tone={
                serverState === "online"
                  ? "green"
                  : serverState === "offline"
                  ? "coral"
                  : "amber"
              }
            >
              {serverNote}
            </Pill>
          </div>
          <p className="lede">
            Endpoint: <code className="mono">{API_BASE}</code>. Rate limits: 1/min per IP on the 1-minute check (1
            concurrent) and 3/min per IP + 64 KiB cap on WASM uploads.
          </p>

          <div className="probe-grid">
            <div className="tile">
              <h3>1-minute built-in test wallet check</h3>
              <p className="step-detail">
                Funds a disposable Friendbot Testnet keypair on the server (secret discarded immediately) and verifies
                both the trojan rejection tx and the timelock exit tx directly on Soroban Testnet RPC.
              </p>
              <div className="actions">
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => void runOneMinuteLive()}
                  disabled={oneMinBusy}
                >
                  {oneMinBusy ? "Funding & verifying…" : "Run 1-minute check"}
                </button>
                <button type="button" className="btn small" onClick={() => void checkHealth()}>
                  Recheck server
                </button>
              </div>
              {oneMinError ? (
                <div className="alert error" role="alert">
                  {oneMinError}
                </div>
              ) : null}
              {oneMinResult ? (
                <div className="alert ok" role="status">
                  <div>
                    <strong>Testnet wallet funded:</strong>{" "}
                    <code className="mono">{shortHash(oneMinResult.builtInTestWallet, 10, 6)}</code> (
                    {oneMinResult.friendbotFunded ? "Friendbot OK" : "Friendbot rate-limited"})
                  </div>
                  <div>
                    Trojan rejected ({oneMinResult.trojanRejectedStatus}):{" "}
                    <ExplorerLink hash={oneMinResult.trojanRejectedTx} />
                  </div>
                  {oneMinResult.ownerExitDuringTimelockTx ? (
                    <div>
                      Owner exit during timelock ({oneMinResult.ownerExitStatus}):{" "}
                      <ExplorerLink hash={oneMinResult.ownerExitDuringTimelockTx} />
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>

            <form className="tile" onSubmit={(e) => void runWasmProbe(e)}>
              <h3>Upload a candidate .wasm (max 64 KiB)</h3>
              <p className="step-detail">
                Deploys a fresh disposable Naive + Multi-Actor fleet on Stellar Testnet, stages your binary on both,
                checks GitHub SEP-55 attestations, and returns real Testnet tx hashes.
              </p>
              <label htmlFor="wasm-upload" className="sr-only">
                Select a Soroban WASM file up to 64 kilobytes
              </label>
              <input
                id="wasm-upload"
                type="file"
                accept=".wasm,application/wasm"
                className="file-input"
                onChange={(e) => {
                  setProbeError(null);
                  setSelectedFile(e.target.files?.[0] ?? null);
                }}
              />
              <button type="submit" className="btn" disabled={probeBusy}>
                {probeBusy ? "Deploying disposable fleet (~45s)…" : "Probe WASM on Testnet"}
              </button>
              {probeError ? (
                <div className="alert error" role="alert">
                  {probeError}
                </div>
              ) : null}
              {probeResult ? (
                <div className="alert ok" role="status">
                  <div>
                    <strong>Verdict:</strong> <code className="mono">{probeResult.verdict}</code> (
                    {probeResult.bytes} B)
                  </div>
                  <div>
                    Naive probe: {probeResult.liveProbe.naiveResult.passed ? "PASSED" : "REJECTED"} ·{" "}
                    <ExplorerLink hash={probeResult.liveProbe.txs.naiveProbe} />
                  </div>
                  <div>
                    Drydock probe: {probeResult.liveProbe.multiActorResult.passed ? "PASSED" : "REJECTED"} (code=
                    {probeResult.liveProbe.multiActorResult.failureCode}) ·{" "}
                    <ExplorerLink hash={probeResult.liveProbe.txs.multiProbe} />
                  </div>
                </div>
              ) : null}
            </form>
          </div>
        </section>

        {/* SECTION 4: TIMELOCK COUNTDOWN + EXIT DEMO */}
        <section id="timelock" className="section card" aria-labelledby="timelock-heading">
          <p className="eyebrow">When a time-bomb passes pre-checks</p>
          <h2 id="timelock-heading">Timelock countdown, permissionless exit &amp; guardian veto</h2>
          <p className="lede">
            A time-bomb (<a href={`${REPO_BLOB}JUDGES.md`}>T9</a>) behaves honestly during the canary window. Drydock
            arms a mandatory timelock (early promotion fails with <code className="mono">Error #8</code>) so Ada can
            withdraw under unchanged <code className="mono">v1</code>, or a 3-of-5 ML-DSA-44 guardian quorum can veto
            and pause the fleet.
          </p>

          <div className="tile">
            <div className="lane-head">
              <div>
                <strong>Timelock window:</strong>{" "}
                <span className="mono" aria-live="polite">
                  {vetoedByGuardians
                    ? "PAUSED BY 3-OF-5 GUARDIAN VETO"
                    : timelockLeft > 0
                    ? `${timelockLeft}s remaining (early promote rejected #8)`
                    : "Window elapsed — upgrade eligible if SEP-55 attested"}
                </span>
              </div>
              <Pill tone={exitedDuringTimelock || vetoedByGuardians ? "green" : "amber"}>
                {exitedDuringTimelock
                  ? "Ada exited 2.50 XLM under v1"
                  : vetoedByGuardians
                  ? "Fleet paused — Ada can still exit"
                  : "PendingPromotion"}
              </Pill>
            </div>
            <div className="progress-track" aria-hidden="true">
              <div className="progress-fill" style={{ width: `${((20 - timelockLeft) / 20) * 100}%` }} />
            </div>
            <div className="actions">
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setTimelockLeft(20);
                  setExitedDuringTimelock(false);
                  setVetoedByGuardians(false);
                  setTimelockRunning(true);
                }}
              >
                Start 20s demo countdown
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={() => setExitedDuringTimelock(true)}
              >
                Exit 2.50 XLM under v1
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setVetoedByGuardians(true);
                  setTimelockRunning(false);
                }}
              >
                Trigger 3-of-5 ML-DSA-44 veto
              </button>
            </div>
            <div style={{ marginTop: 14, display: "grid", gap: 6, fontSize: "0.86rem", color: "var(--muted)" }}>
              <div>
                Recorded exit during pending timelock (2.50 XLM):{" "}
                <ExplorerLink hash={TIMELOCK_RECORDED.exitDuringTimelockTx} />
              </div>
              <div>
                Recorded 3-of-5 ML-DSA-44 guardian veto (1.728% CPU, 31,343 stroops):{" "}
                <ExplorerLink hash={TIMELOCK_RECORDED.guardianVetoPauseTx} />
              </div>
              <div>
                Recorded exit while manager paused (2.50 XLM):{" "}
                <ExplorerLink hash={TIMELOCK_RECORDED.exitWhilePausedTx} />
              </div>
            </div>
          </div>
        </section>

        {/* SECTION 5: LIMITS BOX */}
        <section id="limits" className="section card" aria-labelledby="limits-heading">
          <p className="eyebrow">Honest boundaries</p>
          <h2 id="limits-heading">What this cannot catch &amp; explicit assumptions</h2>
          <p className="lede">
            No canary catches every malicious upgrade. Full miss tables, blind-agent evaluations, and incident notes (
            <a href={`${REPO_BLOB}LIMITS.md`} target="_blank" rel="noopener noreferrer">
              INC-01 through INC-04
            </a>
            ) are kept public in the repository.
          </p>
          <div className="limits-list">
            {LIMITS_ITEMS.map((item) => (
              <div key={item.label} className="tile">
                <h3>
                  <a href={item.href} target="_blank" rel="noopener noreferrer">
                    {item.label}
                  </a>
                </h3>
                <p className="step-detail" style={{ margin: 0 }}>
                  {item.body}
                </p>
              </div>
            ))}
          </div>
        </section>

        {/* SECTION 6: CURRENT DEPLOYMENTS TABLE */}
        <section id="deployments" className="section card" aria-labelledby="deployments-heading">
          <p className="eyebrow">Canonical CI-Built Ubuntu WASMs · Stellar Testnet (Protocol 30)</p>
          <h2 id="deployments-heading">Current deployments &amp; verified attestations</h2>
          <p className="lede">
            Every contract below is verified on CI against live Testnet bytecode (
            <a href={`${REPO_BLOB}scripts/check-deployed-equals-built.cjs`} target="_blank" rel="noopener noreferrer">
              check-deployed-equals-built.cjs
            </a>
            ) and attested via GitHub SLSA v1 provenance. 50-member gated promote tx:{" "}
            <ExplorerLink hash={TIMELOCK_RECORDED.promote50MembersTx} />.
          </p>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Contract</th>
                  <th>Testnet Contract ID</th>
                  <th>Canonical WASM SHA-256</th>
                  <th>Proof &amp; Attestation</th>
                </tr>
              </thead>
              <tbody>
                {CURRENT_DEPLOYMENTS.map((row) => (
                  <tr key={row.contract}>
                    <td>
                      <strong>{row.contract}</strong>
                      <div style={{ fontSize: "0.8rem", color: "var(--muted)", marginTop: 2 }}>{row.role}</div>
                    </td>
                    <td>
                      {row.contractId ? (
                        <ExplorerLink hash={row.contractId} kind="contract" />
                      ) : (
                        <span style={{ color: "var(--muted)" }}>WASM uploaded</span>
                      )}
                    </td>
                    <td>
                      <ProofBytes value={row.wasmSha256} />
                    </td>
                    <td>
                      <div style={{ display: "grid", gap: 4 }}>
                        <a href={`${REPO_BLOB}${row.proofFile}`} target="_blank" rel="noopener noreferrer">
                          {row.proofFile}
                        </a>
                        <a href={row.attestationUrl} target="_blank" rel="noopener noreferrer">
                          SEP-55 Verified ↗
                        </a>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </main>

      <footer className="wrap footer">
        <span>Drydock · Stellar Testnet only (Mainnet is not deployed; roadmap only).</span>
        <span className="actions">
          <a href={REPO_URL} target="_blank" rel="noopener noreferrer">
            GitHub Repository
          </a>
          <a href={`${REPO_BLOB}JUDGES.md`} target="_blank" rel="noopener noreferrer">
            JUDGES.md
          </a>
          <a href={`${REPO_BLOB}LIMITS.md`} target="_blank" rel="noopener noreferrer">
            LIMITS.md
          </a>
        </span>
      </footer>
    </>
  );
}
