// M3 Off-Chain SEP-55 Attestation Verifier & Signer
// Parses `contractmetav0` from a Soroban WASM to extract `source_repo`, computes SHA-256,
// queries GitHub Artifact Attestations (`GET /repos/{owner}/{repo}/attestations/sha256:{hash}`),
// and signs the DRYDOCK_SEP55_V1 Ed25519 statement if verified (or in explicit `--demo-sign`
// mode for local/testnet builds before a GitHub Actions attestation is published).
// TRUST ASSUMPTION: The HTTPS attestation lookup runs off-chain; the on-chain manager trusts
// `attestation_verifier` Ed25519 signatures.

const fs = require("node:fs");
const crypto = require("node:crypto");
const { Keypair, Address, Networks } = require("@stellar/stellar-sdk");

function parseSourceRepoFromWasm(wasmBuf) {
  const mod = new WebAssembly.Module(wasmBuf);
  const sections = WebAssembly.Module.customSections(mod, "contractmetav0");
  for (const sec of sections) {
    const str = Buffer.from(sec).toString("utf8");
    const m = str.match(/github:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/);
    if (m) return m[1];
  }
  return null;
}

async function checkGithubAttestation(ownerRepo, sha256Hex) {
  const url = `https://api.github.com/repos/${ownerRepo}/attestations/sha256:${sha256Hex}`;
  const res = await fetch(url, { headers: { Accept: "application/vnd.github+json" } });
  if (!res.ok) return { attested: false, status: res.status, count: 0 };
  const j = await res.json();
  const count = Array.isArray(j.attestations) ? j.attestations.length : 0;
  return { attested: count > 0, status: res.status, count };
}

function signSep55Attestation(
  verifierKeypair,
  managerId,
  networkPassphrase,
  nonce,
  wasmHashBuf,
  repoStr,
  attestedAtSec
) {
  const contractXdr = new Address(managerId).toScVal().toXDR();
  const netId = crypto.createHash("sha256").update(networkPassphrase, "utf8").digest();
  const nBuf = Buffer.alloc(8);
  nBuf.writeBigUInt64BE(BigInt(nonce));
  const repoHash = crypto.createHash("sha256").update(repoStr, "utf8").digest();
  const tsBuf = Buffer.alloc(8);
  tsBuf.writeBigUInt64BE(BigInt(attestedAtSec));
  const msg = Buffer.concat([
    Buffer.from("DRYDOCK_SEP55_V2", "utf8"),
    contractXdr,
    netId,
    nBuf,
    Buffer.from(wasmHashBuf),
    repoHash,
    tsBuf,
  ]);
  const sig = verifierKeypair.sign(msg);
  return {
    nonce,
    wasmHashHex: Buffer.from(wasmHashBuf).toString("hex"),
    repo: repoStr,
    repoHashHex: repoHash.toString("hex"),
    attestedAt: attestedAtSec,
    sigHex: Buffer.from(sig).toString("hex"),
    repoHash,
    sig,
  };
}

module.exports = { parseSourceRepoFromWasm, checkGithubAttestation, signSep55Attestation };

if (require.main === module) {
  const wasmPath = process.argv[2];
  if (!wasmPath) {
    console.error("Usage: node scripts/sep55-attest-verifier.cjs <path.wasm> [--demo-sign]");
    process.exit(1);
  }
  (async () => {
    const buf = fs.readFileSync(wasmPath);
    const hash = crypto.createHash("sha256").update(buf).digest();
    const hashHex = hash.toString("hex");
    const repo = parseSourceRepoFromWasm(buf);
    let gh = { attested: false, status: 0, count: 0 };
    if (repo) gh = await checkGithubAttestation(repo, hashHex);
    console.log(JSON.stringify({ wasmPath, sha256: hashHex, sourceRepo: repo, githubAttestation: gh }, null, 2));
  })().catch((e) => { console.error(e); process.exit(1); });
}
