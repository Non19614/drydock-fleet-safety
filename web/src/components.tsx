import { useState } from "react";
import { EXPLORER_CONTRACT, EXPLORER_TX } from "./config";

export function shortHash(value: string, head = 8, tail = 6): string {
  if (value.length <= head + tail + 1) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

export function Pill({
  tone = "neutral",
  children,
}: {
  tone?: "neutral" | "green" | "coral" | "amber";
  children: React.ReactNode;
}) {
  return <span className={`pill ${tone === "neutral" ? "" : tone}`}>{children}</span>;
}

export function ExplorerLink({
  hash,
  kind = "tx",
  label,
}: {
  hash: string | null | undefined;
  kind?: "tx" | "contract";
  label?: string;
}) {
  if (!hash) return <span className="mono">—</span>;
  const href = `${kind === "tx" ? EXPLORER_TX : EXPLORER_CONTRACT}${hash}`;
  return (
    <a className="explorer-link" href={href} target="_blank" rel="noopener noreferrer" title={hash}>
      {label ?? shortHash(hash)}
      <span className="sr-only"> (opens Stellar Expert in a new tab)</span>
    </a>
  );
}

export function ProofBytes({ value, label }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="proof-chip">
      {label ? <span style={{ color: "var(--muted)" }}>{label}</span> : null}
      <code title={value}>{shortHash(value, 10, 6)}</code>
      <button
        type="button"
        className="btn small"
        style={{ minHeight: 26, padding: "0 8px", fontSize: "0.72rem" }}
        onClick={() => {
          void navigator.clipboard?.writeText(value);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1400);
        }}
        aria-label={`Copy ${label ?? "hash"} ${shortHash(value)}`}
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </span>
  );
}

export function RejectedStamp({ tx }: { tx: string }) {
  return (
    <span className="stamp" role="img" aria-label={`Rejected on Stellar Testnet, tx ${shortHash(tx)}`}>
      <b>REJECTED</b>
      <small>
        code=4 · <ExplorerLink hash={tx} />
      </small>
    </span>
  );
}
