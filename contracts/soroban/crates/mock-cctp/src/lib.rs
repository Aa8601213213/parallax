#![no_std]

use parallax_types::{INSTANCE_TTL_EXTEND_TO, INSTANCE_TTL_THRESHOLD};
use soroban_sdk::{contract, contractevent, contractimpl, contracttype, token, Address, Bytes, BytesN, Env};

#[contracttype]
#[derive(Clone)]
pub enum MockCctpKey {
    Nonce,
    LocalDomain,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DepositForBurnEvent {
    #[topic]
    pub caller: Address,
    #[topic]
    pub destination_domain: u32,
    pub nonce: u64,
    pub burn_token: Address,
    pub amount: i128,
    pub mint_recipient: BytesN<32>,
    pub destination_caller: BytesN<32>,
    pub max_fee: i128,
    pub min_finality_threshold: u32,
    pub hook_data: Bytes,
}

/// Testnet-only Circle CCTP V2 `TokenMessengerMinter` twin matching the exact Mainnet ABI
/// (`CAE2G5Z77UP7GYPYGFOWFGW7C7J6I4YP2AFGSADRKQY62SYUFLPNFTXL`).
/// Never used on Mainnet — Mainnet binds directly to Circle's canonical contract.
#[contract]
pub struct MockCctpMessenger;

impl MockCctpMessenger {
    fn burn_internal(
        env: &Env,
        caller: Address,
        amount: i128,
        destination_domain: u32,
        mint_recipient: BytesN<32>,
        burn_token: Address,
        destination_caller: BytesN<32>,
        max_fee: i128,
        min_finality_threshold: u32,
        hook_data: Bytes,
    ) {
        caller.require_auth();
        env.storage()
            .instance()
            .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND_TO);

        // Circle's canonical CCTP precision rounds down to 10-stroop multiples (7 dec -> 6 dec)
        let local_burn = amount - (amount % 10);
        assert!(local_burn > 0, "burn amount must be positive");

        let me = env.current_contract_address();
        token::Client::new(env, &burn_token).burn_from(&me, &caller, &local_burn);

        let nonce: u64 = env.storage().instance().get(&MockCctpKey::Nonce).unwrap_or(0) + 1;
        env.storage().instance().set(&MockCctpKey::Nonce, &nonce);

        DepositForBurnEvent {
            caller,
            destination_domain,
            nonce,
            burn_token,
            amount: local_burn,
            mint_recipient,
            destination_caller,
            max_fee,
            min_finality_threshold,
            hook_data,
        }
        .publish(env);
    }
}

#[contractimpl]
impl MockCctpMessenger {
    pub fn __constructor(env: Env, local_domain: u32) {
        env.storage()
            .instance()
            .set(&MockCctpKey::LocalDomain, &local_domain);
        env.storage().instance().set(&MockCctpKey::Nonce, &0u64);
        env.storage()
            .instance()
            .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND_TO);
    }

    pub fn local_domain(env: Env) -> u32 {
        env.storage()
            .instance()
            .get(&MockCctpKey::LocalDomain)
            .unwrap_or(27)
    }

    pub fn nonce(env: Env) -> u64 {
        env.storage().instance().get(&MockCctpKey::Nonce).unwrap_or(0)
    }

    pub fn deposit_for_burn(
        env: Env,
        caller: Address,
        amount: i128,
        destination_domain: u32,
        mint_recipient: BytesN<32>,
        burn_token: Address,
        destination_caller: BytesN<32>,
        max_fee: i128,
        min_finality_threshold: u32,
    ) {
        Self::burn_internal(
            &env,
            caller,
            amount,
            destination_domain,
            mint_recipient,
            burn_token,
            destination_caller,
            max_fee,
            min_finality_threshold,
            Bytes::new(&env),
        );
    }

    pub fn deposit_for_burn_with_hook(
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
    ) {
        Self::burn_internal(
            &env,
            caller,
            amount,
            destination_domain,
            mint_recipient,
            burn_token,
            destination_caller,
            max_fee,
            min_finality_threshold,
            hook_data,
        );
    }
}
