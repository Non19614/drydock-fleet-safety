-- Drydock Finish 4 Item 6 — Stellar Mainnet Fleet Census (BigQuery Hubble, Full History)
-- Dataset: `crypto-stellar.crypto_stellar_dbt` (public SDF Hubble current-state tables)
-- Run ONLY after dry-run confirms bytes_processed <= 20 GB (20,000,000,000 bytes) on BigQuery
-- Free Tier / Sandbox (1 TB/month free; hard cap `--maximum_bytes_billed=20000000000`):
--
--   bq query --use_legacy_sql=false --dry_run < scripts/hubble-census.sql
--   bq query --use_legacy_sql=false --maximum_bytes_billed=20000000000 --format=prettyjson < scripts/hubble-census.sql > hubble-census-raw.json
--
-- Blind spots:
--   1. `contract_code_current` stores metadata (`n_instructions`, `n_functions`, `n_exports`, `contract_code_hash`)
--      rather than raw WASM bytes, so export-name classification (`upgrade`, `l.6`) requires
--      fetching each top WASM hash from Mainnet Soroban RPC.
--   2. SAC (Stellar Asset Contract) instances have `executable.stellar_asset` rather than `executable.wasm`
--      and are excluded from `wasm_hash IS NOT NULL` (counted separately by `total_instances`).

WITH live_instances AS (
  SELECT
    contract_id,
    JSON_VALUE(val_decoded, '$.contract_instance.executable.wasm') AS wasm_hash
  FROM `crypto-stellar.crypto_stellar_dbt.contract_data_current`
  WHERE
    deleted = FALSE
    AND contract_key_type = 'ScValTypeScvLedgerKeyContractInstance'
),
wasm_fleets AS (
  SELECT
    wasm_hash,
    COUNT(DISTINCT contract_id) AS instance_count,
    ARRAY_AGG(contract_id LIMIT 5) AS sample_contracts
  FROM live_instances
  WHERE wasm_hash IS NOT NULL
  GROUP BY wasm_hash
),
totals AS (
  SELECT
    COUNT(DISTINCT contract_id) AS total_live_contracts,
    COUNTIF(wasm_hash IS NOT NULL) AS total_custom_wasm_instances,
    COUNT(DISTINCT wasm_hash) AS distinct_wasm_hashes,
    COUNTIF(wasm_hash IS NULL) AS sac_or_other_instances
  FROM live_instances
)
SELECT
  t.total_live_contracts,
  t.total_custom_wasm_instances,
  t.distinct_wasm_hashes,
  t.sac_or_other_instances,
  f.wasm_hash,
  f.instance_count,
  c.n_functions,
  c.n_exports,
  c.n_instructions,
  f.sample_contracts
FROM wasm_fleets f
CROSS JOIN totals t
LEFT JOIN `crypto-stellar.crypto_stellar_dbt.contract_code_current` c
  ON f.wasm_hash = c.contract_code_hash
  AND c.deleted = FALSE
ORDER BY f.instance_count DESC
LIMIT 50;
