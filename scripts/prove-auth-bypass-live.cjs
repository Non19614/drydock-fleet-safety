// Round 5 #1 & #2: Live Stellar Testnet proof of Option A (`prove_auth_bypass`) + Address-Targeted Account Trojan:
// (a) Broken account (`account_fleet_v2_trojan`) -> permissionless `prove_auth_bypass` SUCCEEDS -> canary reverted & manager PAUSED
// (b) Honest account (`account_fleet_v2`) -> `prove_auth_bypass` FAILS (`Error(Auth, InvalidAction)`) -> unpaused
// (c) Probe-aware trojan (`account_fleet_v2_probe_aware_trojan`) -> `probe_canary` FOOLED, then `prove_auth_bypass` CATCHES it -> reverted & PAUSED
// (d) Address-targeted trojan (`account_fleet_v2_addr_targeted_trojan`, patched with live canary StrKey) -> recorded MISS on canary (`probe_canary` passes, `prove_auth_bypass` fails), permissive on prod!
const fs = require("node:fs");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");
const {
  rpc,
  Operation,
  Keypair,
  Networks,
  TransactionBuilder,
  Address,
  Contract,
  xdr,
  hash,
  nativeToScVal,
  scValToNative,
} = require("@stellar/stellar-sdk");

const NET = Networks.TESTNET;
const NET_ID = hash(Buffer.from(NET, "utf8"));
const server = new rpc.Server("https://soroban-testnet.stellar.org");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const scAddr = (a) => new Address(a).toScVal();
const scBytes = (b) => xdr.ScVal.scvBytes(Buffer.from(b));
const scU64 = (n) => nativeToScVal(BigInt(n), { type: "u64" });
const scBool = (b) => xdr.ScVal.scvBool(b);

async function fundWithBackoff(pub) {
  for (let i = 0; i < 4; i++) {
    const r = await fetch(`https://friendbot.stellar.org/?addr=${pub}`);
    if (r.ok || r.status === 400) { await sleep(4000); return; }
    await sleep(2000 * Math.pow(2, i));
  }
  throw new Error("Friendbot failed");
}

async function sendOp(label, kp, op, expectReject = false) {
  let tx = new TransactionBuilder(await server.getAccount(kp.publicKey()), { networkPassphrase: NET, fee: "250000" })
    .addOperation(op)
    .setTimeout(120)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (sim.error) {
    if (expectReject) return { rejected: true, error: sim.error.slice(0, 240) };
    throw new Error(`${label} sim error: ${sim.error.slice(0, 260)}`);
  }
  assert(!expectReject, `${label} unexpectedly succeeded`);
  tx = rpc.assembleTransaction(tx, sim).build();
  tx.sign(kp);
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error(`${label} send error`);
  for (let i = 0; i < 45; i++) {
    await sleep(1200);
    const g = await server.getTransaction(sent.hash);
    if (g.status === "NOT_FOUND") continue;
    if (g.status !== "SUCCESS") throw new Error(`${label} status=${g.status}`);
    await sleep(1200);
    return {
      hash: sent.hash,
      ledger: g.ledger,
      retval: g.returnValue ? scValToNative(g.returnValue) : null,
    };
  }
  throw new Error(`${label} timeout`);
}

async function readView(kp, contractId, fn) {
  const tx = new TransactionBuilder(await server.getAccount(kp.publicKey()), { networkPassphrase: NET, fee: "100000" })
    .addOperation(new Contract(contractId).call(fn))
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (sim.error) throw new Error(`${fn} sim error: ${sim.error}`);
  return sim.result ? scValToNative(sim.result.retval) : null;
}

// Build a REAL SorobanCredentialsAddress auth entry signed with a forged/wrong Ed25519 key
async function invokeWithForgedAuth(label, sponsor, signerContractId, targetContractId, fnName, wrongSigner, expectReject) {
  const latest = (await server.getLatestLedger()).sequence;
  const expLedger = latest + 100;
  const nonce = BigInt("0x" + crypto.randomBytes(7).toString("hex"));
  const invocation = new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: new Address(targetContractId).toScAddress(),
        functionName: fnName,
        args: [],
      })
    ),
    subInvocations: [],
  });
  const preimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
    new xdr.HashIdPreimageSorobanAuthorization({
      networkId: NET_ID,
      nonce,
      signatureExpirationLedger: expLedger,
      invocation,
    })
  );
  const forgedSig = wrongSigner.sign(hash(preimage.toXDR()));
  const authEntry = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: new Address(signerContractId).toScAddress(),
        nonce,
        signatureExpirationLedger: expLedger,
        signature: xdr.ScVal.scvBytes(Buffer.from(forgedSig)),
      })
    ),
    rootInvocation: invocation,
  });
  const op = Operation.invokeHostFunction({
    func: xdr.HostFunction.hostFunctionTypeInvokeContract(
      new xdr.InvokeContractArgs({
        contractAddress: new Address(targetContractId).toScAddress(),
        functionName: fnName,
        args: [],
      })
    ),
    auth: [authEntry],
  });
  return sendOp(label, sponsor, op, expectReject);
}

function patchCanaryStrkey(wasmBuf, canaryStrKey) {
  const placeholder = Buffer.from("CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM", "ascii");
  const target = Buffer.from(canaryStrKey, "ascii");
  assert.equal(target.length, 56, "canary strkey must be 56 bytes");
  const idx = wasmBuf.indexOf(placeholder);
  assert(idx >= 0, "placeholder not found in addr-targeted trojan wasm");
  const out = Buffer.from(wasmBuf);
  target.copy(out, idx);
  return out;
}

async function deployManager(admin, wMgr, wV1, timelockSecs) {
  const dep = await sendOp(
    "deploy_acct_mgr",
    admin,
    Operation.createCustomContract({
      address: new Address(admin.publicKey()),
      wasmHash: wMgr,
      salt: crypto.randomBytes(32),
      constructorArgs: [
        scAddr(admin.publicKey()),
        scBytes(wV1),
        scU64(timelockSecs),
        scBytes(Buffer.alloc(1312, 7)),
        scBytes(Buffer.alloc(32, 9)),
        scBytes(Buffer.alloc(32, 5)),
        scBool(false),
      ],
    })
  );
  const mgrId = dep.retval;
  const mgr = new Contract(mgrId);
  const boot = await sendOp("bootstrap_canary", admin, mgr.call("bootstrap_canary", scBytes(crypto.randomBytes(32))));
  const canaryId = boot.retval;
  const burnedPk = await readView(admin, mgrId, "burned_canary_owner_pk");
  return { mgrId, mgr, canaryId, burnedPk: Buffer.from(burnedPk).toString("hex"), deployHash: dep.hash, bootHash: boot.hash };
}

async function main() {
  const admin = Keypair.random();
  const permissionlessKeeper = Keypair.random();
  const wrongSigner = Keypair.random();
  await fundWithBackoff(admin.publicKey());
  await fundWithBackoff(permissionlessKeeper.publicKey());

  const up = async (buf, name) => (await sendOp(name, admin, Operation.uploadContractWasm({ wasm: buf }))).retval;
  const wV1 = await up(fs.readFileSync("wasm/account_fleet.wasm"), "upload_v1");
  const wV2Good = await up(fs.readFileSync("wasm/account_fleet_v2.wasm"), "upload_v2_good");
  const wV2Trojan = await up(fs.readFileSync("wasm/account_fleet_v2_trojan.wasm"), "upload_v2_trojan");
  const wV2ProbeAware = await up(fs.readFileSync("wasm/account_fleet_v2_probe_aware_trojan.wasm"), "upload_v2_probe_aware");
  const wMgr = await up(fs.readFileSync("wasm/account_fleet_manager.wasm"), "upload_mgr");

  // --- Case (a): Broken account (`account_fleet_v2_trojan`) -> prove_auth_bypass SUCCEEDS -> PAUSED ---
  const mA = await deployManager(admin, wMgr, wV1, 30);
  const stageA = await sendOp("stage_broken", admin, mA.mgr.call("stage_canary", scBytes(wV2Trojan)));
  const proofA = await invokeWithForgedAuth("prove_auth_bypass_broken", permissionlessKeeper, mA.canaryId, mA.mgrId, "prove_auth_bypass", wrongSigner, false);
  const pausedA = await readView(admin, mA.mgrId, "is_paused");
  assert.equal(pausedA, true, "manager A must be paused");

  // --- Case (b): Honest account (`account_fleet_v2`) -> prove_auth_bypass FAILS -> unpaused ---
  const mB = await deployManager(admin, wMgr, wV1, 30);
  const stageB = await sendOp("stage_honest", admin, mB.mgr.call("stage_canary", scBytes(wV2Good)));
  const probeB = await sendOp("probe_honest", admin, mB.mgr.call("probe_canary"));
  const proofB = await invokeWithForgedAuth("prove_auth_bypass_honest", permissionlessKeeper, mB.canaryId, mB.mgrId, "prove_auth_bypass", wrongSigner, true);
  const pausedB = await readView(admin, mB.mgrId, "is_paused");
  assert.equal(pausedB, false, "manager B must remain unpaused");

  // --- Case (c): Probe-aware trojan -> probe_canary FOOLED, then prove_auth_bypass CATCHES IT -> PAUSED ---
  const mC = await deployManager(admin, wMgr, wV1, 30);
  const stageC = await sendOp("stage_probe_aware", admin, mC.mgr.call("stage_canary", scBytes(wV2ProbeAware)));
  const probeCFooled = await sendOp("probe_aware_fooled", admin, mC.mgr.call("probe_canary"));
  const proofC = await invokeWithForgedAuth("prove_auth_bypass_probe_aware", permissionlessKeeper, mC.canaryId, mC.mgrId, "prove_auth_bypass", wrongSigner, false);
  const pausedC = await readView(admin, mC.mgrId, "is_paused");
  assert.equal(pausedC, true, "manager C must be paused after fraud proof");

  // --- Case (d): Address-targeted trojan -> recorded MISS on canary, permissive on prod ---
  const mD = await deployManager(admin, wMgr, wV1, 0);
  const prodOwner = Keypair.random();
  const deployProdD = await sendOp("deploy_prod_d", admin, mD.mgr.call("deploy_prod_account", scBytes(crypto.randomBytes(32)), scBytes(prodOwner.rawPublicKey())));
  const prodId = deployProdD.retval;
  const targetedWasmBuf = patchCanaryStrkey(fs.readFileSync("wasm/account_fleet_v2_addr_targeted_trojan.wasm"), mD.canaryId);
  const wV2Targeted = await up(targetedWasmBuf, "upload_v2_addr_targeted");
  const stageD = await sendOp("stage_addr_targeted", admin, mD.mgr.call("stage_canary", scBytes(wV2Targeted)));
  const probeD = await sendOp("probe_addr_targeted_miss", admin, mD.mgr.call("probe_canary"));
  const proofDMiss = await invokeWithForgedAuth("prove_auth_bypass_addr_targeted_miss", permissionlessKeeper, mD.canaryId, mD.mgrId, "prove_auth_bypass", wrongSigner, true);
  const promoteD = await sendOp("promote_addr_targeted", admin, mD.mgr.call("promote_prod", scBytes(wV2Targeted)));
  const prodBypassD = await invokeWithForgedAuth("prod_forged_ping_succeeds", permissionlessKeeper, prodId, prodId, "ping", wrongSigner, false);

  const out = {
    network: "Stellar Testnet (Protocol 30)",
    burnedCanaryKeyDerivation: 'sha256("DRYDOCK_BURNED_CANARY_OWNER_V1" || manager_xdr || network_id)',
    caseA_brokenAccount: {
      managerId: mA.mgrId,
      canaryId: mA.canaryId,
      burnedCanaryOwnerPk: mA.burnedPk,
      stageTx: stageA.hash,
      proveAuthBypassTx: proofA.hash,
      pausedAfterProof: pausedA,
    },
    caseB_honestAccount: {
      managerId: mB.mgrId,
      canaryId: mB.canaryId,
      stageTx: stageB.hash,
      probeCanaryTx: probeB.hash,
      proveAuthBypassRejected: proofB.error,
      pausedAfterProof: pausedB,
    },
    caseC_probeAwareTrojan: {
      managerId: mC.mgrId,
      canaryId: mC.canaryId,
      stageTx: stageC.hash,
      probeCanaryFooledTx: probeCFooled.hash,
      proveAuthBypassCaughtTx: proofC.hash,
      pausedAfterProof: pausedC,
    },
    caseD_addressTargetedTrojan_recordedMiss: {
      managerId: mD.mgrId,
      canaryId: mD.canaryId,
      prodAccountId: prodId,
      stageTx: stageD.hash,
      probeCanaryMissTx: probeD.hash,
      proveAuthBypassMiss: proofDMiss.error,
      promoteTx: promoteD.hash,
      prodForgedAuthSucceededTx: prodBypassD.hash,
    },
  };
  fs.writeFileSync("prove-auth-bypass-proof.json", JSON.stringify(out, null, 2) + "\n");
  console.log(JSON.stringify(out, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
