import { useEffect } from "react";
import { REPO_URL } from "./config";
import { Mark, Pill, ToastHost } from "./components";
import { Icon } from "./icons";
import { href, useRoute } from "./router";
import type { Route } from "./router";
import { BootCard } from "./boot";
import { startServerCheck, useServerSnap } from "./serverState";
import { Landing } from "./pages/Landing";
import { Probe } from "./pages/Probe";
import { Upgrade } from "./pages/Upgrade";
import { Fleet } from "./pages/Fleet";
import { Wallet } from "./pages/Wallet";
import { Judge } from "./pages/Judge";
import { Limits } from "./pages/Limits";

type Srv = "checking" | "online" | "waking" | "offline";

export function useServer(): { state: Srv; ready: boolean; note: string; recheck: () => void } {
  const snap = useServerSnap();
  const state: Srv = snap.phase === "stalled" ? "waking" : snap.phase;
  const note =
    snap.phase === "online"
      ? `Probe server online · queue ${snap.queue}`
      : snap.phase === "offline"
        ? "You're offline. Recorded proofs still open on-chain."
        : snap.phase === "checking"
          ? "Checking the probe server…"
          : "Server waking up. This can take about a minute on the free tier.";
  return { state, ready: snap.phase === "online" || snap.phase === "stalled", note, recheck: () => startServerCheck(true) };
}

const NAV: { r: Route; label: string; icon: "probe" | "clock" | "fleet" | "wallet" | "check" | "limits" }[] = [
  { r: "/app/probe", label: "Try it", icon: "probe" },
  { r: "/app/upgrade", label: "The wait", icon: "clock" },
  { r: "/app/fleet", label: "Fleet", icon: "fleet" },
  { r: "/app/wallet", label: "Wallet", icon: "wallet" },
  { r: "/judge", label: "Judges", icon: "check" },
  { r: "/limits", label: "Limits", icon: "limits" },
];

function Shell({ route, srv, children }: { route: Route; srv: ReturnType<typeof useServer>; children: React.ReactNode }) {
  return (
    <div className="shell">
      <aside className="side" aria-label="Main">
        <a className="brand" href={href("/")}><Mark /> Drydock</a>
        <span className="eyebrow grp">App</span>
        {NAV.slice(0, 4).map((n) => (
          <a key={n.r} className="nav" href={href(n.r)} aria-current={route === n.r ? "page" : undefined}><Icon name={n.icon} />{n.label}</a>
        ))}
        <span className="eyebrow grp">Verify</span>
        {NAV.slice(4).map((n) => (
          <a key={n.r} className="nav" href={href(n.r)} aria-current={route === n.r ? "page" : undefined}><Icon name={n.icon} />{n.label}</a>
        ))}
        <div className="grow" />
        <div className="net">
          <div className="row" style={{ gap: 8 }}><Pill tone={srv.state === "online" ? "green" : srv.state === "checking" ? "neutral" : "amber"} live={srv.state === "online"}>{srv.state === "online" ? "Server online" : srv.state === "checking" ? "Checking" : srv.state === "offline" ? "Offline" : "Waking"}</Pill></div>
          <p style={{ marginTop: 8 }}>{srv.note}</p>
          <p style={{ marginTop: 8 }}>Stellar testnet only. Nothing on mainnet.</p>
          <p style={{ marginTop: 8 }}><a href={REPO_URL} target="_blank" rel="noopener noreferrer">Source on GitHub</a></p>
        </div>
      </aside>
      <main id="main" className="main page-enter" key={route}>
        {children}
      </main>
      <nav className="bottom" aria-label="Main">
        {NAV.map((n) => (
          <a key={n.r} className="nav" href={href(n.r)} aria-current={route === n.r ? "page" : undefined}><Icon name={n.icon} />{n.label}</a>
        ))}
      </nav>
    </div>
  );
}

export function App() {
  const route = useRoute();
  const srv = useServer();
  useEffect(() => {
    startServerCheck();
    const onMove = (e: PointerEvent) => {
      const t = (e.target as HTMLElement | null)?.closest<HTMLElement>(".card, .tile, .claim, .num, .ada");
      if (!t) return;
      const r = t.getBoundingClientRect();
      t.style.setProperty("--mx", `${e.clientX - r.left}px`);
      t.style.setProperty("--my", `${e.clientY - r.top}px`);
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => window.removeEventListener("pointermove", onMove);
  }, []);
  return (
    <ToastHost>
      <div className="scroll-progress" aria-hidden />
      <a className="skip" href="#main">Skip to content</a>
      {route === "/" ? (
        <Landing />
      ) : (
        <Shell route={route} srv={srv}>
          {route === "/app/probe" && <Probe srv={srv} />}
          {route === "/app/upgrade" && <Upgrade />}
          {route === "/app/fleet" && <Fleet />}
          {route === "/app/wallet" && <Wallet srv={srv} />}
          {route === "/judge" && <Judge />}
          {route === "/limits" && <Limits />}
        </Shell>
      )}
      {route !== "/app/probe" ? <BootCard withNav={route !== "/"} /> : null}
    </ToastHost>
  );
}
