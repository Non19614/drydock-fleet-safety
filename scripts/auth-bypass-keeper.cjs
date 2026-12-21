#!/usr/bin/env node
// Permissionless Auth-Bypass Fraud-Proof Keeper (Option A):
// Inspects one or more AccountFleetManager contracts on Stellar Testnet.
// Whenever a PendingAcctPromo timelock is active, submits a permissionless
// `prove_auth_bypass()` transaction carrying a forged SorobanCredentialsAddress
// auth entry for the manager's burned-key canary account:
//   - If the staged candidate is honest, Soroban host rejects the forged auth
//     (Error(Auth, InvalidAction)) and nothing changes.
//   - If the staged candidate has a broken or probe-aware `__check_auth`, the tx
//     SUCCEEDS on-chain, immediately reverting the canary to prod, canceling Pending,
//     and pausing the manager — with zero privileged keys required.
//
// Usage:
//   ACCOUNT_FLEET_MANAGERS=C...,C... node scripts/auth-bypass-keeper.cjs
//   (Optional: KEEPER_SECRET_KEY=S... to pay fees; otherwise funds a disposable Testnet key via Friendbot)
const crypto = require("node:crypto");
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
  scValToNative,
} = require("@stellar/stellar-sdk");

const RPC_URL = process.env.STELLAR_RPC_URL || "https://soroban-testnet.stellar.org";
const NET = Networks.TESTNET;
const NET_ID = hash(Buffer.from(NET, "utf8"));
const server = new rpc.Server(RPC_URL);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function readView(kp, contractId, fn) {
  const tx = new TransactionBuilder(await server.getAccount(kp.publicKey()), { networkPassphrase: NET, fee: "100000" })
    .addOperation(new Contract(contractId).call(fn))
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (sim.error) throw new Error(`${fn} sim error: ${sim.error}`);
  return sim.result ? scValToNative(sim.result.retval) : null;
}

async function checkManager(keeper, mgrId) {
  const paused = await readView(keeper, mgrId, "is_paused");
  const pending = await readView(keeper, mgrId, "pending_promo");
  const canaryId = await readView(keeper, mgrId, "canary_account");
  if (!canaryId) return { mgrId, status: "not_bootstrapped" };
  if (paused) return { mgrId, canaryId, status: "already_paused" };
  if (!pending) return { mgrId, canaryId, status: "no_pending_timelock" };

  const latest = (await server.getLatestLedger()).sequence;
  const expLedger = latest + 100;
  const nonce = BigInt("0x" + crypto.randomBytes(7).toString("hex"));
  const invocation = new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: new Address(mgrId).toScAddress(),
        functionName: "prove_auth_bypass",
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
  const forgedSig = Keypair.random().sign(hash(preimage.toXDR()));
  const authEntry = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: new Address(canaryId).toScAddress(),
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
        contractAddress: new Address(mgrId).toScAddress(),
        functionName: "prove_auth_bypass",
        args: [],
      })
    ),
    auth: [authEntry],
  });

  let tx = new TransactionBuilder(await server.getAccount(keeper.publicKey()), { networkPassphrase: NET, fee: "250000" })
    .addOperation(op)
    .setTimeout(120)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (sim.error) {
    return { mgrId, canaryId, status: "honest_rejected_forged_auth", detail: sim.error.slice(0, 160) };
  }

  // Simulation succeeded -> candidate accepted forged auth! Submit fraud proof immediately!
  tx = rpc.assembleTransaction(tx, sim).build();
  tx.sign(keeper);
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error(`sendTransaction ERROR for ${mgrId}`);
  for (let i = 0; i < 45; i++) {
    await sleep(1200);
    const g = await server.getTransaction(sent.hash);
    if (g.status === "NOT_FOUND") continue;
    if (g.status !== "SUCCESS") throw new Error(`tx status=${g.status}`);
    return { mgrId, canaryId, status: "FRAUD_PROOF_EXECUTED_PAUSED", txHash: sent.hash, ledger: g.ledger };
  }
  throw new Error(`timeout waiting for ${sent.hash}`);
}

async function main() {
  const managers = (process.env.ACCOUNT_FLEET_MANAGERS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (managers.length === 0) {
    console.log(JSON.stringify({ status: "idle", note: "Set ACCOUNT_FLEET_MANAGERS=C... to watch active timelocks." }));
    return;
  }
  let keeper;
  if (process.env.KEEPER_SECRET_KEY) {
    keeper = Keypair.fromSecret(process.env.KEEPER_SECRET_KEY);
  } else {
    keeper = Keypair.random();
    await fetch(`https://friendbot.stellar.org/?addr=${keeper.publicKey()}`);
    await sleep(4000);
  }
  const results = [];
  for (const m of managers) {
    results.push(await checkManager(keeper, m));
  }
  console.log(JSON.stringify({ timestamp: new Date().toISOString(), results }, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
