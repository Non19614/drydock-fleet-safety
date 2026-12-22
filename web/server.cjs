// Thin compatibility shim so `node web/server.cjs` runs the compiled TypeScript server.
// Build first via `npm run build:server`.
const path = require("node:path");
const fs = require("node:fs");
const compiled = path.join(__dirname, "dist-server/web/server.js");
if (!fs.existsSync(compiled)) {
  console.error("Compiled server missing. Run `npm run build:server` first.");
  process.exit(1);
}
const mod = require(compiled);
if (require.main === module) {
  const port = Number(process.env.PORT || 3085);
  mod.server.listen(port, "0.0.0.0", () => {
    console.log(`Drydock live Testnet probe server listening on http://0.0.0.0:${port}`);
  });
}
module.exports = mod;
