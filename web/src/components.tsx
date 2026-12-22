import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { EXPLORER_CONTRACT, EXPLORER_TX, HORIZON_TX } from "./config";

export function shortHash(value: string, head = 8, tail = 6): string {
  return value.length <= head + tail + 1 ? value : `${value.slice(0, head)}…${value.slice(-tail)}`;
}

export function Pill({ tone = "neutral", children, live }: { tone?: "neutral" | "green" | "coral" | "amber"; children: ReactNode; live?: boolean }) {
  return (
    <span className={`pill ${tone === "neutral" ? "" : tone}`}>
      {live ? <span className="dot live" aria-hidden /> : null}
      {children}
    </span>
  );
}

export function ExplorerLink({ hash, kind = "tx", label }: { hash: string | null | undefined; kind?: "tx" | "contract"; label?: string }) {
  if (!hash) return <span className="mono dim">—</span>;
  return (
    <a className="explorer-link" href={`${kind === "tx" ? EXPLORER_TX : EXPLORER_CONTRACT}${hash}`} target="_blank" rel="noopener noreferrer" title={hash}>
      {label ?? shortHash(hash)}
      <span className="sr-only"> (opens Stellar Expert in a new tab)</span>
    </a>
  );
}

export function useCopy(): [boolean, (v: string) => void] {
  const [done, setDone] = useState(false);
  const copy = useCallback((v: string) => {
    void navigator.clipboard?.writeText(v);
    setDone(true);
    window.setTimeout(() => setDone(false), 1400);
  }, []);
  return [done, copy];
}

export function HashChip({ value, label }: { value: string; label?: string }) {
  const [done, copy] = useCopy();
  return (
    <span className="chip">
      {label ? <span className="dim">{label}</span> : null}
      <code title={value}>{shortHash(value, 10, 6)}</code>
      <button type="button" className={done ? "done" : ""} onClick={() => copy(value)} aria-label={`Copy ${label ?? "value"}`}>
        {done ? "Copied" : "Copy"}
      </button>
    </span>
  );
}

export function Command({ cmd }: { cmd: string }) {
  const [done, copy] = useCopy();
  return (
    <div className="cmd">
      <code>{cmd}</code>
      <button type="button" className={`btn sm ${done ? "primary" : ""}`} onClick={() => copy(cmd)} aria-label={`Copy command ${cmd}`}>
        {done ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

export function RejectedStamp({ tx, still }: { tx: string; still?: boolean }) {
  return (
    <span className={`stamp ${still ? "static" : ""}`} role="img" aria-label={`Rejected on Stellar testnet, transaction ${shortHash(tx)}`}>
      <b>REJECTED</b>
      <small>code 4 · {shortHash(tx, 6, 4)}</small>
    </span>
  );
}

export function Reveal({ children, delay = 0, className = "" }: { children: ReactNode; delay?: number; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [on, setOn] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setOn(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setOn(true);
          io.disconnect();
        }
      },
      { threshold: 0.12, rootMargin: "0px 0px -6% 0px" }
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <div ref={ref} className={`reveal ${on ? "in" : ""} ${className}`} style={{ ["--d" as string]: `${delay}ms` }}>
      {children}
    </div>
  );
}

export function CountUp({ to, decimals = 0, suffix = "", ms = 1100 }: { to: number; decimals?: number; suffix?: string; ms?: number }) {
  const [v, setV] = useState(0);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = ref.current;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    let raf = 0;
    const run = () => {
      if (reduce) return setV(to);
      const t0 = performance.now();
      const tick = (t: number) => {
        const p = Math.min(1, (t - t0) / ms);
        setV(to * (1 - Math.pow(1 - p, 3)));
        if (p < 1) raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    };
    if (!el || typeof IntersectionObserver === "undefined") {
      setV(to);
      return;
    }
    const io = new IntersectionObserver((es) => {
      if (es.some((e) => e.isIntersecting)) {
        run();
        io.disconnect();
      }
    });
    io.observe(el);
    return () => {
      io.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [to, ms]);
  return <span ref={ref}>{v.toLocaleString(undefined, { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}{suffix}</span>;
}

export function Mark({ size = 30 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden>
      <rect width="32" height="32" rx="10" fill="#0b2a1e" />
      <path d="M6 14h20" stroke="#00ec97" strokeWidth="2" strokeLinecap="round" />
      <path d="M9 14l2 7h10l2-7" fill="#00ec97" />
      <path d="M5 25h22M8 25V17M24 25V17" stroke="#00ec97" strokeWidth="2" strokeLinecap="round" opacity=".55" />
    </svg>
  );
}

export function Loader({ label = "Working…" }: { label?: string }) {
  return (
    <div className="loader" role="status" aria-live="polite">
      <svg viewBox="0 0 72 72" fill="none" aria-hidden>
        <path className="dock" d="M12 64h48M18 64V40M54 64V40" stroke="#00ec97" strokeWidth="3" strokeLinecap="round" opacity=".6" />
        <g className="hull"><path d="M20 30h32l-5 14H25z" fill="#00ec97" /><path d="M36 14v16" stroke="#00ec97" strokeWidth="3" strokeLinecap="round" /></g>
      </svg>
      <span className="sr-only">{label}</span>
    </div>
  );
}

type ToastKind = "ok" | "err" | "info";
interface ToastItem { id: number; kind: ToastKind; text: string }
const ToastCtx = createContext<(kind: ToastKind, text: string) => void>(() => undefined);
export const useToast = () => useContext(ToastCtx);

export function ToastHost({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const push = useCallback((kind: ToastKind, text: string) => {
    const id = Date.now() + Math.random();
    setItems((xs) => [...xs.slice(-2), { id, kind, text }]);
    window.setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== id)), 5200);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>{t.text}</div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export type ChainState = { s: "idle" } | { s: "busy" } | { s: "ok"; ledger: number; at: string; successful: boolean } | { s: "fail"; msg: string };

/** Looks the transaction up on Horizon testnet from the visitor's browser. */
export async function checkTxOnChain(hash: string): Promise<ChainState> {
  try {
    const r = await fetch(`${HORIZON_TX}${hash}`);
    if (r.status === 404) return { s: "fail", msg: "Not found on testnet (testnet may have been reset)" };
    if (!r.ok) return { s: "fail", msg: `Horizon returned HTTP ${r.status}` };
    const j = (await r.json()) as { ledger?: number; created_at?: string; successful?: boolean };
    return { s: "ok", ledger: j.ledger ?? 0, at: j.created_at ?? "", successful: j.successful !== false };
  } catch {
    return { s: "fail", msg: "Could not reach Horizon from this browser" };
  }
}
