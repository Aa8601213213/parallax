#![no_std]

use parallax_types::{
    pow10_i128, Issuer, OracleAsset, ParallaxError, Sep40OracleClient, Wrapper,
    INSTANCE_TTL_EXTEND_TO, INSTANCE_TTL_THRESHOLD, PERSISTENT_TTL_EXTEND_TO,
    PERSISTENT_TTL_THRESHOLD, WAD,
};
use soroban_sdk::{
    contract, contractevent, contractimpl, contracttype, Address, BytesN, Env, Symbol, Vec,
};

#[contracttype]
#[derive(Clone)]
pub enum RegistryDataKey {
    Admin,
    Oracle,
    MaxOracleAge,
    Wrapper(Symbol),
    IssuerOf(Address),
    Known(Address),
    IsRouter(Address),
    IsPaused(Address),
    CustomUnit(Address),
    OracleAsset(Address),
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RegistryAdminUpdated {
    #[topic]
    pub new_admin: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OracleConfigured {
    #[topic]
    pub oracle: Address,
    pub max_age: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WrapperAdded {
    #[topic]
    pub ticker: Symbol,
    #[topic]
    pub token: Address,
    pub issuer: Issuer,
    pub instant_only: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WrapperStatusUpdated {
    #[topic]
    pub ticker: Symbol,
    pub index: u32,
    pub active: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RouterUpdated {
    #[topic]
    pub router: Address,
    pub allowed: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TokenPauseUpdated {
    #[topic]
    pub token: Address,
    pub paused: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CustomUnitUpdated {
    #[topic]
    pub token: Address,
    pub unit: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OracleAssetLinked {
    #[topic]
    pub token: Address,
    pub asset: OracleAsset,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RegistryUpgraded {
    pub new_wasm_hash: BytesN<32>,
}

#[contract]
pub struct WrapperRegistry;

impl WrapperRegistry {
    fn extend_instance(env: &Env) {
        env.storage()
            .instance()
            .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND_TO);
    }

    fn require_admin(env: &Env) -> Address {
        let admin: Address = env
            .storage()
            .instance()
            .get(&RegistryDataKey::Admin)
            .expect("admin missing");
        admin.require_auth();
        Self::extend_instance(env);
        admin
    }

    fn set_persistent<V: soroban_sdk::IntoVal<Env, soroban_sdk::Val>>(
        env: &Env,
        key: &RegistryDataKey,
        val: &V,
    ) {
        env.storage().persistent().set(key, val);
        env.storage()
            .persistent()
            .extend_ttl(key, PERSISTENT_TTL_THRESHOLD, PERSISTENT_TTL_EXTEND_TO);
    }
}

#[contractimpl]
impl WrapperRegistry {
    /// Atomic CAP-0058 constructor (cannot be front-run).
    pub fn __constructor(
        env: Env,
        admin: Address,
        oracle: Option<Address>,
        max_oracle_age: u64,
    ) {
        env.storage().instance().set(&RegistryDataKey::Admin, &admin);
        if let Some(ora) = oracle {
            env.storage().instance().set(&RegistryDataKey::Oracle, &ora);
        }
        let age = if max_oracle_age == 0 { 3600 } else { max_oracle_age };
        env.storage()
            .instance()
            .set(&RegistryDataKey::MaxOracleAge, &age);
        Self::extend_instance(&env);
    }

    pub fn admin(env: Env) -> Address {
        env.storage()
            .instance()
            .get(&RegistryDataKey::Admin)
            .expect("admin missing")
    }

    pub fn set_admin(env: Env, new_admin: Address) {
        Self::require_admin(&env);
        env.storage()
            .instance()
            .set(&RegistryDataKey::Admin, &new_admin);
        RegistryAdminUpdated { new_admin }.publish(&env);
    }

    pub fn set_oracle(env: Env, oracle: Address, max_age: u64) -> Result<(), ParallaxError> {
        Self::require_admin(&env);
        if max_age == 0 {
            return Err(ParallaxError::InvalidParams);
        }
        env.storage()
            .instance()
            .set(&RegistryDataKey::Oracle, &oracle);
        env.storage()
            .instance()
            .set(&RegistryDataKey::MaxOracleAge, &max_age);
        OracleConfigured { oracle, max_age }.publish(&env);
        Ok(())
    }

    /// SEP-49 gated contract upgrade.
    pub fn upgrade(env: Env, new_wasm_hash: BytesN<32>) {
        Self::require_admin(&env);
        env.deployer()
            .update_current_contract_wasm(new_wasm_hash.clone());
        RegistryUpgraded { new_wasm_hash }.publish(&env);
    }

    pub fn add_wrapper(
        env: Env,
        ticker: Symbol,
        token: Address,
        issuer: Issuer,
        instant_only: bool,
    ) {
        Self::require_admin(&env);

        let key = RegistryDataKey::Wrapper(ticker.clone());
        let mut list: Vec<Wrapper> = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| Vec::new(&env));

        let wrapper = Wrapper {
            token: token.clone(),
            issuer,
            instant_only,
            active: true,
        };

        list.push_back(wrapper);
        Self::set_persistent(&env, &key, &list);
        Self::set_persistent(&env, &RegistryDataKey::Known(token.clone()), &true);
        Self::set_persistent(&env, &RegistryDataKey::IssuerOf(token.clone()), &issuer);

        WrapperAdded {
            ticker,
            token,
            issuer,
            instant_only,
        }
        .publish(&env);
    }

    pub fn set_wrapper_active(
        env: Env,
        ticker: Symbol,
        index: u32,
        active: bool,
    ) -> Result<(), ParallaxError> {
        Self::require_admin(&env);

        let key = RegistryDataKey::Wrapper(ticker.clone());
        let mut list: Vec<Wrapper> = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(ParallaxError::TickerNotFound)?;

        let mut w = list.get(index).ok_or(ParallaxError::IndexOutOfBounds)?;
        w.active = active;
        list.set(index, w);
        Self::set_persistent(&env, &key, &list);

        WrapperStatusUpdated {
            ticker,
            index,
            active,
        }
        .publish(&env);
        Ok(())
    }

    pub fn set_router(env: Env, router: Address, allowed: bool) {
        Self::require_admin(&env);
        Self::set_persistent(&env, &RegistryDataKey::IsRouter(router.clone()), &allowed);
        RouterUpdated { router, allowed }.publish(&env);
    }

    pub fn set_token_paused(env: Env, token: Address, paused: bool) {
        Self::require_admin(&env);
        Self::set_persistent(&env, &RegistryDataKey::IsPaused(token.clone()), &paused);
        TokenPauseUpdated { token, paused }.publish(&env);
    }

    /// Manually set an exact 18-decimal WAD share multiplier (e.g., post-split corporate action).
    pub fn set_custom_unit(env: Env, token: Address, unit: i128) -> Result<(), ParallaxError> {
        Self::require_admin(&env);
        if unit <= 0 {
            return Err(ParallaxError::InvalidUnit);
        }
        let is_known: bool = env
            .storage()
            .persistent()
            .get(&RegistryDataKey::Known(token.clone()))
            .unwrap_or(false);
        if !is_known {
            return Err(ParallaxError::UnknownWrapper);
        }
        Self::set_persistent(&env, &RegistryDataKey::CustomUnit(token.clone()), &unit);
        CustomUnitUpdated { token, unit }.publish(&env);
        Ok(())
    }

    /// Clear manual custom unit override so live SEP-40 oracle resolution resumes.
    pub fn clear_custom_unit(env: Env, token: Address) -> Result<(), ParallaxError> {
        Self::require_admin(&env);
        let key = RegistryDataKey::CustomUnit(token);
        if env.storage().persistent().has(&key) {
            env.storage().persistent().remove(&key);
        }
        Ok(())
    }

    /// Link a registered wrapper token to a live SEP-40 Oracle asset feed.
    pub fn set_oracle_asset(
        env: Env,
        token: Address,
        asset: OracleAsset,
    ) -> Result<(), ParallaxError> {
        Self::require_admin(&env);
        let is_known: bool = env
            .storage()
            .persistent()
            .get(&RegistryDataKey::Known(token.clone()))
            .unwrap_or(false);
        if !is_known {
            return Err(ParallaxError::UnknownWrapper);
        }
        Self::set_persistent(
            &env,
            &RegistryDataKey::OracleAsset(token.clone()),
            &asset,
        );
        OracleAssetLinked { token, asset }.publish(&env);
        Ok(())
    }

    pub fn wrapper_count(env: Env, ticker: Symbol) -> u32 {
        let key = RegistryDataKey::Wrapper(ticker);
        let list: Vec<Wrapper> = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| Vec::new(&env));
        list.len()
    }

    pub fn wrapper_at(env: Env, ticker: Symbol, index: u32) -> Result<Wrapper, ParallaxError> {
        let key = RegistryDataKey::Wrapper(ticker);
        let list: Vec<Wrapper> = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(ParallaxError::TickerNotFound)?;
        list.get(index).ok_or(ParallaxError::IndexOutOfBounds)
    }

    pub fn is_router(env: Env, router: Address) -> bool {
        env.storage()
            .persistent()
            .get(&RegistryDataKey::IsRouter(router))
            .unwrap_or(false)
    }

    pub fn is_paused(env: Env, token: Address) -> bool {
        env.storage()
            .persistent()
            .get(&RegistryDataKey::IsPaused(token))
            .unwrap_or(false)
    }

    /// Reads the live share multiplier in-transaction as 18-decimal WAD (1.0 = 1e18).
    /// Resolution order:
    /// 1) Explicit `CustomUnit` override (for corporate-action or issuer-pinned adjustments).
    /// 2) Live SEP-40 Oracle (`lastprice` + staleness & positivity checks) if configured.
    /// 3) Default 1:1 parity (`WAD`) for native fixed-parity wrappers without an oracle asset link.
    pub fn shares_per_token(env: Env, token: Address) -> Result<i128, ParallaxError> {
        let is_known: bool = env
            .storage()
            .persistent()
            .get(&RegistryDataKey::Known(token.clone()))
            .unwrap_or(false);
        if !is_known {
            return Err(ParallaxError::UnknownWrapper);
        }

        if let Some(custom) = env
            .storage()
            .persistent()
            .get::<RegistryDataKey, i128>(&RegistryDataKey::CustomUnit(token.clone()))
        {
            return Ok(custom);
        }

        if let (Some(oracle_addr), Some(oracle_asset)) = (
            env.storage()
                .instance()
                .get::<RegistryDataKey, Address>(&RegistryDataKey::Oracle),
            env.storage()
                .persistent()
                .get::<RegistryDataKey, OracleAsset>(&RegistryDataKey::OracleAsset(token)),
        ) {
            let oracle = Sep40OracleClient::new(&env, &oracle_addr);
            let data = oracle
                .lastprice(&oracle_asset)
                .ok_or(ParallaxError::OraclePriceMissing)?;

            if data.price <= 0 {
                return Err(ParallaxError::OraclePriceNonPositive);
            }

            let max_age: u64 = env
                .storage()
                .instance()
                .get(&RegistryDataKey::MaxOracleAge)
                .unwrap_or(3600);
            let now = env.ledger().timestamp();
            if now > data.timestamp.saturating_add(max_age) {
                return Err(ParallaxError::OraclePriceStale);
            }

            let dec = oracle.decimals();
            if dec > 18 {
                return Err(ParallaxError::UnsupportedDecimals);
            }
            let scale = pow10_i128(18 - dec)?;
            return data.price.checked_mul(scale).ok_or(ParallaxError::MathOverflow);
        }

        Ok(WAD)
    }
}
