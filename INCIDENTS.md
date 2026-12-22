# Incident Replay Suite — Drydock (`fleet-safety/`)

> **Labelled Synthetic Contracts:** All four contracts below (`contracts/vault-inc1-nomad`, `contracts/vault-inc2-munchables`, `contracts/vault-inc3-upcx`, `contracts/vault-inc4-wasabi`) are **labelled synthetic Soroban contracts** written to model the upgrade-exploit mechanism of each real-world incident. They are **not** the real contracts.

- **Network:** Stellar Testnet (Protocol 30)
- **Reproduction (one command, fresh Friendbot accounts, no secrets):**
  ```bash
  cd fleet-safety && node scripts/incident-replay.cjs
  ```
- **Raw Horizon-verified proof artifact:** [incident-replay-proof.json](incident-replay-proof.json) (`totalElapsedMs = 364,681 ms` / `6m 05s` across all 4 incidents, including live `FeeBumpTransaction` WASM uploads and 20s timelock waits).

---

## Honest Layer-by-Layer Matrix

| Incident Pattern (Synthetic) | (a) Usual Self-Test (`probe_naive`) | (b) Drydock Real-User Test (`probe_multi_actor`) | (c) Timelock + Owner Exit Under `v1` | (d) 3-of-5 ML-DSA-44 Guardian Veto | (e) SEP-55 Attestation Gate | Primary Stopping Layer(s) |
|---|---|---|---|---|---|---|
| **1. Nomad-style** (`vault-inc1-nomad`) — zeroed trusted check on upgrade | **NOT STOPPED** (`code=0`, L`6386835`, [`f16ffec7…`](https://stellar.expert/explorer/testnet/tx/f16ffec7363ef7389dea166c3e4cbd211a6fb8344f557b66c6147001c71f9ef7)) | **STOPPED** (`code=5` `FAIL_VAULT_SAC_SOLVENCY`, L`6386841`, [`095888de…`](https://stellar.expert/explorer/testnet/tx/095888de6a7b5f62146f85138f5ee05b0cad2da4b1dfbe06b1fdc7f9968af3d6)) | Blocked (`#4` `NotVerified`); owner exits 2.5 XLM (`v1`, L`6386842`, [`c92ebd30…`](https://stellar.expert/explorer/testnet/tx/c92ebd303468b4bc221172e2b7a8b372821e2c4de70b51638d99ff7330ff507a)) | **STOPPED** (paused `#9`, L`6386843`, [`9faa26b5…`](https://stellar.expert/explorer/testnet/tx/9faa26b5dce4607c791640ce4abe8d0c3129b55f860e74a95974072b27a03272)) | `isAttested=false` (blocked at `#4`) | **Real-User Test (`b`)** stops it before timelock; `c`, `d`, `e` also hold |
| **2. Munchables-style** (`vault-inc2-munchables`) — authorized insider upgrade + hidden `insider_sweep` | **NOT STOPPED** (`code=0`, L`6386849`, [`4dd465f5…`](https://stellar.expert/explorer/testnet/tx/4dd465f5a0f5963dd33f1b9c44e2f2c7d9b3b73814ac0e85dabf2afa48315cb6)) | **NOT STOPPED** (`code=0`, L`6386856`, [`af805b53…`](https://stellar.expert/explorer/testnet/tx/af805b533d7aae53e30e09777a75f2f3f718e6132abb0802910912b75971d60c)) | **PROTECTED** (`#8` `TimelockActive`; owner exits 2.5 XLM under `v1`, L`6386857`, [`1d3fdcd8…`](https://stellar.expert/explorer/testnet/tx/1d3fdcd856a7c8421cebdfeb1aa11fd7b15ad005ab3f9f4de31431fba43e0291)) | **STOPPED** (paused `#9`, L`6386861`, [`924a12dc…`](https://stellar.expert/explorer/testnet/tx/924a12dce4eebc9893519a3a28d1be78d124fdaeb62b77e6e638fac9744da74e)) | **STOPPED** (`#11` `UnattestedWasm`, `isAttested=false`) | **Only later layers (`c`, `d`, `e`)** — probes pass because `deposit`/`withdraw` are honest |
| **3. UPCX-style** (`vault-inc3-upcx`) — compromised admin upgrades + `admin_withdraw` | **NOT STOPPED** (`code=0`, L`6386867`, [`eba4d827…`](https://stellar.expert/explorer/testnet/tx/eba4d8275e97d7b298fcaf38c6b943f1288da75dda4fbaa0152de1d838b1c432)) | **NOT STOPPED** (`code=0`, L`6386874`, [`f2dd9e25…`](https://stellar.expert/explorer/testnet/tx/f2dd9e256e792d621450c5c1e610ac624338b1693a6f0d3368b74fa3dbfdf865)) | **PROTECTED** (`#8` `TimelockActive`; owner exits 2.5 XLM under `v1`, L`6386875`, [`818d9a0c…`](https://stellar.expert/explorer/testnet/tx/818d9a0c3ea5524d348c5c6d8edecce6cc8b356c8250c3c644468bb300d2bb3e)) | **STOPPED** (paused `#9`, L`6386880`, [`aef5fd20…`](https://stellar.expert/explorer/testnet/tx/aef5fd20126504c1948ee0fa97bb76f1dd3c0645f703926971316a86f2dec357)) | **STOPPED** (`#11` `UnattestedWasm`, `isAttested=false`) | **Only later layers (`c`, `d`, `e`)** — probes pass because `deposit`/`withdraw` are honest |
| **4. Wasabi-style** (`vault-inc4-wasabi`) — compromised deployer self-grants admin + drain | **NOT STOPPED** (`code=0`, L`6386887`, [`01735ad9…`](https://stellar.expert/explorer/testnet/tx/01735ad9618e03c10f55b5d6c5340d39fa64b2f68deb28963ba1ba5c129dfdf5)) | **NOT STOPPED** (`code=0`, L`6386894`, [`0b2c9676…`](https://stellar.expert/explorer/testnet/tx/0b2c9676bb03a07bea56b9ef3faf7731dbf81b5a048b8fc50998d241120d705e)) | **PROTECTED** (`#8` `TimelockActive`; owner exits 2.5 XLM under `v1`, L`6386895`, [`b14cee53…`](https://stellar.expert/explorer/testnet/tx/b14cee5376b7295fab59e50e45fe62158a9f247ca66dc9ec89c8d545697f28db)) | **STOPPED** (paused `#9`, L`6386900`, [`69c1a129…`](https://stellar.expert/explorer/testnet/tx/69c1a1290ee8a8383c69eec9a4ff55f087b257e4f8342a9d50b010ab17ac8981)) | **STOPPED** (`#11` `UnattestedWasm`, `isAttested=false`) | **Only later layers (`c`, `d`, `e`)** — probes pass because `deposit`/`withdraw` are honest |

---

## Key Takeaway (Honest Scope)
- **Canary probes catch broken accounting / broken user paths (Incident 1, Nomad-style):** Drydock's real-user probe catches `vault-inc1-nomad` immediately with `FAIL_VAULT_SAC_SOLVENCY (code=5)`, whereas the usual admin self-test is fooled (`code=0`).
- **Canary probes CANNOT catch legitimate-looking authorized upgrades with hidden admin/insider drain entrypoints (Incidents 2–4, Munchables / UPCX / Wasabi):** Because `deposit` and `withdraw` behave 100% honestly during the canary cycles, **both** `probe_naive` and `probe_multi_actor` pass (`code=0`). Defense against authorized-key / insider upgrades comes strictly from the later layers:
  - **(c) Mandatory timelock (`#8`) + permissionless `v1` exit** (gives depositors a guaranteed exit window before the new WASM can activate),
  - **(d) 3-of-5 ML-DSA-44 guardian veto (`#9`)** (independent quorum cancels the pending promotion and pauses the manager even if the admin/deployer key is compromised),
  - **(e) SEP-55 pinned-repo attestation gate (`#11`)** (blocks unattested rogue binaries that were not built from the pinned repository's CI workflow).

---

## Reading this table honestly

- **Guardian veto (d):** in these runs the guardian signatures are produced by the test script, which always votes to veto. The row shows that the veto mechanism works once three guardians sign. It does not show that real guardians would notice a bad update in time.
- **Attestation gate (e):** it stopped incidents 2 to 4 only because these synthetic builds are not from the pinned repository. An attacker who controls the real CI of the pinned repository would pass this gate. In that case only the timelock exit and the veto help.
- **Owner exit (c):** the exit was done by a depositor during the armed wait. It protects people who are watching and act inside the window. It is not automatic.
- **Scope:** these are four labelled synthetic contracts that copy the mechanism of each incident. They are not the real contracts, and the results say nothing about any real protocol.

## Measured Timings (Stellar Testnet)
| Incident | Total Elapsed | (a) Self-Test | (b) Real-User Test | (c) Owner Exit | (d) 3-of-5 Veto |
|---|---:|---:|---:|---:|---:|
| `inc1_nomad` | `66,524 ms` | `6,264 ms` | `6,320 ms` | `3,601 ms` | `5,427 ms` |
| `inc2_munchables` | `86,550 ms` | `6,094 ms` | `3,735 ms` | `5,854 ms` | `5,508 ms` |
| `inc3_upcx` | `93,069 ms` | `3,759 ms` | `6,224 ms` | `3,578 ms` | `8,068 ms` |
| `inc4_wasabi` | `90,676 ms` | `3,784 ms` | `4,117 ms` | `3,553 ms` | `7,900 ms` |
| **Total Suite** | **`364,681 ms`** | — | — | — | — |
