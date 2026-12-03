# Parallax — Drips Wave Curated Contributor Backlog

Use these 12 self-contained, complexity-tagged issues to prepare `parallaxtoken/parallax` for Stellar Drips Wave sprints. Every issue follows the **one-issue-per-PR** rule and the **2026 Stellar Technical Baseline** (`soroban-sdk` v27, `wasm32v1-none`, `@stellar/stellar-sdk` v17+).

---

## Trivial (100 pts · `trivial-100`)
1. **`[Good First Issue]: Add exact env.auths() assertions for WrapperRegistry admin mutators`**
   - *Files:* `contracts/soroban/crates/registry/src/lib.rs` (unit test module)
   - *Acceptance:* Unit tests verifying `set_admin`, `set_oracle`, `set_router`, `set_token_paused`, `set_custom_unit`, and `set_oracle_asset` require `admin` auth via `env.auths()`.
2. **`[Good First Issue]: Add TTL regression tests for WrapperRegistry persistent keys`**
   - *Files:* `contracts/soroban/crates/registry/src/lib.rs`
   - *Acceptance:* Assert `get_ttl()` >= `PERSISTENT_TTL_THRESHOLD` after every persistent write.
3. **`[Good First Issue]: Display live WrapperRegistry share multipliers in Shelf UI`**
   - *Files:* `apps/web/components/TradePanel.tsx`, `apps/web/app/api/agent/keeper/route.ts`
   - *Acceptance:* Query `WrapperRegistry::shares_per_token()` via Stellar Testnet RPC and display real-time multiplier (fail closed on RPC error).
4. **`[Good First Issue]: Add Soroban error code decoder to apps/web/lib/errors.ts`**
   - *Files:* `apps/web/lib/errors.ts`
   - *Acceptance:* Map `ParallaxError` codes `1..23` (e.g., `Error(Contract, #11)` -> `ShareFloorNotMet`) and `op_no_trust` to human-readable UI messages with unit tests.

## Medium (150 pts · `medium-150`)
5. **`[Feat]: Upgrade wallet modal to Stellar Wallets Kit v2 (JSR)`**
   - *Files:* `apps/web/components/TradePanel.tsx`, `apps/web/package.json`
   - *Acceptance:* Support Freighter, xBull, Lobstr, and Albedo via `@creit-tech/stellar-wallets-kit` v2 (`defaultModules()` + `authModal()`) with network-mismatch warnings.
6. **`[Feat]: Add cancel-order UI flow for Stellar Testnet orders in OrdersClient`**
   - *Files:* `apps/web/components/OrdersClient.tsx`
   - *Acceptance:* Build, simulate, sign, and poll `ParallaxBook::cancel(order_id)` via Stellar RPC with clickable StellarExpert Testnet tx link.
7. **`[Feat]: Generate typed contract.Client bindings from deployed Testnet WASM`**
   - *Files:* `packages/stellar-sdk/src/generated/`, `packages/stellar-sdk/src/contracts/`
   - *Acceptance:* Replace manual `TransactionBuilder` calls with `stellar contract bindings typescript` generated `Client` wrappers.
8. **`[Feat]: Add committed Soroban test_snapshots and ledger fork test for Testnet USDC SAC`**
   - *Files:* `contracts/soroban/crates/book/src/test.rs`, `contracts/soroban/test_snapshots/`
   - *Acceptance:* Commit `test_snapshots/` and verify `Env::from_ledger_snapshot_file` fork test passes in CI.

## High (200 pts · `high-200`)
9. **`[Feat]: Implement Soroswap SwapRouterTrait adapter contract for Stellar Testnet/Mainnet`**
   - *Files:* `contracts/soroban/crates/soroswap-adapter/`
   - *Acceptance:* Implements `SwapRouterTrait::execute_route` routing through live Soroswap router with `wasm32v1-none` build (`<= 128 KB`), exact `env.auths()` tests, and Testnet deployment.
10. **`[Feat]: Wire live Reflector SEP-40 Testnet Oracle feed to WrapperRegistry`**
    - *Files:* `scripts/testnet/deploy.ts`, `contracts/soroban/crates/registry/src/lib.rs`
    - *Acceptance:* Link live Reflector Testnet oracle address via `set_oracle` + `set_oracle_asset` and verify live `shares_per_token()` RPC read.
11. **`[Feat]: Integrate OpenZeppelin Relayer for gasless standing order placement`**
    - *Files:* `apps/web/app/api/relay/route.ts`, `apps/web/components/TradePanel.tsx`
    - *Acceptance:* Fee-sponsor `place_buy` / `cancel` via `@openzeppelin/relayer-plugin-channels` (no Launchtube) with rate limiting.
12. **`[Feat]: Add cargo-fuzz + SorobanArbitrary fuzz harness & CoinFabrik Scout CI gate`**
    - *Files:* `contracts/soroban/fuzz/`, `.github/workflows/ci.yml`
    - *Acceptance:* Fuzz `ParallaxBook` share-floor invariants and enforce zero high/critical findings from `cargo scout-audit` in CI.
