# Product Requirements Document (PRD): Parallax Protocol

| Field | Value |
|---|---|
| **Product Name** | **Parallax** (*"Wrappers quote. Shares decide."*) |
| **Repository** | [parallaxtoken/parallax](https://github.com/parallaxtoken/parallax) (MIT License) |
| **Target Platform** | Stellar Smart Contracts (`soroban-sdk` v27, `wasm32v1-none`) + Next.js Web App + TypeScript SDK + Autonomous Keeper |
| **Current Stage** | **Live Stellar Testnet MVP** (verified on-chain via `.deployments/testnet.json`; Mainnet pending Soroban Audit Bank sign-off) |
| **Document Date** | December 3, 2026 |

---

## 1. Executive Summary & Problem Statement

Tokenized US equities and real-world assets (RWAs) trade 24/7 on-chain, but standard token-denominated limit orders break down due to four structural failures:

1. **One Ticker, Shifting Units:** Stock splits, dividends, rebases, and wrapper fee accrual change the underlying equity backing behind a token without moving user balances. A limit order signed as *"buy 1 token for \$120"* silently under-delivers real shares if a corporate action occurs before execution.
2. **Stale Off-Hours Pricing:** Traditional US equity markets are open only ~17.86% of the week, creating weekend drift and wide AMM spreads.
3. **Wrapper Fragmentation:** Multiple issuers can wrap the same underlying ticker with different fee schedules, pause policies, and decimal scales.
4. **Custodial Counterparty Risk:** Escrowing user funds inside an orderbook contract exposes idle balances to contract exploits and unnecessary regulatory custody obligations.

### Product Solution
**Parallax** is a **non-custodial standing limit order protocol** on Stellar where users sign orders denominated in **real equity shares** (18-decimal `WAD`), not raw tokens. User funds stay in their own wallet until fill time. When an autonomous keeper executes `fill()` or `batch_fill()`, `ParallaxBook` reads the live on-chain share multiplier from `WrapperRegistry` (backed by a **SEP-40 Reflector Oracle** with staleness & positive-price guards), converts delivered tokens using dynamic `token.decimals()`, and **atomically reverts (`ParallaxError::ShareFloorNotMet`)** if fewer real shares arrive than the user signed for.

---

## 2. Target Users & Personas

| Persona | Goal | Primary Surface |
|---|---|---|
| **Global Retail Saver** | Accumulate fractional US equity exposure (NVDA, AAPL, TSLA) using Stellar USDC without a US brokerage account or split/rebase slippage. | Next.js Web App (`apps/web`) + Freighter / Wallets Kit v2 |
| **Autonomous Keeper / Arbitrageur** | Monitor open standing orders, route swaps through allowlisted Stellar DEX routers (Soroswap / Phoenix), and batch-settle up to 20 fills atomically. | Keeper Service (`services/keeper`) + `@parallax/stellar-sdk` |
| **AI Trading Agents & Integrators** | Programmatically query wrapper multipliers, build standing orders, and verify fill receipts deterministically offline. | `@parallax/stellar-sdk` + `/api/agent/keeper` + `/verify` |
| **Protocol Maintainer / Multi-Sig Governance** | Curate active wrappers, allowlist audited DEX routers, configure SEP-40 oracle feeds, apply emergency pauses, and manage SEP-49 upgrades. | Stellar CLI + Multi-Sig Admin |

---

## 3. Scope & Non-Goals

### In Scope (Testnet MVP → Mainnet v1.0)
- Non-custodial standing **Buy** (`place_buy`) and **Sell** (`place_sell`) limit orders enforced in 18-decimal `WAD` share units.
- Permissionless single (`fill`) and bounded atomic batch (`batch_fill <= 20`) settlement through allowlisted DEX routers.
- Live **SEP-40 Oracle (Reflector)** share multiplier reads with staleness (`max_age`) and positivity checks, plus admin corporate-action overrides (`set_custom_unit`).
- Dynamic `token.decimals()` normalization and post-transfer balance delta checks for fee-on-transfer / rebasing wrappers.
- Real Stellar wallet signing (`@stellar/freighter-api`, expandable to Stellar Wallets Kit v2 JSR) with `rpc.prepareTransaction`, `rpc.sendTransaction`, `rpc.pollTransaction`, and clickable StellarExpert tx links.
- Hardened SEP-1 (`stellar.toml`) discovery and fail-closed SEP-10 WebAuth (real signature verification + HS256 JWT; requires env secrets).
- Offline deterministic verification of on-chain fills from ledger state & structured CAP-0067 events.

### Explicit Non-Goals (Out of Scope for v1.0)
- **No protocol custody or escrow:** Parallax never holds user USDC or equity tokens between transactions.
- **No synthetic/mocked anchor rails:** Unimplemented SEP-24 fiat ramps and SEP-38 firm anchor RFQ endpoints MUST return `501 Not Implemented` rather than serving hardcoded prices or localhost URLs.
- **No un-allowlisted regulated RWAs on Mainnet:** Regulated `AUTH_REQUIRED` SACs (e.g., Franklin Templeton `BENJI`) are not claimed as live on Mainnet until explicit issuer contract allowlisting is established.
- **No Binance CEX spot equity feeds:** Off-chain reference checks must fail closed on live equity feeds or SEP-40 oracles (never query non-existent Binance stock spot pairs or fall back to static prices).

---

## 4. System Architecture

```mermaid
flowchart LR
  U["User Wallet (Freighter / Wallets Kit v2)"] -->|"1. Sign place_buy / place_sell + SAC approve"| PB["ParallaxBook (wasm32v1-none)"]
  K["Autonomous Keeper"] -->|"2. Simulate & submit fill / batch_fill (<= 20)"| PB
  PB -->|"3. shares_per_token(token)"| WR["WrapperRegistry (wasm32v1-none)"]
  WR -->|"4. SEP-40 lastprice + max_age check"| ORA["SEP-40 Oracle (Reflector)"]
  PB -->|"5. transfer_from (delta-checked) + swap"| AMM["Allowlisted Router (Soroswap / Phoenix)"]
  AMM -->|"6. Deliver output SAC tokens"| PB
  PB -->|"7. Enforce shares >= order.limit & transfer"| U
```

### Order Execution Sequence

```mermaid
sequenceDiagram
  actor User
  participant Web as Next.js Web App
  participant Book as ParallaxBook (Soroban v27)
  participant Reg as WrapperRegistry (Soroban v27)
  participant Oracle as SEP-40 Oracle
  participant Router as Allowlisted DEX Router

  User->>Web: Set USDC spend & min real shares (WAD)
  Web->>Book: prepareTransaction(place_buy) + Freighter sign
  Book-->>User: Emit OrderPlaced + extend persistent TTL
  Note over User,Book: User funds remain in User wallet (0 custody)
  Web->>Book: Keeper calls fill() / batch_fill()
  Book->>Reg: wrapper_at, is_router, is_paused, shares_per_token
  Reg->>Oracle: lastprice(asset) + staleness & price > 0 check
  Oracle-->>Reg: Live multiplier -> WAD (1e18)
  Book->>Router: transfer_from (delta-checked) -> execute_route
  Router-->>Book: Deliver equity SAC tokens
  Book->>Book: Verify (tokens_out * unit) / 10^decimals >= order.limit
  Book-->>User: Transfer equity tokens & emit OrderFilled
```

---

## 5. Functional Requirements

### 5.1 Smart Contracts (`contracts/soroban/`)
Built as a 3-crate Rust workspace on **`soroban-sdk = "27"`** compiling to **`wasm32v1-none`** (`<= 128 KB` per WASM):

| ID | Requirement | Implementing Contract / File |
|---|---|---|
| **FR-1** | **Atomic Initialization (CAP-0058):** Both `WrapperRegistry` and `ParallaxBook` MUST initialize via `pub fn __constructor(...)` with zero front-runnable `initialize()` functions. | [registry/src/lib.rs](file:///C:/Users/User/.gemini/antigravity/scratch/parallax/contracts/soroban/crates/registry/src/lib.rs), [book/src/lib.rs](file:///C:/Users/User/.gemini/antigravity/scratch/parallax/contracts/soroban/crates/book/src/lib.rs) |
| **FR-2** | **Standing Order Lifecycle:** Support `place_buy`, `place_sell`, `cancel` (owner-authorized), `get_order`, and `next_order_id` with per-order `persistent()` storage keys (`BookDataKey::Order(u64)`) for CAP-063 parallel throughput. | [book/src/lib.rs](file:///C:/Users/User/.gemini/antigravity/scratch/parallax/contracts/soroban/crates/book/src/lib.rs) |
| **FR-3** | **In-Transaction Multiplier Resolution:** `WrapperRegistry::shares_per_token(token)` resolves in strict precedence: (1) admin `CustomUnit` override, (2) live **SEP-40 Oracle** (`lastprice` with `price > 0` and `now <= timestamp + max_age`), (3) `1e18` (`WAD`) default parity. | [registry/src/lib.rs](file:///C:/Users/User/.gemini/antigravity/scratch/parallax/contracts/soroban/crates/registry/src/lib.rs) |
| **FR-4** | **Dynamic Decimals & Fee-on-Transfer Safety:** `fill()` MUST query `token_client.decimals()` dynamically (`pow10_i128`), use checked `i128` math (`checked_mul`/`checked_div`), and verify exact post-transfer balance deltas on both Buy and Sell paths. | [book/src/lib.rs](file:///C:/Users/User/.gemini/antigravity/scratch/parallax/contracts/soroban/crates/book/src/lib.rs), [types/src/lib.rs](file:///C:/Users/User/.gemini/antigravity/scratch/parallax/contracts/soroban/crates/types/src/lib.rs) |
| **FR-5** | **Bounded Atomic Batch Settlement:** `batch_fill()` MUST enforce `1 <= fills.len() <= 20` (`MAX_BATCH_FILL`), authorize `filler` once at the outer frame, and delegate to `fill_inner()` so any failed fill reverts the entire batch atomically. | [book/src/lib.rs](file:///C:/Users/User/.gemini/antigravity/scratch/parallax/contracts/soroban/crates/book/src/lib.rs) |
| **FR-6** | **Typed Errors & Structured Events (CAP-0067):** All reverts MUST return typed `ParallaxError` (`#[contracterror]`, `#[repr(u32)]`); all state transitions MUST emit `#[contractevent]` structs (`OrderPlaced`, `OrderCancelled`, `OrderFilled`, `BookPaused`, etc.). | [types/src/lib.rs](file:///C:/Users/User/.gemini/antigravity/scratch/parallax/contracts/soroban/crates/types/src/lib.rs), [book/src/lib.rs](file:///C:/Users/User/.gemini/antigravity/scratch/parallax/contracts/soroban/crates/book/src/lib.rs) |
| **FR-7** | **Proactive Storage TTL & Gated Upgrades (SEP-49):** Extend `instance()` and `persistent()` TTL (`100_000` / `200_000` ledgers) on every state write; gate `upgrade(new_wasm_hash)` behind storage-loaded `admin.require_auth()`. | [registry/src/lib.rs](file:///C:/Users/User/.gemini/antigravity/scratch/parallax/contracts/soroban/crates/registry/src/lib.rs), [book/src/lib.rs](file:///C:/Users/User/.gemini/antigravity/scratch/parallax/contracts/soroban/crates/book/src/lib.rs) |

### 5.2 Web Application, SDK & Keeper (`apps/web`, `packages/*`, `services/keeper`)
| ID | Requirement | Target Files |
|---|---|---|
| **FR-8** | **Real Wallet & RPC Order Execution:** Connect via `@stellar/freighter-api` (upgradable to Stellar Wallets Kit v2 JSR), simulate with `rpc.prepareTransaction`, sign with wallet, submit via `rpc.sendTransaction`, confirm via `rpc.pollTransaction`, and render a clickable StellarExpert tx link. | [TradePanel.tsx](file:///C:/Users/User/.gemini/antigravity/scratch/parallax/apps/web/components/TradePanel.tsx) |
| **FR-9** | **Live On-Chain Order & Telemetry Reads:** Read user orders directly from `ParallaxBook` via Soroban RPC simulation (`next_order_id` + `get_order`), and expose live ledger/order counts at `/api/agent/keeper` without fabricated fallback arrays. | [orders.ts](file:///C:/Users/User/.gemini/antigravity/scratch/parallax/apps/web/lib/server/orders.ts), [keeper/route.ts](file:///C:/Users/User/.gemini/antigravity/scratch/parallax/apps/web/app/api/agent/keeper/route.ts) |
| **FR-10** | **Hardened SEP-1 & SEP-10 / Honest 501 for Unimplemented Rails:** Serve honest Testnet `stellar.toml` with valid `G...` issuers; enforce `WebAuth.verifyChallengeTxSigners` + real HS256 JWT in `/api/sep10` (failing closed with `503` if secrets unset); return `501` for unimplemented SEP-24/SEP-38 anchor routes. | [sep10/route.ts](file:///C:/Users/User/.gemini/antigravity/scratch/parallax/apps/web/app/api/sep10/route.ts), [stellar.toml](file:///C:/Users/User/.gemini/antigravity/scratch/parallax/apps/web/public/.well-known/stellar.toml) |
| **FR-11** | **Fail-Closed Keeper & Reproducible Deployment:** `fetchReferenceEquityQuote` MUST fail closed on network/HTTP/payload errors (zero hardcoded fallback prices). Deployment (`scripts/testnet/deploy.ts`) and closed-loop verification (`scripts/testnet/closed_loop.ts`) MUST execute real Stellar CLI transactions and persist verified manifests in `.deployments/`. | [stellar_keeper.ts](file:///C:/Users/User/.gemini/antigravity/scratch/parallax/services/keeper/src/stellar_keeper.ts), [deploy.ts](file:///C:/Users/User/.gemini/antigravity/scratch/parallax/scripts/testnet/deploy.ts) |

---

## 6. Storage, Auth & Security Invariants

### 6.1 3-Tier Storage Schema
- **`instance()`:** Small global configuration only (`Admin`, `Usdc`, `Registry`, `NextId`, `Paused`, `Oracle`, `MaxOracleAge`). Zero unbounded per-user maps.
- **`persistent()`:** Fine-grained keyed entries (`Order(u64)`, `Wrapper(Symbol)`, `Known(Address)`, `IssuerOf(Address)`, `IsRouter(Address)`, `IsPaused(Address)`, `CustomUnit(Address)`, `OracleAsset(Address)`).
- **Deadline Rule:** Order expiration is strictly checked against `env.ledger().timestamp() > order.deadline` — TTL expiry is never relied upon as a security deadline.

### 6.2 Core Protocol Invariants
| ID | Invariant | Verification |
|---|---|---|
| **T1** | **Zero Custodial Residual:** `ParallaxBook` holds `0` USDC and `0` equity tokens before and after every fill. | Asserted in `test_buy_fill_with_live_oracle_share_floor_and_zero_residual` & `test_sell_fill_and_sell_floor_enforcement`. |
| **T2** | **Immutable Share Floor:** Buy reverts with `ShareFloorNotMet` if `(tokens_out * unit) / 10^decimals < order.limit`; Sell reverts with `SellFloorNotMet` if `usdc_out < min_usdc`. | Asserted in [test.rs](file:///C:/Users/User/.gemini/antigravity/scratch/parallax/contracts/soroban/crates/book/src/test.rs) + `proptest` monotonicity check. |
| **T3** | **On-Chain Multiplier Authority:** Fillers cannot inject off-chain multipliers; `WrapperRegistry` reads on-chain SEP-40 / custom unit state inside the tx. | Asserted in `test_live_sep40_oracle_multiplier_and_staleness_checks`. |
| **T4** | **Circuit Breaker Pause:** `set_paused(true)` atomically blocks `place_buy`, `place_sell`, `fill`, and `batch_fill`. | Asserted in `test_pause_and_expired_order_guards`. |
| **T6** | **Bounded Batch Atomicity:** `batch_fill` rejects `0` or `> 20` items (`BatchTooLarge`) and settles valid batches atomically. | Asserted in `test_batch_fill_bounded_and_atomic`. |
| **T8** | **Exactly-Once Settlement:** Status transitions `Open -> Filled` before external interactions; replays return `OrderNotOpen`. | Asserted in `test_buy_fill_with_live_oracle_share_floor_and_zero_residual`. |

---

## 7. Non-Functional Requirements & Quality Gates

- **WASM Size Budget:** Each optimized `wasm32v1-none` contract MUST be `<= 128 KB` (current verified sizes: `parallax_registry.wasm` **32.22 KB**, `parallax_book.wasm` **35.08 KB**).
- **Client Runtime:** Node.js `>= 22`, `@stellar/stellar-sdk` `v17+` (never install `@stellar/stellar-base` alongside it).
- **Automated CI Gates ([ci.yml](file:///C:/Users/User/.gemini/antigravity/scratch/parallax/.github/workflows/ci.yml)):**
  - Rust unit + property tests (`cargo test --lib`) with exact `env.auths()`, event, and TTL checks.
  - `wasm32v1-none` release build + `<= 128 KB` byte check.
  - Workspace unit tests (`pnpm -r test`), 620 hygiene checks (`pnpm test:hygiene`), 210 E2E checks (`pnpm test:e2e`), strict TypeScript typecheck (`pnpm -r typecheck`), and automated mock/secret leak grep.
- **Pre-Mainnet Security Gate:** Zero critical/high findings on **CoinFabrik Scout (`cargo scout-audit`)** and **SDF Soroban Audit Bank** third-party review before deploying to Stellar Mainnet.

---

## 8. Verified Live Testnet Deployment (Current Baseline)

Manifest committed in [testnet.json](file:///C:/Users/User/.gemini/antigravity/scratch/parallax/.deployments/testnet.json) (`mainnet.json` intentionally empty pending audit):

| Component | Stellar Testnet Contract ID | Status |
|---|---|---|
| **`ParallaxBook`** | `CD2VJB7WPCYY43NLHHX2KYUQEACSBIVVMR7A4KCZDTP4AQBN23FCB4NY` | Live & Verified (`wasm32v1-none`, 35.08 KB) |
| **`WrapperRegistry`** | `CAJGBRHYD2BPRPOK7RNV6KHCO74NJDPJ5LQ73U4YJLJ6PYBIUNVH5O5F` | Live & Verified (`wasm32v1-none`, 32.22 KB) |
| **Circle USDC SAC** | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` | Official Testnet SAC |
| **`pNVDA` Demo SAC** | `CAOZ7W4UWQABE4ODOEJXTHLAJABBQCFN5QWTHYCBN6YV7HEKAQNXUEQ4` | Registered in `WrapperRegistry` |
| **`pAAPL` Demo SAC** | `CD7J2P4S6PL6ARDWJBPZQZDMNQWOOKIP5UHKW3RPU2YGOE2FTRDYBATZ` | Registered in `WrapperRegistry` |
| **`pTSLA` Demo SAC** | `CBRULU2SD2XEQNXMUV47L373U6XNUW2T7SS2OHNS2AQV4GLBZEI37EJC` | Registered in `WrapperRegistry` |

---

## 9. Roadmap, Milestones & Success KPIs

| Phase / Milestone | Scope & Key Deliverables | Exit Criteria / KPIs |
|---|---|---|
| **M1 — Testnet MVP & Verification** *(Complete)* | `soroban-sdk` v27 workspace, SEP-40 oracle support, live Testnet deployment, real Freighter/RPC signing, mock/secret removal, CI green, 12 Drips Wave issues (`#1`–`#12`). | 100% CI green (`212` unit, `620` hygiene, `210` E2E, `8` Rust/proptest), live Testnet `place_buy`/`cancel` verified. |
| **M2 — DEX Adapter, Wallets Kit v2 & Gasless UX** *(Month 2)* | Soroswap `SwapRouterTrait` adapter (`#9`), live Reflector Testnet oracle wiring (`#10`), Stellar Wallets Kit v2 JSR (`#5`), cancel-order UI (`#6`), OpenZeppelin Relayer gasless flow (`#11`), `cargo-fuzz` + `cargo scout-audit` CI (`#12`). | Reproducible end-to-end Testnet fill & `ShareFloorNotMet` revert on StellarExpert; zero Scout high/critical findings. |
| **M3 — Audit Bank & Mainnet Launch** *(Months 3–4)* | Soroban Audit Bank remediation, Mainnet deployment committed to `.deployments/mainnet.json`, multi-sig admin transfer, OpenZeppelin Monitor alerting. | **Ratified Tranche #3 On-Chain KPIs (60d post-Mainnet):** `>= 100` active wallets, `>= 250` verified orders, `>= $50,000` non-custodial USDC volume settled, `0` residual custody (`T1`). |

---

## 10. Open Risks & Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| **Regulated RWA Transfer Restrictions (`AUTH_REQUIRED`)** | Un-whitelisted `ParallaxBook` cannot transit regulated SACs like `BENJI`. | Restrict initial Mainnet listings to permissionless SAC wrappers; require verified issuer contract allowlisting before enabling `AUTH_REQUIRED` assets. |
| **Thin Mainnet Equity AMM Liquidity** | High slippage causes standing orders to sit unfilled. | Compose directly with Soroswap / Phoenix aggregators (`#9`) and allow multi-wrapper `wrapper_mask` routing so keepers select the deepest venue. |
| **Oracle Feed Downtime or Stale Price** | Stale multipliers risk mispricing fills during splits. | Strict `max_age` staleness check (`OraclePriceStale`) + `price > 0` guard + multi-sig `set_custom_unit` fallback. |
| **Contract Storage Archival** | Standing orders could expire from ledger state before fill. | Proactive `extend_ttl(100_000, 200_000)` on every contract write + keeper TTL renewal monitoring. |

---

## 11. Cross-Chain CCTP V2 Stock Buying & Phase-3 Pegged Stellar Stocks

Because deep tokenized equity liquidity currently concentrates on **Base**, **Solana (`xStocks`)**, and **BNB Chain (`BSC`)** rather than natively on Stellar Mainnet, Parallax adopts a **Xebra-inspired zero-custody Circle CCTP V2 architecture** as its Mainnet go-to-market wedge while preserving **share-denominated (`min_shares`) execution** end-to-end:

1. **Soroban `ParallaxCctpEntry` (`contracts/soroban/crates/cctp-entry`):**
   - Matches Circle's live Stellar Mainnet `TokenMessengerMinter` interface (`CAE2G5Z77UP7GYPYGFOWFGW7C7J6I4YP2AFGSADRKQY62SYUFLPNFTXL`) and `FORWARD_HOOK` (`"cctp-forward"`).
   - Accepts **XLM** (via `ParallaxRouter::swap_asset_to_usdc`) or **USDC**, rounds net burn to 10-stroop canonical boundaries (`residual = 0`), uses `caller = req.user` so the contract **never custodies user principal**, and emits `CrossChainStockInitiated` carrying `ticker`, `min_shares_wad`, `destination_domain`, and `route_mode`.
2. **Destination Receivers & Recovery:**
   - **Base (1-hop CCTP Domain 6):** `ParallaxCctpReceiver.sol` escrows minted native USDC per `transferId`, reads live `IWrapperRegistry.sharesPerToken()`, enforces `realShares >= minSharesWad`, delivers stocks straight to the user, or allows permissionless `claimRefund(transferId)`.
   - **Solana (1-hop CCTP Domain 5):** Routes via Circle Forwarding Service into xStocks (`NVDAx`, `AAPLx`, `TSLAx`, `MSFTx`).
   - **BSC (2-hop CCTP → Base → Intent Solver):** Settles on Parallax's live BSC Mainnet `ParallaxBook` (`0xa440a217B64c01659A1c911b795371C3C2e1A13e`, 75 wrappers).
   - **Permissionless Recovery (`/app/claim`):** Users inspect any Stellar burn hash and recover 100% of native USDC if Circle Forwarding stalls or a share floor is not met.
3. **Phase-3 Roadmap — Native & Pegged Stocks on Stellar:**
   - **Vault-Backed Pegged SACs:** Regulated/multisig vault holds exact underlying stocks purchased via `ParallaxBook`, publishes cryptographic Proof-of-Reserve + live `shares_per_token` to `ParallaxOracle` (SEP-40), and mints 1:1 redeemable pegged Stellar stock tokens.
   - **Compliance-Preserving Native Bridging:** Partner with RWA issuers (Backed, Ondo, Franklin, Centrifuge) via Axelar ITS / LayerZero OFT + SEP-57 / ERC-3643 to bring native stocks with issuer controls directly into Soroban `ParallaxBook`.
