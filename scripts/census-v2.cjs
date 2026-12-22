// Finish 1 Item 5 — Stellar Mainnet Census v2:
// Counts active Mainnet contracts exposing upgrade-style functions (export matching
// upgrade/update/migrate/set_wasm OR importing `l.6` update_current_contract_wasm),
// inspects contract instance storage to identify any admin/owner controller address,
// and classifies controllers via Horizon `/accounts/{id}` (single key vs multisig)
// or `C...` (contract/timelock) vs opaque/unknown.
// Also records public BigQuery Hubble dataset (`crypto-stellar.crypto_stellar`) table
// names and estimated query cost WITHOUT running or spending on BigQuery.
const fs = require("node:fs");
const crypto = require("node:crypto");
const { rpc, Address, xdr, scValToNative } = require("@stellar/stellar-sdk");
const { parseWasm } = require("./static-diff.cjs");

const RPC_URL = process.env.MAINNET_RPC || "https://rpc.lightsail.network";
const HORIZON = "https://horizon.stellar.org";
const server = new rpc.Server(RPC_URL);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const UPGRADE_FN_RE = /(upgrade|set_wasm|update_wasm|migrate|update_code)/i;

async function classifyController(addrStr) {
  if (!addrStr) return { type: "unknown_or_opaque", address: null };
  if (addrStr.startsWith("C")) return { type: "contract_or_timelock", address: addrStr };
  if (addrStr.startsWith("G")) {
    try {
      const r = await fetch(`${HORIZON}/accounts/${addrStr}`);
      if (!r.ok) return { type: "single_key_or_unfunded", address: addrStr };
      const acc = await r.json();
      const signers = (acc.signers || []).filter((s) => s.weight > 0);
      const med = acc.thresholds?.med_threshold ?? 0;
      const high = acc.thresholds?.high_threshold ?? 0;
      const maxWeight = Math.max(0, ...signers.map((s) => s.weight));
      const isMultisig = signers.length > 1 && (med > maxWeight || high > maxWeight || signers.length >= 2 && med >= 2);
      return {
        type: isMultisig ? "multisig" : "single_key",
        address: addrStr,
        signersCount: signers.length,
        thresholds: acc.thresholds,
      };
    } catch {
      return { type: "unknown_or_opaque", address: addrStr };
    }
  }
  return { type: "unknown_or_opaque", address: addrStr };
}

async function extractAdminFromInstance(contractId) {
  try {
    const key = xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: new Address(contractId).toScAddress(),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: xdr.ContractDataDurability.persistent(),
      })
    );
    const resp = await server.getLedgerEntries(key);
    const ent = resp.entries?.[0];
    if (!ent) return null;
    const raw = JSON.stringify(scValToNative(ent.val.contractData().val()));
    // Prefer keys named admin / owner / authority if present in JSON
    const mAdmin = raw.match(/"(?:admin|Admin|owner|Owner|authority|Authority|governor|Governor)"[^CG]*([CG][A-Z2-7]{55})/);
    if (mAdmin) return mAdmin[1];
    const mAny = raw.match(/([CG][A-Z2-7]{55})/);
    return mAny ? mAny[1] : null;
  } catch {
    return null;
  }
}

async function main() {
  const latest = await server.getLatestLedger();
  const endLedger = latest.sequence;
  const startLedger = endLedger - 15000;

  const contractIds = new Set();
  let totalEvents = 0;
  let cursor = undefined;
  for (let page = 0; page < 15; page++) {
    const req = cursor
      ? { cursor, limit: 1000, filters: [{ type: "contract" }] }
      : { startLedger, limit: 1000, filters: [{ type: "contract" }] };
    const resp = await server.getEvents(req);
    const evs = resp.events || [];
    if (!evs.length) break;
    totalEvents += evs.length;
    for (const ev of evs) {
      const cid = typeof ev.contractId === "string" ? ev.contractId : ev.contractId?.contractId?.();
      if (cid && cid.startsWith("C")) contractIds.add(cid);
    }
    if (!resp.cursor || evs.length < 1000) break;
    cursor = resp.cursor;
  }

  const ids = [...contractIds];
  let customWasmCount = 0;
  let sacOrUnreadable = 0;
  const upgradeable = [];
  const controllerCounts = { single_key: 0, multisig: 0, contract_or_timelock: 0, unknown_or_opaque: 0 };

  for (let i = 0; i < ids.length; i += 3) {
    const batch = ids.slice(i, i + 3);
    await Promise.all(
      batch.map(async (cid) => {
        try {
          const wasm = Buffer.from(await server.getContractWasmByContractId(cid));
          customWasmCount++;
          const parsed = parseWasm(wasm);
          const upExports = [...parsed.exports].filter((e) => UPGRADE_FN_RE.test(e));
          const importsSelfUpgrade = parsed.imports.has("l.6") || parsed.imports.has("l.j");
          if (upExports.length > 0 || importsSelfUpgrade) {
            const adminAddr = await extractAdminFromInstance(cid);
            const ctrl = await classifyController(adminAddr);
            controllerCounts[ctrl.type] = (controllerCounts[ctrl.type] || 0) + 1;
            upgradeable.push({
              contractId: cid,
              wasmSha256: crypto.createHash("sha256").update(wasm).digest("hex").slice(0, 16),
              upgradeExports: upExports,
              importsSelfUpgrade,
              controller: ctrl,
            });
          }
        } catch {
          sacOrUnreadable++;
        }
      })
    );
    await sleep(60);
  }

  const out = {
    checkedAt: new Date().toISOString(),
    network: "Stellar Mainnet (public)",
    source: RPC_URL,
    ledgerWindow: { startLedger, endLedger },
    sampling: {
      contractEventsScanned: totalEvents,
      distinctContractIds: ids.length,
      customWasmContracts: customWasmCount,
      sacOrNoCustomWasm: sacOrUnreadable,
      upgradeableContractsFound: upgradeable.length,
    },
    groupedByController: controllerCounts,
    upgradeableContracts: upgradeable,
    bigqueryHubbleMetadata: {
      dataset: "crypto-stellar.crypto_stellar",
      hasContractAndWasmData: true,
      tables: [
        "crypto-stellar.crypto_stellar.contract_code (WASM metadata: contract_code_hash, n_instructions, n_functions, ledger_sequence, closed_at)",
        "crypto-stellar.crypto_stellar.contract_code_current (current live WASM code entries)",
        "crypto-stellar.crypto_stellar.contract_data (historical contract storage & instance entries)",
        "crypto-stellar.crypto_stellar.contract_data_current (current live contract instances & executable WASM hashes)",
      ],
      expectedQueryCost:
        "Free tier covers 1 TB/month ($0); on-demand beyond 1 TB is $6.25/TB. A column-pruned GROUP BY on contract_data_current (filtering ledger_key_contract_instance) + contract_code_current scans ~1-5 GB (~$0.01-$0.03 on-demand, $0 within free tier). NOT executed yet — awaiting user confirmation before any BigQuery query.",
    },
    blindSpots: [
      "Active-event sampling (15,000 events) misses dormant contracts.",
      "Admin/controller extraction inspects instance storage only; contracts storing admin in persistent storage or custom key encodings classify as unknown_or_opaque.",
    ],
  };

  fs.writeFileSync("stellar-census-v2.json", JSON.stringify(out, null, 2));
  console.log(JSON.stringify({ sampling: out.sampling, groupedByController: out.groupedByController, bigqueryHubbleMetadata: out.bigqueryHubbleMetadata }, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
