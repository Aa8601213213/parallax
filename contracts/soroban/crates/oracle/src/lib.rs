#![no_std]

use parallax_types::{
    OracleAsset, OraclePriceData, ParallaxError, INSTANCE_TTL_EXTEND_TO, INSTANCE_TTL_THRESHOLD,
    PERSISTENT_TTL_EXTEND_TO, PERSISTENT_TTL_THRESHOLD,
};
use soroban_sdk::{contract, contractevent, contractimpl, contracttype, Address, BytesN, Env};

#[contracttype]
#[derive(Clone)]
pub enum OracleDataKey {
    Admin,
    Decimals,
    Price(OracleAsset),
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OraclePriceUpdated {
    pub asset: OracleAsset,
    pub price: i128,
    pub timestamp: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OracleAdminUpdated {
    #[topic]
    pub new_admin: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OracleUpgraded {
    pub new_wasm_hash: BytesN<32>,
}

#[contract]
pub struct ParallaxOracle;

impl ParallaxOracle {
    fn extend_instance(env: &Env) {
        env.storage()
            .instance()
            .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND_TO);
    }

    fn require_admin(env: &Env) -> Address {
        let admin: Address = env
            .storage()
            .instance()
            .get(&OracleDataKey::Admin)
            .expect("admin missing");
        admin.require_auth();
        Self::extend_instance(env);
        admin
    }
}

#[contractimpl]
impl ParallaxOracle {
    /// Atomic CAP-0058 constructor. Standard SEP-40 decimals default to 7 (1.0x = 10_000_000).
    pub fn __constructor(env: Env, admin: Address, decimals: u32) {
        let dec = if decimals == 0 || decimals > 18 { 7 } else { decimals };
        env.storage().instance().set(&OracleDataKey::Admin, &admin);
        env.storage().instance().set(&OracleDataKey::Decimals, &dec);
        Self::extend_instance(&env);
    }

    /// SEP-40 standard: number of decimals used in `price` values.
    pub fn decimals(env: Env) -> u32 {
        env.storage()
            .instance()
            .get(&OracleDataKey::Decimals)
            .unwrap_or(7)
    }

    /// SEP-40 standard: latest price / share multiplier for `asset`.
    pub fn lastprice(env: Env, asset: OracleAsset) -> Option<OraclePriceData> {
        env.storage().persistent().get(&OracleDataKey::Price(asset))
    }

    pub fn admin(env: Env) -> Address {
        env.storage()
            .instance()
            .get(&OracleDataKey::Admin)
            .expect("admin missing")
    }

    pub fn set_admin(env: Env, new_admin: Address) {
        Self::require_admin(&env);
        env.storage()
            .instance()
            .set(&OracleDataKey::Admin, &new_admin);
        OracleAdminUpdated { new_admin }.publish(&env);
    }

    /// Admin updates the live share multiplier for a wrapper token (e.g. 10_000_000 = 1.0x).
    /// If `timestamp == 0`, uses the current ledger timestamp.
    pub fn set_price(
        env: Env,
        asset: OracleAsset,
        price: i128,
        timestamp: u64,
    ) -> Result<(), ParallaxError> {
        Self::require_admin(&env);
        if price <= 0 {
            return Err(ParallaxError::OraclePriceNonPositive);
        }
        let ts = if timestamp == 0 {
            env.ledger().timestamp()
        } else {
            timestamp
        };
        let key = OracleDataKey::Price(asset.clone());
        env.storage()
            .persistent()
            .set(&key, &OraclePriceData { price, timestamp: ts });
        env.storage()
            .persistent()
            .extend_ttl(&key, PERSISTENT_TTL_THRESHOLD, PERSISTENT_TTL_EXTEND_TO);

        OraclePriceUpdated {
            asset,
            price,
            timestamp: ts,
        }
        .publish(&env);
        Ok(())
    }

    /// SEP-49 gated upgrade.
    pub fn upgrade(env: Env, new_wasm_hash: BytesN<32>) {
        Self::require_admin(&env);
        env.deployer()
            .update_current_contract_wasm(new_wasm_hash.clone());
        OracleUpgraded { new_wasm_hash }.publish(&env);
    }
}
