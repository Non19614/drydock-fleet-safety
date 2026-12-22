-- Mainnet Exposure Question C: Token Balances Held by the 35 Self-Upgradeable Top-50 Fleets (155,652 Instances)
-- Dataset: crypto-stellar.crypto_stellar_dbt.contract_data_current
-- Sums Hubble-indexed contract balance entries (balance_holder = contract_id) in raw token units (stroops / base units).
-- No dollar conversions or price estimates.
--
-- Dry-run:
--   bq query --use_legacy_sql=false --dry_run < scripts/hubble-exposure-c-balances.sql
-- Execute (under 100 GB cap):
--   bq query --use_legacy_sql=false --maximum_bytes_billed=100000000000 --format=prettyjson --max_rows=1000 < scripts/hubble-exposure-c-balances.sql > hubble-exposure-c-raw.json

WITH target_hashes AS (
  SELECT w FROM UNNEST([
  '07097f83dae3b746db7dba3263d9cc334efb88a9a7d5450fb96ca19f33d284b0',
  'ecd990f0b45ca6817149b6175f79b32efb442f35731985a084131e8265c4cd90',
  '1b5f4534a76322da2ad7c745f6900857a6802b0ca79850c35a03561df997785a',
  'f340242d143b42e273f628f44ccb907f55f5beb256f3de17de2c005fcdbc9783',
  'bfab576fb405952fdeb0c502e3f662668601f3b63111bcf034c240cea4b6240d',
  '0c0a264d4cc0b3e79b8533e2a2e1f0ed21501a5a3f9f2455d2f18c232940b865',
  'b62f62217ff256d557513793e9e44317b25b14401a8a6b6149a04d38d72d6c7c',
  '556a300afee794c559573f4d95dd858944e3036e7cea14487830f27bec601df2',
  '72eb5d52c532e78ccc6c8a7f8523c458e03764074717172f69c2539e754ce624',
  'ba2e2579b70bb3bf1df0ce47908b4c490bb17a926d3836fd5fc033e598b556b5',
  '76d2ba826c1b5a7b6cc0aaebe058cc3ffc373c2171f90d63ebb7481a28f577bd',
  'a12e8fa9621efd20315753bd4007d974390e31fbcb4a7ddc4dd0a0dec728bf2e',
  '30713fde5d918d02fbaf75cb05a72cc8f922704d73ea86333915c3ba8690fd5b',
  'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1',
  'ae3409a4090bc087b86b4e9b444d2b8017ccd97b90b069d44d005ab9f8e1468b',
  '9883cdb6740d685007a88dbd5a1269ffc1550a81a182fed5de3748356d0e342c',
  'f71b356c480087d2d8cc82eb6750da135844445bcc4df17c9bcdcdba4b1fa1b4',
  '7041b963b9da207bbc8f4010d64f222acb672f227ef259588d20c204f3a5183a',
  '3d3c0447351c24e4fadaece14088c724d742e8172a587022d9cd65af9ce9089e',
  'dc7fbf08126a0eaa8122f27afd958e683a04c94a5eb1a65616494557414fa647',
  '803527d495ef4ade60eba3a7f96c7610f9abbaebe46d34d83d4ca466510aa66f',
  '71648e1b8ee1231ea03c096257ed3c6d55478effbfab77b8e587a5139ab84cbe',
  '3a958cd4f685d08bfe6b69bc300615cca905e563f5847265abb2d4df2e6ba32b',
  '003710b383f9da7d650a7f719a7be479110266427817ebbed61d924505fcd7c7',
  'ea1bcc8e68fded8838af05c9cac5de109f2cce30a318b706521855ca3bf3b17a',
  'af5106197d3ea77b33feb5fa54cf8782389254a380c67d6cc37a97a9943c5d00',
  'ff7f0e12bd7ddb6f91f6cff51a73eb5054d0f18d1c29052abb633fc4b0ee9e05',
  '647d5bca96e2b5c5d9acc6744bb76e7ba262a449611abc09c37a8202337dada7',
  '616d95d8dd8ffde2d9697c930fac25dee9a06aff52dfad1c9411c682c41693ea',
  'c5509dfa5f022deb8ae621f073adac5fd788feca0b24d15b5f392ab22c2ff222',
  'f959008c8e17f7853ab60ec53cc61f1527ddfd3146762a542fe77ad2943fd4ac',
  'e45c42b944a767bd5f37f8c4a469b48917d28e23481dbfd550419c84cdacde92',
  'f9be3fac69ce0ef55331c111c213ff7178ed98e3f57dc88e81b188376553cb75',
  '8cced6471a6f5db317d9d1e94cc8ddc43e2d6324b118c70c1555c7d990ae5499',
  '2c976bfd98678f3b6fcf5514420a81ef5e5b9fc1c5b6c60ec6f2dd64448479d5'
  ]) AS w
),
target_instances AS (
  SELECT
    contract_id,
    JSON_VALUE(val_decoded, '$.contract_instance.executable.wasm') AS wasm_hash
  FROM `crypto-stellar.crypto_stellar_dbt.contract_data_current`
  WHERE deleted = FALSE
    AND contract_key_type = 'ScValTypeScvLedgerKeyContractInstance'
    AND JSON_VALUE(val_decoded, '$.contract_instance.executable.wasm') IN (SELECT w FROM target_hashes)
)
SELECT
  b.contract_id AS token_contract_id,
  b.asset_type,
  b.asset_code,
  b.asset_issuer,
  COUNT(DISTINCT b.balance_holder) AS holder_count,
  COUNT(DISTINCT ti.wasm_hash) AS distinct_fleet_hashes,
  SUM(SAFE_CAST(b.balance AS BIGNUMERIC)) AS total_raw_balance,
  MAX(SAFE_CAST(b.balance AS BIGNUMERIC)) AS max_single_holder_raw_balance
FROM `crypto-stellar.crypto_stellar_dbt.contract_data_current` b
INNER JOIN target_instances ti
  ON b.balance_holder = ti.contract_id
WHERE b.deleted = FALSE
  AND b.balance_holder IS NOT NULL
  AND b.balance IS NOT NULL
  AND SAFE_CAST(b.balance AS BIGNUMERIC) > 0
GROUP BY 1, 2, 3, 4
ORDER BY total_raw_balance DESC
LIMIT 50;
