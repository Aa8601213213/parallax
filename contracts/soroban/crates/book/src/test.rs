#![cfg(test)]
extern crate std;

use crate::{BookDataKey, ParallaxBook, ParallaxBookClient, SwapRouterTrait};
use parallax_oracle::{ParallaxOracle, ParallaxOracleClient};
use parallax_registry::{WrapperRegistry, WrapperRegistryClient};
use parallax_router::{ParallaxRouter, ParallaxRouterClient};
use parallax_types::{
    pow10_i128, FillArgs, Issuer, OracleAsset, OraclePriceData, OrderStatus, ParallaxError,
    Sep40OracleTrait, INSTANCE_TTL_THRESHOLD, MAX_BATCH_FILL, PERSISTENT_TTL_THRESHOLD,
    STROOP, WAD,
};
use proptest::prelude::*;
use soroban_sdk::{
    contract, contractimpl,
    testutils::{Address as _, AuthorizedFunction, AuthorizedInvocation, Events, Ledger, storage::{Instance, Persistent}},
    token::{self, StellarAssetClient},
    xdr::ToXdr,
    Address, Bytes, Env, IntoVal, Symbol, Vec,
};

#[contract]
pub struct MockRouter;

#[contractimpl]
impl SwapRouterTrait for MockRouter {
    fn execute_route(
        env: Env,
        token_out: Address,
        _amount_in: i128,
        recipient: Address,
        _route_data: Bytes,
    ) -> i128 {
        let client = token::Client::new(&env, &token_out);
        let me = env.current_contract_address();
        let deliver: i128 = 10 * STROOP;
        client.transfer(&me, &recipient, &deliver);
        deliver
    }
}

#[contract]
pub struct MockSep40Oracle;

#[contractimpl]
impl MockSep40Oracle {
    pub fn set_price(env: Env, asset: OracleAsset, price: i128, timestamp: u64) {
        env.storage().instance().set(&asset, &OraclePriceData { price, timestamp });
    }
}

#[contractimpl]
impl Sep40OracleTrait for MockSep40Oracle {
    fn decimals(_env: Env) -> u32 {
        7
    }

    fn lastprice(env: Env, asset: OracleAsset) -> Option<OraclePriceData> {
        env.storage().instance().get(&asset)
    }
}

fn setup<'a>(env: &'a Env) -> (Address, Address, Address, Address, Address, Address, Address, Address, Address, WrapperRegistryClient<'a>, ParallaxBookClient<'a>, Symbol) {
    env.ledger().with_mut(|li| {
        li.timestamp = 1_700_000_000;
        li.sequence_number = 1000;
    });

    let admin = Address::generate(env);
    let owner = Address::generate(env);
    let filler = Address::generate(env);

    let usdc_admin = Address::generate(env);
    let usdc = env.register_stellar_asset_contract_v2(usdc_admin).address();

    let stock_admin = Address::generate(env);
    let stock = env.register_stellar_asset_contract_v2(stock_admin).address();

    let oracle = env.register(MockSep40Oracle, ());
    let router = env.register(MockRouter, ());

    let reg_id = env.register(WrapperRegistry, (&admin, Some(oracle.clone()), 3600u64));
    let reg = WrapperRegistryClient::new(env, &reg_id);

    let book_id = env.register(ParallaxBook, (&admin, &usdc, &reg_id));
    let book = ParallaxBookClient::new(env, &book_id);

    let ticker = Symbol::new(env, "NVDA");

    env.mock_all_auths();
    reg.add_wrapper(&ticker, &stock, &Issuer::BStocks, &false);
    reg.set_router(&router, &true);

    StellarAssetClient::new(env, &usdc).mint(&owner, &(10_000 * STROOP));
    StellarAssetClient::new(env, &stock).mint(&router, &(10_000 * STROOP));
    StellarAssetClient::new(env, &stock).mint(&owner, &(10_000 * STROOP));
    StellarAssetClient::new(env, &usdc).mint(&router, &(10_000 * STROOP));

    (admin, owner, filler, usdc, stock, oracle, router, reg_id, book_id, reg, book, ticker)
}

#[test]
fn test_place_cancel_exact_auths_events_and_ttl() {
    let env = Env::default();
    let (_admin, owner, _filler, _usdc, _stock, _oracle, _router, _reg_id, book_id, _reg, book, ticker) =
        setup(&env);

    let deadline = env.ledger().timestamp() + 3600;
    let order_id = book.place_buy(&owner, &ticker, &(100 * STROOP), &(1 * WAD), &deadline, &1u32);
    assert_eq!(order_id, 0);

    // Exact env.auths() assertion: owner must authorize place_buy on ParallaxBook
    assert_eq!(
        env.auths(),
        std::vec![(
            owner.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    book_id.clone(),
                    Symbol::new(&env, "place_buy"),
                    (owner.clone(), ticker.clone(), 100 * STROOP, 1 * WAD, deadline, 1u32)
                        .into_val(&env),
                )),
                sub_invocations: std::vec![],
            }
        )]
    );

    // Verify structured CAP-0067 contract event emitted on ParallaxBook
    let all_events = env.events().all();
    let events = all_events.events();
    assert!(!events.is_empty());
    let last_event = events.last().unwrap();
    assert!(last_event.contract_id.is_some());

    // Verify persistent order TTL & instance TTL were proactively extended
    let (order_ttl, inst_ttl) = env.as_contract(&book_id, || {
        (
            env.storage().persistent().get_ttl(&BookDataKey::Order(order_id)),
            env.storage().instance().get_ttl(),
        )
    });
    assert!(order_ttl >= PERSISTENT_TTL_THRESHOLD);
    assert!(inst_ttl >= INSTANCE_TTL_THRESHOLD);

    // Cancel & verify owner auth
    book.cancel(&order_id);
    assert_eq!(
        env.auths(),
        std::vec![(
            owner.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    book_id.clone(),
                    Symbol::new(&env, "cancel"),
                    (order_id,).into_val(&env),
                )),
                sub_invocations: std::vec![],
            }
        )]
    );

    let cancelled = book.get_order(&order_id);
    assert_eq!(cancelled.status, OrderStatus::Cancelled);

    // Double cancel returns typed error OrderNotOpen
    let res = book.try_cancel(&order_id);
    assert_eq!(res, Err(Ok(ParallaxError::OrderNotOpen)));
}

#[test]
fn test_live_sep40_oracle_multiplier_and_staleness_checks() {
    let env = Env::default();
    let (_admin, _owner, _filler, _usdc, stock, oracle, _router, _reg_id, _book_id, reg, _book, _ticker) =
        setup(&env);

    let oracle_client = MockSep40OracleClient::new(&env, &oracle);
    let asset = OracleAsset::Stellar(stock.clone());
    reg.set_oracle_asset(&stock, &asset);

    // 1.25 shares per token in 7-decimal SEP-40 scale -> 1.25 * 1e18 WAD
    let now = env.ledger().timestamp();
    oracle_client.set_price(&asset, &12_500_000i128, &now);
    assert_eq!(reg.shares_per_token(&stock), 1_250_000_000_000_000_000i128);

    // Non-positive price rejected with OraclePriceNonPositive
    oracle_client.set_price(&asset, &0i128, &now);
    assert_eq!(
        reg.try_shares_per_token(&stock),
        Err(Ok(ParallaxError::OraclePriceNonPositive))
    );

    // Stale price rejected with OraclePriceStale
    oracle_client.set_price(&asset, &12_500_000i128, &now);
    env.ledger().with_mut(|li| {
        li.timestamp = now + 3601;
    });
    assert_eq!(
        reg.try_shares_per_token(&stock),
        Err(Ok(ParallaxError::OraclePriceStale))
    );
}

#[test]
fn test_buy_fill_with_live_oracle_share_floor_and_zero_residual() {
    let env = Env::default();
    let (_admin, owner, filler, usdc, stock, oracle, router, _reg_id, book_id, reg, book, ticker) =
        setup(&env);

    // Configure live SEP-40 oracle: 1.50 shares per token
    let oracle_client = MockSep40OracleClient::new(&env, &oracle);
    let asset = OracleAsset::Stellar(stock.clone());
    reg.set_oracle_asset(&stock, &asset);
    oracle_client.set_price(&asset, &15_000_000i128, &env.ledger().timestamp());

    let deadline = env.ledger().timestamp() + 3600;
    let pay = 500 * STROOP;
    // Router delivers 10 tokens -> 10 * 1.5 = 15 real shares
    let order_id = book.place_buy(&owner, &ticker, &pay, &(15 * WAD), &deadline, &1u32);

    let usdc_client = token::Client::new(&env, &usdc);
    let stock_client = token::Client::new(&env, &stock);
    usdc_client.approve(&owner, &book_id, &pay, &(env.ledger().sequence() + 1000));

    let owner_stock_before = stock_client.balance(&owner);
    book.fill(&filler, &order_id, &0u32, &router, &Bytes::new(&env));

    // Invariant T1: zero custodial residual left on contract
    assert_eq!(usdc_client.balance(&book_id), 0);
    assert_eq!(stock_client.balance(&book_id), 0);
    // Owner received 10 stock tokens (= 15 real shares)
    assert_eq!(stock_client.balance(&owner) - owner_stock_before, 10 * STROOP);
    assert_eq!(book.get_order(&order_id).status, OrderStatus::Filled);

    // Invariant T8: double fill fails atomically with OrderNotOpen
    assert_eq!(
        book.try_fill(&filler, &order_id, &0u32, &router, &Bytes::new(&env)),
        Err(Ok(ParallaxError::OrderNotOpen))
    );
}

#[test]
fn test_buy_reverts_when_share_floor_not_met() {
    let env = Env::default();
    let (_admin, owner, filler, usdc, _stock, _oracle, router, _reg_id, book_id, _reg, book, ticker) =
        setup(&env);

    let deadline = env.ledger().timestamp() + 3600;
    let pay = 500 * STROOP;
    // Default multiplier = 1.0, router delivers 10 tokens -> 10 shares, but owner demands 11
    let order_id = book.place_buy(&owner, &ticker, &pay, &(11 * WAD), &deadline, &1u32);

    token::Client::new(&env, &usdc).approve(&owner, &book_id, &pay, &(env.ledger().sequence() + 1000));

    let res = book.try_fill(&filler, &order_id, &0u32, &router, &Bytes::new(&env));
    assert_eq!(res, Err(Ok(ParallaxError::ShareFloorNotMet)));
    // Order remains open after atomic revert
    assert_eq!(book.get_order(&order_id).status, OrderStatus::Open);
}

#[test]
fn test_sell_fill_and_sell_floor_enforcement() {
    let env = Env::default();
    let (_admin, owner, filler, usdc, stock, _oracle, router, _reg_id, book_id, _reg, book, ticker) =
        setup(&env);

    let deadline = env.ledger().timestamp() + 3600;
    // Sell 2 shares at min 4 USDC/share -> min_usdc = 8 USDC (router delivers 10 USDC)
    let order_ok = book.place_sell(&owner, &ticker, &(2 * WAD), &(4 * STROOP), &deadline, &1u32);
    // Sell 2 shares at min 6 USDC/share -> min_usdc = 12 USDC (router only delivers 10 USDC -> revert)
    let order_fail = book.place_sell(&owner, &ticker, &(2 * WAD), &(6 * STROOP), &deadline, &1u32);

    let stock_client = token::Client::new(&env, &stock);
    let usdc_client = token::Client::new(&env, &usdc);
    stock_client.approve(&owner, &book_id, &(100 * STROOP), &(env.ledger().sequence() + 1000));

    let usdc_before = usdc_client.balance(&owner);
    book.fill(&filler, &order_ok, &0u32, &router, &Bytes::new(&env));
    assert_eq!(usdc_client.balance(&owner) - usdc_before, 10 * STROOP);
    assert_eq!(usdc_client.balance(&book_id), 0);
    assert_eq!(stock_client.balance(&book_id), 0);

    assert_eq!(
        book.try_fill(&filler, &order_fail, &0u32, &router, &Bytes::new(&env)),
        Err(Ok(ParallaxError::SellFloorNotMet))
    );
}

#[test]
fn test_batch_fill_bounded_and_atomic() {
    let env = Env::default();
    let (_admin, owner, filler, usdc, _stock, _oracle, router, _reg_id, book_id, _reg, book, ticker) =
        setup(&env);

    // Empty batch rejected
    let empty: Vec<FillArgs> = Vec::new(&env);
    assert_eq!(
        book.try_batch_fill(&filler, &empty),
        Err(Ok(ParallaxError::BatchTooLarge))
    );

    // Oversized batch (> MAX_BATCH_FILL) rejected
    let mut oversized: Vec<FillArgs> = Vec::new(&env);
    for i in 0..=(MAX_BATCH_FILL as u64) {
        oversized.push_back(FillArgs {
            order_id: i,
            wrapper_idx: 0,
            router: router.clone(),
            route_data: Bytes::new(&env),
        });
    }
    assert_eq!(
        book.try_batch_fill(&filler, &oversized),
        Err(Ok(ParallaxError::BatchTooLarge))
    );

    // Valid batch of 2 succeeds atomically
    let deadline = env.ledger().timestamp() + 3600;
    let o1 = book.place_buy(&owner, &ticker, &(100 * STROOP), &(5 * WAD), &deadline, &1u32);
    let o2 = book.place_buy(&owner, &ticker, &(100 * STROOP), &(5 * WAD), &deadline, &1u32);
    token::Client::new(&env, &usdc).approve(&owner, &book_id, &(500 * STROOP), &(env.ledger().sequence() + 1000));

    let mut batch: Vec<FillArgs> = Vec::new(&env);
    batch.push_back(FillArgs { order_id: o1, wrapper_idx: 0, router: router.clone(), route_data: Bytes::new(&env) });
    batch.push_back(FillArgs { order_id: o2, wrapper_idx: 0, router: router.clone(), route_data: Bytes::new(&env) });

    assert_eq!(book.batch_fill(&filler, &batch), 2);
    assert_eq!(book.get_order(&o1).status, OrderStatus::Filled);
    assert_eq!(book.get_order(&o2).status, OrderStatus::Filled);
}

#[test]
fn test_pause_and_expired_order_guards() {
    let env = Env::default();
    let (_admin, owner, filler, _usdc, _stock, _oracle, router, _reg_id, _book_id, _reg, book, ticker) =
        setup(&env);

    let deadline = env.ledger().timestamp() + 10;
    let oid = book.place_buy(&owner, &ticker, &(50 * STROOP), &(1 * WAD), &deadline, &1u32);

    book.set_paused(&true);
    assert_eq!(
        book.try_place_buy(&owner, &ticker, &(50 * STROOP), &(1 * WAD), &deadline, &1u32),
        Err(Ok(ParallaxError::Paused))
    );
    assert_eq!(
        book.try_fill(&filler, &oid, &0u32, &router, &Bytes::new(&env)),
        Err(Ok(ParallaxError::Paused))
    );

    book.set_paused(&false);
    env.ledger().with_mut(|li| {
        li.timestamp = deadline + 1;
    });
    assert_eq!(
        book.try_fill(&filler, &oid, &0u32, &router, &Bytes::new(&env)),
        Err(Ok(ParallaxError::OrderExpired))
    );
}

#[test]
fn test_full_four_contract_channel_list_buy_fill_refuse_and_sell() {
    let env = Env::default();
    env.ledger().with_mut(|li| {
        li.timestamp = 1_750_000_000;
        li.sequence_number = 5000;
    });
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let buyer = Address::generate(&env);
    let filler = Address::generate(&env);

    // 1. Deploy SACs: pUSDC & newly listed stock pMSFT
    let usdc = env.register_stellar_asset_contract_v2(admin.clone()).address();
    let msft = env.register_stellar_asset_contract_v2(admin.clone()).address();
    let usdc_sac = StellarAssetClient::new(&env, &usdc);
    let msft_sac = StellarAssetClient::new(&env, &msft);
    let usdc_tok = token::Client::new(&env, &usdc);
    let msft_tok = token::Client::new(&env, &msft);

    // 2. Deploy all 4 production contracts with atomic __constructor
    let oracle_id = env.register(ParallaxOracle, (&admin, 7u32));
    let oracle = ParallaxOracleClient::new(&env, &oracle_id);

    let reg_id = env.register(WrapperRegistry, (&admin, Some(oracle_id.clone()), 3600u64));
    let reg = WrapperRegistryClient::new(&env, &reg_id);

    let router_id = env.register(ParallaxRouter, (&admin, &usdc));
    let router = ParallaxRouterClient::new(&env, &router_id);

    let book_id = env.register(ParallaxBook, (&admin, &usdc, &reg_id));
    let book = ParallaxBookClient::new(&env, &book_id);

    // 3. List pMSFT on the platform: register wrapper + link SEP-40 oracle + set router rate + fund inventory
    let ticker = Symbol::new(&env, "MSFT");
    reg.add_wrapper(&ticker, &msft, &Issuer::BStocks, &false);
    reg.set_router(&router_id, &true);

    let msft_asset = OracleAsset::Stellar(msft.clone());
    oracle.set_price(&msft_asset, &(10_000_000i128), &0u64); // 1.0x share multiplier
    reg.set_oracle_asset(&msft, &msft_asset);

    router.set_rate(&msft, &(400 * STROOP)); // $400.00 per pMSFT token
    msft_sac.mint(&router_id, &(100 * STROOP));
    usdc_sac.mint(&router_id, &(50_000 * STROOP));
    usdc_sac.mint(&buyer, &(2_000 * STROOP));

    // 4. BUY & SEND STOCKS OUT: Buyer spends 800 pUSDC for at least 2.0 real MSFT shares
    let deadline = env.ledger().timestamp() + 3600;
    let pay = 800 * STROOP;
    usdc_tok.approve(&buyer, &book_id, &pay, &(env.ledger().sequence() + 1000));
    let buy_id = book.place_buy(&buyer, &ticker, &pay, &(2 * WAD), &deadline, &1u32);

    book.fill(&filler, &buy_id, &0u32, &router_id, &Bytes::new(&env));

    // Buyer physically received 2.0 pMSFT tokens in their wallet; contract holds 0 residual!
    assert_eq!(msft_tok.balance(&buyer), 2 * STROOP);
    assert_eq!(usdc_tok.balance(&buyer), 1_200 * STROOP);
    assert_eq!(msft_tok.balance(&book_id), 0);
    assert_eq!(usdc_tok.balance(&book_id), 0);

    // 5. SHARE FLOOR REFUSAL: Oracle drops multiplier to 0.8x -> 800 pUSDC buys 2 tokens = 1.6 shares < 2.0 floor
    oracle.set_price(&msft_asset, &(8_000_000i128), &0u64);
    usdc_tok.approve(&buyer, &book_id, &pay, &(env.ledger().sequence() + 1000));
    let refused_id = book.place_buy(&buyer, &ticker, &pay, &(2 * WAD), &deadline, &1u32);
    assert_eq!(
        book.try_fill(&filler, &refused_id, &0u32, &router_id, &Bytes::new(&env)),
        Err(Ok(ParallaxError::ShareFloorNotMet))
    );
    // Buyer balance untouched!
    assert_eq!(usdc_tok.balance(&buyer), 1_200 * STROOP);

    // 6. SELL & RETURN USDC: Restore 1.0x multiplier, buyer sells 1.0 MSFT share at >= $390/share -> receives $400 pUSDC
    oracle.set_price(&msft_asset, &(10_000_000i128), &0u64);
    msft_tok.approve(&buyer, &book_id, &(1 * STROOP), &(env.ledger().sequence() + 1000));
    let sell_id = book.place_sell(&buyer, &ticker, &(1 * WAD), &(390 * STROOP), &deadline, &1u32);
    let sell_route = msft.clone().to_xdr(&env);
    book.fill(&filler, &sell_id, &0u32, &router_id, &sell_route);

    assert_eq!(msft_tok.balance(&buyer), 1 * STROOP);
    assert_eq!(usdc_tok.balance(&buyer), 1_600 * STROOP);
    assert_eq!(msft_tok.balance(&book_id), 0);
    assert_eq!(usdc_tok.balance(&book_id), 0);
}

proptest! {
    #[test]
    fn prop_share_normalization_is_monotonic_and_overflow_safe(
        tokens_out in 1i128..1_000_000_000_000i128,
        unit in (WAD / 100)..(WAD * 100),
        decimals in 0u32..=12u32,
    ) {
        let scale = pow10_i128(decimals).unwrap();
        let shares_a = tokens_out.checked_mul(unit).unwrap() / scale;
        let shares_b = (tokens_out + 1).checked_mul(unit).unwrap() / scale;
        prop_assert!(shares_b >= shares_a);
    }
}
