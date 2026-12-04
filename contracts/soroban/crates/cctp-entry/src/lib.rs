#![no_std]

use parallax_types::{INSTANCE_TTL_EXTEND_TO, INSTANCE_TTL_THRESHOLD};
use soroban_sdk::{
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype, token,
    xdr::ToXdr, Address, Bytes, BytesN, Env, Map, Symbol,
};

#[cfg(test)]
mod test;

/// Circle's live Stellar CCTP V2 TokenMessengerMinter interface.
/// Mainnet contract: `CAE2G5Z77UP7GYPYGFOWFGW7C7J6I4YP2AFGSADRKQY62SYUFLPNFTXL`.
#[contractclient(name = "TokenMessengerClient")]
pub trait TokenMessenger {
    fn deposit_for_burn(
        env: Env,
        caller: Address,
        amount: i128,
        destination_domain: u32,
        mint_recipient: BytesN<32>,
        burn_token: Address,
        destination_caller: BytesN<32>,
        max_fee: i128,
        min_finality_threshold: u32,
    );

    fn deposit_for_burn_with_hook(
        env: Env,
        caller: Address,
        amount: i128,
        destination_domain: u32,
        mint_recipient: BytesN<32>,
        burn_token: Address,
        destination_caller: BytesN<32>,
        max_fee: i128,
        min_finality_threshold: u32,
        hook_data: Bytes,
    );
}

/// Circle's Forwarding Service hook v0: ASCII `cctp-forward` right-padded to 32 bytes.
pub const FORWARD_HOOK: [u8; 32] = [
    0x63, 0x63, 0x74, 0x70, 0x2d, 0x66, 0x6f, 0x72, 0x77, 0x61, 0x72, 0x64, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
];

pub const DOMAIN_ETHEREUM: u32 = 0;
pub const DOMAIN_ARBITRUM: u32 = 3;
pub const DOMAIN_SOLANA: u32 = 5;
pub const DOMAIN_BASE: u32 = 6;
pub const DOMAIN_STELLAR: u32 = 27;
pub const DOMAIN_XLAYER: u32 = 37;

const BPS_DENOM: i128 = 10_000;
const STROOPS_PER_CANONICAL: i128 = 10; // Stellar 7-dec -> CCTP 6-dec canonical boundary
const MAX_FEE_BPS_CEILING: u32 = 100; // 1.00% hard ceiling
const MAX_MIN_FEE_CEILING: i128 = 5_0000000; // 5.00 USDC hard ceiling
const MAX_FORWARD_FEE_CEILING: i128 = 2_0000000; // 2.00 USDC hard ceiling
const MIN_TRANSFER_FLOOR: i128 = 1_0000000; // 1.00 USDC minimum
const MAX_FINALITY_THRESHOLD: u32 = 2_000;
const APPROVAL_TTL_LEDGERS: u32 = 60; // ~5 minutes max one-shot allowance

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum CrossChainRouteMode {
    /// 1-hop Circle CCTP V2 directly to Base `ParallaxBook` receiver (domain 6).
    DirectBase = 0,
    /// 1-hop Circle CCTP V2 directly to Solana xStocks (domain 5).
    DirectSolana = 1,
    /// 2-hop Circle CCTP V2 to Base -> Intent solver -> BSC Mainnet `ParallaxBook`.
    BaseToBscIntent = 2,
    /// 1-hop Circle CCTP V2 to Arbitrum (domain 3).
    DirectArbitrum = 3,
    /// 1-hop Circle CCTP V2 to X Layer xStocks (domain 37).
    DirectXLayer = 4,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DomainCfg {
    pub domain: u32,
    /// True for 20-byte EVM addresses (first 12 bytes must be zero); false for 32-byte Solana pubkeys.
    pub evm_style: bool,
    /// When true, invokes `deposit_for_burn_with_hook` carrying Circle's `FORWARD_HOOK`.
    pub forward: bool,
    /// Ceiling on Circle's forwarding `max_fee` in 7-decimal stroops.
    pub max_forward_fee: i128,
    pub enabled: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CctpParams {
    pub fee_bps: u32,
    pub min_fee: i128,
    pub min_transfer: i128,
    pub max_transfer: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BridgeQuote {
    pub amount: i128,
    pub fee: i128,
    pub forward_fee: i128,
    pub wrapper_take: i128,
    pub net_burned: i128,
    pub remainder: i128,
    pub forwarded: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CrossChainStockRequest {
    pub user: Address,
    /// Total USDC (7-decimal stroops) the user authorizes spending.
    pub amount: i128,
    pub destination_domain: u32,
    pub route_mode: CrossChainRouteMode,
    /// 32-byte destination address (left-padded EVM address or 32-byte Solana address).
    pub mint_recipient: BytesN<32>,
    /// Underlying stock ticker (e.g., `NVDA`, `AAPL`, `TSLA`, `MSFT`).
    pub ticker: Symbol,
    /// Minimum guaranteed real shares in 18-decimal WAD (Parallax invariant T2).
    pub min_shares_wad: i128,
    /// Circle forward fee allowance in 7-decimal stroops.
    pub max_fee: i128,
    /// <= 1000 Fast Transfer, 2000 Standard.
    pub min_finality_threshold: u32,
    /// Explicit one-shot allowance expiry ledger (bounded by APPROVAL_TTL_LEDGERS).
    pub approval_expiration_ledger: u32,
    /// User's ceiling on total fee (wrapper + forward).
    pub max_wrapper_fee: i128,
    pub deadline: u64,
}

#[contracttype]
#[derive(Clone)]
pub enum EntryKey {
    Admin,
    Usdc,
    TokenMessenger,
    FeeRecipient,
    Params,
    Domains,
    AccruedFees,
    Seq,
    Paused,
    Guard,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum CctpEntryError {
    NotAuthorized = 1,
    Paused = 2,
    Reentrancy = 3,
    RequestExpired = 4,
    DomainNotAllowed = 5,
    MintRecipientZero = 6,
    MintRecipientShape = 7,
    BadFinalityThreshold = 8,
    AmountOutOfRange = 9,
    InvalidMinShares = 10,
    FeeAboveUserCap = 11,
    NetTooSmall = 12,
    ForwardFeeInvalid = 13,
    BadParams = 14,
    MathOverflow = 15,
    InvariantViolated = 16,
    ApprovalExpiryInvalid = 17,
    SelfDomain = 18,
    InsufficientAccruedFees = 19,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CrossChainStockInitiated {
    #[topic]
    pub user: Address,
    #[topic]
    pub ticker: Symbol,
    pub transfer_id: BytesN<32>,
    pub seq: u64,
    pub destination_domain: u32,
    pub route_mode: CrossChainRouteMode,
    pub mint_recipient: BytesN<32>,
    pub min_shares_wad: i128,
    pub amount: i128,
    pub fee: i128,
    pub forward_fee: i128,
    pub wrapper_take: i128,
    pub net_burned: i128,
    pub remainder: i128,
    pub forwarded: bool,
    pub burn_token: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CctpFeesWithdrawn {
    pub to: Address,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CctpEntryUpgraded {
    pub new_wasm_hash: BytesN<32>,
}

#[contract]
pub struct ParallaxCctpEntry;

impl ParallaxCctpEntry {
    fn extend_instance(env: &Env) {
        env.storage()
            .instance()
            .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND_TO);
    }

    fn require_admin(env: &Env) -> Address {
        let admin: Address = env
            .storage()
            .instance()
            .get(&EntryKey::Admin)
            .expect("admin missing");
        admin.require_auth();
        Self::extend_instance(env);
        admin
    }

    fn check_recipient_shape(recipient: &BytesN<32>, evm_style: bool) -> Result<(), CctpEntryError> {
        let bytes = recipient.to_array();
        if bytes.iter().all(|&b| b == 0) {
            return Err(CctpEntryError::MintRecipientZero);
        }
        if evm_style && bytes[0..12].iter().any(|&b| b != 0) {
            return Err(CctpEntryError::MintRecipientShape);
        }
        Ok(())
    }

    fn compute_quote(
        params: &CctpParams,
        domain_cfg: &DomainCfg,
        amount: i128,
        forward_fee: i128,
    ) -> Result<BridgeQuote, CctpEntryError> {
        if amount < params.min_transfer || amount > params.max_transfer {
            return Err(CctpEntryError::AmountOutOfRange);
        }
        if forward_fee < 0 {
            return Err(CctpEntryError::ForwardFeeInvalid);
        }
        let eff_forward_fee = if domain_cfg.forward {
            if forward_fee == 0 || forward_fee > domain_cfg.max_forward_fee {
                return Err(CctpEntryError::ForwardFeeInvalid);
            }
            forward_fee
        } else {
            0
        };

        let pct_fee = amount
            .checked_mul(params.fee_bps as i128)
            .ok_or(CctpEntryError::MathOverflow)?
            .checked_div(BPS_DENOM)
            .ok_or(CctpEntryError::MathOverflow)?;
        let base_fee = if pct_fee > params.min_fee {
            pct_fee
        } else {
            params.min_fee
        };
        let total_fee = if base_fee > eff_forward_fee {
            base_fee
        } else {
            eff_forward_fee
        };

        let wrapper_take = total_fee
            .checked_sub(eff_forward_fee)
            .ok_or(CctpEntryError::MathOverflow)?;

        let after_fee = amount
            .checked_sub(total_fee)
            .ok_or(CctpEntryError::NetTooSmall)?;
        if after_fee < STROOPS_PER_CANONICAL {
            return Err(CctpEntryError::NetTooSmall);
        }

        // Round down to 10-stroop canonical boundary so Circle leaves 0 stroops residual.
        let net_burned = (after_fee / STROOPS_PER_CANONICAL) * STROOPS_PER_CANONICAL;
        let remainder = after_fee - net_burned;

        if domain_cfg.forward && eff_forward_fee > net_burned / 10 {
            return Err(CctpEntryError::ForwardFeeInvalid);
        }

        Ok(BridgeQuote {
            amount,
            fee: total_fee,
            forward_fee: eff_forward_fee,
            wrapper_take,
            net_burned,
            remainder,
            forwarded: domain_cfg.forward,
        })
    }
}

#[contractimpl]
impl ParallaxCctpEntry {
    pub fn __constructor(
        env: Env,
        admin: Address,
        usdc: Address,
        token_messenger: Address,
        fee_recipient: Address,
        fee_bps: u32,
        min_fee: i128,
        min_transfer: i128,
        max_transfer: i128,
    ) {
        assert!(fee_bps <= MAX_FEE_BPS_CEILING, "fee_bps ceiling exceeded");
        assert!(
            min_fee >= 0 && min_fee <= MAX_MIN_FEE_CEILING,
            "min_fee out of bounds"
        );
        assert!(
            min_transfer >= MIN_TRANSFER_FLOOR && max_transfer >= min_transfer,
            "transfer range invalid"
        );

        let params = CctpParams {
            fee_bps,
            min_fee,
            min_transfer,
            max_transfer,
        };
        let domains: Map<u32, DomainCfg> = Map::new(&env);

        env.storage().instance().set(&EntryKey::Admin, &admin);
        env.storage().instance().set(&EntryKey::Usdc, &usdc);
        env.storage()
            .instance()
            .set(&EntryKey::TokenMessenger, &token_messenger);
        env.storage()
            .instance()
            .set(&EntryKey::FeeRecipient, &fee_recipient);
        env.storage().instance().set(&EntryKey::Params, &params);
        env.storage().instance().set(&EntryKey::Domains, &domains);
        env.storage().instance().set(&EntryKey::AccruedFees, &0i128);
        env.storage().instance().set(&EntryKey::Seq, &0u64);
        env.storage().instance().set(&EntryKey::Paused, &false);
        Self::extend_instance(&env);
    }

    pub fn set_domain(
        env: Env,
        domain: u32,
        evm_style: bool,
        forward: bool,
        max_forward_fee: i128,
        enabled: bool,
    ) -> Result<(), CctpEntryError> {
        Self::require_admin(&env);
        if domain == DOMAIN_STELLAR {
            return Err(CctpEntryError::SelfDomain);
        }
        if max_forward_fee < 0 || max_forward_fee > MAX_FORWARD_FEE_CEILING {
            return Err(CctpEntryError::BadParams);
        }
        if forward && max_forward_fee == 0 {
            return Err(CctpEntryError::BadParams);
        }

        let mut domains: Map<u32, DomainCfg> = env
            .storage()
            .instance()
            .get(&EntryKey::Domains)
            .unwrap_or(Map::new(&env));
        domains.set(
            domain,
            DomainCfg {
                domain,
                evm_style,
                forward,
                max_forward_fee,
                enabled,
            },
        );
        env.storage().instance().set(&EntryKey::Domains, &domains);
        Ok(())
    }

    pub fn set_paused(env: Env, paused: bool) {
        Self::require_admin(&env);
        env.storage().instance().set(&EntryKey::Paused, &paused);
    }

    pub fn set_admin(env: Env, new_admin: Address) {
        Self::require_admin(&env);
        env.storage().instance().set(&EntryKey::Admin, &new_admin);
    }

    pub fn params(env: Env) -> CctpParams {
        env.storage()
            .instance()
            .get(&EntryKey::Params)
            .expect("params missing")
    }

    pub fn domain_cfg(env: Env, domain: u32) -> Option<DomainCfg> {
        let domains: Map<u32, DomainCfg> = env
            .storage()
            .instance()
            .get(&EntryKey::Domains)
            .unwrap_or(Map::new(&env));
        domains.get(domain)
    }

    pub fn accrued_fees(env: Env) -> i128 {
        env.storage()
            .instance()
            .get(&EntryKey::AccruedFees)
            .unwrap_or(0)
    }

    pub fn seq(env: Env) -> u64 {
        env.storage().instance().get(&EntryKey::Seq).unwrap_or(0)
    }

    pub fn quote(
        env: Env,
        amount: i128,
        destination_domain: u32,
        forward_fee: i128,
    ) -> Result<BridgeQuote, CctpEntryError> {
        let params: CctpParams = env
            .storage()
            .instance()
            .get(&EntryKey::Params)
            .expect("params missing");
        let domains: Map<u32, DomainCfg> = env
            .storage()
            .instance()
            .get(&EntryKey::Domains)
            .unwrap_or(Map::new(&env));
        let cfg = domains
            .get(destination_domain)
            .ok_or(CctpEntryError::DomainNotAllowed)?;
        if !cfg.enabled {
            return Err(CctpEntryError::DomainNotAllowed);
        }
        Self::compute_quote(&params, &cfg, amount, forward_fee)
    }

    /// Zero-custody cross-chain stock purchase entry point.
    /// Collects only `wrapper_take`, invokes Circle's `TokenMessenger::deposit_for_burn_with_hook`
    /// with `caller = req.user` (so this contract NEVER holds user principal), and emits
    /// `CrossChainStockInitiated` carrying the user's real-share floor (`min_shares_wad`).
    pub fn buy_stock_cross_chain(
        env: Env,
        req: CrossChainStockRequest,
    ) -> Result<BytesN<32>, CctpEntryError> {
        req.user.require_auth();
        Self::extend_instance(&env);

        if env
            .storage()
            .instance()
            .get(&EntryKey::Paused)
            .unwrap_or(false)
        {
            return Err(CctpEntryError::Paused);
        }
        if env.storage().temporary().has(&EntryKey::Guard) {
            return Err(CctpEntryError::Reentrancy);
        }
        env.storage().temporary().set(&EntryKey::Guard, &true);

        let result = Self::buy_inner(&env, req);
        env.storage().temporary().remove(&EntryKey::Guard);
        result
    }

    fn buy_inner(env: &Env, req: CrossChainStockRequest) -> Result<BytesN<32>, CctpEntryError> {
        let now = env.ledger().timestamp();
        if req.deadline < now {
            return Err(CctpEntryError::RequestExpired);
        }
        if req.min_shares_wad <= 0 {
            return Err(CctpEntryError::InvalidMinShares);
        }
        if req.min_finality_threshold > MAX_FINALITY_THRESHOLD {
            return Err(CctpEntryError::BadFinalityThreshold);
        }

        let cur_ledger = env.ledger().sequence();
        if req.approval_expiration_ledger < cur_ledger
            || req.approval_expiration_ledger > cur_ledger.saturating_add(APPROVAL_TTL_LEDGERS)
        {
            return Err(CctpEntryError::ApprovalExpiryInvalid);
        }

        let params: CctpParams = env
            .storage()
            .instance()
            .get(&EntryKey::Params)
            .expect("params missing");
        let domains: Map<u32, DomainCfg> = env
            .storage()
            .instance()
            .get(&EntryKey::Domains)
            .unwrap_or(Map::new(env));
        let cfg = domains
            .get(req.destination_domain)
            .ok_or(CctpEntryError::DomainNotAllowed)?;
        if !cfg.enabled {
            return Err(CctpEntryError::DomainNotAllowed);
        }

        Self::check_recipient_shape(&req.mint_recipient, cfg.evm_style)?;
        let q = Self::compute_quote(&params, &cfg, req.amount, req.max_fee)?;
        if q.fee > req.max_wrapper_fee {
            return Err(CctpEntryError::FeeAboveUserCap);
        }

        let usdc_addr: Address = env
            .storage()
            .instance()
            .get(&EntryKey::Usdc)
            .expect("usdc missing");
        let messenger_addr: Address = env
            .storage()
            .instance()
            .get(&EntryKey::TokenMessenger)
            .expect("messenger missing");
        let me = env.current_contract_address();
        let usdc = token::Client::new(env, &usdc_addr);

        let accrued_before: i128 = env
            .storage()
            .instance()
            .get(&EntryKey::AccruedFees)
            .unwrap_or(0);
        let bal_before = usdc.balance(&me);

        // 1. Collect ONLY our protocol fee (`wrapper_take`). Principal never touches `me`.
        if q.wrapper_take > 0 {
            usdc.transfer(&req.user, &me, &q.wrapper_take);
        }

        // 2. Grant one-shot exact allowance from user -> Circle TokenMessenger for `net_burned`.
        usdc.approve(
            &req.user,
            &messenger_addr,
            &q.net_burned,
            &req.approval_expiration_ledger,
        );

        // 3. Burn via Circle TokenMessenger with `caller = req.user` (zero-custody invariant).
        let messenger = TokenMessengerClient::new(env, &messenger_addr);
        let zero_caller = BytesN::from_array(env, &[0u8; 32]);
        if cfg.forward {
            let hook = Bytes::from_array(env, &FORWARD_HOOK);
            messenger.deposit_for_burn_with_hook(
                &req.user,
                &q.net_burned,
                &req.destination_domain,
                &req.mint_recipient,
                &usdc_addr,
                &zero_caller,
                &q.forward_fee,
                &req.min_finality_threshold,
                &hook,
            );
        } else {
            messenger.deposit_for_burn(
                &req.user,
                &q.net_burned,
                &req.destination_domain,
                &req.mint_recipient,
                &usdc_addr,
                &zero_caller,
                &0i128,
                &req.min_finality_threshold,
            );
        }

        // 4. Zero-principal-custody postcondition check: contract delta == wrapper_take ONLY.
        let bal_after = usdc.balance(&me);
        if bal_after != bal_before + q.wrapper_take {
            return Err(CctpEntryError::InvariantViolated);
        }

        let accrued_after = accrued_before + q.wrapper_take;
        env.storage()
            .instance()
            .set(&EntryKey::AccruedFees, &accrued_after);

        let seq: u64 = env.storage().instance().get(&EntryKey::Seq).unwrap_or(0) + 1;
        env.storage().instance().set(&EntryKey::Seq, &seq);

        let mut id_preimage = me.to_xdr(env);
        id_preimage.append(&seq.to_xdr(env));
        id_preimage.append(&cur_ledger.to_xdr(env));
        let transfer_id: BytesN<32> = env.crypto().sha256(&id_preimage).into();

        CrossChainStockInitiated {
            user: req.user,
            ticker: req.ticker,
            transfer_id: transfer_id.clone(),
            seq,
            destination_domain: req.destination_domain,
            route_mode: req.route_mode,
            mint_recipient: req.mint_recipient,
            min_shares_wad: req.min_shares_wad,
            amount: req.amount,
            fee: q.fee,
            forward_fee: q.forward_fee,
            wrapper_take: q.wrapper_take,
            net_burned: q.net_burned,
            remainder: q.remainder,
            forwarded: q.forwarded,
            burn_token: usdc_addr,
        }
        .publish(env);

        Ok(transfer_id)
    }

    pub fn withdraw_fees(env: Env, amount: i128) -> Result<(), CctpEntryError> {
        Self::require_admin(&env);
        let accrued: i128 = env
            .storage()
            .instance()
            .get(&EntryKey::AccruedFees)
            .unwrap_or(0);
        if amount <= 0 || amount > accrued {
            return Err(CctpEntryError::InsufficientAccruedFees);
        }
        let usdc_addr: Address = env
            .storage()
            .instance()
            .get(&EntryKey::Usdc)
            .expect("usdc missing");
        let recipient: Address = env
            .storage()
            .instance()
            .get(&EntryKey::FeeRecipient)
            .expect("fee_recipient missing");
        token::Client::new(&env, &usdc_addr).transfer(
            &env.current_contract_address(),
            &recipient,
            &amount,
        );
        env.storage()
            .instance()
            .set(&EntryKey::AccruedFees, &(accrued - amount));
        CctpFeesWithdrawn {
            to: recipient,
            amount,
        }
        .publish(&env);
        Ok(())
    }

    pub fn upgrade(env: Env, new_wasm_hash: BytesN<32>) {
        Self::require_admin(&env);
        env.deployer()
            .update_current_contract_wasm(new_wasm_hash.clone());
        CctpEntryUpgraded { new_wasm_hash }.publish(&env);
    }
}
