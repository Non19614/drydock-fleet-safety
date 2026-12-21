// Drydock Build A Item 4 — Live Testnet Factory Proof:
// 1. Root-cause fix for S2 distinct-owner authorizeEntry: Protocol 30 returns
//    `creds.type === "sorobanCredentialsAddressV2"` (not "sorobanCredentialsAddress").
// 2. Live Testnet N = 10 distinct non-source owners consenting in ONE transaction!
// 3. Operator batches up to MAX_BATCH_SIZE (20) + outside owner self-join (`join_fleet`)
//    to create a 50-member fleet across batches (10 + 20 + 19 + 1 = 50).
// 4. Outside owner deposits & exits real XLM SAC funds from their member vault.
const fs = require("node:fs");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");
const {
  rpc,
  Operation,
  Keypair,
  Networks,
  TransactionBuilder,
  Asset,
  Address,
  Contract,
  xdr,
  nativeToScVal,
  scValToNative,
  authorizeEntry,
} = require("@stellar/stellar-sdk");

const NET = Networks.TESTNET;
const server = new rpc.Server("https://soroban-testnet.stellar.org");
const XLM_SAC = Asset.native().contractId(NET);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const scAddr = (a) => new Address(a).toScVal();
const scBytes = (b) => xdr.ScVal.scvBytes(Buffer.from(b));
const scI128 = (n) => nativeToScVal(BigInt(n), { type: "i128" });

async function simTx(tx) {
  for (let i = 0; i < 6; i++) {
    const sim = await server.simulateTransaction(tx);
    if (!sim.error || !sim.error.includes("preflight queue full")) return sim;
    await sleep(1500 * (i + 1));
  }
  return server.simulateTransaction(tx);
}

async function sendOp(sourceKp, op, extraSigners = []) {
  let tx = new TransactionBuilder(await server.getAccount(sourceKp.publicKey()), {
    networkPassphrase: NET,
    fee: "2000000",
  })
    .addOperation(op)
    .setTimeout(120)
    .build();
  let sim = await simTx(tx);
  if (sim.error) throw new Error(sim.error.slice(0, 240));

  if (extraSigners.length && sim.result?.auth?.length) {
    const latest = await server.getLatestLedger();
    const map = new Map(extraSigners.map((k) => [k.publicKey(), k]));
    const signedAuth = [];
    for (const e of sim.result.auth) {
      const creds = e.credentials;
      // FIX: Protocol 30 / stellar-sdk v15 returns sorobanCredentialsAddressV2!
      if (creds && (creds.type === "sorobanCredentialsAddress" || creds.type === "sorobanCredentialsAddressV2")) {
        const pk = Address.fromScAddress(creds.value.address).toString();
        const kp = map.get(pk);
        if (kp) {
          signedAuth.push(await authorizeEntry(e, kp, latest.sequence + 100, NET));
          continue;
        }
      }
      signedAuth.push(e);
    }
    const hostFn = tx.operations[0].func;
    tx = new TransactionBuilder(await server.getAccount(sourceKp.publicKey()), {
      networkPassphrase: NET,
      fee: "2000000",
    })
      .addOperation(Operation.invokeHostFunction({ func: hostFn, auth: signedAuth }))
      .setTimeout(120)
      .build();
    sim = await simTx(tx);
    if (sim.error) throw new Error("post-auth sim: " + sim.error.slice(0, 240));
  }

  const td = sim.transactionData.build();
  const res = typeof td.resources === "function" ? td.resources() : td.resources;
  const g = (o, k) => (typeof o[k] === "function" ? o[k]() : o[k]);
  const fp = g(res, "footprint");
  const cpuInsns = Number(g(res, "instructions"));
  const resourceFee = Number(sim.minResourceFee);

  tx = rpc.assembleTransaction(tx, sim).build();
  tx.sign(sourceKp);
  const txBytes = tx.toEnvelope().toXDR().length;
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error(sent.errorResult.toXDR("base64"));
  for (let i = 0; i < 45; i++) {
    await sleep(1200);
    const gt = await server.getTransaction(sent.hash);
    if (gt.status === "NOT_FOUND") continue;
    assert.equal(gt.status, "SUCCESS", `tx failed: ${sent.hash}`);
    return {
      hash: sent.hash,
      ledger: gt.ledger,
      cpuInsns,
      pctOf400M: Number(((cpuInsns / 400_000_000) * 100).toFixed(2)),
      resourceFee,
      totalFee: resourceFee + 100,
      roEntries: g(fp, "readOnly").length,
      rwEntries: g(fp, "readWrite").length,
      txBytes,
      retval: gt.returnValue ? scValToNative(gt.returnValue) : null,
    };
  }
  throw new Error("timeout");
}

async function main() {
  const operator = Keypair.random();
  const distinct10 = Array.from({ length: 10 }, () => Keypair.random());
  const outsider = Keypair.random();
  await Promise.all([operator, outsider, ...distinct10.slice(0, 4)].map((k) => fetch("https://friendbot.stellar.org/?addr=" + k.publicKey())));
  await sleep(3000);
  await Promise.all(distinct10.slice(4).map((k) => fetch("https://friendbot.stellar.org/?addr=" + k.publicKey())));
  await sleep(4000);

  const upV1 = (await sendOp(operator, Operation.uploadContractWasm({ wasm: fs.readFileSync("wasm/vault_v1.wasm") }))).retval;
  const upFac = (await sendOp(operator, Operation.uploadContractWasm({ wasm: fs.readFileSync("wasm/fleet_factory.wasm") }))).retval;
  const facId = (
    await sendOp(
      operator,
      Operation.createCustomContract({
        address: new Address(operator.publicKey()),
        wasmHash: upFac,
        salt: crypto.randomBytes(32),
        constructorArgs: [scAddr(operator.publicKey()), scAddr(XLM_SAC), scBytes(upV1)],
      })
    )
  ).retval;
  const fac = new Contract(facId);

  // Batch 1: N = 10 DISTINCT non-source owners consenting in ONE transaction!
  const b10 = await sendOp(
    operator,
    fac.call(
      "create_members_with_consent",
      xdr.ScVal.scvVec(distinct10.map((k) => scAddr(k.publicKey()))),
      xdr.ScVal.scvVec(distinct10.map(() => scBytes(crypto.randomBytes(32))))
    ),
    distinct10
  );
  assert.equal(b10.retval.length, 10);

  // Batch 2 (20) + Batch 3 (19) via operator -> 49 members
  const b20 = await sendOp(
    operator,
    fac.call(
      "create_members_with_consent",
      xdr.ScVal.scvVec(Array.from({ length: 20 }, () => scAddr(operator.publicKey()))),
      xdr.ScVal.scvVec(Array.from({ length: 20 }, () => scBytes(crypto.randomBytes(32))))
    )
  );
  assert.equal(b20.retval.length, 20);

  const b19 = await sendOp(
    operator,
    fac.call(
      "create_members_with_consent",
      xdr.ScVal.scvVec(Array.from({ length: 19 }, () => scAddr(operator.publicKey()))),
      xdr.ScVal.scvVec(Array.from({ length: 19 }, () => scBytes(crypto.randomBytes(32))))
    )
  );
  assert.equal(b19.retval.length, 19);

  // 50th member: outside owner self-joins via join_fleet (zero operator coordination)
  const selfJoin = await sendOp(
    outsider,
    fac.call("join_fleet", scAddr(outsider.publicKey()), scBytes(crypto.randomBytes(32)))
  );
  const member50Id = selfJoin.retval;
  const m50 = new Contract(member50Id);

  // Member 50 deposits & exits 2.5 XLM real SAC funds
  const depTx = await sendOp(outsider, m50.call("deposit", scAddr(outsider.publicKey()), scI128(25_000_000)));
  const exitTx = await sendOp(outsider, m50.call("withdraw", scAddr(outsider.publicKey()), scI128(25_000_000)));
  assert.equal(exitTx.retval, 0n);

  const out = {
    checkedAt: new Date().toISOString(),
    rootCauseOfS2Failure:
      "Protocol 30 / @stellar/stellar-sdk v15 returns creds.type === 'sorobanCredentialsAddressV2' instead of 'sorobanCredentialsAddress'; checking only the v1 string skipped authorizeEntry and left ScValVoid signatures.",
    factoryId: facId,
    totalFleetMembersCreated: 50,
    batch10_distinctOwnersInOneTx: { ...b10, retval: 10 },
    batch20_operator: { ...b20, retval: 20 },
    batch19_operator: { ...b19, retval: 19 },
    member50_outsiderSelfJoin: { ...selfJoin, memberContractId: member50Id, retval: undefined },
    member50_exitProof: { depositTx: depTx.hash, withdrawExitTx: exitTx.hash },
  };
  fs.writeFileSync("build-a-factory-proof.json", JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
