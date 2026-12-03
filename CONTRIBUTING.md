# Contributing to Parallax (Stellar Drips Wave)

Thank you for contributing to **Parallax**! We participate in the Stellar ecosystem and follow strict **one-issue-per-PR**, zero-mock, and 2026 Stellar technical standards.

## Complexity Tiers (Drips Wave)
- `trivial-100` (**100 pts**): Docs fixes, test coverage expansions, UI polish, schema validations.
- `medium-150` (**150 pts**): SDK helpers, Stellar Wallets Kit v2 improvements, keeper RPC adapters, SEP-40 oracle tests.
- `high-200` (**200 pts**): Soroban contract features (`soroban-sdk` v27, `wasm32v1-none`), Soroswap/Phoenix router adapters, `cargo-fuzz` harnesses, OpenZeppelin Relayer gasless flows.

## Mandatory Engineering Rules
1. **One issue per PR:** Reference `Closes #<issue>` in your PR description. Unlinked or multi-issue PRs will be asked to split.
2. **No fabricated data:** Never return hardcoded prices, fake JWTs, or fake tx hashes. Fail closed when an external feed or RPC is unavailable.
3. **2026 Stellar Contract Baseline:**
   - `soroban-sdk = "27"` targeting `wasm32v1-none` (optimized WASM `<= 128 KB`).
   - Atomic `pub fn __constructor(...)` (CAP-0058), `#[contractevent]` (CAP-0067), `#[contracterror]` `#[repr(u32)]`.
   - Proactive `extend_ttl` on every persistent & instance storage write.
   - Exact `env.auths()` assertions, `event.to_xdr()` checks, and `cargo scout-audit` clean.
4. **Modern Client Stack:**
   - Node.js 22+, `@stellar/stellar-sdk` v17+ (never install `@stellar/stellar-base` alongside it).
   - Use Stellar Wallets Kit v2 / `@stellar/freighter-api` and `rpc.pollTransaction` for tx UX.

## Local Verification
```bash
# Contracts (tests + wasm32v1-none release build)
cd contracts/soroban
cargo test -- --nocapture
cargo build --target wasm32v1-none --release

# TypeScript packages & web app
pnpm install
pnpm -r test
pnpm -r typecheck
```
