/**
 * Parallax Stellar SDK Constants & Verified Live Testnet Deployments
 * See `.deployments/testnet.json` for WASM hashes & deployment verification.
 */

import { Issuer, type EquityWrapperInfo, type StellarEquityTicker } from './types.js';

export const STELLAR_TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';
export const STELLAR_MAINNET_PASSPHRASE = 'Public Global Stellar Network ; September 2015';

export const DEFAULT_SOROBAN_TESTNET_RPC = 'https://soroban-testnet.stellar.org';
export const DEFAULT_HORIZON_TESTNET_URL = 'https://horizon-testnet.stellar.org';
export const DEFAULT_PARALLAX_DOMAIN = 'web-mu-rosy-80.vercel.app';

/** Verified Live ParallaxBook Contract on Stellar Testnet */
export const PARALLAX_BOOK_TESTNET = 'CD2VJB7WPCYY43NLHHX2KYUQEACSBIVVMR7A4KCZDTP4AQBN23FCB4NY';

/** Verified Live WrapperRegistry Contract on Stellar Testnet */
export const WRAPPER_REGISTRY_TESTNET = 'CAJGBRHYD2BPRPOK7RNV6KHCO74NJDPJ5LQ73U4YJLJ6PYBIUNVH5O5F';

/** Official Circle Native USDC SAC on Stellar Testnet */
export const USDC_SAC_TESTNET = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';

/** Verified Live Testnet Demo Equity SAC Wrappers */
export const NVDA_TOKEN_TESTNET = 'CAOZ7W4UWQABE4ODOEJXTHLAJABBQCFN5QWTHYCBN6YV7HEKAQNXUEQ4';
export const AAPL_TOKEN_TESTNET = 'CD7J2P4S6PL6ARDWJBPZQZDMNQWOOKIP5UHKW3RPU2YGOE2FTRDYBATZ';
export const TSLA_TOKEN_TESTNET = 'CBRULU2SD2XEQNXMUV47L373U6XNUW2T7SS2OHNS2AQV4GLBZEI37EJC';
/** Placeholder empty string — regulated BENJI is not deployed by Parallax on Testnet */
export const BENJI_TOKEN_TESTNET = '';

/** Fixed-point math scales */
export const WAD_DECIMALS = 18;
export const WAD = 1_000_000_000_000_000_000n;

export const STROOP_DECIMALS = 7;
export const STROOP = 10_000_000n;

/** Multiplier to convert 7-decimal SAC stroop to 18-decimal WAD (10^11) */
export const SCALE_STROOP_TO_WAD = 100_000_000_000n;

/** Peg divergence tolerance threshold (250 bps = 2.5%) */
export const MAX_PEG_DIVERGENCE_BPS = 250;

/** Extreme peg divergence circuit breaker threshold (500 bps = 5.0%) */
export const CIRCUIT_BREAKER_DIVERGENCE_BPS = 500;

export const STELLAR_EQUITY_TICKERS: readonly StellarEquityTicker[] = ['NVDA', 'AAPL', 'TSLA', 'BENJI'];

export const STELLAR_EQUITY_CATALOG: readonly EquityWrapperInfo[] = [
  {
    ticker: 'NVDA',
    symbol: 'pNVDA',
    tokenAddress: NVDA_TOKEN_TESTNET,
    issuerName: 'Parallax Testnet Demo SAC',
    issuerEnum: Issuer.BStocks,
    decimals: 7,
    active: true,
  },
  {
    ticker: 'AAPL',
    symbol: 'pAAPL',
    tokenAddress: AAPL_TOKEN_TESTNET,
    issuerName: 'Parallax Testnet Demo SAC',
    issuerEnum: Issuer.BStocks,
    decimals: 7,
    active: true,
  },
  {
    ticker: 'TSLA',
    symbol: 'pTSLA',
    tokenAddress: TSLA_TOKEN_TESTNET,
    issuerName: 'Parallax Testnet Demo SAC',
    issuerEnum: Issuer.BStocks,
    decimals: 7,
    active: true,
  },
];
