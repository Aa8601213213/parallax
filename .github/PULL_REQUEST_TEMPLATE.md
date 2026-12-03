## Linked Issue
Closes #<!-- issue number (one issue per PR) -->

## Summary of Changes
<!-- Concise bullet list of what changed and why -->

## Verification Evidence
<!-- Paste exact command output or Stellar Testnet/Mainnet tx hash -->
- [ ] `cd contracts/soroban && cargo test` passes (if contracts touched)
- [ ] `cd contracts/soroban && cargo build --target wasm32v1-none --release` passes & WASM <= 128 KB
- [ ] `pnpm -r test && pnpm -r typecheck` passes
- [ ] Zero hardcoded prices, fake tx hashes, or committed secrets introduced
- [ ] Only one issue addressed in this PR
