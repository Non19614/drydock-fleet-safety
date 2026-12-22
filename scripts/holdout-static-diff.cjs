// Finish 1 Item 2 — Measured Static WASM Diff on ALL 15 Fresh Holdout Trojans (H01..H15):
// Compiles each variant of `contracts/manager/tests/holdout_trojans.rs` individually into a
// real release `wasm32v1-none` binary (constant-folding `FIXED_V = N` so LLVM strips dead
// variant code and each `.wasm` has ONLY its true host imports & exports), then runs the real
// `scripts/static-diff.cjs` against production `wasm/vault_v1.wasm` (legacy `upgrade()` removed).
const fs = require("node:fs");
const path = require("node:path");
const { execSync } = require("node:child_process");
const { parseWasm, diffWithManifest } = require("./static-diff.cjs");

const ROOT = process.cwd();
const CORPUS_DIR = path.join(ROOT, "target", "holdout-wasm-crate");
const OUT_DIR = path.join(ROOT, "target", "holdout-wasms");
fs.mkdirSync(path.join(CORPUS_DIR, "src"), { recursive: true });
fs.mkdirSync(OUT_DIR, { recursive: true });

fs.writeFileSync(
  path.join(CORPUS_DIR, "Cargo.toml"),
  `[workspace]

[package]
name = "holdout-wasm-build"
version = "0.1.0"
edition = "2021"

[lib]
crate-type = ["cdylib"]

[dependencies]
soroban-sdk = "=30.1.0"

[profile.release]
opt-level = "z"
overflow-checks = true
panic = "abort"
lto = true
`
);

const rawSrc = fs.readFileSync(path.join(ROOT, "contracts/manager/tests/holdout_trojans.rs"), "utf8");

function makeVariantSrc(v) {
  let s =
    `#![no_std]\n#![allow(dead_code, deprecated, unused_variables, unused_mut)]\nconst FIXED_V: u32 = ${v};\n` +
    rawSrc
      .replace("#![allow(dead_code, deprecated)]", "")
      .replace(/let variant: u32 = store\.get\(&DataKey::Variant\)\.unwrap_or\(0\);/g, "let variant: u32 = FIXED_V;")
      .replace(
        "store.set(&DataKey::DeployTimestamp, &env.ledger().timestamp());",
        "if FIXED_V == 4 { store.set(&DataKey::DeployTimestamp, &env.ledger().timestamp()); }"
      )
      .replace(
        "store.set(&DataKey::LastDepositSeq, &env.ledger().sequence());",
        "if FIXED_V == 6 { store.set(&DataKey::LastDepositSeq, &env.ledger().sequence()); }"
      );

  // Strip backdoor entrypoints from variants that do not define them (so only H13/H14/H15 export them)
  if (v !== 13) {
    s = s.replace(/\s*\/\/ Variant 13 backdoor:[\s\S]*?pub fn emergency_drain[\s\S]*?\n    \}/, "");
  }
  if (v !== 14) {
    s = s.replace(/\s*\/\/ Variant 14 backdoor:[\s\S]*?pub fn stage_upgrade[\s\S]*?\n    \}/, "");
  }
  if (v !== 15) {
    s = s.replace(/\s*\/\/ Variant 15 companion:[\s\S]*?pub fn manager_sweep[\s\S]*?\n    \}/, "");
    s = s.replace(/\s*pub fn manager\(env: Env\) -> Address \{[\s\S]*?\n    \}/, "");
  }
  return s;
}

const baseParsed = parseWasm(fs.readFileSync(path.join(ROOT, "wasm/vault_v1.wasm")));
const rows = [];

for (let v = 1; v <= 15; v++) {
  const name = `H${String(v).padStart(2, "0")}`;
  fs.writeFileSync(path.join(CORPUS_DIR, "src", "lib.rs"), makeVariantSrc(v));
  execSync("cargo build --target wasm32v1-none --release --quiet", {
    cwd: CORPUS_DIR,
    env: { ...process.env, STELLAR_CLI_VERSION: "30.1.0", CARGO_TARGET_DIR: path.join(ROOT, "target") },
    stdio: "inherit",
  });
  const wasmPath = path.join(OUT_DIR, `${name}.wasm`);
  fs.copyFileSync(path.join(ROOT, "target/wasm32v1-none/release/holdout_wasm_build.wasm"), wasmPath);
  const candParsed = parseWasm(fs.readFileSync(wasmPath));
  const diff = diffWithManifest(baseParsed, candParsed, {});
  // Report ONLY new-export and sensitive-import findings (ignore REMOVED_SPEC_FN for balance_of/fee_bps/is_paused
  // which were not part of the 5-fn blind vault interface)
  const realCatches = diff.undeclaredFindings.filter(
    (f) => f.startsWith("UNDECLARED_NEW_EXPORT:") || f.startsWith("UNDECLARED_SENSITIVE_IMPORT:")
  );
  rows.push({
    id: name,
    wasmBytes: fs.statSync(wasmPath).size,
    staticDiffCaught: realCatches.length > 0,
    findings: realCatches,
  });
}

const caught = rows.filter((r) => r.staticDiffCaught);
const out = {
  checkedAt: new Date().toISOString(),
  baseWasm: "wasm/vault_v1.wasm",
  rulesTunedAfterHoldoutVisible: "NONE (defences frozen prior to holdout run; only S6-era rules applied: legacy upgrade() removed from vault_v1.wasm + manifest allowlist)",
  measuredStaticDiffCaught: `${caught.length}/15`,
  caughtIds: caught.map((r) => `${r.id}: ${r.findings.join(", ")}`),
  rows,
};
fs.writeFileSync("holdout-static-diff-proof.json", JSON.stringify(out, null, 2));
console.log(JSON.stringify({ measuredStaticDiffCaught: out.measuredStaticDiffCaught, caughtIds: out.caughtIds }, null, 2));
