// M5 Watchdog Keeper: reads live FleetSafetyManager state on Stellar Testnet,
// checks pending promotions, timelock countdown, pause state, and emits JSON heartbeat.
const fs = require("node:fs");
const { rpc, Networks, TransactionBuilder, Contract, Account, scValToNative } = require("@stellar/stellar-sdk");

const NET = Networks.TESTNET;
const server = new rpc.Server("https://soroban-testnet.stellar.org");
const DUMMY = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";

async function read(cid, method) {
  const tx = new TransactionBuilder(new Account(DUMMY, "0"), { networkPassphrase: NET, fee: "10000" })
    .addOperation(new Contract(cid).call(method)).setTimeout(60).build();
  const sim = await server.simulateTransaction(tx);
  if (sim.error) return { error: sim.error.slice(0, 140) };
  return sim.result?.retval ? scValToNative(sim.result.retval) : null;
}

async function main() {
  const proofFile = fs.existsSync("e2e-factory-50-upgrade-proof.json")
    ? "e2e-factory-50-upgrade-proof.json"
    : "m2-m3-proof.json";
  const proof = JSON.parse(fs.readFileSync(proofFile, "utf8"));
  const cid = process.argv[2] || proof.managerId;
  const latest = await server.getLatestLedger();
  const [prodWasm, canaryWasm, pending, paused, nonce] = await Promise.all([
    read(cid, "prod_wasm"),
    read(cid, "canary_wasm"),
    read(cid, "pending"),
    read(cid, "is_paused"),
    read(cid, "guardian_nonce"),
  ]);
  const toHex = (v) => (v && Buffer.isBuffer(v) ? v.toString("hex") : v);
  console.log(JSON.stringify({
    heartbeatAt: new Date().toISOString(),
    ledger: latest.sequence,
    managerId: cid,
    prodWasm: toHex(prodWasm),
    canaryWasm: toHex(canaryWasm),
    pending,
    paused,
    guardianNonce: typeof nonce === "bigint" ? nonce.toString() : nonce,
    status: paused ? "PAUSED_GUARDIAN_LOCK" : pending ? "PENDING_TIMELOCK" : "HEALTHY",
  }, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
