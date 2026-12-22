<h1 align="center">Drydock</h1>

<p align="center">
  <strong>Before an app update can touch your money, it has to pass a test as an ordinary user. And you get time to walk out.</strong><br>
  A safety gate for upgrading many Soroban contracts at once on Stellar.
</p>

<p align="center">
  <a href="https://github.com/Non19614/drydock-fleet-safety/actions/workflows/ci.yml"><img src="https://github.com/Non19614/drydock-fleet-safety/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/Non19614/drydock-fleet-safety/actions/workflows/hourly-proof.yml"><img src="https://github.com/Non19614/drydock-fleet-safety/actions/workflows/hourly-proof.yml/badge.svg" alt="Hourly proof"></a>
</p>

<p align="center">
  <a href="https://non19614.github.io/drydock-fleet-safety/"><strong>Try it live ↗</strong></a>
  &nbsp; · &nbsp;
  <a href="#try-it">Run it from a fresh clone</a>
  &nbsp; · &nbsp;
  <a href="JUDGES.md">Judges guide</a>
  &nbsp; · &nbsp;
  <a href="#what-this-cannot-catch">What it can't catch</a>
</p>

<p align="center"><sub>Stellar testnet only. Nothing is deployed on mainnet.</sub></p>

---

## The story

Imagine Ada keeps 2.5 XLM in an app. *(An illustration. Ada is not a real user.)*

One day the app ships an update. Before it goes live, the app runs its own check on it. The check passes, so the update goes live. The update moves Ada's money to someone else.

That is not a made-up trick. The check was run by the app, as the app, with the app's own money. A bad update can behave perfectly for the app and badly for everyone else.

Drydock runs the check as an ordinary user instead. It also waits before the update goes live, and while it waits, Ada can take her money out. She doesn't need anyone's permission.

I built Drydock to make that the default way to upgrade a group of Stellar contracts.

The thing that pulled me in is how plain the gap is. On Stellar, one transaction can switch a whole group of contracts to new code (CAP-0085), and 35 of the 50 most-used contract codes on mainnet can already replace themselves. Every upgrade check I could find was run by the app, as the app, so I built the check I wanted instead: test it as a normal user, then make it wait.

What surprised me is how easily the usual self-test is fooled. The same bad update passed it and moved Ada's money, then got rejected the moment a second account tried it. And 11 of my 31 bad updates can't be stopped by the test at all, only by the wait, the guardians or the owner walking out. That's why the README says so up front.

## One measured number

The same bad update, on Stellar testnet, run through two checkers:

| | The usual self-test | Drydock |
| :--- | :--- | :--- |
| Result | Promoted the update | **Rejected it** (`failure_code = 4`) |
| Ada's 2.5 XLM | Gone ([promote](https://stellar.expert/explorer/testnet/tx/d404a122ec1e8e4e5b3cc664cfcacca07207054c9e0c336c75aceb3830e49494), [drain](https://stellar.expert/explorer/testnet/tx/3999c9e3ddda2e14560c77dc8a4caa7194767a51aae23617d1c946fdfa037463)) | **Kept** ([reject](https://stellar.expert/explorer/testnet/tx/fe1814d1c397d81306e9a83686e8e9426284ad4bd16e7fdd481cd4177a7eb735)) |

Both transactions are on testnet. Click them.

## Try it

From a fresh clone. Node 22 or newer (Node 20 runs, but npm prints a version warning). No wallet.

```bash
git clone https://github.com/Non19614/drydock-fleet-safety
cd drydock-fleet-safety
npm ci
npm test                  # about 6 seconds: re-checks 17 recorded testnet transactions
npm test -- --fresh       # about 80 seconds: deploys fresh contracts on testnet and repeats the result above live
STELLAR_CLI_VERSION=30.1.0 cargo test --workspace    # the Rust suite, no pre-build step
npm run build:web && npm run build:server && npm run start:server    # the whole site and API at http://127.0.0.1:3085
```

`npm test -- --fresh` uses disposable Friendbot accounts, so you can run it as many times as you like.

### Try it in the browser

The [live site](https://non19614.github.io/drydock-fleet-safety/) has three ways to see it work on Stellar testnet. None of them needs an extension or a sign-up, and every step links to a real transaction.

| Page | What happens | Takes |
| :--- | :--- | :---: |
| **Try it, option 1: live check** | Drydock deploys a new fleet, stages a known bad update and runs the real-user test. The bad update is rejected. The owner then walks out while the wait is armed. | about 100 s |
| **Try it, option 2: upload your own** | Drop in your own `.wasm` (up to 64 KiB). Drydock deploys it on testnet and runs both the usual self-test and the real-user test on it. | about 60 s |
| **Wallet: be the user** | Your browser makes a testnet key and signs the user steps itself: deposit 2.5 XLM, start a guarded upgrade, and withdraw during the wait. The server only sets up the fleet and plays the admin. | about 2 min |

On the Wallet page the key is made in your browser, funded by Friendbot and kept only in that browser. You can show it, copy it or forget it. The server never sees it. There is also an optional "promote early" button. The server tries to switch the fleet to the new code before the wait is over, and the contract refuses it (`Error(Contract, #8)`). The page shows that refusal, then you sign the withdrawal while the update is still pending and check it on-chain.

The server sleeps when nobody uses it. If you arrive first, a small card shows it waking up (usually under a minute). Two runs can go at the same time. If more visitors arrive, they wait in a short queue and the page shows your place in line. Each visitor can start one run a minute, and a daily cap protects the shared testnet reserve: if it is reached, the page says to come back after 00:00 UTC. That means what you see depends on how many people are trying it at the same time as you. The replay on the landing page, the Judges page and `npm test` do not need the server at all. All of it is testnet money. It is free and has no value.

## How it works

Drydock sits in front of one atomic Stellar transaction (CAP-0085) that can switch a whole group of contracts to new code at once. That is useful and it is dangerous, because one bad pointer reaches everyone.

```mermaid
flowchart TD
  A["Candidate update<br/>(new contract code)"] --> C{"Real-user test:<br/>a second account deposits<br/>and withdraws, twice"}
  C -- "books come out wrong" --> X["REJECTED<br/>failure_code = 4"]
  C -- "passes" --> D["Mandatory wait (timelock)"]
  S["Anyone: fake-signature proof<br/>(smart accounts)"] -. "manager reverts and pauses" .-> D
  D -. "owners can leave under the<br/>old code, even while paused" .-> O["Owner exit"]
  D --> E{"Guardians:<br/>3 of 5 ML-DSA-44 veto?"}
  E -- "veto" --> V["VETOED and paused"]
  E -- "no veto" --> F{"Signed build:<br/>SEP-55 attestation from<br/>the pinned repo?"}
  F -- "missing or wrong" --> Y["Cannot be promoted"]
  F -- "valid" --> G["ONE transaction switches the<br/>whole fleet to the new code<br/>(CAP-0085)"]
  G -. "if something slips through" .-> R["One-transaction rollback"]

  classDef plain fill:#1a1a1a,stroke:#8a8984,color:#f2f1e9;
  classDef bad fill:#3a1a14,stroke:#ff7966,color:#ffd9d2;
  classDef good fill:#0b2a1e,stroke:#00ec97,color:#c9ffe9;
  class A,S,C,D,E,F plain;
  class X,V,Y bad;
  class G,O,R good;
```

The path an update takes. Red ends are rejections, green boxes are what keeps your money safe.

1. **A test as a real user.** The candidate code is staged on a separate test copy. A second account that is not the admin deposits and withdraws real tokens through it, twice. If the balance or the books come out wrong, the update is rejected.
2. **A test for fake signatures** (smart accounts). Anyone can submit one transaction that proves a candidate accepts a signature it should reject. If it does, the manager reverts and pauses.
3. **A waiting period, with a door.** A passing update still waits. During the wait, owners can withdraw under the old code, even when the manager is paused.
4. **Guardians.** Three of five guardians can veto an update and pause everything. Their signatures use ML-DSA-44, a post-quantum scheme Stellar now verifies on-chain (CAP-0087). Votes below three are refused. Guardians can be rotated, with a delay.
5. **A signed build.** The candidate must carry a GitHub build attestation from the repo the fleet pinned (SEP-55), or it can't be promoted.
6. **One-transaction rollback** if something slips through.

### Who watches the timelock window?

Nobody has to. But four things can, and each can act without anyone's permission:

- **You, the owner.** During the wait you can leave under the old code. Nobody can stop you ([live exit](https://stellar.expert/explorer/testnet/tx/225b659b7ef585c5a5450e4ab8e2894dfc7147172a350f2f961e9b50beead927)).
- **Anyone, for one specific attack.** The signature test above is a public function. A keeper runs it every 15 minutes against a demo smart-account manager, started by [a heartbeat workflow](.github/workflows/heartbeat.yml). Anyone else can run it too.
- **The guardians,** with a 3-of-5 veto. In this testnet submission the guardian keys are generated fresh inside each test script and never saved, so nobody holds them after a run. In production they would belong to independent parties.
- **Anyone with a terminal.** The pending update can be read from the manager, and `node scripts/static-diff.cjs old.wasm new.wasm` shows what the new code adds.

**If nobody watches,** an update that passed the real-user test and the signed-build check goes live when the wait ends. Drydock makes watching cheap and gives watchers real power. It cannot make anyone look. In the demo the wait is seconds. A real fleet would set days.

## What this cannot catch

I tested Drydock against 61 labelled **synthetic** bad updates, written for the purpose (plus 3 for smart accounts). They are not real attacks.

| Test set | Plain self-test | Drydock before the wait |
| :--- | :---: | :---: |
| 31 first-round updates (16 controlled, 15 written blind by a separate agent) | 4 / 31 | 20 / 31 |
| 15 updates written by an agent that saw nothing of the defences, run once, frozen | n/a | **12 / 15** |

Read the two rows differently. I tuned two of the static-diff rules after seeing the first-round updates, so 20 / 31 is an upper bound. The 12 / 15 is the fair number: the defences were frozen before that set was run, and no rule was changed afterwards ([details](LIMITS.md)).

The misses are the interesting part. Time bombs, odd-amount triggers, bombs that only fire on production addresses, and third-withdrawal drains behave well in every test the canary runs. **11 of the 31 can only be stopped after the test**, by the signed-build check, the guardians, or you walking out during the wait. If the attacker forges the build, the guardians miss it, and you don't exit in time, nothing stops them.

The three misses in the frozen set are `H02` (4th withdrawal), `H07` (mod-10 amounts) and `H12` (a probabilistic trigger). They are listed in [LIMITS.md](LIMITS.md) with the others. A smart account that behaves honestly only at the test address ([recorded miss](https://stellar.expert/explorer/testnet/tx/ea5be72b119f228d1bd318ebf1a3da405bcd0bcd3fb7e6d142b41a6049ae50e4)) is also stopped only by the later layers.

### The four real incident patterns, replayed

I turned the mechanism of four real incidents (Nomad, Munchables, UPCX, Wasabi) into labelled synthetic contracts and ran each through every layer on testnet ([INCIDENTS.md](INCIDENTS.md), one command: `node scripts/incident-replay.cjs`).

| Pattern | Usual self-test | Real-user test | Wait and owner exit | Guardian veto |
| :--- | :---: | :---: | :---: | :---: |
| Nomad-style (an upgrade zeroes a trusted check) | Missed | **Stopped** (`code 5`) | Promotion blocked | Stopped |
| Munchables-style (an insider adds a hidden sweep) | Missed | Missed | **Owner exits during the wait** | Stopped |
| UPCX-style (a compromised admin adds a withdraw) | Missed | Missed | **Owner exits during the wait** | Stopped |
| Wasabi-style (a compromised deployer grants itself admin and drains) | Missed | Missed | **Owner exits during the wait** | Stopped |

The result is what I expected and not what I would like. The real-user test catches the broken-accounting bug. It does not catch an update that is authorised and behaves honestly in the test. For those three, only the wait with the owner's exit, and the guardians, protect anyone. In these runs the guardian signatures come from the test script, so the veto row shows the mechanism works, not that real guardians would notice. The signed-build gate also blocked all three, but only because my synthetic builds are not from the pinned repository. An attacker with access to the real build pipeline would pass it.

Also true:

- The off-chain build verifier is a trusted key.
- It has not had a professional audit. A structured pre-submission review did catch and fix real issues before this was submitted — a permissionless DoS path, an unbounded storage vector, and two places where a paused contract ignored the pause — logged with before/after in [AUDIT.md](AUDIT.md).
- If three guardians lose their keys, veto and unpause freeze. There is a long-delay recovery path where any one guardian can cancel.

## Is this a real problem on Stellar?

I looked at the public ledger instead of guessing.

- All sourced losses from bad upgrades are on other chains: [Nomad](https://medium.com/nomad-xyz-blog/nomad-bridge-hack-root-cause-analysis-875ad2e5aacd) (about $190M, 2022, a routine upgrade set the trusted root to zero), [Munchables](https://www.theblock.co/post/284927/munchables-recovers-62-million-taken-in-security-breach) (about $62M, 2024, a rogue developer, funds were returned), [UPCX](https://www.halborn.com/blog/post/explained-the-upcx-hack-april-2025) (about $70M, 2025, a compromised admin key) and [Wasabi](https://www.halborn.com/blog/post/explained-the-wasabi-protocol-hack-april-2026) (about $5M, 2026, a compromised deployer key, no timelock) — **about $327M combined**, documented and linked in [PROBLEM.md](PROBLEM.md), and all four replayed as labelled-synthetic contracts on testnet in [INCIDENTS.md](INCIDENTS.md). I found no public malicious-upgrade exploit on Stellar. Drydock is a preventive control.
- Fleet upgrades are a new capability, not an old one. Stellar's own [protocol-upgrades page](https://stellar.org/protocol-upgrades) lists Protocol 28 (Adapter), which shipped CAP-0085, as of September 16, 2026 — about three months before this hackathon. There has not been much time for anyone to build a gate for a feature this new.
- Fleets already exist here. Full mainnet state (BigQuery Hubble, read-only) shows **180,189 live contracts**. The top 50 contract codes account for 165,180 of 175,936 custom instances, and 35 of those 50 can replace their own code (155,652 instances).
- The largest one has **140,526 instances**. Its controller contracts can upgrade, expose no timelock function, and are owned by a single 4-of-7 multisig account. I do not know whether the signers are independent, or whether anyone reviews the signing off-chain. This is a measurement, not a claim that it is unsafe.

### What upgrades look like on mainnet today

I measured this on public mainnet data (read-only, no transactions, queries and raw results in the repo). It describes exposure. It does not say any contract is unsafe. All numbers are for the 35 self-upgradeable top-50 contract codes (155,652 live instances). Details and blind spots are in [PROBLEM.md](PROBLEM.md#mainnet-exposure).

- **Almost none of them has a visible wait.** 30 of the 35 codes (154,895 instances, 99.51%) expose no on-chain waiting-period function. Only 5 codes (757 instances) have a two-step upgrade interface.
- **Where there is a two-step interface, it is often used with no wait.** Of 100 batch transactions that applied an upgrade on 6 Dec 2026, 61 committed and applied it in the same transaction, a zero-second wait. For the other 39 I could not measure the delay.
- **Fleets already upgrade in batches.** In the last 12 months I found 1,307 code changes on 1,295 instances. 65.3% happened in same-fleet batches inside one transaction. The largest batch was 13 instances, so today's batches are small. Atomic switching of a very large fleet is a capability, not yet a habit.
- **Most upgrade transactions come from a single-signer account.** 456 of 527 upgrade transactions (86.5%) were sent from accounts with a signing threshold of 1. By event it is 44.3%, because 728 events came from one 2-of-3 account. This uses each account's latest signer settings, and the contract's own authorization can differ from the sending account.
- **Value held:** about 59.7 million XLM and 19.7 million USDC sit in these instances, plus AQUA, KALIEN and SHX in larger units. Priced today (`scripts/exposure-usd.cjs`, live spot rate, re-run it for a current number) the XLM and USDC alone are worth about **$26.3M**. Some of that is in individually owned smart accounts, so this is the size of the exposed surface, not money that anyone could take — it's exposure, not a loss.

Instance counts alone do not show risk. Details and blind spots are in [PROBLEM.md](PROBLEM.md); the scripts are `census-v3-top50.cjs` and `census-resolve-top1-controllers.cjs`. The census itself ran on Google BigQuery (Hubble), but you do not need a Google account to check it: the query is `scripts/hubble-census.sql` and the raw results are committed as `hubble-census-raw.json`, `stellar-census-v2.json` and `stellar-census-v3-top50.json`.

## Related work

Upgrade safety is not a new idea. Here is what already exists and where Drydock sits. I looked for these in December 2026 and I may have missed some.

- **Timelocks.** OpenZeppelin's `TimelockController` puts a mandatory delay between scheduling and running a privileged action. There is a [Stellar version](https://docs.openzeppelin.com/stellar-contracts/governance/timelock-controller). Safe's [Zodiac Delay Modifier](https://github.com/gnosis/SafeDelay) does the same for a multisig. Drydock also has a delay. What it adds is that owners can leave under the old code during the wait, even when paused, without asking anyone.
- **Upgrade tooling on Stellar.** OpenZeppelin's [upgradeable module](https://docs.openzeppelin.com/stellar-contracts/utils/upgradeable) and its [upgrader CLI](https://github.com/OpenZeppelin/stellar-upgrader-cli) upgrade one contract and run checks first. Drydock is about a fleet that switches in one transaction (CAP-0085).
- **Static upgrade checks.** [OpenZeppelin Upgrades plugins](https://docs.openzeppelin.com/upgrades-plugins/api-core) check storage layout and upgrade-safety rules on Ethereum. Drydock has a static diff too (`scripts/static-diff.cjs`), but it is one layer, not the main idea. The README says it cannot see malicious logic that reuses existing exports.
- **Simulation.** Tools like Tenderly let wallets [preview a transaction before signing](https://help.safe.global/en/articles/259531-safe-wallet-security-with-tenderly-blockaid). A simulation shows what a transaction does for whoever sends it. It does not test, by itself, what a different user can do afterwards, which is the check Drydock runs.

What I did not find: a gate that runs the candidate as a second, non-admin account before promotion, on Stellar. That is the gap the "usual self-test" row in the table above measures.

## Gating a contract you didn't write

Everything above is Drydock's own fleet, built around its CAP-0085 manager. A fair question: can it gate a contract someone else already wrote, one that upgrades a different way?

I tried it on OpenZeppelin's Stellar `Upgradeable` module (`stellar-contract-utils 0.8.0`). Gating an existing vault takes 20 lines (17 in `src/lib.rs`, 3 in `Cargo.toml`) plus a one-time handoff of three transactions. Full write-up: [docs/INTEGRATE.md](docs/INTEGRATE.md).

I got the handoff wrong the first time. Granting the manager `"upgrader"` and revoking it from the admin blocks a direct upgrade, but the admin can still grant itself `"upgrader"` back and skip Drydock entirely, because nothing had taken the admin role itself away. The fix is a third step: the admin renounces its own `AccessControl` admin role. After that, `get_admin()` returns nothing, so no one can ever mint a new `"upgrader"` again, while the manager keeps the role it already holds. It costs you something: renouncing is permanent, so you can't later hand the gate to a different manager without OpenZeppelin's own two-step transfer instead, which this demo doesn't build.

All on Stellar testnet, Horizon-confirmed, after the renounce fix:
- Manager granted `"upgrader"`, admin revoked, admin renounced ([grant](https://stellar.expert/explorer/testnet/tx/f0fa6aec9972b6d97277aca767f23398318fd4c5e35056623e681d52e5caab93), [revoke](https://stellar.expert/explorer/testnet/tx/3da618f854e6623fd8f63daa46afd59641eb75101bdbbd9a0ed345e27c9450b9), [renounce](https://stellar.expert/explorer/testnet/tx/f2d4fde9442ad27cf5d1f82f2a6610095e30bafb40bfd05e659ad94b7ceaa9db))
- Direct admin upgrade blocked, and re-granting `"upgrader"` to itself blocked too (`Error(Contract, #2000)`, both)
- A legitimate upgrade went through Drydock's gates and landed ([promote](https://stellar.expert/explorer/testnet/tx/bec9b091e2690f241929e948314df1395f57984a0a3fb4563d2f53a8ae5d00b5), `version() == 2`, balance preserved)
- A labelled synthetic trojan with a hidden sweep: the real-user test did not catch it, same honest admission as everywhere in this README (its `deposit`/`withdraw` are honest). It was stopped later, by the timelock, the owner's exit, and the guardian veto ([veto](https://stellar.expert/explorer/testnet/tx/f0dcdb1fd9fd41f139b7bc760ef434d0865ab080298dbdeaa578c1f98ee7a88e))

Rows in [JUDGES.md](JUDGES.md). One thing I kept separate: the manager method this needed (`promote_upgradeable`) sits behind a cargo feature that's off by default, so the canonical, attested `fleet_manager.wasm` — the one CI checks against the live contract on every push — never contains it.

## What it costs

Numbers from `node scripts/fleet-scaling.cjs`, measured live on Stellar testnet at fleet sizes 5, 20, 50 and 100 ([raw proof](fleet-scaling-proof.json)).

| | CPU instructions | Transactions |
| :--- | :---: | :---: |
| The promote step, any fleet size from 5 to 100 | 1,478,314 (flat) | 1 |
| The whole gated first run (stage, probe, attest, promote), any fleet size | about 11.4M (flat) | 4 |
| Upgrading members one by one | 778,174 per member | 1 per member |

The promote step costs the same whether the fleet has 5 members or 100, because it moves one pointer, not every contract. By instruction count, promoting beats two separate upgrades; the full gated run, one-time probe and attestation included, beats separate upgrades past about 15 members. I only ran the one-by-one comparison live at 5 members and multiplied it for the larger rows; `fleet-scaling-proof.json` marks each row `measured-live` or `extrapolated` so you don't have to take my word for which is which.

I'm leaving fee amounts out of this table on purpose. Testnet storage rent moves fast and it is not a small effect: a live check on this site cost about 421 XLM in testnet money a few hours before I wrote this line, and about 4 XLM an hour after that, same code, same fleet, no change on my end. Soroban's rent fee depends on how full the network's state is against a target size, and that number swings. The live check funds itself off the current rate instead of a fixed guess, so if it tells you it's busy, that's usually rent, not a bug. Any fee number I could put in this table would most likely be stale by the time you read it.

## What is real and what is not

| Real | Not |
| :--- | :--- |
| Contracts on Stellar testnet (Protocol 30), CAP-0085 upgrades, CAP-0087 ML-DSA-44 verification, SEP-55 GitHub build attestations | Mainnet. Nothing here is deployed on it |
| 17 recorded transactions plus live reruns, 50-member fleet upgraded `v1 → v2` in one transaction ([tx](https://stellar.expert/explorer/testnet/tx/778756dd6f246a2ceb4fa19fa52dc66bc6416cb3b9e53c5d0df19955866fb0b6)) | The "bad updates". All 61 are synthetic and labelled |
| On-chain code equals the attested build: fetch it back, hash it, run `gh attestation verify` ([how](JUDGES.md)) | Users and TVL. There are none |
| An hourly proof run, logged on the [proof branch](https://github.com/Non19614/drydock-fleet-safety/tree/proof), failures included ([incidents](LIMITS.md)) | A professional audit |

Runs are started by a [heartbeat workflow](.github/workflows/heartbeat.yml), because GitHub's own cron dropped scheduled runs on this repo. The gap before that is in the incident log.

## Tests

- 2,000-case property tests over random sequences of propose, promote, veto, rollback, rotate and pause. The wait was never bypassed.
- `cargo-mutants`: 295 changes tried, 255 caught, 11 survived, 29 would not compile. All 11 survivors are explained in [LIMITS.md](LIMITS.md). This run skips the property tests and trojan suites to keep it short.
- Deployed equals built: CI recompiles on Ubuntu and compares against the live contracts on every push.

| Contract | Testnet ID | Code hash (SHA-256) |
| :--- | :--- | :--- |
| Fleet manager | `CBB3X46BKFFHUEGITWXOXLXQORHFOHXILJ32YB2AMJ72OBDDGMHWVABK` | `05ae3b10…11eb` |
| Consent factory | `CDDDZUEZCIHPGOU52EV3ECDTZIN2OKLMRMLIGMZTBLVUP6RX2DGNXWBI` | `8d69fa55…7974` |
| Smart-account manager | `CDYCFPSAE3UPKBDIZEKAR6XNIWABA62VJNKAGH2WQOJT7J4ZU3YBE5B6` | `305200e2…e951` |

## Where things are

| | |
| :--- | :--- |
| [JUDGES.md](JUDGES.md) | Every claim, with a command, expected output and transaction |
| [LIMITS.md](LIMITS.md) | Every miss, every assumption, every incident |
| [PROBLEM.md](PROBLEM.md) | Sources and the mainnet measurements |
| [PROVENANCE.md](PROVENANCE.md) | When things were built, and why the history was squashed once |
| `contracts/` | `manager`, `account-fleet-manager`, `factory`, and the test vaults |
| `scripts/` | Live testnet runs, census, static diff |
| `web/` | The site (landing, live check, upload, wallet page, judges page) and its API server |

Built by Odun (Emmanuel Olagbemisoye), alone, in Lagos, for Stellar Hacks: Full Orbit. TODO-ODUN: add a demo video link here if you record one.
