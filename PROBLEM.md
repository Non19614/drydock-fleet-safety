# Problem Statement — Why Fleet Upgrades Need Multi-Layer Defense

## The New Blast Radius on Stellar (CAP-0085)
Protocol 28 (**CAP-0085**, *Externally managed contract executables*) lets a single manager contract upgrade an entire fleet of deployed Soroban contracts in **one atomic transaction** via `ContractExecutable::ExternalRef`. That eliminates split-version windows and scales fleet upgrades in $O(1)$ transactions, **but** concentrates the entire fleet's TVL behind a single executable pointer: one faulty or malicious upgrade immediately rewrites every vault or smart account pointing to that tag.

## Sourced Cross-Chain Faulty & Malicious Upgrade Incidents
Upgrade pathways have repeatedly produced catastrophic losses across smart-contract ecosystems:

1. **Nomad Bridge (August 2022, ~$190M):** A routine smart-contract upgrade misconfigured initialization so the zero root (`0x00...00`) was marked as trusted, causing every fraudulent withdrawal proof to validate and enabling hundreds of copycat wallets to drain the bridge.
2. **Munchables (March 2024, ~$62M):** A rogue developer inside the project manipulated upgradeable lock/staking contract logic to drain ~$62M on Blast (later recovered after key surrender).
3. **UPCX (April 2025, ~$70M):** An attacker compromised an administrative address, maliciously upgraded the `ProxyAdmin` contract, and invoked `withdrawByAdmin` to drain ~18.4M UPC (~$70M) from three management accounts.
4. **Wasabi Protocol (April 2026, ~$5M–$5.9M):** A compromised deployer EOA (`wasabideployer.eth`) with unchecked `ADMIN_ROLE` executed a UUPS proxy upgrade across Ethereum, Base, Berachain, and Blast vaults — with no multisig and no timelock — draining user pools without any underlying contract logic bug.
5. **Empirical Study of 37 Upgrade Attacks (*"The Dark Side of Upgrades: Uncovering Security Risks in Smart Contract Upgrades"*, arXiv):** An empirical study of 37 real-world upgrade-related smart contract attacks found that upgradeable proxies systematically target mature, high-TVL pools and create high-severity single points of failure when administrative upgrades lack independent verification and delay windows.

## Status on Stellar: **Preventive Control**
As of December 2026, **no public malicious smart-contract upgrade exploit has been documented on Stellar Mainnet** (past Soroban incidents such as CometDEX in August 2026 were application-logic bugs rather than malicious upgrades). Drydock is therefore a **preventive control** designed before CAP-0085 fleet deployments accumulate large mainnet TVL.
