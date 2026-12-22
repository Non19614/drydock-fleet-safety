// M6 Deployed-Equals-Built Verifier: compares SHA-256 of canonical CI-built WASM
// against the live deployed WASM bytecode fetched directly from Stellar Testnet.
// Pass `--fetch-out <path>` to save the fetched on-chain WASM for `gh attestation verify`.
const fs = require("node:fs");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");
const { rpc } = require("@stellar/stellar-sdk");

const server = new rpc.Server("https://soroban-testnet.stellar.org");

async function main() {
  const proofFile = fs.existsSync("e2e-factory-50-upgrade-proof.json")
    ? "e2e-factory-50-upgrade-proof.json"
    : fs.existsSync("guardian-recovery-proof.json")
    ? "guardian-recovery-proof.json"
    : "m2-m3-proof.json";
  const proof = JSON.parse(fs.readFileSync(proofFile, "utf8"));
  const useArtifact = process.argv.includes("--artifact");
  const fetchIdx = process.argv.indexOf("--fetch-out");
  const fetchOut = fetchIdx !== -1 ? process.argv[fetchIdx + 1] : null;
  const fetchFacIdx = process.argv.indexOf("--fetch-factory-out");
  const fetchFacOut = fetchFacIdx !== -1 ? process.argv[fetchFacIdx + 1] : null;
  const fetchAcctIdx = process.argv.indexOf("--fetch-acct-mgr-out");
  const fetchAcctOut = fetchAcctIdx !== -1 ? process.argv[fetchAcctIdx + 1] : null;
  const freshPath = "target/wasm32v1-none/release/fleet_manager.wasm";
  const wasmPath = (!useArtifact && fs.existsSync(freshPath)) ? freshPath : "wasm/fleet_manager.wasm";
  const localMgr = fs.readFileSync(wasmPath);
  const localHash = crypto.createHash("sha256").update(localMgr).digest("hex");

  const onChainWasm = await server.getContractWasmByContractId(proof.managerId);
  const onChainHash = crypto.createHash("sha256").update(onChainWasm).digest("hex");

  if (fetchOut) {
    fs.writeFileSync(fetchOut, onChainWasm);
  }

  assert.equal(localHash, onChainHash, `Deployed manager WASM hash does not match ${wasmPath}!`);

  let factoryCheck = null;
  if (proof.factoryId) {
    const freshFacPath = "target/wasm32v1-none/release/fleet_factory.wasm";
    const facPath = (!useArtifact && fs.existsSync(freshFacPath)) ? freshFacPath : "wasm/fleet_factory.wasm";
    const localFac = fs.readFileSync(facPath);
    const localFacHash = crypto.createHash("sha256").update(localFac).digest("hex");
    const onChainFac = await server.getContractWasmByContractId(proof.factoryId);
    const onChainFacHash = crypto.createHash("sha256").update(onChainFac).digest("hex");
    if (fetchFacOut) {
      fs.writeFileSync(fetchFacOut, onChainFac);
    }
    assert.equal(localFacHash, onChainFacHash, `Deployed factory WASM hash does not match ${facPath}!`);
    factoryCheck = {
      factoryId: proof.factoryId,
      comparedFile: facPath,
      fetchedOut: fetchFacOut,
      localSha256: localFacHash,
      onChainSha256: onChainFacHash,
      bytes: onChainFac.length,
    };
  }

  let accountFleetManagerCheck = null;
  if (fs.existsSync("account-fleet-proof.json")) {
    const acctProof = JSON.parse(fs.readFileSync("account-fleet-proof.json", "utf8"));
    if (acctProof.managerId) {
      const freshAcctPath = "target/wasm32v1-none/release/account_fleet_manager.wasm";
      const acctPath = (!useArtifact && fs.existsSync(freshAcctPath)) ? freshAcctPath : "wasm/account_fleet_manager.wasm";
      const localAcct = fs.readFileSync(acctPath);
      const localAcctHash = crypto.createHash("sha256").update(localAcct).digest("hex");
      const onChainAcct = await server.getContractWasmByContractId(acctProof.managerId);
      const onChainAcctHash = crypto.createHash("sha256").update(onChainAcct).digest("hex");
      if (fetchAcctOut) {
        fs.writeFileSync(fetchAcctOut, onChainAcct);
      }
      assert.equal(localAcctHash, onChainAcctHash, `Deployed account_fleet_manager WASM hash does not match ${acctPath}!`);
      accountFleetManagerCheck = {
        managerId: acctProof.managerId,
        comparedFile: acctPath,
        fetchedOut: fetchAcctOut,
        localSha256: localAcctHash,
        onChainSha256: onChainAcctHash,
        bytes: onChainAcct.length,
      };
    }
  }

  console.log(JSON.stringify({
    verified: true,
    proofFile,
    comparedFile: wasmPath,
    fetchedOut: fetchOut,
    managerId: proof.managerId,
    localSha256: localHash,
    onChainSha256: onChainHash,
    bytes: onChainWasm.length,
    factory: factoryCheck,
    accountFleetManager: accountFleetManagerCheck,
  }, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
