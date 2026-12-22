import { REPO_BLOB } from "./config";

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

export const LIMITS_ITEMS = [
  {
    label: "11 / 31 M4 canary misses",
    href: `${REPO_BLOB}JUDGES.md`,
    body: "Time-bombs (T9, T16), prod-address checks (T10), 3rd-call triggers (T11), and 8 blind-agent variants pass any pre-check alone.",
  },
  {
    label: "3 / 15 frozen holdout misses",
    href: `${REPO_BLOB}holdout-static-diff-proof.json`,
    body: "With defences frozen, H02 (4th-withdraw siphon), H07 (mod-10 rounding skim), and H12 (50% address-hash gate) bypassed canary and static diff.",
  },
  {
    label: "1 / 3 smart-account miss (A3)",
    href: `${REPO_BLOB}prove-auth-bypass-proof.json`,
    body: "An address-targeted __check_auth trojan that checks env.current_contract_address() == canary_addr passes both probe_canary and prove_auth_bypass.",
  },
  {
    label: "Off-chain SEP-55 verifier assumption",
    href: `${REPO_BLOB}LIMITS.md`,
    body: "Soroban cannot query GitHub Attestations on-chain; the off-chain verifier key is a trust assumption paired with canary, timelock, and 3-of-5 ML-DSA-44 guardians.",
  },
  {
    label: "Testnet only — unaudited",
    href: `${REPO_BLOB}DEPLOY-AND-MAINNET-PLAN.md`,
    body: "All contracts run on Stellar Testnet only. Mainnet is not deployed (roadmap only). Reviewed by a separate AI agent (AUDIT.md), not a formal human audit.",
  },
];
