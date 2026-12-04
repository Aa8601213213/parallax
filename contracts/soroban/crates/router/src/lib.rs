#![no_std]

use parallax_types::{
    pow10_i128, ParallaxError, INSTANCE_TTL_EXTEND_TO, INSTANCE_TTL_THRESHOLD,
    PERSISTENT_TTL_EXTEND_TO, PERSISTENT_TTL_THRESHOLD,
};
use soroban_sdk::{
    contract, contractevent, contractimpl, contracttype, token, xdr::FromXdr, Address, Bytes,
    BytesN, Env,
};

#[contracttype]
#[derive(Clone)]
pub enum RouterDataKey {
    Admin,
    Usdc,
    /// Price in USDC base units (7-dec stroops) per 1.0 whole stock token.
    /// Example: $150.00/token -> 1_500_000_000 stroops.
    TokenPriceUsdc(Address),
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RouterRateUpdated {
    #[topic]
    pub stock_token: Address,
    pub price_usdc_stroops: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RouteExecuted {
    #[topic]
    pub token_out: Address,
    #[topic]
    pub recipient: Address,
    pub amount_in: i128,
    pub amount_out: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RouterUpgraded {
    pub new_wasm_hash: BytesN<32>,
}

#[contract]
pub struct ParallaxRouter;

impl ParallaxRouter {
    fn extend_instance(env: &Env) {
        env.storage()
            .instance()
            .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND_TO);
    }

    fn require_admin(env: &Env) -> Address {
        let admin: Address = env
            .storage()
            .instance()
            .get(&RouterDataKey::Admin)
            .expect("admin missing");
        admin.require_auth();
        Self::extend_instance(env);
        admin
    }
}

#[contractimpl]
impl ParallaxRouter {
    /// Atomic CAP-0058 constructor.
    pub fn __constructor(env: Env, admin: Address, usdc: Address) {
        env.storage().instance().set(&RouterDataKey::Admin, &admin);
        env.storage().instance().set(&RouterDataKey::Usdc, &usdc);
        Self::extend_instance(&env);
    }

    pub fn admin(env: Env) -> Address {
        env.storage()
            .instance()
            .get(&RouterDataKey::Admin)
            .expect("admin missing")
    }

    pub fn usdc(env: Env) -> Address {
        env.storage()
            .instance()
            .get(&RouterDataKey::Usdc)
            .expect("usdc missing")
    }

    /// Configure on-chain quote price in USDC base units per 1 whole stock token (e.g., 150 * 10^7 for $150).
    pub fn set_rate(
        env: Env,
        stock_token: Address,
        price_usdc_stroops: i128,
    ) -> Result<(), ParallaxError> {
        Self::require_admin(&env);
        if price_usdc_stroops <= 0 {
            return Err(ParallaxError::InvalidParams);
        }
        let key = RouterDataKey::TokenPriceUsdc(stock_token.clone());
        env.storage().persistent().set(&key, &price_usdc_stroops);
        env.storage()
            .persistent()
            .extend_ttl(&key, PERSISTENT_TTL_THRESHOLD, PERSISTENT_TTL_EXTEND_TO);

        RouterRateUpdated {
            stock_token,
            price_usdc_stroops,
        }
        .publish(&env);
        Ok(())
    }

    pub fn get_rate(env: Env, stock_token: Address) -> Option<i128> {
        env.storage()
            .persistent()
            .get(&RouterDataKey::TokenPriceUsdc(stock_token))
    }

    /// Implements `SwapRouterTrait::execute_route` invoked by `ParallaxBook::fill`.
    /// - Buy path (`token_out != usdc`): `amount_in` is USDC base units -> delivers stock tokens to `recipient`.
    /// - Sell path (`token_out == usdc`): `amount_in` is stock token units, `route_data` holds XDR-encoded `stock_token` Address -> delivers USDC to `recipient`.
    pub fn execute_route(
        env: Env,
        token_out: Address,
        amount_in: i128,
        recipient: Address,
        route_data: Bytes,
    ) -> Result<i128, ParallaxError> {
        Self::extend_instance(&env);
        if amount_in <= 0 {
            return Err(ParallaxError::InvalidParams);
        }

        let usdc_addr: Address = env
            .storage()
            .instance()
            .get(&RouterDataKey::Usdc)
            .expect("usdc missing");
        let me = env.current_contract_address();

        let amount_out = if token_out != usdc_addr {
            // BUY: amount_in (USDC stroops) -> stock token units
            let price_usdc: i128 = env
                .storage()
                .persistent()
                .get(&RouterDataKey::TokenPriceUsdc(token_out.clone()))
                .ok_or(ParallaxError::UnknownWrapper)?;
            if price_usdc <= 0 {
                return Err(ParallaxError::InvalidParams);
            }
            let stock_client = token::Client::new(&env, &token_out);
            let stock_scale = pow10_i128(stock_client.decimals())?;
            let out = amount_in
                .checked_mul(stock_scale)
                .ok_or(ParallaxError::MathOverflow)?
                .checked_div(price_usdc)
                .ok_or(ParallaxError::MathOverflow)?;
            if out <= 0 {
                return Err(ParallaxError::ShareFloorNotMet);
            }
            stock_client.transfer(&me, &recipient, &out);
            out
        } else {
            // SELL: amount_in (stock token units) -> USDC stroops
            let stock_token = Address::from_xdr(&env, &route_data)
                .map_err(|_| ParallaxError::InvalidParams)?;
            let price_usdc: i128 = env
                .storage()
                .persistent()
                .get(&RouterDataKey::TokenPriceUsdc(stock_token.clone()))
                .ok_or(ParallaxError::UnknownWrapper)?;
            if price_usdc <= 0 {
                return Err(ParallaxError::InvalidParams);
            }
            let stock_client = token::Client::new(&env, &stock_token);
            let stock_scale = pow10_i128(stock_client.decimals())?;
            let out = amount_in
                .checked_mul(price_usdc)
                .ok_or(ParallaxError::MathOverflow)?
                .checked_div(stock_scale)
                .ok_or(ParallaxError::MathOverflow)?;
            if out <= 0 {
                return Err(ParallaxError::SellFloorNotMet);
            }
            let usdc_client = token::Client::new(&env, &usdc_addr);
            usdc_client.transfer(&me, &recipient, &out);
            out
        };

        RouteExecuted {
            token_out,
            recipient,
            amount_in,
            amount_out,
        }
        .publish(&env);

        Ok(amount_out)
    }

    /// Swap an input asset (such as native XLM SAC) into USDC at the configured `TokenPriceUsdc` rate.
    /// Allows users starting with XLM to convert directly into USDC before calling `ParallaxCctpEntry`.
    pub fn swap_asset_to_usdc(
        env: Env,
        user: Address,
        asset_in: Address,
        amount_in: i128,
        min_usdc_out: i128,
    ) -> Result<i128, ParallaxError> {
        user.require_auth();
        Self::extend_instance(&env);
        if amount_in <= 0 || min_usdc_out < 0 {
            return Err(ParallaxError::InvalidParams);
        }

        let usdc_addr: Address = env
            .storage()
            .instance()
            .get(&RouterDataKey::Usdc)
            .expect("usdc missing");
        if asset_in == usdc_addr {
            return Err(ParallaxError::InvalidParams);
        }

        let price_usdc: i128 = env
            .storage()
            .persistent()
            .get(&RouterDataKey::TokenPriceUsdc(asset_in.clone()))
            .ok_or(ParallaxError::UnknownWrapper)?;
        if price_usdc <= 0 {
            return Err(ParallaxError::InvalidParams);
        }

        let in_client = token::Client::new(&env, &asset_in);
        let in_scale = pow10_i128(in_client.decimals())?;
        let usdc_out = amount_in
            .checked_mul(price_usdc)
            .ok_or(ParallaxError::MathOverflow)?
            .checked_div(in_scale)
            .ok_or(ParallaxError::MathOverflow)?;

        if usdc_out < min_usdc_out || usdc_out <= 0 {
            return Err(ParallaxError::SellFloorNotMet);
        }

        let me = env.current_contract_address();
        in_client.transfer(&user, &me, &amount_in);
        token::Client::new(&env, &usdc_addr).transfer(&me, &user, &usdc_out);

        RouteExecuted {
            token_out: usdc_addr,
            recipient: user,
            amount_in,
            amount_out: usdc_out,
        }
        .publish(&env);

        Ok(usdc_out)
    }

    /// Admin-only inventory withdrawal for Testnet liquidity rebalancing.
    pub fn withdraw(env: Env, token_addr: Address, to: Address, amount: i128) -> Result<(), ParallaxError> {
        Self::require_admin(&env);
        if amount <= 0 {
            return Err(ParallaxError::InvalidParams);
        }
        token::Client::new(&env, &token_addr).transfer(&env.current_contract_address(), &to, &amount);
        Ok(())
    }

    /// SEP-49 gated upgrade.
    pub fn upgrade(env: Env, new_wasm_hash: BytesN<32>) {
        Self::require_admin(&env);
        env.deployer()
            .update_current_contract_wasm(new_wasm_hash.clone());
        RouterUpgraded { new_wasm_hash }.publish(&env);
    }
}
