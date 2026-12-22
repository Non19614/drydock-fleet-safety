import { useEffect, useRef, useState } from "react";
import { CountUp, ExplorerLink, Mark, Pill, RejectedStamp, Reveal } from "../components";
import { Words } from "../boot";
import { CENSUS, DRYDOCK_STEPS, USUAL_SELF_TEST_STEPS } from "../data";
import { href } from "../router";
import { REPO_URL } from "../config";

const REJECT_TX = "fe1814d1c397d81306e9a83686e8e9426284ad4bd16e7fdd481cd4177a7eb735";

function AdaCard() {
  const [mode, setMode] = useState<"usual" | "drydock">("usual");
  const [drained, setDrained] = useState(false);
  useEffect(() => {
    setDrained(false);
    if (mode !== "usual") return;
    const id = window.setTimeout(() => setDrained(true), 1400);
    return () => window.clearTimeout(id);
  }, [mode]);
  return (
    <div className={`ada ${drained ? "drained" : ""}`} aria-live="polite">
      <div className="row spread" style={{ marginBottom: 18 }}>
        <Pill tone="neutral">Ada · illustration</Pill>
        <div className="row" style={{ gap: 6 }} role="group" aria-label="Choose a checker">
          <button type="button" className={`btn sm ${mode === "usual" ? "coral" : ""}`} onClick={() => setMode("usual")} aria-pressed={mode === "usual"}>Usual self-test</button>
          <button type="button" className={`btn sm ${mode === "drydock" ? "primary" : ""}`} onClick={() => setMode("drydock")} aria-pressed={mode === "drydock"}>Drydock</button>
        </div>
      </div>
      <div className="label">Ada's balance in the app</div>
      <div className="bal">{drained ? "0.00" : "2.50"} <span style={{ fontSize: "1.2rem" }}>XLM</span></div>
      <div className="bar"><i /></div>
      <p className="muted" style={{ marginTop: 18, fontSize: "0.92rem", minHeight: 66 }}>
        {mode === "usual"
          ? drained
            ? "The app tested its own update as the app. It passed. Then it moved Ada's money to the manager."
            : "The app is testing its update as itself…"
          : "Drydock tested the same update as an ordinary user. The money did not arrive, so the update was rejected. Ada can still withdraw."}
      </p>
      {mode === "drydock" ? <div style={{ marginTop: 6 }}><RejectedStamp tx={REJECT_TX} /></div> : null}
    </div>
  );
}

function Lane({ kind, step }: { kind: "bad" | "good"; step: number }) {
  const steps = kind === "bad" ? USUAL_SELF_TEST_STEPS : DRYDOCK_STEPS;
  const bal = step <= 0 ? "2.50 XLM" : steps[Math.min(step, 4) - 1]?.balanceXlm ?? "2.50 XLM";
  const hit = kind === "bad" ? step >= 3 : step >= 2;
  return (
    <div className={`lane ${kind} ${hit ? "hit" : ""}`}>
      <div className="row spread">
        <h3>{kind === "bad" ? "The usual self-test" : "Drydock"}</h3>
        <Pill tone={kind === "bad" ? "coral" : "green"}>{kind === "bad" ? "Admin checks itself" : "Ordinary user checks"}</Pill>
      </div>
      <div className="bal-row">
        <span className="muted">Ada's balance</span>
        <b style={{ color: bal.startsWith("0.00") ? "var(--coral)" : "var(--sand)" }}>{bal}</b>
      </div>
      <div className="stamp-slot">{kind === "good" && step >= 2 ? <RejectedStamp tx={REJECT_TX} /> : kind === "bad" && step >= 4 ? <Pill tone="coral">Funds gone</Pill> : null}</div>
      {steps.map((st, i) => (
        <div key={st.title} className={`step ${step > i ? "on" : ""}`}>
          <span className={`n ${st.status === "danger" ? "danger" : st.status === "safe" ? "safe" : ""}`}>{i + 1}</span>
          <div>
            <div className="t">{st.title.replace(/^\d\.\s*/, "")}</div>
            <div className="d">{st.detail} <ExplorerLink hash={st.tx} /></div>
          </div>
        </div>
      ))}
    </div>
  );
}

export function Landing() {
  const [step, setStep] = useState(4);
  const [playing, setPlaying] = useState(false);
  const started = useRef(false);
  const secRef = useRef<HTMLElement>(null);
  const timers = useRef<number[]>([]);

  const play = () => {
    timers.current.forEach((t) => window.clearTimeout(t));
    setPlaying(true);
    setStep(0);
    [1, 2, 3, 4].forEach((n) => timers.current.push(window.setTimeout(() => { setStep(n); if (n === 4) setPlaying(false); }, 500 + n * 900)));
  };
  useEffect(() => {
    const el = secRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((es) => {
      if (es.some((e) => e.isIntersecting) && !started.current) {
        started.current = true;
        play();
        io.disconnect();
      }
    }, { threshold: 0.35 });
    io.observe(el);
    return () => { io.disconnect(); timers.current.forEach((t) => window.clearTimeout(t)); };
  }, []);

  return (
    <div className="lp">
      <header className="lp-bar">
        <div className="in">
          <a className="brand" href={href("/")}><Mark /> Drydock</a>
          <nav aria-label="Site">
            <a className="nl" href="#why">Why</a>
            <a className="nl" href="#replay">Replay</a>
            <a className="nl" href={href("/judge")}>Judges</a>
            <a className="nl" href={href("/limits")}>Limits</a>
            <a className="btn sm primary" href={href("/app/probe")}>Open the app</a>
          </nav>
        </div>
      </header>

      <div className="wrap">
        <section className="hero">
          <div className="page-enter">
            <Pill tone="green" live>Stellar testnet · Protocol 30</Pill>
            <h1 style={{ marginTop: 18 }}><Words text="Test the update as a user. Then wait." em={["as", "a", "user"]} /></h1>
            <p className="lede">Before an app update can touch your money, Drydock tests it as an ordinary user and holds it for a delay. During the delay you can walk out with your funds. It does this for a whole fleet of Soroban contracts at once.</p>
            <div className="row cta">
              <a className="btn primary" href={href("/app/probe")}>Open the app</a>
              <a className="btn ghost" href="#replay">Watch the replay</a>
            </div>
            <p className="hero-note">Ada is an illustration, not a real user. The transactions behind the replay are real and on testnet.</p>
          </div>
          <AdaCard />
        </section>

        <section className="section" id="why">
          <Reveal><span className="eyebrow">The gap</span></Reveal>
          <Reveal delay={60}><h2 style={{ marginTop: 10 }}>The check was run by the app, as the app.</h2></Reveal>
          <Reveal delay={120}><p className="lede">A bad update can behave perfectly for the app that tests it and badly for everyone else. CAP-0085 lets one Stellar transaction switch a whole fleet of contracts to new code, so one bad pointer reaches every user.</p></Reveal>
          <div className="how">
            {[
              ["1", "A test as a real user", "A second account that is not the admin deposits and withdraws real tokens through the candidate, twice. If the books come out wrong, it is rejected."],
              ["2", "A wait, with a door", "A passing update still waits. During the wait owners can withdraw under the old code, even while the manager is paused."],
              ["3", "Guardians and a signed build", "Three of five post-quantum guardians can veto. The candidate must also carry a GitHub build attestation from the pinned repo."],
            ].map(([n, t, d], i) => (
              <Reveal key={n} delay={i * 80}>
                <div className="tile" style={{ height: "100%" }}><span className="ico">{n}</span><h4>{t}</h4><p>{d}</p></div>
              </Reveal>
            ))}
          </div>
        </section>

        <section className="section" id="replay" ref={secRef}>
          <Reveal><span className="eyebrow">Replay of recorded testnet transactions</span></Reveal>
          <Reveal delay={60}><h2 style={{ marginTop: 10 }}>The same bad update, two checkers.</h2></Reveal>
          <div className="lanes">
            <Lane kind="bad" step={step} />
            <Lane kind="good" step={step} />
          </div>
          <div className="replay-bar">
            <button type="button" className="btn" onClick={play} disabled={playing}>{playing ? "Playing…" : "Replay"}</button>
            <span className="cap">Every step links to its transaction on Stellar Expert. Nothing here is simulated.</span>
          </div>
        </section>

        <section className="section">
          <Reveal><span className="eyebrow">By the numbers</span></Reveal>
          <div className="numbers">
            <Reveal><div className="num"><b className="green"><CountUp to={2.5} decimals={1} /> XLM</b><span>kept by Ada with Drydock. The usual self-test lost all of it.</span></div></Reveal>
            <Reveal delay={60}><div className="num"><b>50<span className="dim"> / 50</span></b><span>fleet members upgraded v1 to v2 in one transaction, after the gates.</span></div></Reveal>
            <Reveal delay={120}><div className="num"><b><CountUp to={CENSUS.upgradeableHashes} /><span className="dim"> / 50</span></b><span>top mainnet contract codes can replace their own code ({CENSUS.upgradeableInstances.toLocaleString()} instances).</span></div></Reveal>
            <Reveal delay={180}><div className="num"><b><CountUp to={12} /><span className="dim"> / 15</span></b><span>frozen holdout bad updates caught. The 3 misses are listed.</span></div></Reveal>
          </div>
        </section>

        <Reveal>
          <div className="cta-card">
            <div>
              <h2>Try it, break it, check it on-chain.</h2>
              <p style={{ marginTop: 10, opacity: 0.8 }}>Upload a WASM, run the one-minute live check, or open the judge guide.</p>
            </div>
            <div className="row">
              <a className="btn" href={href("/app/probe")}>Open the app</a>
              <a className="btn" style={{ background: "transparent", color: "#002d1d", boxShadow: "inset 0 0 0 2px #002d1d" }} href={href("/judge")}>Judge guide</a>
            </div>
          </div>
        </Reveal>
      </div>

      <footer className="foot">
        <div className="wrap">
          <span>Drydock · built by Odun for Stellar Hacks: Full Orbit · testnet only, unaudited</span>
          <span><a href={REPO_URL} target="_blank" rel="noopener noreferrer">Source on GitHub</a></span>
        </div>
      </footer>
    </div>
  );
}
