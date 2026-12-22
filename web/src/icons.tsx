const P = { fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" } as const;
export function Icon({ name }: { name: "probe" | "clock" | "fleet" | "check" | "limits" | "home" | "wallet" }) {
  const d: Record<string, React.ReactElement> = {
    probe: <><circle cx="11" cy="11" r="6" {...P} /><path d="M20 20l-4-4" {...P} /></>,
    clock: <><circle cx="12" cy="12" r="8.5" {...P} /><path d="M12 7.5V12l3 2" {...P} /></>,
    fleet: <><rect x="4" y="4" width="6" height="6" rx="1.5" {...P} /><rect x="14" y="4" width="6" height="6" rx="1.5" {...P} /><rect x="4" y="14" width="6" height="6" rx="1.5" {...P} /><rect x="14" y="14" width="6" height="6" rx="1.5" {...P} /></>,
    check: <><path d="M5 12.5l4.5 4.5L19 7.5" {...P} /></>,
    limits: <><path d="M12 4l9 16H3z" {...P} /><path d="M12 10v4M12 17.5v.1" {...P} /></>,
    wallet: <><rect x="3.5" y="6.5" width="17" height="12" rx="2.5" {...P} /><path d="M3.5 10h17M16 14.5h1.5" {...P} /></>,
    home: <><path d="M4 11l8-7 8 7v8a1 1 0 01-1 1h-4v-5H9v5H5a1 1 0 01-1-1z" {...P} /></>,
  };
  return <svg className="ni" viewBox="0 0 24 24" aria-hidden>{d[name]}</svg>;
}
