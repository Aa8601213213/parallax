#![no_std]

use soroban_sdk::{contractclient, contracterror, contracttype, Address, Bytes, Env, Symbol};

/// 18-decimal fixed-point scale for real equity share-equivalents.
pub const WAD: i128 = 1_000_000_000_000_000_000;
/// 7-decimal scale for standard Stellar Asset Contracts (SACs).
pub const STROOP: i128 = 10_000_000;
/// Maximum number of fills permitted in a single `batch_fill` call (bounded footprint).
pub const MAX_BATCH_FILL: u32 = 20;

/// TTL thresholds & extensions (in ledgers; ~5s/ledger -> ~11.5d / ~23d).
pub const INSTANCE_TTL_THRESHOLD: u32 = 100_000;
pub const INSTANCE_TTL_EXTEND_TO: u32 = 200_000;
pub const PERSISTENT_TTL_THRESHOLD: u32 = 100_000;
pub const PERSISTENT_TTL_EXTEND_TO: u32 = 200_000;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum ParallaxError {
    Paused = 1,
    InvalidParams = 2,
    NoWrappersForTicker = 3,
    OrderNotFound = 4,
    OrderNotOpen = 5,
    OrderExpired = 6,
    WrapperNotAllowed = 7,
    IssuerNotPermitted = 8,
    RouterNotAllowlisted = 9,
    WrapperPaused = 10,
    ShareFloorNotMet = 11,
    SellFloorNotMet = 12,
    BatchTooLarge = 13,
    UnknownWrapper = 14,
    TickerNotFound = 15,
    IndexOutOfBounds = 16,
    InvalidUnit = 17,
    MathOverflow = 18,
    OraclePriceMissing = 19,
    OraclePriceStale = 20,
    OraclePriceNonPositive = 21,
    UnsupportedDecimals = 22,
    ZeroTransferReceived = 23,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FillArgs {
    pub order_id: u64,
    pub wrapper_idx: u32,
    pub router: Address,
    pub route_data: Bytes,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Side {
    Buy = 0,
    Sell = 1,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum OrderStatus {
    Open = 0,
    Filled = 1,
    Cancelled = 2,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Issuer {
    BStocks = 0,
    Ondo = 1,
    XStocks = 2,
    Benji = 3,
    Custom = 4,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Wrapper {
    pub token: Address,
    pub issuer: Issuer,
    pub instant_only: bool,
    pub active: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Order {
    pub id: u64,
    pub owner: Address,
    pub side: Side,
    pub status: OrderStatus,
    pub wrapper_mask: u32,
    pub deadline: u64,
    pub ticker_id: Symbol,
    pub amount: i128, // BUY: USDC base units; SELL: shares (18 decimals, WAD)
    pub limit: i128,  // BUY: min_shares out (WAD); SELL: min_usdc_per_share (USDC base units)
}

/// SEP-40 Price Oracle asset identifier (compatible with Reflector & standard SEP-40 feeds).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum OracleAsset {
    Stellar(Address),
    Other(Symbol),
}

/// SEP-40 PriceData returned by `lastprice`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OraclePriceData {
    pub price: i128,
    pub timestamp: u64,
}

/// SEP-40 Oracle client interface (Reflector-compatible).
#[contractclient(name = "Sep40OracleClient")]
pub trait Sep40OracleTrait {
    fn decimals(env: Env) -> u32;
    fn lastprice(env: Env, asset: OracleAsset) -> Option<OraclePriceData>;
}

/// Cross-contract client interface for `WrapperRegistry` (avoids linking registry WASM exports into `ParallaxBook`).
#[contractclient(name = "WrapperRegistryClient")]
pub trait WrapperRegistryInterface {
    fn wrapper_count(env: Env, ticker: Symbol) -> u32;
    fn wrapper_at(env: Env, ticker: Symbol, index: u32) -> Result<Wrapper, ParallaxError>;
    fn is_router(env: Env, router: Address) -> bool;
    fn is_paused(env: Env, token: Address) -> bool;
    fn shares_per_token(env: Env, token: Address) -> Result<i128, ParallaxError>;
}

/// Compute `10^decimals` safely for token/oracle scaling (up to 18 decimals).
pub fn pow10_i128(decimals: u32) -> Result<i128, ParallaxError> {
    if decimals > 18 {
        return Err(ParallaxError::UnsupportedDecimals);
    }
    let mut scale: i128 = 1;
    let mut i = 0u32;
    while i < decimals {
        scale = scale.checked_mul(10).ok_or(ParallaxError::MathOverflow)?;
        i += 1;
    }
    Ok(scale)
}
