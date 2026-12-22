// Drydock Finish 5 Item 1 — Top-50 Mainnet WASM Bytecode & Top-10 Controller Census
// Read-only Mainnet access (Soroban RPC getLedgerEntries + Horizon GET /accounts).
// Zero writes, zero spending, zero secrets.
const fs = require("node:fs");
const { rpc, Address, xdr, scValToNative } = require("@stellar/stellar-sdk");
const { parseWasm } = require("./static-diff.cjs");

const RPC_URL = process.env.MAINNET_RPC || "https://rpc.lightsail.network";
const HORIZON = "https://horizon.stellar.org";
const server = new rpc.Server(RPC_URL);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const UPGRADE_FN_RE = /(upgrade|set_wasm|update_wasm|migrate|update_code)/i;

function classifyPattern(exportsArr) {
  const s = new Set(exportsArr);
  if (s.has("__check_auth") || s.has("add_signer") || s.has("add_context_rule") || s.has("webauthn_verify")) {
    return "wallet";
  }
  if (s.has("transfer") && s.has("balance") && (s.has("approve") || s.has("decimals") || s.has("mint"))) {
    return "token";
  }
  if (s.has("swap") || (s.has("get_rsrvs") && s.has("deposit"))) {
    return "pool_amm";
  }
  if (s.has("lastprice") || s.has("prices") || s.has("price")) {
    return "oracle";
  }
  return "other";
}

function extractControllerFromInstanceVal(scVal) {
  try {
    const raw = JSON.stringify(scValToNative(scVal));
    // Check explicit admin/owner/authority/governor/coordinator/beacon/manager keys first
    const mNamed = raw.match(
      /"(?:admin|Admin|owner|Owner|authority|Authority|governor|Governor|coordinator|Coordinator|manager|Manager|beacon|Beacon)"[^CG]*([CG][A-Z2-7]{55})/
    );
    if (mNamed) return { address: mNamed[1], sourceKey: "named_controller_field" };
    // Otherwise check if any contract/account address appears in instance storage
    const mAny = raw.match(/([CG][A-Z2-7]{55})/);
    if (mAny) return { address: mAny[1], sourceKey: "first_instance_address" };
    return { address: null, sourceKey: "none" };
  } catch {
    return { address: null, sourceKey: "unreadable" };
  }
}

const horizonCache = new Map();
async function classifyAccount(addr) {
  if (!addr) return "none_or_unreadable";
  if (addr.startsWith("C")) return "contract";
  if (!addr.startsWith("G")) return "none_or_unreadable";
  if (horizonCache.has(addr)) return horizonCache.get(addr);
  try {
    const r = await fetch(`${HORIZON}/accounts/${addr}`);
    if (!r.ok) {
      horizonCache.set(addr, "none_or_unreadable");
      return "none_or_unreadable";
    }
    const acc = await r.json();
    const signers = (acc.signers || []).filter((s) => s.weight > 0);
    const med = acc.thresholds?.med_threshold ?? 0;
    const high = acc.thresholds?.high_threshold ?? 0;
    const maxWeight = Math.max(0, ...signers.map((s) => s.weight));
    const isMultisig = signers.length > 1 && (med > maxWeight || high > maxWeight || (signers.length >= 2 && med >= 2));
    const cls = isMultisig ? "multisig" : "single_key";
    horizonCache.set(addr, cls);
    return cls;
  } catch {
    horizonCache.set(addr, "none_or_unreadable");
    return "none_or_unreadable";
  }
}

async function main() {
  const top50 = JSON.parse(fs.readFileSync("hubble-census-raw.json", "utf8"));
  const top10Samples = fs.existsSync("hubble-top10-samples.json")
    ? JSON.parse(fs.readFileSync("hubble-top10-samples.json", "utf8"))
    : [];
  const sampleMap = new Map(top10Samples.map((r) => [r.wasm_hash, r.sample_50]));

  // 1. Fetch WASM bytecode for all 50 hashes via getLedgerEntries
  const hashResults = [];
  for (let i = 0; i < top50.length; i += 10) {
    const batch = top50.slice(i, i + 10);
    const keys = batch.map((r) =>
      xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(r.wasm_hash, "hex") }))
    );
    const resp = await server.getLedgerEntries(...keys);
    const byHash = new Map();
    for (const ent of resp.entries || []) {
      const code = typeof ent.val.contractCode === "function" ? ent.val.contractCode() : ent.val.value;
      const rawHash = typeof code.hash === "function" ? code.hash() : code.hash;
      const rawCode = typeof code.code === "function" ? code.code() : code.code;
      const h = Buffer.from(rawHash.value || rawHash).toString("hex");
      byHash.set(h, Buffer.from(rawCode.value || rawCode));
    }
    for (const r of batch) {
      const wasm = byHash.get(r.wasm_hash);
      if (!wasm) {
        hashResults.push({
          rank: hashResults.length + 1,
          wasm_hash: r.wasm_hash,
          instance_count: Number(r.instance_count),
          fetched: false,
          wasm_bytes: 0,
          exports: [],
          upgrade_exports: [],
          calls_update_current_contract_wasm: false,
          is_upgradeable: false,
          pattern: "unreadable_or_archived",
        });
        continue;
      }
      const parsed = parseWasm(wasm);
      const exportsArr = [...parsed.exports].sort();
      const upgradeExports = exportsArr.filter((e) => UPGRADE_FN_RE.test(e));
      const callsUpdateWasm = parsed.imports.has("l.6") || parsed.imports.has("l.j");
      hashResults.push({
        rank: hashResults.length + 1,
        wasm_hash: r.wasm_hash,
        instance_count: Number(r.instance_count),
        fetched: true,
        wasm_bytes: wasm.length,
        exports: exportsArr,
        upgrade_exports: upgradeExports,
        calls_update_current_contract_wasm: callsUpdateWasm,
        is_upgradeable: upgradeExports.length > 0 || callsUpdateWasm,
        pattern: classifyPattern(exportsArr),
      });
    }
    await sleep(150);
  }

  // 2. For top 10 hashes, sample up to 50 instances each and classify admin/controller
  const top10Controllers = [];
  for (let idx = 0; idx < 10 && idx < hashResults.length; idx++) {
    const hr = hashResults[idx];
    const ids = (sampleMap.get(hr.wasm_hash) || top50[idx].sample_contracts || []).slice(0, 50);
    const counts = { single_key: 0, multisig: 0, contract: 0, none_or_unreadable: 0 };
    const uniqueControllers = new Set();

    for (let j = 0; j < ids.length; j += 20) {
      const sub = ids.slice(j, j + 20);
      const keys = sub.map((cid) =>
        xdr.LedgerKey.contractData(
          new xdr.LedgerKeyContractData({
            contract: new Address(cid).toScAddress(),
            key: xdr.ScVal.scvLedgerKeyContractInstance(),
            durability:
          typeof xdr.ContractDataDurability.persistent === "function"
            ? xdr.ContractDataDurability.persistent()
            : xdr.ContractDataDurability.persistent,
          })
        )
      );
      let resp;
      try {
        resp = await server.getLedgerEntries(...keys);
      } catch {
        counts.none_or_unreadable += sub.length;
        continue;
      }
      const entries = resp.entries || [];
      const missing = sub.length - entries.length;
      counts.none_or_unreadable += Math.max(0, missing);

      for (const ent of entries) {
        const cd = typeof ent.val.contractData === "function" ? ent.val.contractData() : ent.val.value;
        const scVal = typeof cd.val === "function" ? cd.val() : cd.val;
        const { address } = extractControllerFromInstanceVal(scVal);
        if (address) uniqueControllers.add(address);
        const cls = await classifyAccount(address);
        counts[cls] = (counts[cls] || 0) + 1;
      }
      await sleep(120);
    }

    top10Controllers.push({
      rank: hr.rank,
      wasm_hash: hr.wasm_hash,
      instance_count: hr.instance_count,
      pattern: hr.pattern,
      is_upgradeable: hr.is_upgradeable,
      sampled_instances: ids.length,
      unique_controller_addresses_in_sample: uniqueControllers.size,
      controllers: counts,
    });
  }

  // 3. Aggregate summary
  const fetchedHashes = hashResults.filter((h) => h.fetched);
  const upgradeableHashes = hashResults.filter((h) => h.is_upgradeable);
  const patternCounts = {};
  const patternInstances = {};
  for (const h of hashResults) {
    patternCounts[h.pattern] = (patternCounts[h.pattern] || 0) + 1;
    patternInstances[h.pattern] = (patternInstances[h.pattern] || 0) + h.instance_count;
  }
  const top10CtrlTotals = { single_key: 0, multisig: 0, contract: 0, none_or_unreadable: 0 };
  for (const t of top10Controllers) {
    for (const k of Object.keys(top10CtrlTotals)) top10CtrlTotals[k] += t.controllers[k];
  }

  const out = {
    checkedAt: new Date().toISOString(),
    network: "Stellar Mainnet (read-only public RPC + Horizon)",
    rpcUrl: RPC_URL,
    summary: {
      top50HashesTotal: hashResults.length,
      top50HashesFetched: fetchedHashes.length,
      top50HashesArchivedOrUnreadable: hashResults.length - fetchedHashes.length,
      top50InstancesTotal: hashResults.reduce((a, h) => a + h.instance_count, 0),
      upgradeableHashesCount: upgradeableHashes.length,
      upgradeableInstancesCount: upgradeableHashes.reduce((a, h) => a + h.instance_count, 0),
      upgradeableWithL6OrLJImport: hashResults.filter((h) => h.calls_update_current_contract_wasm).length,
      upgradeableWithNamedExport: hashResults.filter((h) => h.upgrade_exports.length > 0).length,
      patternHashCounts: patternCounts,
      patternInstanceCounts: patternInstances,
      top10SampledInstancesTotal: top10Controllers.reduce((a, t) => a + t.sampled_instances, 0),
      top10ControllerTotals: top10CtrlTotals,
    },
    riskCaveat:
      "Instance counts alone do not show risk: a non-upgradeable fleet or a fleet whose instances each have independent per-user owners or contract/multisig governance does not share a single-key fleet-wide upgrade blast radius.",
    blindSpots: [
      "Archived WASM code entries not currently live in RPC state return empty from getLedgerEntries and classify as unreadable_or_archived.",
      "Controller classification inspects contract instance storage only; contracts storing admin keys in persistent storage or custom binary encodings classify as none_or_unreadable.",
      "A contract-type controller (C...) may itself be a single-key proxy, a multisig, or a timelocked DAO — recursive controller resolution is not performed.",
      "This census covers the top 50 WASM hashes by instance count (165,180 of 175,936 custom WASM instances = 93.9%); the remaining 4,738 smaller hashes (10,756 instances) were not fetched.",
    ],
    top10Controllers,
    top50Hashes: hashResults,
  };

  fs.writeFileSync("stellar-census-v3-top50.json", JSON.stringify(out, null, 2) + "\n");
  console.log(JSON.stringify(out.summary, null, 2));
  console.log("\nTOP 10 CONTROLLERS:");
  for (const t of top10Controllers) {
    console.log(
      `#${t.rank} ${t.wasm_hash.slice(0, 12)}.. n=${t.instance_count} pattern=${t.pattern} upg=${t.is_upgradeable} sampled=${t.sampled_instances} uniqCtrl=${t.unique_controller_addresses_in_sample} ctrls=${JSON.stringify(t.controllers)}`
    );
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
