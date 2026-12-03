# Parallax Architecture (2026 Stellar Smart Contracts Baseline)

Spine: **Wrappers quote. Shares decide.**

Every limit order in Parallax is denominated in real underlying shares (18-decimal `WAD`), and share delivery is enforced atomically inside the Stellar Smart Contract fill transaction using live on-chain multipliers.

---

## 1. System & Execution Flow

```mermaid
flowchart LR
  U["User Wallet (Freighter / Wallets Kit v2)"] -->|"1. Sign place_buy / place_sell + SAC approve"| PB["ParallaxBook (wasm32v1-none)"]
  K["Autonomous Keeper"] -->|"2. Simulate & submit fill / batch_fill (<=20)"| PB
  PB -->|"3. shares_per_token(token)"| WR["WrapperRegistry (wasm32v1-none)"]
  WR -->|"4. SEP-40 lastprice + max_age check"| ORA["SEP-40 Oracle (Reflector)"]
  PB -->|"5. transfer_from (delta-checked) + swap"| AMM["Allowlisted Router (Soroswap / Phoenix)"]
  AMM -->|"6. Deliver output SAC tokens"| PB
  PB -->|"7. Enforce shares >= order.limit & transfer"| U
```

---

## 2. Smart Contract Workspace (`contracts/soroban/`)

Compiled with **`soroban-sdk = "27"`** targeting **`wasm32v1-none`** (`opt-level = "z"`, `overflow-checks = true`, `strip = "symbols"`, `panic = "abort"`, `lto = true`, WASM `<= 128 KB`).

| Crate | WASM Artifact | Responsibility |
|---|---|---|
| `crates/types` | library | Shared `#[contracttype]` structs (`Order`, `Wrapper`, `FillArgs`), `#[contracterror]` `ParallaxError`, `Sep40OracleClient`, safe `pow10_i128` |
| `crates/registry` | `parallax_registry.wasm` | Active wrapper catalog, allowlisted routers, token pause switches, live **SEP-40 Oracle** share multiplier resolution, CAP-0058 `__constructor`, SEP-49 `upgrade` |
| `crates/book` | `parallax_book.wasm` | Non-custodial limit order book, dynamic `token.decimals()`, post-transfer balance delta checks, bounded `batch_fill` (`<= 20`), CAP-0058 `__constructor`, CAP-0067 `#[contractevent]`, SEP-49 `upgrade` |

---

## 3. 3-Tier Storage & TTL Architecture

| Contract | Storage Tier | Keys | TTL Extension Policy |
|---|---|---|---|
| `ParallaxBook` | `instance()` | `Admin`, `Usdc`, `Registry`, `NextId`, `Paused` | Extended (`100_000` / `200_000` ledgers) in `__constructor` and on every state-mutating call |
| `ParallaxBook` | `persistent()` | `Order(u64)` (fine-grained per-order key for CAP-063 parallel tx throughput) | Extended (`100_000` / `200_000` ledgers) on `place_buy`, `place_sell`, `cancel`, and `fill` |
| `WrapperRegistry` | `instance()` | `Admin`, `Oracle`, `MaxOracleAge` | Extended (`100_000` / `200_000` ledgers) in `__constructor` and on every admin mutation |
| `WrapperRegistry` | `persistent()` | `Wrapper(Symbol)`, `Known(Address)`, `IssuerOf(Address)`, `IsRouter(Address)`, `IsPaused(Address)`, `CustomUnit(Address)`, `OracleAsset(Address)` | Extended (`100_000` / `200_000` ledgers) on every write via `set_persistent` |

> **Security rule:** TTL expiration is **never** used as an order deadline. Deadlines are enforced strictly against `env.ledger().timestamp() > order.deadline`.

---

## 4. Authorization Tree

- **Admin methods** (`set_admin`, `set_paused`, `set_oracle`, `add_wrapper`, `set_router`, `set_custom_unit`, `set_oracle_asset`, `upgrade`): Load `Admin` from `instance()` storage first, then call `admin.require_auth()`.
- **Order lifecycle** (`place_buy`, `place_sell`, `cancel`): Enforce `owner.require_auth()` at the outer contract boundary.
- **Execution (`fill`, `batch_fill`)**: Enforce `filler.require_auth()` at the outer boundary. Funds move from `owner` via pre-approved SAC allowances (`token_client.transfer_from(&contract_addr, &order.owner, &contract_addr, &amount)`), so `ParallaxBook` holds **zero user funds between transactions** (`T1`).

---

## 5. Token-Consumer & SAC Compliance

- **Dynamic decimals:** `ParallaxBook::fill()` calls `token_client.decimals()` at runtime and normalizes with checked `pow10_i128(decimals)` instead of assuming 7 decimals.
- **Post-transfer balance delta:** Both Buy (`tokens_out = bal_after - bal_before`) and Sell (`tok_received = bal_after - bal_before`) measure exact received balances to survive fee-on-transfer or rebasing token wrappers.
- **Regulated (`AUTH_REQUIRED`) vs. Permissionless SACs:** Permissionless SACs settle natively through `ParallaxBook`. Regulated SACs with `AUTH_REQUIRED` / `AUTH_CLAWBACK_ENABLED` (such as Franklin Templeton `BENJI`) require explicit issuer authorization for the contract address before listing on Mainnet.

---

## 6. Off-Chain Components

| Path | Role |
|---|---|
| `packages/kernel` | Pure fixed-point math (`WAD` / `STROOP` / basis points) & session policy |
| `packages/registry` | Network configs (loaded from real `.deployments/testnet.json`), fail-closed SEP-1/10/38 client |
| `packages/stellar-sdk` | TypeScript client wrappers for `ParallaxBook` and `WrapperRegistry` using `@stellar/stellar-sdk` v17+ |
| `services/keeper` | Fail-closed autonomous keeper querying Soroban RPC & live equity reference feeds (zero hardcoded fallback prices) |
| `apps/web` | Next.js 15 interface with real Freighter / Stellar RPC signing & submission (Testnet MVP) |
