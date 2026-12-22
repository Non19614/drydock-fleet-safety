#!/usr/bin/env node
"use strict";

/**
 * Mainnet Exposure Questions A & B — Transaction Grouping & Sender Signer Classification
 *
 * Joins `hubble-exposure-a-raw.json` (1,307 code-hash changes in the last 12 months across
 * the 35 self-upgradeable top-50 Mainnet codes) with `hubble-exposure-b-ops-raw.json`
 * (InvokeHostFunction ops in those 527 ledgers), then queries Stellar Mainnet Horizon
 * (`/accounts/<G...>`) for the latest threshold and signer configuration of every unique
 * sender account.
 *
 * Read-only. Zero Mainnet transactions. Zero BigQuery bytes.
 */

const fs = require("fs");
const path = require("path");

const HORIZON_URL = process.env.STELLAR_MAINNET_HORIZON || "https://horizon.stellar.org";

async function fetchAccount(accountId) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(`${HORIZON_URL}/accounts/${accountId}`);
    if (res.status === 404) {
      return { account_id: accountId, status: "merged_or_not_found" };
    }
    if (res.status === 429 || res.status >= 500) {
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
      continue;
    }
    if (!res.ok) {
      throw new Error(`Horizon ${res.status} for ${accountId}`);
    }
    const j = await res.json();
    const thresholds = j.thresholds || {};
    const signers = (j.signers || []).map((s) => ({
      key: s.key,
      weight: s.weight,
      type: s.type,
    }));
    const activeSigners = signers.filter((s) => s.weight > 0);
    const maxSingleWeight = activeSigners.reduce((m, s) => Math.max(m, s.weight), 0);
    const medThreshold = Number(thresholds.med_threshold || 0);
    const highThreshold = Number(thresholds.high_threshold || 0);
    const lowThreshold = Number(thresholds.low_threshold || 0);
    // InvokeHostFunction on Stellar requires medium threshold.
    // Classify multisig using the user's explicit criterion (threshold > 1) AND also record
    // whether any single signer alone can satisfy med_threshold (effective_multisig_med).
    const thresholdGt1 = medThreshold > 1;
    const effectiveMultisigMed = medThreshold > 0 && maxSingleWeight < medThreshold;
    return {
      account_id: accountId,
      status: "live",
      low_threshold: lowThreshold,
      med_threshold: medThreshold,
      high_threshold: highThreshold,
      active_signer_count: activeSigners.length,
      max_single_signer_weight: maxSingleWeight,
      threshold_gt_1: thresholdGt1,
      effective_multisig_med: effectiveMultisigMed,
    };
  }
  return { account_id: accountId, status: "fetch_error" };
}

async function main() {
  const root = path.resolve(__dirname, "..");
  const upgrades = JSON.parse(fs.readFileSync(path.join(root, "hubble-exposure-a-raw.json"), "utf8"));
  const ops = JSON.parse(fs.readFileSync(path.join(root, "hubble-exposure-b-ops-raw.json"), "utf8"));

  const opsByLedger = new Map();
  for (const o of ops) {
    if (!opsByLedger.has(o.ledger_sequence)) opsByLedger.set(o.ledger_sequence, []);
    opsByLedger.get(o.ledger_sequence).push(o);
  }

  const matched = [];
  const unmatched = [];
  const matchModeCounts = { direct: 0, param: 0, single_batch_in_ledger: 0 };

  for (const r of upgrades) {
    const lops = opsByLedger.get(r.ledger_sequence) || [];
    let hits = lops.filter((o) => o.invoked_contract_id === r.contract_id);
    let mode = "direct";
    if (!hits.length) {
      hits = lops.filter(
        (o) =>
          o.params_json &&
          (o.params_json.includes(r.contract_id) || o.params_json.includes(r.new_wasm_hash))
      );
      mode = "param";
    }
    if (!hits.length) {
      // Paired LP token upgrades triggered inside a pool's apply_upgrade inside a single batch() tx in that ledger
      const batchOps = lops.filter((o) => o.fn_name === "batch");
      if (batchOps.length === 1) {
        hits = batchOps;
        mode = "single_batch_in_ledger";
      }
    }
    if (hits.length) {
      const best =
        hits.find((o) => /upgrad|migrat|apply|commit|batch/i.test(o.fn_name || "")) || hits[0];
      matchModeCounts[mode]++;
      matched.push({
        contract_id: r.contract_id,
        ledger_sequence: Number(r.ledger_sequence),
        closed_at: r.closed_at,
        prev_wasm_hash: r.prev_wasm_hash,
        new_wasm_hash: r.new_wasm_hash,
        match_mode: mode,
        transaction_id: best.transaction_id,
        source_account: best.source_account,
        invoked_contract_id: best.invoked_contract_id,
        fn_name: best.fn_name,
      });
    } else {
      unmatched.push(r);
    }
  }

  // Question A: Same-ledger and same-transaction batch analysis (same fleet = same new_wasm_hash)
  const uniqContracts = new Set(upgrades.map((r) => r.contract_id));
  const uniqLedgers = new Set(upgrades.map((r) => r.ledger_sequence));

  const byLedgerFleet = new Map();
  for (const r of upgrades) {
    const k = `${r.ledger_sequence}|${r.new_wasm_hash}`;
    if (!byLedgerFleet.has(k)) byLedgerFleet.set(k, []);
    byLedgerFleet.get(k).push(r);
  }
  const sameLedgerBatches = [...byLedgerFleet.entries()]
    .filter(([, arr]) => arr.length > 1)
    .sort((a, b) => b[1].length - a[1].length);
  const eventsInSameLedgerBatch = sameLedgerBatches.reduce((s, [, arr]) => s + arr.length, 0);

  const byTxFleet = new Map();
  const byTxAll = new Map();
  for (const m of matched) {
    const kf = `${m.transaction_id}|${m.new_wasm_hash}`;
    if (!byTxFleet.has(kf)) byTxFleet.set(kf, []);
    byTxFleet.get(kf).push(m);
    if (!byTxAll.has(m.transaction_id)) byTxAll.set(m.transaction_id, []);
    byTxAll.get(m.transaction_id).push(m);
  }
  const sameTxFleetBatches = [...byTxFleet.entries()]
    .filter(([, arr]) => arr.length > 1)
    .sort((a, b) => b[1].length - a[1].length);
  const eventsInSameTxFleetBatch = sameTxFleetBatches.reduce((s, [, arr]) => s + arr.length, 0);

  const sameTxAllBatches = [...byTxAll.entries()]
    .filter(([, arr]) => arr.length > 1)
    .sort((a, b) => b[1].length - a[1].length);
  const eventsInSameTxAllBatch = sameTxAllBatches.reduce((s, [, arr]) => s + arr.length, 0);

  // Question B: Fetch latest account signer/threshold info from Horizon for all unique senders
  const uniqSenders = [...new Set(matched.map((m) => m.source_account))];
  console.error(`Fetching ${uniqSenders.length} unique sender accounts from Horizon...`);
  const accountMap = {};
  const CONCURRENCY = 8;
  for (let i = 0; i < uniqSenders.length; i += CONCURRENCY) {
    const slice = uniqSenders.slice(i, i + CONCURRENCY);
    const results = await Promise.all(slice.map((acc) => fetchAccount(acc)));
    for (const r of results) accountMap[r.account_id] = r;
  }

  // Tally Question B across upgrade events AND across distinct transactions
  const eventSignerStats = {
    total_matched_events: matched.length,
    unmatched_events: unmatched.length,
    threshold_gt_1_events: 0,
    threshold_le_1_events: 0,
    effective_multisig_med_events: 0,
    single_signer_sufficient_events: 0,
    merged_or_missing_account_events: 0,
  };
  const txSeen = new Set();
  const txSignerStats = {
    total_unique_txs: 0,
    threshold_gt_1_txs: 0,
    threshold_le_1_txs: 0,
    effective_multisig_med_txs: 0,
    single_signer_sufficient_txs: 0,
    merged_or_missing_account_txs: 0,
  };
  const senderEventCounts = {};

  for (const m of matched) {
    const acc = accountMap[m.source_account];
    senderEventCounts[m.source_account] = (senderEventCounts[m.source_account] || 0) + 1;
    const isNewTx = !txSeen.has(m.transaction_id);
    if (isNewTx) {
      txSeen.add(m.transaction_id);
      txSignerStats.total_unique_txs++;
    }
    if (!acc || acc.status !== "live") {
      eventSignerStats.merged_or_missing_account_events++;
      if (isNewTx) txSignerStats.merged_or_missing_account_txs++;
      continue;
    }
    if (acc.threshold_gt_1) {
      eventSignerStats.threshold_gt_1_events++;
      if (isNewTx) txSignerStats.threshold_gt_1_txs++;
    } else {
      eventSignerStats.threshold_le_1_events++;
      if (isNewTx) txSignerStats.threshold_le_1_txs++;
    }
    if (acc.effective_multisig_med) {
      eventSignerStats.effective_multisig_med_events++;
      if (isNewTx) txSignerStats.effective_multisig_med_txs++;
    } else {
      eventSignerStats.single_signer_sufficient_events++;
      if (isNewTx) txSignerStats.single_signer_sufficient_txs++;
    }
  }

  const topSenders = Object.entries(senderEventCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15)
    .map(([account_id, event_count]) => ({
      account_id,
      event_count,
      ...accountMap[account_id],
    }));

  const output = {
    checkedAt: new Date().toISOString(),
    network: "mainnet",
    horizonUrl: HORIZON_URL,
    signerDataBasis: "latest_account_state_from_horizon",
    questionA: {
      window: "last_365_days_from_2026-12-22",
      total_upgrade_events: upgrades.length,
      unique_contracts_upgraded: uniqContracts.size,
      unique_ledgers_with_upgrades: uniqLedgers.size,
      matched_to_transaction: matched.length,
      unmatched_to_transaction: unmatched.length,
      match_mode_counts: matchModeCounts,
      same_ledger_same_fleet_batches: sameLedgerBatches.length,
      events_in_same_ledger_same_fleet_batches: eventsInSameLedgerBatch,
      largest_same_ledger_same_fleet_batch: sameLedgerBatches[0]
        ? {
            count: sameLedgerBatches[0][1].length,
            ledger_sequence: Number(sameLedgerBatches[0][1][0].ledger_sequence),
            closed_at: sameLedgerBatches[0][1][0].closed_at,
            prev_wasm_hash: sameLedgerBatches[0][1][0].prev_wasm_hash,
            new_wasm_hash: sameLedgerBatches[0][1][0].new_wasm_hash,
          }
        : null,
      same_tx_same_fleet_batches: sameTxFleetBatches.length,
      events_in_same_tx_same_fleet_batches: eventsInSameTxFleetBatch,
      largest_same_tx_same_fleet_batch: sameTxFleetBatches[0]
        ? {
            count: sameTxFleetBatches[0][1].length,
            transaction_id: sameTxFleetBatches[0][1][0].transaction_id,
            ledger_sequence: sameTxFleetBatches[0][1][0].ledger_sequence,
            closed_at: sameTxFleetBatches[0][1][0].closed_at,
            source_account: sameTxFleetBatches[0][1][0].source_account,
            invoked_contract_id: sameTxFleetBatches[0][1][0].invoked_contract_id,
            fn_name: sameTxFleetBatches[0][1][0].fn_name,
            prev_wasm_hash: sameTxFleetBatches[0][1][0].prev_wasm_hash,
            new_wasm_hash: sameTxFleetBatches[0][1][0].new_wasm_hash,
          }
        : null,
      same_tx_all_fleets_batches: sameTxAllBatches.length,
      events_in_same_tx_all_fleets_batches: eventsInSameTxAllBatch,
      largest_same_tx_all_fleets_batch: sameTxAllBatches[0]
        ? {
            count: sameTxAllBatches[0][1].length,
            transaction_id: sameTxAllBatches[0][1][0].transaction_id,
            ledger_sequence: sameTxAllBatches[0][1][0].ledger_sequence,
            closed_at: sameTxAllBatches[0][1][0].closed_at,
            source_account: sameTxAllBatches[0][1][0].source_account,
            invoked_contract_id: sameTxAllBatches[0][1][0].invoked_contract_id,
            fn_name: sameTxAllBatches[0][1][0].fn_name,
            distinct_new_wasm_hashes: [...new Set(sameTxAllBatches[0][1].map((x) => x.new_wasm_hash))],
          }
        : null,
    },
    questionB: {
      signer_data_basis:
        "Latest account thresholds and signers fetched from Mainnet Horizon (/accounts/<G...>) at check time, not historical signer state at the upgrade ledger.",
      unique_sender_accounts: uniqSenders.length,
      by_upgrade_event: eventSignerStats,
      by_unique_transaction: txSignerStats,
      top_senders: topSenders,
    },
    blindSpots: [
      "Signer thresholds and weights reflect latest Mainnet account state from Horizon, not historical state at the exact upgrade ledger (an account could have added or removed signers after executing an upgrade).",
      "Soroban smart-contract authorization (require_auth on a contract or a different G-account inside the contract call) can differ from the outer transaction source_account.",
      "The 384 paired LP-token upgrades (72eb5d52c532...) did not list the LP token contract ID directly in the outer batch() parameters because the AMM pool contract invoked the LP token upgrade internally; they were attributed to the sole batch() transaction in each of those 39 ledgers.",
    ],
  };

  const outPath = path.join(root, "hubble-exposure-ab-resolved.json");
  fs.writeFileSync(outPath, JSON.stringify(output, null, 2) + "\n");
  console.log(`Wrote ${outPath}`);
  console.log(JSON.stringify({ questionA: output.questionA, questionB: { ...output.questionB, top_senders: output.questionB.top_senders.slice(0, 6) } }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
