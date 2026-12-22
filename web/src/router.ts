import { useEffect, useState } from "react";

export type Route = "/" | "/app/probe" | "/app/upgrade" | "/app/fleet" | "/app/wallet" | "/judge" | "/limits";
const ROUTES: Route[] = ["/", "/app/probe", "/app/upgrade", "/app/fleet", "/app/wallet", "/judge", "/limits"];

/** Returns the route for a "#/…" hash, "/" for an empty hash, or null for in-page anchors like "#replay". */
export function parse(hash: string): Route | null {
  const p = hash.replace(/^#/, "");
  if (p === "") return "/";
  return ROUTES.find((r) => r === p) ?? null;
}

export function useRoute(): Route {
  const [r, setR] = useState<Route>(() => parse(window.location.hash) ?? "/");
  useEffect(() => {
    const on = () => {
      const next = parse(window.location.hash);
      if (next === null) return; // in-page anchor: let the browser scroll to it
      setR((prev) => {
        if (prev !== next) window.scrollTo({ top: 0 });
        return next;
      });
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return r;
}

export const href = (r: Route): string => `#${r}`;
