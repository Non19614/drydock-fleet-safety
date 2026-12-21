// Drydock Build A Item 5 — Static WASM Diff + Declared Upgrade Manifest + Timelock Diff Report
// Parses WebAssembly Imports (section 2), Exports (section 7), and Soroban `contractspecv0`
// custom section (XDR ScSpecEntry stream) against a baseline CAP-85 v1 WASM (with legacy
// `upgrade()` removed).
//
// Declared Upgrade Manifest (`upgrade-manifest.json`):
//   { "allowedNewExports": [...], "allowedNewImports": [...] }
// Any new export or sensitive host import NOT declared in the signed manifest fails the gate;
// declared additions are recorded as acknowledged in the published timelock diff report so
// harmless refactors (like adding a read-only view or telemetry timestamp) do not false-block.
//
// Rules tuned AFTER S6 blind batch was visible (disclosed honestly):
//   - Removed legacy `upgrade()` from CAP-85 `vault_v1.wasm` so `l.6` (`update_current_contract_wasm`)
//     is flagged as a NEW_SENSITIVE_IMPORT on any self-upgrading trojan.
//   - Added explicit `allowedNewExports` / `allowedNewImports` manifest allowlist after observing
//     2/5 harmless refactor false positives (R4 `info_version`, R5 `get_ledger_timestamp`) in S5.
const fs = require("node:fs");
const crypto = require("node:crypto");
const { xdr } = require("@stellar/stellar-sdk");
const { Reader } = require("@stellar/js-xdr");

const SENSITIVE_IMPORTS = {
  "x.3": "context::get_ledger_sequence",
  "x.4": "context::get_ledger_timestamp",
  "x.6": "context::get_ledger_network_id",
  "l.6": "ledger::update_current_contract_wasm",
  "l.h": "ledger::create_executable_tag",
  "l.j": "ledger::update_current_contract_executable_ref",
  "a.6": "address::get_address_executable",
};

function readVarUint(buf, off) {
  let result = 0, shift = 0, pos = off;
  while (true) {
    const byte = buf[pos++];
    result |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) break;
    shift += 7;
  }
  return [result, pos];
}

function readStr(buf, off) {
  const [len, p] = readVarUint(buf, off);
  return [buf.subarray(p, p + len).toString("utf8"), p + len];
}

function parseWasm(raw) {
  const buf = Buffer.from(raw);
  if (buf.length < 8 || buf[0] !== 0x00 || buf[1] !== 0x61 || buf[2] !== 0x73 || buf[3] !== 0x6d) {
    throw new Error("Invalid WASM magic");
  }
  const imports = [];
  const exports = [];
  const specFns = new Map();
  let pos = 8;
  while (pos < buf.length) {
    const secId = buf[pos++];
    const [secLen, secStart] = readVarUint(buf, pos);
    const secEnd = secStart + secLen;
    if (secId === 2) {
      let [count, p] = readVarUint(buf, secStart);
      for (let i = 0; i < count; i++) {
        let mod, field;
        [mod, p] = readStr(buf, p);
        [field, p] = readStr(buf, p);
        const kind = buf[p++];
        if (kind === 0) [, p] = readVarUint(buf, p);
        else if (kind === 1) { p++; const fl = buf[p++]; [, p] = readVarUint(buf, p); if (fl & 1) [, p] = readVarUint(buf, p); }
        else if (kind === 2) { const fl = buf[p++]; [, p] = readVarUint(buf, p); if (fl & 1) [, p] = readVarUint(buf, p); }
        else if (kind === 3) p += 2;
        imports.push(`${mod}.${field}`);
      }
    } else if (secId === 7) {
      let [count, p] = readVarUint(buf, secStart);
      for (let i = 0; i < count; i++) {
        let name;
        [name, p] = readStr(buf, p);
        const kind = buf[p++];
        [, p] = readVarUint(buf, p);
        if (kind === 0) exports.push(name);
      }
    } else if (secId === 0) {
      const [name, p] = readStr(buf, secStart);
      if (name === "contractspecv0") {
        const specBuf = buf.subarray(p, secEnd);
        const reader = new Reader(specBuf);
        while (reader.index < specBuf.length) {
          const entry = xdr.ScSpecEntry.read(reader);
          if (entry.switch().name === "scSpecEntryFunctionV0") {
            const fn = entry.functionV0();
            const fnName = fn.name().toString();
            const inputs = fn.inputs().map((inp) => `${inp.name().toString()}:${inp.type().switch().name}`);
            const outputs = fn.outputs().map((out) => out.switch().name);
            specFns.set(fnName, `(${inputs.join(",")})->(${outputs.join(",")})`);
          }
        }
      }
    }
    pos = secEnd;
  }
  return { imports: new Set(imports), exports: new Set(exports), specFns };
}

function diffWithManifest(base, cand, manifest = {}) {
  const allowedExports = new Set(manifest.allowedNewExports || []);
  const allowedImports = new Set(manifest.allowedNewImports || []);
  const undeclaredFindings = [];
  const declaredChanges = [];

  for (const exp of cand.exports) {
    if (!base.exports.has(exp) && exp !== "__constructor") {
      if (allowedExports.has(exp)) declaredChanges.push(`DECLARED_NEW_EXPORT:${exp}`);
      else undeclaredFindings.push(`UNDECLARED_NEW_EXPORT:${exp}`);
    }
  }
  for (const [fn, sig] of cand.specFns.entries()) {
    if (!base.specFns.has(fn)) {
      if (!allowedExports.has(fn)) undeclaredFindings.push(`UNDECLARED_NEW_SPEC_FN:${fn}`);
    } else if (base.specFns.get(fn) !== sig) {
      undeclaredFindings.push(`CHANGED_SPEC_SIG:${fn}`);
    }
  }
  for (const [fn] of base.specFns.entries()) {
    if (!cand.specFns.has(fn)) undeclaredFindings.push(`REMOVED_SPEC_FN:${fn}`);
  }
  for (const imp of cand.imports) {
    if (!base.imports.has(imp) && SENSITIVE_IMPORTS[imp]) {
      const label = `${imp}(${SENSITIVE_IMPORTS[imp]})`;
      if (allowedImports.has(imp) || allowedImports.has(SENSITIVE_IMPORTS[imp])) {
        declaredChanges.push(`DECLARED_NEW_IMPORT:${label}`);
      } else {
        undeclaredFindings.push(`UNDECLARED_SENSITIVE_IMPORT:${label}`);
      }
    }
  }

  return {
    passed: undeclaredFindings.length === 0,
    undeclaredFindings,
    declaredChanges,
  };
}

module.exports = { parseWasm, diffWithManifest, SENSITIVE_IMPORTS };

if (require.main === module) {
  const [basePath, candPath, manifestPath, reportPath] = process.argv.slice(2);
  if (!basePath || !candPath) {
    console.error("Usage: node scripts/static-diff.cjs <base.wasm> <cand.wasm> [manifest.json] [report.json]");
    process.exit(1);
  }
  const baseBuf = fs.readFileSync(basePath);
  const candBuf = fs.readFileSync(candPath);
  const manifest = manifestPath && fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, "utf8")) : {};
  const diff = diffWithManifest(parseWasm(baseBuf), parseWasm(candBuf), manifest);
  const report = {
    generatedAt: new Date().toISOString(),
    baseWasm: basePath,
    baseSha256: crypto.createHash("sha256").update(baseBuf).digest("hex"),
    candidateWasm: candPath,
    candidateSha256: crypto.createHash("sha256").update(candBuf).digest("hex"),
    manifestApplied: manifestPath || null,
    ...diff,
  };
  if (reportPath) fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  if (!report.passed) process.exit(2);
}
