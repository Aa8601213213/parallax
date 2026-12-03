#![no_std]

use parallax_types::{
    pow10_i128, FillArgs, Order, OrderStatus, ParallaxError, Side, WrapperRegistryClient,
    INSTANCE_TTL_EXTEND_TO, INSTANCE_TTL_THRESHOLD, MAX_BATCH_FILL, PERSISTENT_TTL_EXTEND_TO,
    PERSISTENT_TTL_THRESHOLD, WAD,
};
use soroban_sdk::{
    contract, contractclient, contractevent, contractimpl, contracttype, token, Address, Bytes,
    BytesN, Env, Symbol, Vec,
};

#[contractclient(name = "SwapRouterClient")]
pub trait SwapRouterTrait {
    fn execute_route(
        env: Env,
        token_out: Address,
        amount_in: i128,
        recipient: Address,
        route_data: Bytes,
    ) -> i128;
}

#[contracttype]
#[derive(Clone)]
pub enum BookDataKey {
    Admin,
    Usdc,
    Registry,
    NextId,
    Paused,
    Order(u64),
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BookPaused {
    pub paused: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BookAdminUpdated {
    #[topic]
    pub new_admin: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OrderPlaced {
    #[topic]
    pub order_id: u64,
    #[topic]
    pub owner: Address,
    pub ticker_id: Symbol,
    pub side: Side,
    pub amount: i128,
    pub limit: i128,
    pub deadline: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OrderCancelled {
    #[topic]
    pub order_id: u64,
    #[topic]
    pub owner: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OrderFilled {
    #[topic]
    pub order_id: u64,
    #[topic]
    pub owner: Address,
    pub token: Address,
    pub token_amount: i128,
    pub unit: i128,
    pub shares: i128,
    pub usdc_amount: i128,
    pub filler: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BookUpgraded {
    pub new_wasm_hash: BytesN<32>,
}

#[contract]
pub struct ParallaxBook;

impl ParallaxBook {
    fn extend_instance(env: &Env) {
        env.storage()
            .instance()
            .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND_TO);
    }

    fn require_admin(env: &Env) -> Address {
        let admin: Address = env
            .storage()
            .instance()
            .get(&BookDataKey::Admin)
            .expect("admin missing");
        admin.require_auth();
        Self::extend_instance(env);
        admin
    }

    fn set_order(env: &Env, order_id: u64, order: &Order) {
        let key = BookDataKey::Order(order_id);
        env.storage().persistent().set(&key, order);
        env.storage()
            .persistent()
            .extend_ttl(&key, PERSISTENT_TTL_THRESHOLD, PERSISTENT_TTL_EXTEND_TO);
    }

    fn fill_inner(
        env: &Env,
        filler: &Address,
        order_id: u64,
        wrapper_idx: u32,
        router: &Address,
        route_data: &Bytes,
    ) -> Result<(), ParallaxError> {
        let key = BookDataKey::Order(order_id);
        let mut order: Order = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(ParallaxError::OrderNotFound)?;

        if order.status != OrderStatus::Open {
            return Err(ParallaxError::OrderNotOpen);
        }
        if env.ledger().timestamp() > order.deadline {
            return Err(ParallaxError::OrderExpired);
        }

        let registry_addr: Address = env
            .storage()
            .instance()
            .get(&BookDataKey::Registry)
            .expect("registry missing");
        let registry_client = WrapperRegistryClient::new(env, &registry_addr);

        let wrapper = registry_client.wrapper_at(&order.ticker_id, &wrapper_idx);
        if !wrapper.active || wrapper.instant_only {
            return Err(ParallaxError::WrapperNotAllowed);
        }
        let issuer_bit = 1u32 << (wrapper.issuer as u32);
        if (order.wrapper_mask & issuer_bit) == 0 {
            return Err(ParallaxError::IssuerNotPermitted);
        }
        if !registry_client.is_router(router) {
            return Err(ParallaxError::RouterNotAllowlisted);
        }
        if registry_client.is_paused(&wrapper.token) {
            return Err(ParallaxError::WrapperPaused);
        }

        // Effects before external interactions
        order.status = OrderStatus::Filled;
        Self::set_order(env, order_id, &order);

        // Live share multiplier (18-decimal WAD)
        let unit: i128 = registry_client.shares_per_token(&wrapper.token);
        if unit <= 0 {
            return Err(ParallaxError::InvalidUnit);
        }

        let usdc_addr: Address = env
            .storage()
            .instance()
            .get(&BookDataKey::Usdc)
            .expect("usdc missing");
        let usdc_client = token::Client::new(env, &usdc_addr);
        let token_client = token::Client::new(env, &wrapper.token);
        let contract_addr = env.current_contract_address();

        // Dynamic token decimals lookup (Token-Consumer / SAC compliance)
        let token_scale = pow10_i128(token_client.decimals())?;

        if order.side == Side::Buy {
            let pay = order.amount;

            let usdc_before = usdc_client.balance(&contract_addr);
            usdc_client.transfer_from(&contract_addr, &order.owner, &contract_addr, &pay);
            let usdc_received = usdc_client
                .balance(&contract_addr)
                .checked_sub(usdc_before)
                .ok_or(ParallaxError::MathOverflow)?;
            if usdc_received <= 0 {
                return Err(ParallaxError::ZeroTransferReceived);
            }

            let tok_before = token_client.balance(&contract_addr);
            usdc_client.transfer(&contract_addr, router, &usdc_received);
            let router_client = SwapRouterClient::new(env, router);
            router_client.execute_route(&wrapper.token, &usdc_received, &contract_addr, route_data);

            let tokens_out = token_client
                .balance(&contract_addr)
                .checked_sub(tok_before)
                .ok_or(ParallaxError::MathOverflow)?;
            if tokens_out <= 0 {
                return Err(ParallaxError::ShareFloorNotMet);
            }

            let shares = tokens_out
                .checked_mul(unit)
                .ok_or(ParallaxError::MathOverflow)?
                .checked_div(token_scale)
                .ok_or(ParallaxError::MathOverflow)?;
            if shares < order.limit {
                return Err(ParallaxError::ShareFloorNotMet);
            }

            token_client.transfer(&contract_addr, &order.owner, &tokens_out);

            OrderFilled {
                order_id,
                owner: order.owner,
                token: wrapper.token,
                token_amount: tokens_out,
                unit,
                shares,
                usdc_amount: usdc_received,
                filler: filler.clone(),
            }
            .publish(env);
        } else {
            let shares_to_sell = order.amount;
            let num = shares_to_sell
                .checked_mul(token_scale)
                .ok_or(ParallaxError::MathOverflow)?;
            let tokens_in = num
                .checked_add(unit.checked_sub(1).ok_or(ParallaxError::MathOverflow)?)
                .ok_or(ParallaxError::MathOverflow)?
                .checked_div(unit)
                .ok_or(ParallaxError::MathOverflow)?;

            let tok_before = token_client.balance(&contract_addr);
            token_client.transfer_from(&contract_addr, &order.owner, &contract_addr, &tokens_in);
            let tok_received = token_client
                .balance(&contract_addr)
                .checked_sub(tok_before)
                .ok_or(ParallaxError::MathOverflow)?;
            if tok_received <= 0 {
                return Err(ParallaxError::ZeroTransferReceived);
            }

            let usdc_before = usdc_client.balance(&contract_addr);
            token_client.transfer(&contract_addr, router, &tok_received);
            let router_client = SwapRouterClient::new(env, router);
            router_client.execute_route(&usdc_addr, &tok_received, &contract_addr, route_data);

            let usdc_out = usdc_client
                .balance(&contract_addr)
                .checked_sub(usdc_before)
                .ok_or(ParallaxError::MathOverflow)?;

            let min_usdc = shares_to_sell
                .checked_mul(order.limit)
                .ok_or(ParallaxError::MathOverflow)?
                .checked_div(WAD)
                .ok_or(ParallaxError::MathOverflow)?;
            if usdc_out < min_usdc {
                return Err(ParallaxError::SellFloorNotMet);
            }

            usdc_client.transfer(&contract_addr, &order.owner, &usdc_out);

            OrderFilled {
                order_id,
                owner: order.owner,
                token: wrapper.token,
                token_amount: tok_received,
                unit,
                shares: shares_to_sell,
                usdc_amount: usdc_out,
                filler: filler.clone(),
            }
            .publish(env);
        }

        Ok(())
    }
}

#[contractimpl]
impl ParallaxBook {
    /// Atomic CAP-0058 constructor (cannot be front-run).
    pub fn __constructor(env: Env, admin: Address, usdc: Address, registry: Address) {
        env.storage().instance().set(&BookDataKey::Admin, &admin);
        env.storage().instance().set(&BookDataKey::Usdc, &usdc);
        env.storage()
            .instance()
            .set(&BookDataKey::Registry, &registry);
        env.storage().instance().set(&BookDataKey::NextId, &0u64);
        env.storage().instance().set(&BookDataKey::Paused, &false);
        Self::extend_instance(&env);
    }

    pub fn set_paused(env: Env, paused: bool) {
        Self::require_admin(&env);
        env.storage().instance().set(&BookDataKey::Paused, &paused);
        BookPaused { paused }.publish(&env);
    }

    pub fn set_admin(env: Env, new_admin: Address) {
        Self::require_admin(&env);
        env.storage()
            .instance()
            .set(&BookDataKey::Admin, &new_admin);
        BookAdminUpdated { new_admin }.publish(&env);
    }

    /// SEP-49 gated contract upgrade.
    pub fn upgrade(env: Env, new_wasm_hash: BytesN<32>) {
        Self::require_admin(&env);
        env.deployer()
            .update_current_contract_wasm(new_wasm_hash.clone());
        BookUpgraded { new_wasm_hash }.publish(&env);
    }

    pub fn is_paused(env: Env) -> bool {
        env.storage()
            .instance()
            .get(&BookDataKey::Paused)
            .unwrap_or(false)
    }

    pub fn next_order_id(env: Env) -> u64 {
        env.storage()
            .instance()
            .get(&BookDataKey::NextId)
            .unwrap_or(0u64)
    }

    pub fn place_buy(
        env: Env,
        owner: Address,
        ticker_id: Symbol,
        pay_amount: i128,
        min_shares: i128,
        deadline: u64,
        wrapper_mask: u32,
    ) -> Result<u64, ParallaxError> {
        if Self::is_paused(env.clone()) {
            return Err(ParallaxError::Paused);
        }
        owner.require_auth();
        Self::extend_instance(&env);

        if pay_amount <= 0
            || min_shares <= 0
            || wrapper_mask == 0
            || deadline <= env.ledger().timestamp()
        {
            return Err(ParallaxError::InvalidParams);
        }

        let registry_addr: Address = env
            .storage()
            .instance()
            .get(&BookDataKey::Registry)
            .expect("registry missing");
        let registry_client = WrapperRegistryClient::new(&env, &registry_addr);
        if registry_client.wrapper_count(&ticker_id) == 0 {
            return Err(ParallaxError::NoWrappersForTicker);
        }

        let id: u64 = env
            .storage()
            .instance()
            .get(&BookDataKey::NextId)
            .unwrap_or(0u64);
        let next_id = id.checked_add(1).ok_or(ParallaxError::MathOverflow)?;
        env.storage()
            .instance()
            .set(&BookDataKey::NextId, &next_id);

        let order = Order {
            id,
            owner: owner.clone(),
            side: Side::Buy,
            status: OrderStatus::Open,
            wrapper_mask,
            deadline,
            ticker_id: ticker_id.clone(),
            amount: pay_amount,
            limit: min_shares,
        };

        Self::set_order(&env, id, &order);

        OrderPlaced {
            order_id: id,
            owner,
            ticker_id,
            side: Side::Buy,
            amount: pay_amount,
            limit: min_shares,
            deadline,
        }
        .publish(&env);

        Ok(id)
    }

    pub fn place_sell(
        env: Env,
        owner: Address,
        ticker_id: Symbol,
        shares: i128,
        min_usdc_per_share: i128,
        deadline: u64,
        wrapper_mask: u32,
    ) -> Result<u64, ParallaxError> {
        if Self::is_paused(env.clone()) {
            return Err(ParallaxError::Paused);
        }
        owner.require_auth();
        Self::extend_instance(&env);

        if shares <= 0
            || min_usdc_per_share <= 0
            || wrapper_mask == 0
            || deadline <= env.ledger().timestamp()
        {
            return Err(ParallaxError::InvalidParams);
        }

        let registry_addr: Address = env
            .storage()
            .instance()
            .get(&BookDataKey::Registry)
            .expect("registry missing");
        let registry_client = WrapperRegistryClient::new(&env, &registry_addr);
        if registry_client.wrapper_count(&ticker_id) == 0 {
            return Err(ParallaxError::NoWrappersForTicker);
        }

        let id: u64 = env
            .storage()
            .instance()
            .get(&BookDataKey::NextId)
            .unwrap_or(0u64);
        let next_id = id.checked_add(1).ok_or(ParallaxError::MathOverflow)?;
        env.storage()
            .instance()
            .set(&BookDataKey::NextId, &next_id);

        let order = Order {
            id,
            owner: owner.clone(),
            side: Side::Sell,
            status: OrderStatus::Open,
            wrapper_mask,
            deadline,
            ticker_id: ticker_id.clone(),
            amount: shares,
            limit: min_usdc_per_share,
        };

        Self::set_order(&env, id, &order);

        OrderPlaced {
            order_id: id,
            owner,
            ticker_id,
            side: Side::Sell,
            amount: shares,
            limit: min_usdc_per_share,
            deadline,
        }
        .publish(&env);

        Ok(id)
    }

    pub fn cancel(env: Env, order_id: u64) -> Result<(), ParallaxError> {
        Self::extend_instance(&env);
        let key = BookDataKey::Order(order_id);
        let mut order: Order = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(ParallaxError::OrderNotFound)?;
        order.owner.require_auth();

        if order.status != OrderStatus::Open {
            return Err(ParallaxError::OrderNotOpen);
        }

        order.status = OrderStatus::Cancelled;
        Self::set_order(&env, order_id, &order);

        OrderCancelled {
            order_id,
            owner: order.owner,
        }
        .publish(&env);
        Ok(())
    }

    pub fn get_order(env: Env, order_id: u64) -> Result<Order, ParallaxError> {
        env.storage()
            .persistent()
            .get(&BookDataKey::Order(order_id))
            .ok_or(ParallaxError::OrderNotFound)
    }

    /// Permissionless keeper fill.
    /// Reads live on-chain share multiplier from `WrapperRegistry`, queries token decimals
    /// dynamically, verifies actual post-transfer balances, and atomically reverts if
    /// delivered real shares fall below `order.limit`.
    pub fn fill(
        env: Env,
        filler: Address,
        order_id: u64,
        wrapper_idx: u32,
        router: Address,
        route_data: Bytes,
    ) -> Result<(), ParallaxError> {
        if Self::is_paused(env.clone()) {
            return Err(ParallaxError::Paused);
        }
        filler.require_auth();
        Self::extend_instance(&env);
        Self::fill_inner(&env, &filler, order_id, wrapper_idx, &router, &route_data)
    }

    /// Bounded atomic batch fill (max 20 fills per call to protect ledger footprints).
    pub fn batch_fill(
        env: Env,
        filler: Address,
        fills: Vec<FillArgs>,
    ) -> Result<u32, ParallaxError> {
        if fills.is_empty() || fills.len() > MAX_BATCH_FILL {
            return Err(ParallaxError::BatchTooLarge);
        }
        if Self::is_paused(env.clone()) {
            return Err(ParallaxError::Paused);
        }
        filler.require_auth();
        Self::extend_instance(&env);

        let mut count: u32 = 0;
        for item in fills.iter() {
            Self::fill_inner(
                &env,
                &filler,
                item.order_id,
                item.wrapper_idx,
                &item.router,
                &item.route_data,
            )?;
            count += 1;
        }
        Ok(count)
    }
}

#[cfg(test)]
mod test;
