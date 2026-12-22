export interface ReplayStep {
  title: string;
  detail: string;
  tx: string | null;
  status: "neutral" | "danger" | "safe";
  balanceXlm: string;
}

export const USUAL_SELF_TEST_STEPS: ReplayStep[] = [
  {
    title: "1. Bad update staged on canary",
    detail: "v2_trojan.wasm staged on CAP-0085 canary pointer.",
    tx: "953c1b4e9e3bd354ae2ce1a309623d8ced2c9a97d8a893d4ef8b97d58324cc2f",
    status: "neutral",
    balanceXlm: "2.50 XLM",
  },
  {
    title: "2. Manager self-probe passes (fooled)",
    detail: "0.10 XLM admin self-test returns true; trojan hides from admin.",
    tx: "062a42189664dc4962174c5563255a546b2805ff94dc8bcba1bf31f6e5072d4c",
    status: "danger",
    balanceXlm: "2.50 XLM",
  },
  {
    title: "3. Promoted to every user vault",
    detail: "One CAP-0085 transaction switches production fleet to v2_trojan.",
    tx: "d404a122ec1e8e4e5b3cc664cfcacca07207054c9e0c336c75aceb3830e49494",
    status: "danger",
    balanceXlm: "2.50 XLM",
  },
  {
    title: "4. Ada withdraws — drained to 0.00 XLM",
    detail: "Real XLM SAC transfer redirected +2.50 XLM to manager; Ada received 0.",
    tx: "3999c9e3ddda2e14560c77dc8a4caa7194767a51aae23617d1c946fdfa037463",
    status: "danger",
    balanceXlm: "0.00 XLM",
  },
];

export const DRYDOCK_STEPS: ReplayStep[] = [
  {
    title: "1. Same bad update staged on canary",
    detail: "Identical v2_trojan.wasm staged on isolated CAP-0085 canary pointer.",
    tx: "ce96d8153a2b89fb1bcf25ed1c36988de061cb11093068cbaa958fccfb944794",
    status: "neutral",
    balanceXlm: "2.50 XLM",
  },
  {
    title: "2. Independent non-admin check catches drain",
    detail: "2-cycle real XLM SAC check detects missing depositor delta (code = 4).",
    tx: "fe1814d1c397d81306e9a83686e8e9426284ad4bd16e7fdd481cd4177a7eb735",
    status: "safe",
    balanceXlm: "2.50 XLM",
  },
  {
    title: "3. Promotion blocked on-chain (Error #4)",
    detail: "Manager refuses promote_prod; production fleet stays on v1.",
    tx: "fe1814d1c397d81306e9a83686e8e9426284ad4bd16e7fdd481cd4177a7eb735",
    status: "safe",
    balanceXlm: "2.50 XLM",
  },
  {
    title: "4. Ada keeps her full 2.50 XLM",
    detail: "Vault remains on unchanged v1; Ada withdraws intact at any time.",
    tx: "b5958b5f6aae999d25c5f839b14ae59ac293d3fbc5d08d98769e73a1314749ca",
    status: "safe",
    balanceXlm: "2.50 XLM",
  },
];

export const TIMELOCK_RECORDED = {
  exitDuringTimelockTx: "b5958b5f6aae999d25c5f839b14ae59ac293d3fbc5d08d98769e73a1314749ca",
  guardianVetoPauseTx: "70defe2f2cec1994ead7cf58c897622313fc97c2c58ee8b04528a191cd721221",
  exitWhilePausedTx: "b975b1cb3d8e39b0f9071faab262360151b12624d4250723baa1fc7a179a6b1d",
  promote50MembersTx: "778756dd6f246a2ceb4fa19fa52dc66bc6416cb3b9e53c5d0df19955866fb0b6",
};

export interface DeploymentRow {
  contract: string;
  role: string;
  contractId: string | null;
  wasmSha256: string;
  proofFile: string;
  attestationUrl: string;
}

export const CURRENT_DEPLOYMENTS: DeploymentRow[] = [
  {
    contract: "FleetSafetyManager",
    role: "Vault fleet CAP-0085 manager (multi-actor canary, timelock, 3-of-5 ML-DSA-44, SEP-55)",
    contractId: "CBB3X46BKFFHUEGITWXOXLXQORHFOHXILJ32YB2AMJ72OBDDGMHWVABK",
    wasmSha256: "05ae3b10a38d901f9af71896b74a2844f630c40ddcf82878a45bd65ef01711eb",
    proofFile: "e2e-factory-50-upgrade-proof.json",
    attestationUrl: "https://github.com/Non19614/drydock-fleet-safety/attestations/84926926",
  },
  {
    contract: "FleetConsentFactory",
    role: "Consent-gated fleet factory pointing members to manager ExternalRef(\"prod\")",
    contractId: "CDDDZUEZCIHPGOU52EV3ECDTZIN2OKLMRMLIGMZTBLVUP6RX2DGNXWBI",
    wasmSha256: "8d69fa5566818bfbd4f3544bb619e3fa7adf8139adc919f1792481a298837974",
    proofFile: "e2e-factory-50-upgrade-proof.json",
    attestationUrl: "https://github.com/Non19614/drydock-fleet-safety/actions/runs/50976541968",
  },
  {
    contract: "AccountFleetManager",
    role: "Smart-account fleet manager (probe_canary, permissionless prove_auth_bypass, ML-DSA-44)",
    contractId: "CDYCFPSAE3UPKBDIZEKAR6XNIWABA62VJNKAGH2WQOJT7J4ZU3YBE5B6",
    wasmSha256: "305200e2ae0ad521ef1cf04a89dbcc8d6afcee24a06d9ced84a5f73a5574e951",
    proofFile: "account-fleet-proof.json",
    attestationUrl: "https://github.com/Non19614/drydock-fleet-safety/actions/runs/50976541968",
  },
  {
    contract: "VaultV1",
    role: "Initial vault fleet executable (pure CAP-0085, no legacy upgrade())",
    contractId: null,
    wasmSha256: "d3f05509d9bc9f9be3dbc664beafc6454288f2625918395c91cb1bdf860c8f8f",
    proofFile: "e2e-factory-50-upgrade-proof.json",
    attestationUrl: "https://github.com/Non19614/drydock-fleet-safety/actions/runs/50976541968",
  },
  {
    contract: "VaultV2Good",
    role: "Honest v2 vault upgrade target",
    contractId: null,
    wasmSha256: "00d43a0426f9f64b1fce9438539ccc3a66dc38a4659e95c4ca633857191bde34",
    proofFile: "e2e-factory-50-upgrade-proof.json",
    attestationUrl: "https://github.com/Non19614/drydock-fleet-safety/actions/runs/50976541968",
  },
  {
    contract: "AccountFleetV1",
    role: "Initial custom-account (__check_auth) executable",
    contractId: "CBRJMH4IGCNPXWOMMB6HHMEYRP4HD2HBFVIOSZWKSMDCUCIUYQHUHDM2",
    wasmSha256: "b915bcafbfe87042d145f074d38d37c769226bb716367d1e4fc1ab2883057f2d",
    proofFile: "account-fleet-proof.json",
    attestationUrl: "https://github.com/Non19614/drydock-fleet-safety/actions/runs/50976541968",
  },
];

export type Criterion = "Working product" | "Innovation" | "Market fit" | "Code quality";

export interface Claim {
  id: string;
  criterion: Criterion;
  title: string;
  cmd: string | null;
  expect: string;
  txs: { label: string; hash: string }[];
  src: string;
}

export const CLAIMS: Claim[] = [
  { id: "c1", criterion: "Working product", title: "The usual self-test promotes a bad update and Ada's 2.5 XLM is drained", cmd: "npm test", expect: "PASS tx naive_victim_withdraw_drained (Ada's balance change 0, manager +25000000 stroops)", txs: [{ label: "Promote", hash: "d404a122ec1e8e4e5b3cc664cfcacca07207054c9e0c336c75aceb3830e49494" }, { label: "Drain", hash: "3999c9e3ddda2e14560c77dc8a4caa7194767a51aae23617d1c946fdfa037463" }], src: "m0-proof.json" },
  { id: "c2", criterion: "Working product", title: "The multi-user check rejects the same update and production stays on v1", cmd: "npm test", expect: "PASS tx multi_probe_trojan_rejected (code = 4)", txs: [{ label: "Reject", hash: "fe1814d1c397d81306e9a83686e8e9426284ad4bd16e7fdd481cd4177a7eb735" }], src: "m0-proof.json" },
  { id: "c3", criterion: "Working product", title: "A fresh live run on new testnet accounts reproduces the split", cmd: "npm test -- --fresh", expect: "PASS in about 80 seconds, Node only, no wallet (disposable Friendbot accounts)", txs: [], src: "scripts/judge-verify.cjs" },
  { id: "c4", criterion: "Working product", title: "A mandatory wait after the check, and owners can exit under v1", cmd: "npm run m2-m3", expect: "Early promote rejected (contract error #8); owner withdraws 2.5 XLM under v1", txs: [{ label: "Owner exit", hash: "225b659b7ef585c5a5450e4ab8e2894dfc7147172a350f2f961e9b50beead927" }], src: "m2-m3-proof.json" },
  { id: "c5", criterion: "Working product", title: "Owners can exit while an upgrade is pending and while the manager is paused", cmd: "node scripts/s1-exit-live.cjs", expect: "Early promote #8; 2.5 XLM withdrawn during the wait and again while paused", txs: [{ label: "Exit while pending", hash: "b5958b5f6aae999d25c5f839b14ae59ac293d3fbc5d08d98769e73a1314749ca" }, { label: "Exit while paused", hash: "b975b1cb3d8e39b0f9071faab262360151b12624d4250723baa1fc7a179a6b1d" }], src: "s1-exit-proof.json" },
  { id: "c6", criterion: "Working product", title: "A 3-of-5 post-quantum guardian quorum (ML-DSA-44) vetoes and pauses", cmd: "node scripts/build-a-guardian-3of5-live.cjs", expect: "2-of-5 and duplicate signers denied (#16, #17); full veto uses 1.728% of the 400M instruction limit", txs: [{ label: "3-of-5 veto", hash: "70defe2f2cec1994ead7cf58c897622313fc97c2c58ee8b04528a191cd721221" }, { label: "Single-guardian veto", hash: "2327c9a1801b7bb9728d142369dd1023225b1c3ead3c1770454b799c222a8916" }], src: "build-a-guardian-3of5-proof.json" },
  { id: "c7", criterion: "Working product", title: "A signed-build gate (SEP-55) blocks unattested code; rollback is one transaction", cmd: "npm run m2-m3", expect: "Unattested promote rejected (#11); attested promote succeeds; rollback restores v1", txs: [{ label: "Attest", hash: "d1777d9a3e8b2cf60a4247f297811723f0e77298fca3799e5d13d9c1fbf07b00" }, { label: "Promote", hash: "85397b0896c58b08455332d5351a94e88d6028db816d750675280107dfa46c9f" }, { label: "Rollback", hash: "7e4122e27e7fc3d4d4635c2e2ebca56e3c3ca236aee7e5879ed7a1816b4e0252" }], src: "m2-m3-proof.json" },
  { id: "c8", criterion: "Working product", title: "A 50-member fleet is upgraded v1 to v2 in one transaction after the gates", cmd: "node -e \"const p=require('./e2e-factory-50-upgrade-proof.json');console.log(p.versionsBeforePromote,p.versionsAfter1TxPromote)\"", expect: "{ v1Count: 50, total: 50 } then { v2Count: 50, total: 50 }", txs: [{ label: "Promote all 50", hash: "778756dd6f246a2ceb4fa19fa52dc66bc6416cb3b9e53c5d0df19955866fb0b6" }, { label: "Fleet joined", hash: "820401f2c4c9e367fba53bca69f254e26944b09854f9650a1b1e593793b8a0ce" }], src: "e2e-factory-50-upgrade-proof.json" },
  { id: "c9", criterion: "Working product", title: "The deployed contracts equal the attested build", cmd: "node scripts/check-deployed-equals-built.cjs --artifact", expect: "All 3 canonical contracts match their attested WASM SHA-256 hashes", txs: [], src: "scripts/check-deployed-equals-built.cjs" },
  { id: "c10", criterion: "Innovation", title: "31 labelled synthetic bad updates: usual self-test 4, multi-user check 18, plus 2 caught by the fake-signature test", cmd: "STELLAR_CLI_VERSION=30.1.0 cargo test --workspace", expect: "4/31 vs 18/31, and 20/31 with the negative-auth probe; 11/31 only stopped by later layers", txs: [], src: "JUDGES.md" },
  { id: "c11", criterion: "Innovation", title: "A frozen holdout of 15 fresh bad updates, run once", cmd: "node scripts/holdout-static-diff.cjs", expect: "12/15 (80.0%) intended catches; misses H02, H07, H12 are listed", txs: [], src: "holdout-static-diff-proof.json" },
  { id: "c12", criterion: "Innovation", title: "Anyone can prove a smart account accepts forged signatures; the manager then pauses", cmd: "node scripts/prove-auth-bypass-live.cjs", expect: "Broken account caught and paused; honest account rejected; probe-aware trojan caught; address-targeted trojan is a recorded miss", txs: [{ label: "Caught", hash: "4fd23ced009de9f1438c5426c457abf5ed9a2d34765edd05d2f4019cbca781d0" }, { label: "Recorded miss (forged auth succeeded)", hash: "ea5be72b119f228d1bd318ebf1a3da405bcd0bcd3fb7e6d142b41a6049ae50e4" }], src: "prove-auth-bypass-proof.json" },
  { id: "c13", criterion: "Innovation", title: "Guardian recovery: long delay, any one guardian cancels, executes on silence", cmd: "node scripts/guardian-recovery-live.cjs", expect: "Early execute #8; single guardian cancels; re-proposal executes after silence; the replacement guardian can veto", txs: [{ label: "Cancel", hash: "852cd1b38048e1082d48743f16608f6a8441a107e7c01731eb0e7abb46816b0f" }, { label: "Execute after silence", hash: "3546b410d85b8cb1c88bcb580740afb070973b89c1694fb92487d602b54e36f4" }, { label: "Replacement veto", hash: "c5d1f53d95ad9c5f06f07125e063b696decb3baa05a7506f87e86ea16d6feb44" }], src: "guardian-recovery-proof.json" },
  { id: "c14", criterion: "Market fit", title: "Mainnet census: how many contracts can replace their own code", cmd: "node scripts/census-v3-top50.cjs", expect: "50/50 top code hashes fetched; 35/50 upgradeable, 155,652 of 165,180 instances", txs: [], src: "stellar-census-v3-top50.json" },
  { id: "c15", criterion: "Market fit", title: "Controller facts for the largest fleet (measured only, no claim of fault)", cmd: "node scripts/census-resolve-top1-controllers.cjs", expect: "9 controller contracts; all expose upgrade() and no timelock export; same 4-of-7 multisig as owner", txs: [], src: "stellar-top1-controllers.json" },
  { id: "c16", criterion: "Code quality", title: "2,000 random sequences never bypass the wait", cmd: "STELLAR_CLI_VERSION=30.1.0 cargo test --workspace", expect: "2,000 of 2,000 cases, 0 bypasses", txs: [], src: "LIMITS.md" },
  { id: "c17", criterion: "Code quality", title: "Mutation testing: 255 caught, 11 survived, 29 would not compile", cmd: null, expect: "95.9% of viable mutants caught; property tests skipped in this run (disclosed); the 11 survivors are explained", txs: [], src: "LIMITS.md" },
  { id: "c18", criterion: "Code quality", title: "An hourly proof run, failures included", cmd: "gh run list --workflow hourly-proof.yml -R Non19614/drydock-fleet-safety", expect: "Hourly runs; one failed run kept visible; a heartbeat workflow starts them because GitHub dropped scheduled runs", txs: [], src: "LIMITS.md" },
];

export const FLEET = {
  members: 50,
  managerId: "CBB3X46BKFFHUEGITWXOXLXQORHFOHXILJ32YB2AMJ72OBDDGMHWVABK",
  factoryId: "CDDDZUEZCIHPGOU52EV3ECDTZIN2OKLMRMLIGMZTBLVUP6RX2DGNXWBI",
  promoteTx: "778756dd6f246a2ceb4fa19fa52dc66bc6416cb3b9e53c5d0df19955866fb0b6",
  costs: [
    { label: "The promote step, all 50 at once", fee: 6268, cpu: 1478314 },
    { label: "Upgrading the 50 one by one", fee: 197300, cpu: 27540100 },
    { label: "The whole gated first run (stage, probe, attest, promote)", fee: 544183, cpu: 11399975 },
  ],
};

export interface LimitItem { label: string; body: string; src: string }
export const LIMITS_ITEMS: LimitItem[] = [
  { label: "11 of 31 labelled bad updates pass the pre-check", body: "Time bombs, production-address bombs, third-call and odd-amount triggers behave well in every test the canary runs. Only the signed-build gate, the guardians, or an owner exiting during the wait can stop them.", src: "JUDGES.md" },
  { label: "3 of 15 frozen holdout updates were missed", body: "H02 (4th withdrawal), H07 (mod-10 amounts) and H12 (an address-hash bit) got past both the canary and the static diff.", src: "holdout-static-diff-proof.json" },
  { label: "1 of 3 smart-account trojans is missed", body: "An account that behaves honestly only at the test address passes both the canary and the fraud-proof. Later layers are the only defence.", src: "prove-auth-bypass-proof.json" },
  { label: "The build verifier is a trusted key", body: "Soroban cannot read GitHub attestations on-chain, so the off-chain verifier is a trust assumption, paired with the canary, the wait and the guardians.", src: "LIMITS.md" },
  { label: "Losing 3 of 5 guardian keys freezes veto, unpause and rotation", body: "A long-delay recovery path exists: any one guardian can cancel it. A compromised admin plus silent guardians could still replace the set after the delay.", src: "LIMITS.md" },
  { label: "Testnet only, not professionally audited", body: "Nothing is deployed on mainnet. A separate AI agent reviewed the code (AUDIT.md). That is not a human audit.", src: "AUDIT.md" },
  { label: "No Stellar upgrade incident found", body: "All sourced losses from bad upgrades are on other chains (Nomad, Munchables, UPCX, Wasabi). Drydock is a preventive control.", src: "PROBLEM.md" },
];

export const CENSUS = {
  liveContracts: 180189,
  customInstances: 175936,
  top50Instances: 165180,
  upgradeableHashes: 35,
  upgradeableInstances: 155652,
  largest: 140526,
};
