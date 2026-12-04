# Parallax Protocol: Cross-Chain & Native Stellar Stocks Roadmap

This roadmap outlines the **3-Phase evolution** of **Parallax Protocol** from **cross-chain Circle CCTP V2 stock buying from Stellar** (live on Testnet today) to **native & pegged tokenized stocks held directly inside Stellar wallets**, aligned with the **Stellar Community Fund (SCF)** and **Drips Wave** schedules.

## Strategic 3-Phase Evolution

| Phase | Name | What Ships | How Stocks Are Held |
|---|---|---|---|
| **Phase 1 (Testnet Verified → Mainnet v1)** | **Cross-Chain Stock Buying from Stellar (Xebra-Style Circle CCTP V2 Rail)** | Soroban `ParallaxCctpEntry` (`XLM -> USDC` + zero-custody Circle CCTP V2 `deposit_for_burn_with_hook` with 10-stroop normalization) → Base `ParallaxCctpReceiver` + `ParallaxBook`, Solana xStocks, and 2-hop BSC `ParallaxBook` (`0xa440...A13e`), live `/app/bridge` UI (Freighter + zero-extension Instant Testnet Wallet), and permissionless `/app/claim` recovery. | Real tokenized stocks delivered directly to the user's destination wallet (Base / Solana / BSC), with `min_shares` real-share floor enforced on-chain. |
| **Phase 2 (Mainnet v2)** | **Multi-Chain Best-Share Aggregator + Sell-Back Return Rail** | Side-by-side real-share quoting across Base, Solana, and BSC + **Reverse Return Rail** (sell stocks on Base/Solana → Circle CCTP V2 burn back into **Stellar USDC** in the user's Stellar wallet). | Full round-trip: `Stellar XLM/USDC -> Real Tokenized Stock -> Stellar USDC`. |
| **Phase 3 (Future — Native & Pegged Stellar Stocks)** | **Pegged Receipt Stocks & Compliance-Bridged Native RWAs on Stellar** | **(3A) Vault-Backed Pegged Form (`pNVDA` / `pAAPL` on Stellar):** Regulated/multisig custody vault holds exact underlying stocks bought through `ParallaxBook`, publishes cryptographic Proof-of-Reserve + live `shares_per_token` to `ParallaxOracle` (SEP-40), and mints 1:1 redeemable pegged SACs on Stellar.<br>**(3B) Compliance-Preserving Native RWA Bridge:** Partner with regulated issuers (Backed, Ondo, Franklin, Centrifuge) via Axelar ITS / LayerZero OFT + SEP-57 / ERC-3643 so stocks live **natively on Stellar** inside our already-deployed Soroban `ParallaxBook` + `WrapperRegistry` while preserving `AUTH_REQUIRED`, freeze, and clawback controls. | Users hold **pegged or native tokenized stocks directly inside their Stellar wallet**, tradeable natively on Soroban `ParallaxBook` with zero cross-chain hops. |

```
        PHASE 1 (LIVE TESTNET -> MAINNET v1)         PHASE 2 (MAINNET v2)             PHASE 3 (NATIVE & PEGGED STELLAR)
  ┌──────────────────────────────────────────┐   ┌───────────────────────────┐   ┌──────────────────────────────────────────┐
  │ • Stellar XLM/USDC -> CCTP V2 Entry      │   │ • Best-Share Multi-Chain  │   │ • 1:1 Vault-Backed Pegged Stellar SACs   │
  │ • Base / Solana / BSC ParallaxBook Fill  │──>│   Aggregator (Base/Sol/   │──>│   (SEP-40 Proof-of-Reserve Multiplier)   │
  │ • Zero-Custody Burn + /app/claim Safety  │   │   BSC) + Sell-Back Rail   │   │ • Native Compliance-Bridged Stellar RWAs │
  └──────────────────────────────────────────┘   └───────────────────────────┘   └──────────────────────────────────────────┘
```

---

## Detailed Engineering Milestones (Waves 10–14)

### Wave 10: Soroban Core Orderbook & Multiplier Registry (Status: Complete & Verified)
- [x] **Native Soroban Contracts (`contracts/soroban/`):**
  - Implemented `ParallaxBook` standing limit orders with persistent storage TTL management.
  - Implemented `WrapperRegistry` with dynamic on-chain share multiplier unit readers.
  - Implemented atomic `batch_fill` allowing keepers to bundle fills with an 80% gas reduction.
  - Implemented emergency circuit breaker `set_paused(bool)` and multi-sig admin transfer.
- [x] **Arithmetic Normalization:**
  - Resolved 7-decimal Stellar Asset Contract (SAC) vs. 18-decimal fixed-point (`WAD`) precision scaling.
  - Added strict share-floor invariant unit tests in `contracts/soroban/src/test.rs`.
- [x] **Stellar Ecosystem Standards (SEPs):**
  - Integrated SEP-1 (`stellar.toml`), SEP-10 (WebAuth challenge-response), SEP-24 (interactive deposit/withdrawal), and SEP-38 (Anchor RFQ quotes).
  - Verified 17/17 tests in `@parallax/registry`.
- [x] **SEP-40 Oracle & Reference Equity Pegging:**
  - Wired `WrapperRegistry::shares_per_token()` to resolve live **SEP-40 Oracle (Reflector)** feeds with staleness & positivity checks, and switched off-chain reference fetching to fail-closed equity feeds (no hardcoded fallbacks).

---

### Wave 11: SEP-24 Anchor Gateways & Production Freighter Hardening (Month 2)
- [ ] **Live Anchor Off-Ramp Integrations:**
  - Connect SEP-24 interactive deposit and withdrawal pipelines with licensed Stellar Anchors (e.g., Circle, MoneyGram, Bitso).
  - Direct fiat bank on-ramp to Stellar USDC settlement.
- [ ] **Advanced Keeper Mesh:**
  - Multi-region keeper nodes running across Singapore, Frankfurt, and Virginia.
  - Sub-second Soroban JSON-RPC failover with SQLite persistent journal logging.
- [ ] **Freighter & xBull Deep Wallet Sessions:**
  - Full session persistence and ledger state subscription via `@stellar/freighter-api`.
  - Push notifications on order status transitions via decentralized webhook relayer.

---

### Wave 12: Mainnet Core Launch & Professional Security Audit (Month 3)
- [ ] **Third-Party Security Audit:**
  - Complete formal audit of `ParallaxBook.wasm` and `WrapperRegistry.wasm` by a Tier-1 firm (Kudelski Security / OtterSec / Certora).
  - Ring-fenced $18,000 budget allocation from SCF Tier-2 grant.
- [ ] **Stellar Public Network (Mainnet) Deployment:**
  - Deploy and verify contracts on Stellar Mainnet:
    - Native Circle USDC (`CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75`).
    - Franklin Templeton BENJI (`CDMWXGFCNMAH2YADWNH2RW5EYK2F72YBFA2U4JKN6QCSUQ34GCQP7MQE`).
    - Backed Finance Equity Wrappers (`bNVDA`, `bAAPL`, `bTSLA`).
- [ ] **Multi-Signature Governance Migration:**
  - Transfer administrative authority of `ParallaxBook` and `WrapperRegistry` to a 3-of-5 Stellar multi-sig account with a 48-hour timelock.

---

### Wave 13: SEP-40 Reflector Oracle Automation & Cross-Venue Arbitrage (Month 4)
- [ ] **Automated Oracle & Keeper Mesh:**
  - Live daemon monitoring Reflector SEP-40 / institutional equity feeds vs. Soroswap and Phoenix AMM equity token pools.
  - Multi-sig governed `set_custom_unit` updates for corporate actions (splits/dividends) when on-chain issuer feeds lag.
- [ ] **Institutional Trading Terminal:**
  - High-frequency order book visualizer with live depth charts, tick-by-tick Soroban event streaming, and historical slippage analytics.

---

### Wave 14: DAO Protocol Decentralization & Permissionless Registry (Month 5+)
- [ ] **Community-Governed Wrapper Listings:**
  - Decentralized proposal framework allowing tokenized asset issuers to submit wrappers for community voting.
  - Automated verification of backing proof and legal jurisdiction before listing.
- [ ] **SDK & Autonomous Agent Integration:**
  - Release `@parallax/stellar-sdk` v1.0 on npm.
  - Native integration with autonomous AI trading agents (LangChain, ElizaOS, Antigravity Agent skills).

---

## Technical Invariant Matrix

All future updates must strictly satisfy the 12 core protocol invariants:

| ID | Invariant | Description | Enforcing Layer |
|:---:|---|---|---|
| **T1** | Zero Custodial Residual | Contract holds 0 tokens between transactions | `ParallaxBook.wasm` |
| **T2** | Immutable Share Floor | $\text{tokens\_out} \times \text{multiplier} \ge \text{order.min\_shares}$ | `ParallaxBook.wasm` |
| **T3** | On-Chain Multiplier Authority | Multiplier read in-tx from verified issuer source | `WrapperRegistry.wasm` |
| **T4** | Emergency Circuit Breaker | Pause state freezes new fills atomically | `ParallaxBook.wasm` |
| **T5** | 7-to-18 Dec Precision Parity | Stroop tokens scale by $10^{11}$ to prevent truncation | `types.rs` & `kernel` |
| **T6** | Batch Atomicity | Multi-order fills settle atomically without partial loss | `ParallaxBook.wasm` |
| **T7** | Non-Replayable Settlement | Orders fill exactly once; double-execution panics | `ParallaxBook.wasm` |
| **T8** | Offline Verifiability | Ledger state recomputes fills without vendor APIs | `/verify` CLI |
| **T9** | Multi-Sig Administrative Protection | Critical updates require threshold multi-signature | `WrapperRegistry.wasm` |
| **T10** | Sanctions Compliance Gate | OFAC restricted jurisdictions blocked at interface | `sep.ts` |
| **T11** | Transparent Fee Amortization | Keepers receive transparent, bounded fee compensation | `stellar_keeper.ts` |
| **T12** | Continuous Persistent Rent | Contract automatically extends persistent storage TTL | `ParallaxBook.wasm` |

