/**
 * Stellar Network & Soroban Configuration for Parallax
 * Testnet contract IDs are verified live on Stellar Testnet (see `.deployments/testnet.json`).
 * Mainnet contract IDs remain empty until Soroban Audit Bank sign-off (see `.deployments/mainnet.json`).
 */

export interface StellarNetworkConfig {
  networkPassphrase: string;
  rpcUrl: string;
  horizonUrl: string;
  usdcContractId: string;
  parallaxBookContractId: string;
  wrapperRegistryContractId: string;
}

export const STELLAR_TESTNET: StellarNetworkConfig = {
  networkPassphrase: 'Test SDF Network ; September 2015',
  rpcUrl: 'https://soroban-testnet.stellar.org',
  horizonUrl: 'https://horizon-testnet.stellar.org',
  // Official Circle Native USDC SAC on Stellar Testnet
  usdcContractId: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
  // Live deployed ParallaxBook (soroban-sdk v27, wasm32v1-none)
  parallaxBookContractId: 'CD2VJB7WPCYY43NLHHX2KYUQEACSBIVVMR7A4KCZDTP4AQBN23FCB4NY',
  // Live deployed WrapperRegistry (soroban-sdk v27, wasm32v1-none)
  wrapperRegistryContractId: 'CAJGBRHYD2BPRPOK7RNV6KHCO74NJDPJ5LQ73U4YJLJ6PYBIUNVH5O5F',
};

export const STELLAR_MAINNET: StellarNetworkConfig = {
  networkPassphrase: 'Public Global Stellar Network ; September 2015',
  rpcUrl: 'https://mainnet.sorobanrpc.com',
  horizonUrl: 'https://horizon.stellar.org',
  // Official Circle Native USDC SAC on Stellar Mainnet
  usdcContractId: 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75',
  // Intentionally empty pending Soroban Audit Bank review
  parallaxBookContractId: '',
  wrapperRegistryContractId: '',
};

export interface StellarWrapperRecord {
  ticker: string;
  symbol: string;
  tokenAddress: string;
  issuerName: string;
  decimals: number;
  active: boolean;
}

/** Verified Stellar Testnet Demo Equity SAC Wrappers (deployed in .deployments/testnet.json) */
export const STELLAR_WRAPPERS: StellarWrapperRecord[] = [
  {
    ticker: 'NVDA',
    symbol: 'pNVDA',
    tokenAddress: 'CAOZ7W4UWQABE4ODOEJXTHLAJABBQCFN5QWTHYCBN6YV7HEKAQNXUEQ4',
    issuerName: 'Parallax Testnet Demo SAC',
    decimals: 7,
    active: true,
  },
  {
    ticker: 'AAPL',
    symbol: 'pAAPL',
    tokenAddress: 'CD7J2P4S6PL6ARDWJBPZQZDMNQWOOKIP5UHKW3RPU2YGOE2FTRDYBATZ',
    issuerName: 'Parallax Testnet Demo SAC',
    decimals: 7,
    active: true,
  },
  {
    ticker: 'TSLA',
    symbol: 'pTSLA',
    tokenAddress: 'CBRULU2SD2XEQNXMUV47L373U6XNUW2T7SS2OHNS2AQV4GLBZEI37EJC',
    issuerName: 'Parallax Testnet Demo SAC',
    decimals: 7,
    active: true,
  },
];

export const STELLAR_EQUITY_TICKERS = ['NVDA', 'AAPL', 'TSLA', 'BENJI'] as const;
export type StellarEquityTicker = (typeof STELLAR_EQUITY_TICKERS)[number];

export function getStellarWrapper(ticker: string): StellarWrapperRecord | undefined {
  return STELLAR_WRAPPERS.find((w) => w.ticker.toUpperCase() === ticker.toUpperCase());
}

export function getStellarWrapperByToken(tokenAddress: string): StellarWrapperRecord | undefined {
  return STELLAR_WRAPPERS.find((w) => w.tokenAddress.toUpperCase() === tokenAddress.toUpperCase());
}

export function isStellarEquity(ticker: string): boolean {
  return (STELLAR_EQUITY_TICKERS as readonly string[]).includes(ticker.toUpperCase());
}

export function getStellarIssuerEnum(issuerName: string): number {
  if (issuerName.includes('Backed')) return 0; // BStocks
  if (issuerName.includes('Ondo')) return 1; // Ondo
  if (issuerName.includes('XStocks')) return 2; // XStocks
  if (issuerName.includes('Franklin')) return 3; // Benji
  return 4; // Custom
}
