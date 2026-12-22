#!/usr/bin/env node
"use strict";

/**
 * Mainnet Exposure Question C — Token Metadata Resolution (Read-Only Soroban RPC)
 *
 * Reads `hubble-exposure-c-raw.json` (output of `scripts/hubble-exposure-c-balances.sql`)
 * and calls read-only `simulateTransaction` on Mainnet Soroban RPC for `symbol()`, `name()`,
 * and `decimals()` on each token contract so balances can be reported in exact token units
 * (never converted to USD and never using invented prices).
 */

const fs = require("fs");
const path = require("path");
const {
  Contract,
  Networks,
  TransactionBuilder,
  Account,
  scValToNative,
  xdr,
} = require("@stellar/stellar-sdk");

const RPC_URL = process.env.STELLAR_MAINNET_RPC || "https://rpc.lightsail.network";
const DUMMY_SOURCE = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";

async function rpcCall(method, params) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(RPC_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    if (res.status === 429 || res.status >= 500) {
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
      continue;
    }
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
      continue;
    }
    if (json.error) throw new Error(`${method}: ${JSON.stringify(json.error)}`);
    return json.result;
  }
  throw new Error(`${method}: retries exhausted`);
}

async function simReadOnly(contractId, fnName) {
  const c = new Contract(contractId);
  const acc = new Account(DUMMY_SOURCE, "0");
  const tx = new TransactionBuilder(acc, {
    fee: "100",
    networkPassphrase: Networks.PUBLIC,
  })
    .addOperation(c.call(fnName))
    .setTimeout(30)
    .build();
  const sim = await rpcCall("simulateTransaction", { transaction: tx.toXDR() });
  if (sim.error || !sim.results || !sim.results[0] || !sim.results[0].xdr) {
    return null;
  }
  const val = xdr.ScVal.fromXDR(sim.results[0].xdr, "base64");
  return scValToNative(val);
}

function formatUnits(rawStr, decimals) {
  if (decimals == null || !Number.isInteger(decimals) || decimals < 0) return null;
  const s = String(rawStr).replace(/^0+/, "") || "0";
  if (decimals === 0) return s;
  const padded = s.padStart(decimals + 1, "0");
  const whole = padded.slice(0, padded.length - decimals);
  const frac = padded.slice(padded.length - decimals).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
}

async function main() {
  const root = path.resolve(__dirname, "..");
  const raw = JSON.parse(fs.readFileSync(path.join(root, "hubble-exposure-c-raw.json"), "utf8"));

  const resolved = [];
  for (let i = 0; i < raw.length; i++) {
    const row = raw[i];
    let symbol = null;
    let name = null;
    let decimals = null;
    try {
      const [sym, nm, dec] = await Promise.all([
        simReadOnly(row.token_contract_id, "symbol").catch(() => null),
        simReadOnly(row.token_contract_id, "name").catch(() => null),
        simReadOnly(row.token_contract_id, "decimals").catch(() => null),
      ]);
      symbol = sym != null ? String(sym) : null;
      name = nm != null ? String(nm) : null;
      decimals = typeof dec === "number" ? dec : (dec != null ? Number(dec) : null);
    } catch (_) {
      // keep nulls
    }
    const tokenUnits = formatUnits(row.total_raw_balance, decimals);
    const maxHolderUnits = formatUnits(row.max_single_holder_raw_balance, decimals);
    resolved.push({
      rank_by_raw_balance: i + 1,
      token_contract_id: row.token_contract_id,
      symbol,
      name,
      decimals,
      holder_count: Number(row.holder_count),
      distinct_fleet_hashes: Number(row.distinct_fleet_hashes),
      total_raw_balance: row.total_raw_balance,
      total_token_units: tokenUnits,
      max_single_holder_raw_balance: row.max_single_holder_raw_balance,
      max_single_holder_token_units: maxHolderUnits,
    });
    if ((i + 1) % 10 === 0 || i === raw.length - 1) {
      console.error(`Resolved ${i + 1}/${raw.length} tokens...`);
    }
  }

  const out = {
    checkedAt: new Date().toISOString(),
    network: "mainnet",
    rpcUrl: RPC_URL,
    sourceSql: "scripts/hubble-exposure-c-balances.sql",
    sourceRaw: "hubble-exposure-c-raw.json",
    note: "Balances are in exact token units only (raw integer divided by 10^decimals). No dollar conversions or price estimates.",
    blindSpots: [
      "Only covers the top 50 token contracts ranked by raw unscaled integer balance across the 155,652 self-upgradeable top-50 instances; tokens with smaller raw integer sums (e.g. low-decimal or lower-supply assets) are not in this top-50 cut.",
      "Depends on Hubble's `contract_data_current.balance_holder` / `balance` indexing (covers SAC and standard SEP-41 Balance(Address) storage entries, but custom non-standard vault accounting or LP share maps that do not match Hubble's balance extractor are excluded).",
      "Native classic XLM balances held by G-accounts are not applicable to C-contracts; Soroban contracts hold XLM via the native XLM SAC (`CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA`).",
    ],
    tokens: resolved,
  };

  const outPath = path.join(root, "hubble-exposure-c-resolved.json");
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2) + "\n");
  console.log(`Wrote ${outPath} (${resolved.length} tokens)`);
  console.log("\nTop 15 by holder_count:");
  for (const t of [...resolved].sort((a, b) => b.holder_count - a.holder_count).slice(0, 15)) {
    console.log(`  ${(t.symbol || "?").padEnd(12)} dec=${String(t.decimals).padEnd(3)} holders=${String(t.holder_count).padEnd(6)} fleets=${String(t.distinct_fleet_hashes).padEnd(3)} units=${t.total_token_units || t.total_raw_balance} (${t.token_contract_id})`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
