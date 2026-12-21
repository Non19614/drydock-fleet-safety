// M6 Deployed-Equals-Built Verifier: compares SHA-256 of locally built WASMs in wasm/
// against live deployed WASM bytecode hashes recorded in m0-proof.json & on Stellar Testnet.
const fs = require("node:fs");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");
const { rpc } = require("@stellar/stellar-sdk");

const server = new rpc.Server("https://soroban-testnet.stellar.org");

async function main() {
  const m2 = JSON.parse(fs.readFileSync("m2-m3-proof.json", "utf8"));
  const useArtifact = process.argv.includes("--artifact");
  const freshPath = "target/wasm32v1-none/release/fleet_manager.wasm";
  const wasmPath = (!useArtifact && fs.existsSync(freshPath)) ? freshPath : "wasm/fleet_manager.wasm";
  const localMgr = fs.readFileSync(wasmPath);
  const localHash = crypto.createHash("sha256").update(localMgr).digest("hex");

  const onChainWasm = await server.getContractWasmByContractId(m2.managerId);
  const onChainHash = crypto.createHash("sha256").update(onChainWasm).digest("hex");

  assert.equal(localHash, onChainHash, `Deployed manager WASM hash does not match ${wasmPath}!`);
  console.log(JSON.stringify({
    verified: true,
    comparedFile: wasmPath,
    managerId: m2.managerId,
    localSha256: localHash,
    onChainSha256: onChainHash,
    bytes: onChainWasm.length,
  }, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
