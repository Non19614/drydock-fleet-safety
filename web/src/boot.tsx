import { Fragment, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { markBootSeen, startServerCheck, useServerSnap } from "./serverState";
import { href } from "./router";

/** The Drydock mark, same artwork as <Mark />, drawing itself: waterline, dock posts, hull settling, then a seal ring. */
export function MarkLoader({ size = 84 }: { size?: number }) {
  return (
    <span className="mloader" style={{ width: size, height: size }} role="img" aria-label="Drydock is starting">
      <span className="mring r1" aria-hidden />
      <span className="mring r2" aria-hidden />
      <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden>
        <rect className="mbase" width="32" height="32" rx="10" fill="#0b2a1e" />
        <path className="mdock" d="M5 25h22M8 25V17M24 25V17" stroke="#00ec97" strokeWidth="2" strokeLinecap="round" />
        <path className="mwater" d="M6 14h20" stroke="#00ec97" strokeWidth="2" strokeLinecap="round" />
        <path className="mhull" d="M9 14l2 7h10l2-7" fill="#00ec97" />
      </svg>
    </span>
  );
}

const mmss = (s: number): string => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;

function useElapsed(since: number, running: boolean): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!running) return;
    const tick = () => setN(Math.max(0, Math.round((Date.now() - since) / 1000)));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [since, running]);
  return n;
}

/** Shows while the free-tier API wakes up. variant "float" is a corner card on every page; "inline" is the large panel on the Try-it page. */
export function BootCard({ variant = "float", withNav = false }: { variant?: "float" | "inline"; withNav?: boolean }) {
  const s = useServerSnap();
  const [slow, setSlow] = useState(false);
  const [min, setMin] = useState(false);
  const [done, setDone] = useState(false);
  const active = s.phase === "waking" || s.phase === "stalled" || (s.phase === "checking" && slow);
  const elapsed = useElapsed(s.since, s.phase === "checking" || s.phase === "waking");

  // Only show the card if the first answer is slow: a warm server never shows it.
  useEffect(() => {
    if (s.phase !== "checking") return;
    setSlow(false);
    const id = window.setTimeout(() => setSlow(true), 1200);
    return () => window.clearTimeout(id);
  }, [s.phase, s.since]);

  useEffect(() => {
    if (active) markBootSeen();
  }, [active]);

  useEffect(() => {
    if (s.phase === "online" && s.sawBoot) {
      setDone(false);
      const id = window.setTimeout(() => setDone(true), 3600);
      return () => window.clearTimeout(id);
    }
    setDone(false);
  }, [s.phase, s.sawBoot]);

  const showSuccess = s.phase === "online" && s.sawBoot && !done;
  const showAny = active || showSuccess || (variant === "inline" && s.phase !== "online" && s.phase !== "offline");
  if (!showAny) return null;

  const cls = `boot ${variant} ${withNav ? "with-nav" : ""} ${showSuccess ? "ok" : ""} ${s.phase === "stalled" ? "stalled" : ""}`;

  if (variant === "float" && min && !showSuccess) {
    return (
      <button type="button" className={`boot-mini ${withNav ? "with-nav" : ""}`} onClick={() => setMin(false)} aria-label="Show server start-up details">
        <MarkLoader size={22} />
        <span>Server waking · {mmss(elapsed)}</span>
      </button>
    );
  }

  const lines = s.log.slice(-5);
  let title: string;
  let body: ReactNode;
  if (showSuccess) {
    title = "Server is online";
    body = <>Ready after about {s.wokeIn ?? 1}s. The live checks now work.</>;
  } else if (s.phase === "stalled") {
    title = "Taking longer than usual";
    body = <>The free server can be slow after a long sleep. Everything recorded still works without it.</>;
  } else {
    title = "Starting the probe server";
    body = <>Free hosting puts it to sleep when nobody uses it. Waking it takes about a minute. The replay, the numbers and the judge guide work without it.</>;
  }

  return (
    <aside className={cls} role="status" aria-live="polite" aria-label="Probe server start-up">
      <div className="boot-top">
        {showSuccess ? (
          <span className="boot-check" aria-hidden>
            <svg viewBox="0 0 32 32" width="48" height="48" fill="none"><circle cx="16" cy="16" r="15" fill="#00ec97" /><path className="tick" d="M9 16.5l4.5 4.5L23 11.5" stroke="#002d1d" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </span>
        ) : (
          <MarkLoader size={variant === "inline" ? 84 : 64} />
        )}
        <div className="boot-text">
          <div className="row spread" style={{ gap: 8, flexWrap: "nowrap" }}>
            <h3>{title}</h3>
            {variant === "float" && !showSuccess ? (
              <button type="button" className="boot-x" onClick={() => setMin(true)} aria-label="Minimise">–</button>
            ) : null}
          </div>
          <p>{body}</p>
        </div>
      </div>
      {!showSuccess ? (
        <>
          <div className="boot-bar" aria-hidden><i /></div>
          <div className="boot-meta">
            <span className="mono">{mmss(elapsed)}</span>
            <span className="dim">attempt {Math.max(1, s.attempts)}</span>
          </div>
        </>
      ) : null}
      <ol className="boot-log" aria-label="Start-up log">
        {lines.map((l, i) => (
          <li key={`${l.at}-${i}-${l.text}`} className={l.ok ? "ok" : ""} style={{ ["--i" as string]: i }}>
            <span className="t">{mmss(l.at)}</span>
            <span>{l.text}</span>
          </li>
        ))}
      </ol>
      <div className="row" style={{ gap: 8, marginTop: 12 }}>
        {s.phase === "stalled" ? <button type="button" className="btn sm primary" onClick={() => startServerCheck(true)}>Try again</button> : null}
        {!showSuccess ? <a className="btn sm ghost" href={href("/judge")}>Open the judge guide</a> : null}
      </div>
    </aside>
  );
}

/** Headline that rises word by word. Wrap emphasised words in <em> via the `em` set. */
export function Words({ text, em = [], start = 0 }: { text: string; em?: string[]; start?: number }): ReactNode {
  const words = text.split(" ");
  return (
    <>
      {words.map((w, i) => {
        const bare = w.replace(/[.,]/g, "");
        const node = <span className="w" style={{ ["--i" as string]: i + start }}>{em.includes(bare) ? <em>{w}</em> : w}</span>;
        return <Fragment key={`${w}-${i}`}>{node}{i < words.length - 1 ? " " : null}</Fragment>;
      })}
    </>
  );
}
