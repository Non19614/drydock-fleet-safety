// Drydock Build A Item 8 — Stellar Mainnet Fleet Census from Public Data:
// Queries public Stellar Mainnet Soroban RPC (`https://rpc.lightsail.network`) via
// `getEvents` across recent ledgers to collect active Mainnet contract IDs, resolves each
// contract's on-chain executable WASM hash via `getContractWasmByContractId` (SHA-256 of
// bytecode; SACs return no custom WASM), groups instances by WASM hash, and classifies
// patterns from WASM exports. Records exact window, counts, and blind spots.
const fs = require("node:fs");
const crypto = require("node:crypto");
const { rpc } = require("@stellar/stellar-sdk");

const RPC_URL = process.env.MAINNET_RPC || "https://rpc.lightsail.network";
const server = new rpc.Server(RPC_URL);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function classifyExports(exportsArr) {
  const s = new Set(exportsArr);
  if (s.has("swap") || s.has("get_reserves") || s.has("get_rsrvs")) return "AMM / Liquidity Pool";
  if (s.has("transfer") && s.has("balance") && s.has("approve")) return "SEP-41 Token";
  if (s.has("__check_auth")) return "Smart Account / Wallet";
  if (s.has("submit") || s.has("pool") || s.has("backstop") || s.has("deposit")) return "Lending / Vault / Pool";
  if (s.has("lastprice") || s.has("price") || s.has("prices")) return "Oracle / Price Feed";
  return "Other / Custom";
}

function parseExports(wasmRaw) {
  const wasm = Buffer.from(wasmRaw);
  let pos = 8;
  const exports = [];
  const readU = () => {
    let r = 0, sh = 0;
    while (true) {
      const b = wasm[pos++];
      r |= (b & 0x7f) << sh;
      if ((b & 0x80) === 0) return r;
      sh += 7;
    }
  };
  while (pos < wasm.length) {
    const id = wasm[pos++];
    const len = readU();
    const end = pos + len;
    if (id === 7) {
      const cnt = readU();
      for (let i = 0; i < cnt; i++) {
        const sl = readU();
        const name = wasm.subarray(pos, pos + sl).toString("utf8");
        pos += sl;
        const kind = wasm[pos++];
        readU();
        if (kind === 0) exports.push(name);
      }
      break;
    }
    pos = end;
  }
  return exports;
}

async function main() {
  const latest = await server.getLatestLedger();
  const endLedger = latest.sequence;
  const windowLedgers = 12000;
  const startLedger = endLedger - windowLedgers;

  const contractIds = new Set();
  let totalEvents = 0;
  let cursor = undefined;
  for (let page = 0; page < 12; page++) {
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
  const byWasm = new Map();
  let sacOrUnreadable = 0;
  let wasmInstances = 0;

  for (let i = 0; i < ids.length; i += 3) {
    const batch = ids.slice(i, i + 3);
    await Promise.all(
      batch.map(async (cid) => {
        try {
          const wasm = await server.getContractWasmByContractId(cid);
          const buf = Buffer.from(wasm);
          const hash = crypto.createHash("sha256").update(buf).digest("hex");
          wasmInstances++;
          if (!byWasm.has(hash)) {
            const exports = parseExports(buf);
            byWasm.set(hash, {
              wasmHash: hash,
              wasmBytes: buf.length,
              pattern: classifyExports(exports),
              sampleExports: exports.slice(0, 12),
              instances: [],
            });
          }
          byWasm.get(hash).instances.push(cid);
        } catch {
          sacOrUnreadable++;
        }
      })
    );
    await sleep(60);
  }

  const ranked = [...byWasm.values()]
    .map((x) => ({
      wasmHash: x.wasmHash,
      instanceCount: x.instances.length,
      pattern: x.pattern,
      wasmBytes: x.wasmBytes,
      sampleExports: x.sampleExports,
      sampleInstances: x.instances.slice(0, 5),
    }))
    .sort((a, b) => b.instanceCount - a.instanceCount);

  const byPattern = {};
  for (const r of ranked) {
    if (!byPattern[r.pattern]) byPattern[r.pattern] = { wasmHashes: 0, instances: 0, multiInstanceHashes: 0 };
    byPattern[r.pattern].wasmHashes++;
    byPattern[r.pattern].instances += r.instanceCount;
    if (r.instanceCount >= 2) byPattern[r.pattern].multiInstanceHashes++;
  }

  const out = {
    checkedAt: new Date().toISOString(),
    network: "Stellar Mainnet (public)",
    source: RPC_URL,
    ledgerWindow: { startLedger, endLedger, windowLedgers },
    sampling: {
      contractEventsScanned: totalEvents,
      distinctContractIds: ids.length,
      wasmInstancesResolved: wasmInstances,
      sacOrNoCustomWasm: sacOrUnreadable,
      distinctWasmHashes: ranked.length,
      multiInstanceWasmHashes: ranked.filter((x) => x.instanceCount >= 2).length,
      largestFleetObserved: ranked[0]?.instanceCount || 0,
    },
    groupedByPattern: byPattern,
    multiInstanceFleets: ranked.filter((x) => x.instanceCount >= 2),
    topWasmHashes: ranked.slice(0, 20),
    blindSpots: [
      `Active-event sampling bias: scans ${totalEvents} contract events starting at ledger ${startLedger}; dormant fleets with zero events in the window are missed.`,
      "Public Stellar Expert contract-index endpoint returned HTTP 402 (paid API), so full ledger-history enumeration requires a captive-core or BigQuery archive.",
      "SAC instances (native & classic wrapped tokens) do not expose custom WASM via getContractWasmByContractId and are counted in sacOrNoCustomWasm.",
      "CAP-0085 ExternalRef is new (Protocol 28/30); existing Mainnet fleets currently share raw Wasm hashes rather than ExternalRef pointers."
    ],
  };

  fs.writeFileSync("stellar-fleet-census.json", JSON.stringify(out, null, 2));
  console.log(JSON.stringify({ sampling: out.sampling, groupedByPattern: out.groupedByPattern, multiInstanceFleets: out.multiInstanceFleets.slice(0, 8) }, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
