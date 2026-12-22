-- Drydock Finish 2 Item 9 — Stellar Mainnet Fleet & Upgradeability Census (BigQuery Hubble)
-- Dataset: `crypto-stellar.crypto_stellar` (public SDF Hubble dataset)
-- Run ONLY after dry-run confirms bytes_processed <= 20 GB (20,000,000,000 bytes) on BigQuery
-- Free Tier / Sandbox (1 TB/month free; hard cap `--maximum_bytes_billed=20000000000`):
--
--   bq query --use_legacy_sql=false --dry_run < scripts/hubble-census.sql
--   bq query --use_legacy_sql=false --maximum_bytes_billed=20000000000 --format=prettyjson < scripts/hubble-census.sql > hubble-census-raw.json
--
-- Blind spots:
--   1. `contract_code_current` stores metadata (`n_instructions`, `n_functions`, `contract_code_hash`)
--      rather than raw WASM bytes, so export-name classification (`upgrade`, `l.6`) still requires
--      fetching each top WASM hash once from Mainnet Soroban RPC.
--   2. Contracts using custom persistent-storage admin keys cannot be auto-classified without
--      per-protocol ABI inspection.

WITH live_instances AS (
  SELECT
    contract_id,
    contract_code_hash AS wasm_hash
  FROM `crypto-stellar.crypto_stellar.contract_data_current`
  WHERE
    deleted = FALSE
    AND contract_key_type = 'ScValTypeScvLedgerKeyContractInstance'
    AND contract_code_hash IS NOT NULL
),
wasm_fleets AS (
  SELECT
    wasm_hash,
    COUNT(DISTINCT contract_id) AS instance_count,
    ARRAY_AGG(contract_id LIMIT 5) AS sample_contracts
  FROM live_instances
  GROUP BY wasm_hash
)
SELECT
  f.wasm_hash,
  f.instance_count,
  c.n_functions,
  c.n_instructions,
  f.sample_contracts
FROM wasm_fleets f
LEFT JOIN `crypto-stellar.crypto_stellar.contract_code_current` c
  ON f.wasm_hash = c.contract_code_hash
ORDER BY f.instance_count DESC
LIMIT 50;
