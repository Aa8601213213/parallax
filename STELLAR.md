# Parallax on Stellar Smart Contracts (Testnet MVP)

> **"Wrappers quote. Shares decide."**  
> **Network Status:** Stellar **Testnet MVP** (Mainnet deployment pending Soroban Audit Bank review).

---

## 1. 2026 Technical Baseline

- **Smart Contracts:** Rust workspace (`contracts/soroban/`) on **`soroban-sdk = "27"`**, compiled for **`wasm32v1-none`** (`<= 128 KB`).
  - **CAP-0058** atomic `__constructor` (no front-runnable `initialize()`).
  - **CAP-0067** structured `#[contractevent]` structs (no deprecated `env.events().publish`).
  - Typed `#[contracterror]` (`ParallaxError`) with `#[repr(u32)]`.
  - **SEP-40 Oracle** live share multiplier resolution (`WrapperRegistry::shares_per_token`) with staleness & positive-price checks.
  - Dynamic `token.decimals()`, checked `i128` math, post-transfer balance delta verification, bounded `batch_fill <= 20`, proactive `extend_ttl` on every persistent/instance write, and **SEP-49** gated `upgrade()`.
- **Client SDK:** `@stellar/stellar-sdk` v17+ (Node.js 22+, zero dual `@stellar/stellar-base`), Stellar RPC `prepareTransaction` / `sendTransaction` / `pollTransaction`, and Freighter signing.
- **Honesty & Fail-Closed Policy:** Zero hardcoded anchor prices, zero fake transaction hashes, and zero committed signing secrets. Unimplemented SEP-24/SEP-38 anchor rails explicitly return `501 Not Implemented`.

---

## 2. Deployed Contract Manifests

- **Testnet (Live):** See [`.deployments/testnet.json`](.deployments/testnet.json) for verified contract IDs, WASM hashes, and deploy transaction hashes.
- **Mainnet:** Not yet deployed (`.deployments/mainnet.json` intentionally has empty contract IDs until audit sign-off).

---

## 3. Build, Test & Static Analysis

```bash
cd contracts/soroban

# Run unit tests (exact env.auths(), event.to_xdr(), TTL, SEP-40 oracle, proptest)
cargo test -- --nocapture

# Build optimized wasm32v1-none release artifacts
cargo build --target wasm32v1-none --release

# Optional: optimize & static security audit
stellar contract optimize --wasm target/wasm32v1-none/release/parallax_registry.wasm
stellar contract optimize --wasm target/wasm32v1-none/release/parallax_book.wasm
cargo scout-audit
```

---

## 4. Real Testnet Deployment

```bash
# Requires Stellar CLI v27+ and a funded testnet identity (e.g. `stellar keys generate deployer --network testnet --fund`)
npx tsx scripts/testnet/deploy.ts
```

Verify any deployed contract live on-chain:
```bash
stellar contract info interface --id <CONTRACT_ID> --network testnet
```
