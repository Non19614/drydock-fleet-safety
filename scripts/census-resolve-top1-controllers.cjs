// Drydock Finish 6 Item 4 — Resolve the 4 controller contracts of #1 Mainnet hash (07097f83dae3...)
// Read-only Mainnet access (Soroban RPC getLedgerEntries + Horizon GET /accounts). Zero writes, zero spend.
const fs = require("node:fs");
const crypto = require("node:crypto");
const { rpc, Address, xdr, scValToNative } = require("@stellar/stellar-sdk");
const { parseWasm } = require("./static-diff.cjs");

const RPC_URL = process.env.MAINNET_RPC || "https://rpc.lightsail.network";
const HORIZON = "https://horizon.stellar.org";
const server = new rpc.Server(RPC_URL);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const UPGRADE_RE = /(upgrade|set_wasm|update_wasm|migrate|update_code)/i;
const TIMELOCK_RE = /(timelock|delay|eta|queue|schedule|unlock|pending)/i;
const MULTISIG_RE = /(multisig|threshold|quorum|signers|approve|propose|vote)/i;
const OWNER_RE = /(owner|admin|authority|governor|manager|set_admin|set_owner)/i;

async function classifyGAccount(addr) {
  try {
    const r = await fetch(`${HORIZON}/accounts/${addr}`);
    if (!r.ok) return { address: addr, type: "unfunded_or_unreadable" };
    const acc = await r.json();
    const signers = (acc.signers || []).filter((s) => s.weight > 0);
    const med = acc.thresholds?.med_threshold ?? 0;
    const high = acc.thresholds?.high_threshold ?? 0;
    const maxWeight = Math.max(0, ...signers.map((s) => s.weight));
    const isMultisig = signers.length > 1 && (med > maxWeight || high > maxWeight || (signers.length >= 2 && med >= 2));
    return {
      address: addr,
      type: isMultisig ? "multisig" : "single_key",
      signersCount: signers.length,
      thresholds: acc.thresholds,
    };
  } catch {
    return { address: addr, type: "error" };
  }
}

function safeJson(v) {
  return JSON.parse(JSON.stringify(v, (_, val) => (typeof val === "bigint" ? val.toString() : val)));
}

async function main() {
  const samples = JSON.parse(fs.readFileSync("hubble-top10-samples.json", "utf8"));
  const top1 = samples[0];
  const ids = top1.sample_50.slice(0, 50);

  // 1. Read all 50 sampled instances of #1 hash and collect every referenced controller contract (Beacon/Coordinator/etc.)
  const controllerRefs = new Map(); // contractId -> { count, fields: Set }
  for (let i = 0; i < ids.length; i += 20) {
    const sub = ids.slice(i, i + 20);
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
    const resp = await server.getLedgerEntries(...keys);
    for (const ent of resp.entries || []) {
      const cd = typeof ent.val.contractData === "function" ? ent.val.contractData() : ent.val.value;
      const scVal = typeof cd.val === "function" ? cd.val() : cd.val;
      const raw = JSON.stringify(safeJson(scValToNative(scVal)));
      const matches = [...raw.matchAll(/"([A-Za-z0-9_]+)"[^CG]{0,20}([C][A-Z2-7]{55})/g)];
      for (const m of matches) {
        const field = m[1];
        const cid = m[2];
        if (!controllerRefs.has(cid)) controllerRefs.set(cid, { count: 0, fields: new Set() });
        controllerRefs.get(cid).count++;
        controllerRefs.get(cid).fields.add(field);
      }
    }
    await sleep(120);
  }

  // 2. For each unique controller contract, fetch its instance storage + WASM bytecode + classify any G... admins
  const controllers = [];
  for (const [cid, meta] of controllerRefs.entries()) {
    const instKey = xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: new Address(cid).toScAddress(),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability:
          typeof xdr.ContractDataDurability.persistent === "function"
            ? xdr.ContractDataDurability.persistent()
            : xdr.ContractDataDurability.persistent,
      })
    );
    const instResp = await server.getLedgerEntries(instKey);
    let instanceStorage = null;
    let wasmHash = null;
    const gAddresses = new Set();
    const cAddresses = new Set();

    if (instResp.entries?.[0]) {
      const cd = typeof instResp.entries[0].val.contractData === "function"
        ? instResp.entries[0].val.contractData()
        : instResp.entries[0].val.value;
      const scVal = typeof cd.val === "function" ? cd.val() : cd.val;
      const instObj = typeof scVal.instance === "function" ? scVal.instance() : scVal.value;
      const execObj = typeof instObj.executable === "function" ? instObj.executable() : instObj.executable;
      const rawWasmHash = typeof execObj.wasmHash === "function" ? execObj.wasmHash() : execObj.value;
      if (rawWasmHash) {
        wasmHash = Buffer.from(rawWasmHash.value || rawWasmHash).toString("hex");
      }
      instanceStorage = safeJson(scValToNative(scVal));
      const rawStr = JSON.stringify(instanceStorage);
      for (const m of rawStr.matchAll(/(G[A-Z2-7]{55})/g)) gAddresses.add(m[1]);
      for (const m of rawStr.matchAll(/(C[A-Z2-7]{55})/g)) cAddresses.add(m[1]);
    }

    let wasmInfo = { fetched: false };
    if (wasmHash) {
      const codeKey = xdr.LedgerKey.contractCode(
        new xdr.LedgerKeyContractCode({ hash: Buffer.from(wasmHash, "hex") })
      );
      const codeResp = await server.getLedgerEntries(codeKey);
      if (codeResp.entries?.[0]) {
        const code = typeof codeResp.entries[0].val.contractCode === "function"
          ? codeResp.entries[0].val.contractCode()
          : codeResp.entries[0].val.value;
        const rawCode = typeof code.code === "function" ? code.code() : code.code;
        const buf = Buffer.from(rawCode.value || rawCode);
        const parsed = parseWasm(buf);
        const exportsArr = [...parsed.exports].sort();
        wasmInfo = {
          fetched: true,
          wasmHash,
          wasmBytes: buf.length,
          sha256: crypto.createHash("sha256").update(buf).digest("hex"),
          exports: exportsArr,
          callsUpdateCurrentContractWasm: parsed.imports.has("l.6") || parsed.imports.has("l.j"),
          patterns: {
            upgradeExports: exportsArr.filter((e) => UPGRADE_RE.test(e)),
            timelockExports: exportsArr.filter((e) => TIMELOCK_RE.test(e)),
            multisigExports: exportsArr.filter((e) => MULTISIG_RE.test(e)),
            ownerAdminExports: exportsArr.filter((e) => OWNER_RE.test(e)),
          },
        };
      }
    }

    const gClassifications = [];
    for (const g of gAddresses) {
      gClassifications.push(await classifyGAccount(g));
    }

    controllers.push({
      controllerContractId: cid,
      referencedBySampledInstances: meta.count,
      referencedFields: [...meta.fields],
      wasm: wasmInfo,
      instanceStorage,
      gAddressesInInstanceStorage: gClassifications,
      nestedContractAddressesInInstanceStorage: [...cAddresses],
    });
    await sleep(120);
  }

  const out = {
    checkedAt: new Date().toISOString(),
    network: "Stellar Mainnet (read-only public RPC + Horizon)",
    targetHash: top1.wasm_hash,
    totalInstancesInHubble: Number(top1.instance_count),
    sampledInstances: ids.length,
    uniqueControllerContractsFound: controllers.length,
    controllers,
  };

  fs.writeFileSync("stellar-top1-controllers.json", JSON.stringify(out, null, 2) + "\n");
  for (const c of controllers) {
    console.log(
      `${c.controllerContractId} (refs=${c.referencedBySampledInstances}, fields=${c.referencedFields.join(",")}) wasm=${c.wasm.wasmHash?.slice(0, 12)} bytes=${c.wasm.wasmBytes} upg=${c.wasm.callsUpdateCurrentContractWasm} exports=[${(c.wasm.exports || []).join(",")}] G=${JSON.stringify(c.gAddressesInInstanceStorage)} C=${JSON.stringify(c.nestedContractAddressesInInstanceStorage)}`
    );
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
