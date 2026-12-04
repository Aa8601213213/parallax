#![cfg(test)]

use super::*;
use parallax_mock_cctp::{MockCctpMessenger, MockCctpMessengerClient};
use parallax_router::{ParallaxRouter, ParallaxRouterClient};
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token::{Client as TokenClient, StellarAssetClient},
    Address, BytesN, Env, Symbol,
};

fn evm_recipient(env: &Env, tail_byte: u8) -> BytesN<32> {
    let mut b = [0u8; 32];
    b[12] = 0xAB;
    b[31] = tail_byte;
    BytesN::from_array(env, &b)
}

fn solana_recipient(env: &Env) -> BytesN<32> {
    let mut b = [0x42u8; 32];
    b[0] = 0x77;
    BytesN::from_array(env, &b)
}

#[test]
fn test_xlm_to_usdc_and_cctp_cross_chain_stock_buy_zero_custody() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| {
        l.timestamp = 1_700_000_000;
        l.sequence_number = 1000;
    });

    let admin = Address::generate(&env);
    let fee_recipient = Address::generate(&env);
    let user = Address::generate(&env);

    // 1. Deploy pUSDC SAC + XLM SAC
    let usdc_sac = env.register_stellar_asset_contract_v2(admin.clone());
    let usdc_id = usdc_sac.address();
    let usdc_admin = StellarAssetClient::new(&env, &usdc_id);
    let usdc = TokenClient::new(&env, &usdc_id);

    let xlm_sac = env.register_stellar_asset_contract_v2(admin.clone());
    let xlm_id = xlm_sac.address();
    let xlm_admin = StellarAssetClient::new(&env, &xlm_id);

    // 2. Deploy Router for XLM -> pUSDC pre-swap ($0.25/XLM -> 2_500_000 stroops)
    let router_id = env.register(ParallaxRouter, (&admin, &usdc_id));
    let router = ParallaxRouterClient::new(&env, &router_id);
    router.set_rate(&xlm_id, &2_500_000i128);
    usdc_admin.mint(&router_id, &100_000_0000000i128);

    // 3. Deploy MockCctpMessenger (exact Circle ABI) + ParallaxCctpEntry
    let messenger_id = env.register(MockCctpMessenger, (DOMAIN_STELLAR,));
    let messenger = MockCctpMessengerClient::new(&env, &messenger_id);

    let entry_id = env.register(
        ParallaxCctpEntry,
        (
            &admin,
            &usdc_id,
            &messenger_id,
            &fee_recipient,
            25u32,         // 0.25% fee
            3_000_000i128, // 0.30 USDC min_fee
            10_000_000i128,
            1_000_000_0000000i128,
        ),
    );
    let entry = ParallaxCctpEntryClient::new(&env, &entry_id);

    // Configure Base (domain 6, EVM) and Solana (domain 5, non-EVM)
    entry.set_domain(&DOMAIN_BASE, &true, &true, &5_000_000i128, &true);
    entry.set_domain(&DOMAIN_SOLANA, &false, &true, &5_000_000i128, &true);

    // 4. User starts with 1,000 XLM and swaps XLM -> 250 pUSDC
    xlm_admin.mint(&user, &1_000_0000000i128);
    let usdc_out = router.swap_asset_to_usdc(&user, &xlm_id, &1_000_0000000i128, &240_0000000i128);
    assert_eq!(usdc_out, 250_0000000i128);
    assert_eq!(usdc.balance(&user), 250_0000000i128);

    // 5. Quote with sub-10-stroop amount (100.0000007 USDC) -> verify 10-stroop normalization!
    let spend = 100_0000007i128;
    let forward_fee = 500_000i128; // $0.05 Circle Base forward fee
    let q = entry.quote(&spend, &DOMAIN_BASE, &forward_fee);
    assert_eq!(q.net_burned % 10, 0);
    assert_eq!(q.fee + q.net_burned + q.remainder, spend);
    assert!(q.remainder > 0 && q.remainder < 10);
    assert_eq!(q.wrapper_take, q.fee - forward_fee);

    // 6. Execute cross-chain stock buy (NVDA on Base, min 0.65 real shares)
    let transfer_id = entry.buy_stock_cross_chain(&CrossChainStockRequest {
        user: user.clone(),
        amount: spend,
        destination_domain: DOMAIN_BASE,
        route_mode: CrossChainRouteMode::DirectBase,
        mint_recipient: evm_recipient(&env, 0x01),
        ticker: Symbol::new(&env, "NVDA"),
        min_shares_wad: 650_000_000_000_000_000i128,
        max_fee: forward_fee,
        min_finality_threshold: 1000,
        approval_expiration_ledger: 1020,
        max_wrapper_fee: q.fee,
        deadline: 1_700_003_600,
    });
    assert_ne!(transfer_id, BytesN::from_array(&env, &[0u8; 32]));
    assert_eq!(messenger.nonce(), 1);
    assert_eq!(entry.seq(), 1);

    // Zero principal custody check: entry holds ONLY wrapper_take, user kept exact remainder
    assert_eq!(usdc.balance(&entry_id), q.wrapper_take);
    assert_eq!(entry.accrued_fees(), q.wrapper_take);
    assert_eq!(
        usdc.balance(&user),
        250_0000000i128 - q.wrapper_take - q.net_burned
    );

    // 7. Execute Solana xStocks buy (32-byte recipient, TSLA)
    let sol_id = entry.buy_stock_cross_chain(&CrossChainStockRequest {
        user: user.clone(),
        amount: 50_0000000i128,
        destination_domain: DOMAIN_SOLANA,
        route_mode: CrossChainRouteMode::DirectSolana,
        mint_recipient: solana_recipient(&env),
        ticker: Symbol::new(&env, "TSLA"),
        min_shares_wad: 190_000_000_000_000_000i128,
        max_fee: 1_500_000i128,
        min_finality_threshold: 2000,
        approval_expiration_ledger: 1020,
        max_wrapper_fee: 5_000_000i128,
        deadline: 1_700_003_600,
    });
    assert_ne!(sol_id, transfer_id);
    assert_eq!(messenger.nonce(), 2);

    // 8. Admin withdraws accrued fees cleanly
    let total_accrued = entry.accrued_fees();
    entry.withdraw_fees(&total_accrued);
    assert_eq!(usdc.balance(&entry_id), 0);
    assert_eq!(usdc.balance(&fee_recipient), total_accrued);
}

#[test]
fn test_rejects_bad_evm_recipient_shape_and_zero_min_shares() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| {
        l.timestamp = 1_700_000_000;
        l.sequence_number = 500;
    });

    let admin = Address::generate(&env);
    let user = Address::generate(&env);
    let usdc_id = env.register_stellar_asset_contract_v2(admin.clone()).address();
    let messenger_id = env.register(MockCctpMessenger, (DOMAIN_STELLAR,));
    let entry_id = env.register(
        ParallaxCctpEntry,
        (
            &admin,
            &usdc_id,
            &messenger_id,
            &admin,
            25u32,
            3_000_000i128,
            10_000_000i128,
            1_000_000_0000000i128,
        ),
    );
    let entry = ParallaxCctpEntryClient::new(&env, &entry_id);
    entry.set_domain(&DOMAIN_BASE, &true, &true, &5_000_000i128, &true);

    // Non-zero leading 12 bytes rejected for EVM domain
    let bad_evm = solana_recipient(&env);
    let res = entry.try_buy_stock_cross_chain(&CrossChainStockRequest {
        user: user.clone(),
        amount: 20_0000000i128,
        destination_domain: DOMAIN_BASE,
        route_mode: CrossChainRouteMode::DirectBase,
        mint_recipient: bad_evm,
        ticker: Symbol::new(&env, "NVDA"),
        min_shares_wad: 100_000_000_000_000_000i128,
        max_fee: 500_000i128,
        min_finality_threshold: 1000,
        approval_expiration_ledger: 520,
        max_wrapper_fee: 5_000_000i128,
        deadline: 1_700_003_600,
    });
    assert!(res.is_err());

    // Zero min_shares_wad rejected (Parallax invariant T2)
    let res2 = entry.try_buy_stock_cross_chain(&CrossChainStockRequest {
        user,
        amount: 20_0000000i128,
        destination_domain: DOMAIN_BASE,
        route_mode: CrossChainRouteMode::DirectBase,
        mint_recipient: evm_recipient(&env, 0x09),
        ticker: Symbol::new(&env, "NVDA"),
        min_shares_wad: 0,
        max_fee: 500_000i128,
        min_finality_threshold: 1000,
        approval_expiration_ledger: 520,
        max_wrapper_fee: 5_000_000i128,
        deadline: 1_700_003_600,
    });
    assert!(res2.is_err());
}
