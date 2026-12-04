#![no_main]

use libfuzzer_sys::fuzz_target;
use parallax_book::{ParallaxBook, ParallaxBookClient, SwapRouterTrait};
use parallax_oracle::{ParallaxOracle, ParallaxOracleClient};
use parallax_registry::{WrapperRegistry, WrapperRegistryClient};
use parallax_types::{
    FillArgs, Issuer, OracleAsset, Order, OrderStatus, ParallaxError, Side, STROOP, WAD,
};
use soroban_sdk::{
    contract, contractimpl,
    testutils::{
        arbitrary::{Arbitrary, SorobanArbitrary},
        Address as _, Ledger,
    },
    token::{self, StellarAssetClient},
    Address, Bytes, Env, IntoVal, Symbol, Vec,
};

const NOW: u64 = 1_700_000_000;
const SEQ: u32 = 1_000;

#[contract]
pub struct FuzzRouter;

#[contractimpl]
impl FuzzRouter {
    pub fn set_deliver(env: Env, deliver: i128) {
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "DELIVER"), &deliver);
    }
}

#[contractimpl]
impl SwapRouterTrait for FuzzRouter {
    fn execute_route(
        env: Env,
        token_out: Address,
        _amount_in: i128,
        recipient: Address,
        _route_data: Bytes,
    ) -> i128 {
        let deliver: i128 = env
            .storage()
            .instance()
            .get(&Symbol::new(&env, "DELIVER"))
            .unwrap_or(0);
        if deliver > 0 {
            token::Client::new(&env, &token_out).transfer(
                &env.current_contract_address(),
                &recipient,
                &deliver,
            );
        }
        deliver
    }
}

#[derive(Arbitrary, Debug)]
struct FuzzInput {
    owner: <Address as SorobanArbitrary>::Prototype,
    filler: <Address as SorobanArbitrary>::Prototype,
    ticker: <Symbol as SorobanArbitrary>::Prototype,
    issuer: <Issuer as SorobanArbitrary>::Prototype,
    route_data: <Bytes as SorobanArbitrary>::Prototype,
    order: <Order as SorobanArbitrary>::Prototype,
    fill_args: <FillArgs as SorobanArbitrary>::Prototype,
    side: <Side as SorobanArbitrary>::Prototype,
    oracle_decimals: u8,
    raw_oracle_price: u64,
    raw_deliver: u64,
    near_floor_mode: bool,
    floor_delta: i8,
    use_matching_mask: bool,
    chaos_mode: bool,
}

fuzz_target!(|input: FuzzInput| {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|li| {
        li.timestamp = NOW;
        li.sequence_number = SEQ;
    });

    let admin = Address::generate(&env);
    let owner: Address = input.owner.into_val(&env);
    let filler: Address = input.filler.into_val(&env);
    let ticker: Symbol = input.ticker.into_val(&env);
    let issuer: Issuer = input.issuer.into_val(&env);
    let route_data: Bytes = input.route_data.into_val(&env);
    let order_sample: Order = input.order.into_val(&env);
    let fill_sample: FillArgs = input.fill_args.into_val(&env);
    let side: Side = input.side.into_val(&env);

    let usdc = env.register_stellar_asset_contract_v2(admin.clone()).address();
    let stock = env.register_stellar_asset_contract_v2(admin.clone()).address();

    // Decimals in 1..=7 keeps live SEP-40 WAD multiplier >= 10^11 and overflow-free.
    let dec = ((input.oracle_decimals as u32) % 7) + 1;
    let oracle_id = env.register(ParallaxOracle, (&admin, dec));
    let oracle = ParallaxOracleClient::new(&env, &oracle_id);

    let reg_id = env.register(WrapperRegistry, (&admin, Some(oracle_id.clone()), 3600u64));
    let reg = WrapperRegistryClient::new(&env, &reg_id);

    let router_id = env.register(FuzzRouter, ());
    let router = FuzzRouterClient::new(&env, &router_id);

    let book_id = env.register(ParallaxBook, (&admin, &usdc, &reg_id));
    let book = ParallaxBookClient::new(&env, &book_id);

    if owner == admin
        || owner == usdc
        || owner == stock
        || owner == oracle_id
        || owner == reg_id
        || owner == router_id
        || owner == book_id
    {
        return;
    }

    reg.add_wrapper(&ticker, &stock, &issuer, &false);
    reg.set_router(&router_id, &true);

    let oracle_price: i128 = (input.raw_oracle_price as i128 % 10_000_000_000) + 1;
    let asset = OracleAsset::Stellar(stock.clone());
    reg.set_oracle_asset(&stock, &asset);
    oracle.set_price(&asset, &oracle_price, &NOW);

    let unit: i128 = reg.shares_per_token(&stock);
    assert!(unit > 0);

    let usdc_client = token::Client::new(&env, &usdc);
    let stock_client = token::Client::new(&env, &stock);
    let usdc_sac = StellarAssetClient::new(&env, &usdc);
    let stock_sac = StellarAssetClient::new(&env, &stock);

    if input.chaos_mode {
        // Exercise raw SorobanArbitrary Order & FillArgs prototypes without panicking.
        let _ = book.try_place_buy(
            &order_sample.owner,
            &order_sample.ticker_id,
            &order_sample.amount,
            &order_sample.limit,
            &order_sample.deadline,
            &order_sample.wrapper_mask,
        );
        let _ = book.try_place_sell(
            &order_sample.owner,
            &order_sample.ticker_id,
            &order_sample.amount,
            &order_sample.limit,
            &order_sample.deadline,
            &order_sample.wrapper_mask,
        );
        let _ = book.try_fill(
            &filler,
            &fill_sample.order_id,
            &fill_sample.wrapper_idx,
            &fill_sample.router,
            &fill_sample.route_data,
        );
        let mut batch = Vec::new(&env);
        batch.push_back(fill_sample);
        let _ = book.try_batch_fill(&filler, &batch);

        assert_eq!(usdc_client.balance(&book_id), 0);
        assert_eq!(stock_client.balance(&book_id), 0);
        return;
    }

    let issuer_bit = 1u32 << (issuer as u32);
    let wrapper_mask = if input.use_matching_mask {
        issuer_bit
    } else {
        order_sample.wrapper_mask
    };
    let deadline = NOW + 3600;
    let deliver: i128 = (input.raw_deliver as i128) % (100_000 * STROOP);

    match side {
        Side::Buy => {
            let pay_amount: i128 =
                (order_sample.amount.unsigned_abs() % (100_000 * STROOP as u128)) as i128 + 1;
            let computed_shares = deliver.checked_mul(unit).and_then(|v| v.checked_div(STROOP));
            let min_shares: i128 = if input.near_floor_mode {
                if let Some(s) = computed_shares {
                    let cand = s.saturating_add(input.floor_delta as i128);
                    if cand <= 0 {
                        1
                    } else {
                        cand
                    }
                } else {
                    1
                }
            } else {
                order_sample.limit
            };

            let place_res = book.try_place_buy(
                &owner,
                &ticker,
                &pay_amount,
                &min_shares,
                &deadline,
                &wrapper_mask,
            );
            if min_shares <= 0 || wrapper_mask == 0 {
                assert_eq!(place_res, Err(Ok(ParallaxError::InvalidParams)));
                return;
            }
            let order_id = match place_res {
                Ok(Ok(id)) => id,
                other => panic!("unexpected place_buy error: {:?}", other),
            };

            usdc_sac.mint(&owner, &pay_amount);
            usdc_client.approve(&owner, &book_id, &pay_amount, &(SEQ + 1000));
            if deliver > 0 {
                stock_sac.mint(&router_id, &deliver);
            }
            router.set_deliver(&deliver);

            let owner_usdc_before = usdc_client.balance(&owner);
            let owner_stock_before = stock_client.balance(&owner);

            let fill_res = book.try_fill(&filler, &order_id, &0u32, &router_id, &route_data);

            if (wrapper_mask & issuer_bit) == 0 {
                assert_eq!(fill_res, Err(Ok(ParallaxError::IssuerNotPermitted)));
            } else if deliver <= 0 {
                assert_eq!(fill_res, Err(Ok(ParallaxError::ShareFloorNotMet)));
            } else {
                match computed_shares {
                    None => {
                        assert_eq!(fill_res, Err(Ok(ParallaxError::MathOverflow)));
                    }
                    Some(shares) if shares < min_shares => {
                        // Invariant P2: ShareFloorNotMet reverts atomically.
                        assert_eq!(fill_res, Err(Ok(ParallaxError::ShareFloorNotMet)));
                        assert_eq!(book.get_order(&order_id).status, OrderStatus::Open);
                        assert_eq!(usdc_client.balance(&owner), owner_usdc_before);
                        assert_eq!(stock_client.balance(&owner), owner_stock_before);
                    }
                    Some(shares) => {
                        assert_eq!(fill_res, Ok(Ok(())));
                        assert!(shares >= min_shares);
                        assert_eq!(stock_client.balance(&owner) - owner_stock_before, deliver);
                        assert_eq!(usdc_client.balance(&owner), owner_usdc_before - pay_amount);
                        assert_eq!(book.get_order(&order_id).status, OrderStatus::Filled);
                        // Invariant P8: Exactly-once fill enforcement.
                        assert_eq!(
                            book.try_fill(&filler, &order_id, &0u32, &router_id, &route_data),
                            Err(Ok(ParallaxError::OrderNotOpen))
                        );
                    }
                }
            }
        }
        Side::Sell => {
            let shares_to_sell: i128 =
                (order_sample.amount.unsigned_abs() % (100 * WAD as u128)) as i128 + 1;
            let min_usdc_per_share: i128 = if input.near_floor_mode {
                let approx_limit = deliver.saturating_mul(WAD) / shares_to_sell;
                let cand = approx_limit.saturating_add(input.floor_delta as i128);
                if cand <= 0 {
                    1
                } else {
                    cand
                }
            } else {
                order_sample.limit
            };

            let place_res = book.try_place_sell(
                &owner,
                &ticker,
                &shares_to_sell,
                &min_usdc_per_share,
                &deadline,
                &wrapper_mask,
            );
            if min_usdc_per_share <= 0 || wrapper_mask == 0 {
                assert_eq!(place_res, Err(Ok(ParallaxError::InvalidParams)));
                return;
            }
            let order_id = match place_res {
                Ok(Ok(id)) => id,
                other => panic!("unexpected place_sell error: {:?}", other),
            };

            let tokens_in = (shares_to_sell * STROOP + (unit - 1)) / unit;
            stock_sac.mint(&owner, &tokens_in);
            stock_client.approve(&owner, &book_id, &tokens_in, &(SEQ + 1000));
            if deliver > 0 {
                usdc_sac.mint(&router_id, &deliver);
            }
            router.set_deliver(&deliver);

            let owner_usdc_before = usdc_client.balance(&owner);
            let owner_stock_before = stock_client.balance(&owner);

            let fill_res = book.try_fill(&filler, &order_id, &0u32, &router_id, &route_data);

            if (wrapper_mask & issuer_bit) == 0 {
                assert_eq!(fill_res, Err(Ok(ParallaxError::IssuerNotPermitted)));
            } else {
                let expected_min_usdc = shares_to_sell
                    .checked_mul(min_usdc_per_share)
                    .and_then(|v| v.checked_div(WAD));
                match expected_min_usdc {
                    None => {
                        assert_eq!(fill_res, Err(Ok(ParallaxError::MathOverflow)));
                    }
                    Some(min_usdc) if deliver < min_usdc => {
                        // Invariant P2b: SellFloorNotMet reverts atomically.
                        assert_eq!(fill_res, Err(Ok(ParallaxError::SellFloorNotMet)));
                        assert_eq!(book.get_order(&order_id).status, OrderStatus::Open);
                        assert_eq!(usdc_client.balance(&owner), owner_usdc_before);
                        assert_eq!(stock_client.balance(&owner), owner_stock_before);
                    }
                    Some(min_usdc) => {
                        assert_eq!(fill_res, Ok(Ok(())));
                        assert!(deliver >= min_usdc);
                        assert_eq!(usdc_client.balance(&owner) - owner_usdc_before, deliver);
                        assert_eq!(stock_client.balance(&owner), owner_stock_before - tokens_in);
                        assert_eq!(book.get_order(&order_id).status, OrderStatus::Filled);
                        // Invariant P8: Exactly-once fill enforcement.
                        assert_eq!(
                            book.try_fill(&filler, &order_id, &0u32, &router_id, &route_data),
                            Err(Ok(ParallaxError::OrderNotOpen))
                        );
                    }
                }
            }
        }
    }

    // Invariant P6: Non-custodial book holds zero residual balances between calls.
    assert_eq!(usdc_client.balance(&book_id), 0);
    assert_eq!(stock_client.balance(&book_id), 0);
});
