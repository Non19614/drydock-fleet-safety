// Prices the Stellar-native mainnet exposure already measured in hubble-exposure-c-resolved.json
// (XLM and USDC held by contracts that can replace their own code with no on-chain waiting
// function -- see PROBLEM.md "Mainnet exposure"). This is a reproducible conversion, not a
// re-measurement: the token-unit totals come straight from that file. Price is live.
//
// This is exposure, not a loss: it is money currently held by contracts with the exact gap
// this project closes, priced today. It is not money that has been stolen.
//
// Usage: node scripts/exposure-usd.cjs
const fs = require("fs");
const https = require("https");

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    https
      .get(url, { headers: { "User-Agent": "drydock-fleet-safety/exposure-usd" } }, (res) => {
        let d = "";
        res.on("data", (c) => (d += c));
        res.on("end", () => {
          try {
            resolve(JSON.parse(d));
          } catch (e) {
            reject(e);
          }
        });
      })
      .on("error", reject);
  });
}

async function main() {
  const resolved = JSON.parse(fs.readFileSync("hubble-exposure-c-resolved.json", "utf8"));
  const xlmEntry = resolved.tokens.find((t) => t.symbol === "native" || t.symbol === "XLM");
  const usdcEntry = resolved.tokens.find((t) => /USDC/i.test(t.symbol));
  if (!xlmEntry || !usdcEntry) throw new Error("Could not find XLM/USDC entries in hubble-exposure-c-resolved.json");

  const xlmAmount = Number(xlmEntry.total_token_units);
  const usdcAmount = Number(usdcEntry.total_token_units);

  const priceResp = await fetchJson(
    "https://api.coingecko.com/api/v3/simple/price?ids=stellar&vs_currencies=usd&include_last_updated_at=true"
  );
  const xlmUsdPrice = priceResp.stellar.usd;
  const priceTimestamp = new Date(priceResp.stellar.last_updated_at * 1000).toISOString();

  const xlmUsd = xlmAmount * xlmUsdPrice;
  const usdcUsd = usdcAmount; // pegged 1:1
  const totalUsd = xlmUsd + usdcUsd;

  const out = {
    generatedAt: new Date().toISOString(),
    method: "Prices the token-unit totals in hubble-exposure-c-resolved.json (measured 2026-12-22 from Hubble/mainnet) at a live spot price. This is current exposure, not a realized loss.",
    source: {
      tokenAmounts: "hubble-exposure-c-resolved.json",
      measuredAt: resolved.checkedAt,
      priceSource: "CoinGecko simple/price API (https://api.coingecko.com/api/v3/simple/price?ids=stellar&vs_currencies=usd)",
      priceAsOf: priceTimestamp,
    },
    xlm: { amount: xlmAmount, priceUsd: xlmUsdPrice, valueUsd: xlmUsd },
    usdc: { amount: usdcAmount, priceUsd: 1.0, valueUsd: usdcUsd },
    totalUsd,
  };

  fs.writeFileSync("exposure-usd-proof.json", JSON.stringify(out, null, 2) + "\n");
  console.log(JSON.stringify(out, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
