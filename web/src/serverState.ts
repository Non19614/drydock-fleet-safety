import { useSyncExternalStore } from "react";
import { API_BASE } from "./config";
import type { HealthResponse } from "../shared/types";

export type Phase = "checking" | "waking" | "online" | "offline" | "stalled";
export interface LogLine { at: number; text: string; ok?: boolean }
export interface ServerSnap {
  phase: Phase;
  /** Epoch ms when waking began (first failed or slow answer). */
  since: number;
  /** Seconds it took from first request to first good answer, once online. */
  wokeIn: number | null;
  attempts: number;
  queue: number;
  log: LogLine[];
  /** True once the visitor has seen the boot card at all (used for the "online" celebration). */
  sawBoot: boolean;
}

const ATTEMPT_TIMEOUT_MS = 7000;
const RETRY_GAP_MS = 2500;
const GIVE_UP_AFTER_MS = 150_000;

let snap: ServerSnap = { phase: "checking", since: Date.now(), wokeIn: null, attempts: 0, queue: 0, log: [], sawBoot: false };
const subs = new Set<() => void>();
let runId = 0;
let t0 = Date.now();

function set(next: Partial<ServerSnap>): void {
  snap = { ...snap, ...next };
  subs.forEach((f) => f());
}
function line(text: string, ok?: boolean): void {
  const entry: LogLine = { at: Math.round((Date.now() - t0) / 1000), text, ok };
  set({ log: [...snap.log, entry].slice(-40) });
}

async function once(): Promise<{ ok: true; queue: number } | { ok: false; why: string }> {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), ATTEMPT_TIMEOUT_MS);
  try {
    const r = await fetch(`${API_BASE}/api/health`, { signal: ctrl.signal, cache: "no-store" });
    if (!r.ok) return { ok: false, why: `HTTP ${r.status}` };
    const j = (await r.json()) as HealthResponse;
    return { ok: true, queue: j.queueDepth };
  } catch (e) {
    const aborted = e instanceof DOMException && e.name === "AbortError";
    return { ok: false, why: aborted ? `no answer in ${ATTEMPT_TIMEOUT_MS / 1000}s` : "no connection yet" };
  } finally {
    window.clearTimeout(timer);
  }
}

const sleep = (ms: number) => new Promise<void>((res) => window.setTimeout(res, ms));

/** Starts (or restarts) the wake-up loop. Safe to call many times. */
export function startServerCheck(force = false): void {
  if (!force && runId !== 0 && snap.phase !== "stalled" && snap.phase !== "offline") return;
  const my = ++runId;
  t0 = Date.now();
  set({ phase: "checking", since: t0, wokeIn: null, attempts: 0, log: [], sawBoot: snap.phase === "online" ? false : snap.sawBoot });
  void (async () => {
    if (!navigator.onLine) {
      set({ phase: "offline" });
      return;
    }
    line(`Contacting ${new URL(API_BASE).host}`);
    for (let n = 1; my === runId; n++) {
      set({ attempts: n });
      const r = await once();
      if (my !== runId) return;
      if (r.ok) {
        const secs = Math.max(1, Math.round((Date.now() - t0) / 1000));
        line(n === 1 ? "Server answered" : `Server answered on attempt ${n}`, true);
        set({ phase: "online", wokeIn: secs, queue: r.queue });
        return;
      }
      line(`Attempt ${n}: ${r.why}`);
      if (snap.phase === "checking") set({ phase: "waking" });
      if (Date.now() - t0 > GIVE_UP_AFTER_MS) {
        line("Still no answer. Free servers can take longer after a long sleep.");
        set({ phase: "stalled" });
        return;
      }
      await sleep(RETRY_GAP_MS);
    }
  })();
}

export function markBootSeen(): void {
  if (!snap.sawBoot) set({ sawBoot: true });
}

if (typeof window !== "undefined") {
  window.addEventListener("online", () => startServerCheck(true));
  window.addEventListener("offline", () => set({ phase: "offline" }));
}

const subscribe = (f: () => void) => {
  subs.add(f);
  return () => {
    subs.delete(f);
  };
};
export function useServerSnap(): ServerSnap {
  return useSyncExternalStore(subscribe, () => snap, () => snap);
}
