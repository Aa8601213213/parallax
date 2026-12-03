# Stellar Community Fund (SCF) Build Proposal: Parallax

**Project Title:** Parallax — Share-Equivalence Standing Limit Orders & SEP-40 Multiplier Registry for Tokenized Equities on Stellar  
**Applicant:** `warlock-netizen` (Parallax Protocol)  
**Track:** SCF Build — Open Track (upgradable to Integration Track upon Soroswap/Reflector partner sign-off)  
**Funding Ask:** \$50,000 USD across 3 build milestones (3–4 month path to Mainnet)  
**Target Networks:** Stellar Testnet (Live MVP) → Stellar Mainnet (Milestone 3)  
**Codebase (100% Open Source, MIT):** [https://github.com/parallaxtoken/parallax](https://github.com/parallaxtoken/parallax)

---

## 1. Executive Summary

Tokenized equities on public blockchains suffer from a structural mismatch: **1 token is rarely equal to 1 equity share** over time. Stock splits, dividends, rebases, and wrapper fee accrual shift the underlying share multiplier without moving user token balances. Standard token-denominated limit orders expose investors to silent under-delivery.

**Parallax enforces share equivalence atomically on Stellar Smart Contracts (`soroban-sdk` v27, `wasm32v1-none`):**
1. Investors sign standing limit orders denominated in **real equity shares** (18-decimal `WAD`), not raw tokens.
2. Inside `ParallaxBook::fill()`, the contract queries `WrapperRegistry::shares_per_token()` which resolves the live **SEP-40 Oracle (Reflector)** feed with staleness (`max_age`) and positive-price bounds (or an explicit corporate-action override).
3. Dynamic `token.decimals()` lookup + post-transfer balance delta verification protects against non-7-decimal wrappers and fee-on-transfer/rebasing tokens.
4. If delivered real shares fall below `order.limit`, the transaction atomically reverts with `ParallaxError::ShareFloorNotMet`.

---

## 2. Itemized Build Budget (\$50,000 Total — Pure Build Deliverables)

> Note: Smart contract third-party security audit costs are targeted through the **SDF Soroban Audit Bank** subsidy program; Milestone 3 includes audit-remediation engineering only. Zero funds are requested for general marketing, token airdrops, or community education.

| Build Bucket | Allocation | Technical Deliverable Scope |
|---|:---:|---|
| **1. Core Smart Contracts & SEP-40 / Soroswap Adapters** | \$18,000 | `parallax-registry` & `parallax-book` (`soroban-sdk` v27, `wasm32v1-none`), Reflector SEP-40 oracle integration, Soroswap & Phoenix router adapter contracts, `cargo-fuzz` + `proptest` + CoinFabrik Scout CI gating. |
| **2. Non-Custodial Web Client, Wallets Kit v2 & Gasless Relayer** | \$14,000 | Typed `contract.Client` bindings, Stellar Wallets Kit v2 / Freighter integration, OpenZeppelin Relayer gasless order placement, and offline deterministic Stellar ledger verifier (`/verify`). |
| **3. Autonomous Keeper & Multi-RPC Failover Engine** | \$10,000 | Fail-closed keeper daemon with Stellar RPC failover, bounded `batch_fill` (`<= 20` orders/tx), OpenZeppelin Monitor alerting, and structured ledger event indexing. |
| **4. Audit Bank Remediation & Mainnet Launch Hardening** | \$8,000 | Fixing all findings from Soroban Audit Bank review, SEP-49 gated upgrade dry-runs, multi-sig admin handover, and Mainnet deployment verification scripts. |
| **Total Build Ask** | **\$50,000** | **100% milestone-gated technical engineering deliverables** |

---

## 3. Milestones, Deliverables & Ratified On-Chain KPIs (3–4 Months)

### Milestone 1: Testnet Core Contracts, SEP-40 Oracle & Verification Suite (Month 1 — \$15,000)
- **Deliverables:**
  - `parallax-registry.wasm` and `parallax-book.wasm` compiled to `wasm32v1-none` (`<= 128 KB`), deployed to Stellar Testnet with committed `.deployments/testnet.json` and live tx hashes.
  - Live **SEP-40 Oracle** integration with staleness & positivity guards, dynamic `token.decimals()`, post-transfer balance checks, and bounded `batch_fill <= 20`.
  - Test suite with exact `env.auths()` assertions, `event.to_xdr()` checks, TTL checks, `proptest` invariants, and zero high/critical findings in `cargo scout-audit`.
- **Acceptance Criteria:** Verified contract interfaces via `stellar contract info interface --network testnet` and green CI.

### Milestone 2: Real Testnet Web UX, Soroswap Router Adapter & Gasless Relayer (Month 2 — \$15,000)
- **Deliverables:**
  - Production Freighter / Stellar Wallets Kit v2 signing flow in `apps/web` executing real `place_buy`, `place_sell`, and `cancel` transactions via Stellar RPC (`prepareTransaction` + `pollTransaction`).
  - Live Soroswap Testnet router adapter implementing `SwapRouterTrait` and executing end-to-end keeper fills.
  - OpenZeppelin Relayer integration for optional gasless order placement.
- **Acceptance Criteria:** Public hosted Testnet app + reproducible end-to-end fill and `ShareFloorNotMet` revert tx hashes on StellarExpert Testnet.

### Milestone 3: Audit Bank Sign-Off, Mainnet Launch & Ratified On-Chain KPIs (Months 3–4 — \$20,000)
- **Deliverables:**
  - Soroban Audit Bank security audit completed and all critical/high/medium findings remediated with regression tests.
  - Mainnet deployment of `WrapperRegistry` and `ParallaxBook` committed to `.deployments/mainnet.json`, admin transferred to a multi-sig Stellar account, and OpenZeppelin Monitor live.
- **Panel-Ratified On-Chain Metric Commitments (Tranche #3 Release Gate):**
  - **Active Mainnet Wallets:** `>= 100` distinct Stellar accounts placing or filling standing orders within 60 days of Mainnet launch.
  - **Executed Mainnet Orders:** `>= 250` verified on-chain `OrderPlaced` / `OrderFilled` / `OrderCancelled` transactions.
  - **Settled Mainnet Notional Volume:** `>= $50,000` USDC settled non-custodially through `ParallaxBook` with `0` custodial residual balance (`T1`).

---

## 4. Maintenance Fix-Log & Regression Invariants

Every contract change must preserve the core protocol invariants verified in `contracts/soroban/crates/book/src/test.rs`:

| Invariant | Description | Verification Method |
|---|---|---|
| **T1: Non-Custodial Residual** | `ParallaxBook` holds zero USDC or equity tokens between transactions. | `test_buy_fill_with_live_oracle_share_floor_and_zero_residual` asserts contract balance == 0. |
| **T2: Share Floor Guarantee** | Fills never deliver fewer real shares than `order.limit`. | `test_buy_reverts_when_share_floor_not_met` asserts `Err(Ok(ParallaxError::ShareFloorNotMet))`. |
| **T3: Live Multiplier Authority** | Keeper cannot pass an arbitrary multiplier; read in-tx via SEP-40 Oracle. | `test_live_sep40_oracle_multiplier_and_staleness_checks` enforces staleness & positive-price checks. |
| **T4: Pause Fail-Safe** | Emergency pause halts placement & fills atomically. | `test_pause_and_expired_order_guards` asserts `Err(Ok(ParallaxError::Paused))`. |
| **T8: Exactly-Once Fill** | Orders transition `Open -> Filled` before external calls; replays revert. | `test_buy_fill_with_live_oracle_share_floor_and_zero_residual` asserts `OrderNotOpen` on replay. |
| **T10: Offline Verifiability** | Third parties verify fills directly from Stellar RPC ledger events (`#[contractevent]`). | `test_place_cancel_exact_auths_events_and_ttl` + `/verify` offline verifier. |

---

## 5. Regulatory & Asset Compatibility Model (Permissionless vs. `AUTH_REQUIRED` SACs)

- **Permissionless Stellar SACs / Wrapped RWAs:** Directly supported by `ParallaxBook` without issuer allowlisting.
- **Regulated `AUTH_REQUIRED` SACs (e.g., Franklin Templeton `BENJI` / `FOBXX`):** Classic Stellar assets with `AUTH_REQUIRED` cannot be held transiently by an un-allowlisted smart contract. For regulated assets, Parallax either (a) requests issuer trustline authorization for the `ParallaxBook` contract address or (b) routes via direct owner-to-owner settlement adapters once issuer partnership is established. Regulated assets are **not** claimed as live on Mainnet until issuer authorization is verified on-chain.

---

## 5. Team & Open-Source Commitment

- **Lead Maintainer:** `warlock-netizen`
- **GitHub Organization:** [https://github.com/parallaxtoken/parallax](https://github.com/parallaxtoken/parallax)
- **License:** MIT (all contracts, SDKs, keeper, and web client are public open source).
