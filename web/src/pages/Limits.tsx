import { CENSUS, LIMITS_ITEMS } from "../data";
import { Pill, Reveal } from "../components";
import { REPO_BLOB } from "../config";

const FOUND = [
  ["Nomad bridge, Aug 2022 · about $190M", "A routine upgrade misconfigured initialisation, so a zero value was trusted and fraudulent withdrawals validated. EVM, not Stellar."],
  ["Munchables, Mar 2024 · about $62M", "A rogue developer changed upgradeable contract logic to drain funds; later recovered. EVM, not Stellar."],
  ["UPCX, Apr 2025 · about $70M", "An administrative address was compromised and used to upgrade ProxyAdmin maliciously. EVM, not Stellar."],
  ["Wasabi, Apr 2026 · about $5M to $5.9M", "A compromised deployer account with no multisig and no timelock upgraded vault proxies. EVM, not Stellar."],
];

export function Limits() {
  return (
    <>
      <div className="ph">
        <div>
          <span className="eyebrow">Limits and evidence</span>
          <h1 style={{ marginTop: 8 }}>What Drydock can't catch, and what we measured.</h1>
          <p className="lede">The misses come first. A safety tool that hides its gaps isn't one.</p>
        </div>
      </div>

      <div className="grid">
        {LIMITS_ITEMS.map((l, i) => (
          <Reveal key={l.label} delay={i * 40}>
            <div className="tile stack" style={{ gap: 6 }}>
              <div className="row spread"><b>{l.label}</b><a className="dim" style={{ fontSize: "0.76rem" }} href={`${REPO_BLOB}${l.src}`} target="_blank" rel="noopener noreferrer">source: {l.src}</a></div>
              <span className="muted" style={{ fontSize: "0.92rem" }}>{l.body}</span>
            </div>
          </Reveal>
        ))}
      </div>

      <h2 style={{ fontSize: "1.6rem", letterSpacing: "-0.02em", margin: "48px 0 8px" }}>Is this a real problem on Stellar?</h2>
      <p className="muted" style={{ marginBottom: 16 }}>No public malicious-upgrade exploit on Stellar was found. These losses are on other chains, listed in PROBLEM.md with sources. Drydock is a preventive control.</p>
      <div className="grid g2">
        {FOUND.map(([t, d]) => (<div key={t} className="tile"><b>{t}</b><p className="muted" style={{ fontSize: "0.88rem", marginTop: 4 }}>{d}</p></div>))}
      </div>

      <h2 style={{ fontSize: "1.6rem", letterSpacing: "-0.02em", margin: "48px 0 8px" }}>Mainnet census</h2>
      <p className="muted" style={{ marginBottom: 16 }}>Read-only, from BigQuery Hubble and RPC. Instance counts do not show risk by themselves. These are measurements, not a claim that anything is unsafe.</p>
      <div className="grid g4">
        <div className="num"><b>{CENSUS.liveContracts.toLocaleString()}</b><span>live mainnet contracts</span></div>
        <div className="num"><b>{CENSUS.top50Instances.toLocaleString()}</b><span>instances in the top 50 contract codes (of {CENSUS.customInstances.toLocaleString()} custom)</span></div>
        <div className="num"><b>{CENSUS.upgradeableHashes} / 50</b><span>top codes can replace their own code ({CENSUS.upgradeableInstances.toLocaleString()} instances)</span></div>
        <div className="num"><b>{CENSUS.largest.toLocaleString()}</b><span>instances of the single largest code</span></div>
      </div>
      <div className="tile" style={{ marginTop: 16 }}>
        <Pill tone="neutral">Largest fleet, measured facts only</Pill>
        <p className="muted" style={{ fontSize: "0.9rem", marginTop: 10 }}>Its controller contracts expose upgrade() and no timelock function, and are owned by one 4-of-7 multisig account. We don't know whether the signers are independent or whether anyone reviews signing off-chain. No claim is made about risk or fault.</p>
      </div>
    </>
  );
}
