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
  parallaxRouterContractId?: string;
  parallaxOracleContractId?: string;
  parallaxCctpEntryContractId?: string;
  mockCctpMessengerContractId?: string;
  nativeXlmContractId?: string;
}

export const STELLAR_TESTNET: StellarNetworkConfig = {
  networkPassphrase: 'Test SDF Network ; September 2015',
  rpcUrl: 'https://soroban-testnet.stellar.org',
  horizonUrl: 'https://horizon-testnet.stellar.org',
  // Mintable Parallax Testnet Settlement pUSDC SAC (live in .deployments/testnet.json)
  usdcContractId: 'CBA7KQWJZP4RDSWH72X7W7DOYF7Q22KIZFCCMICCFX4K3BIDVOAG24Q5',
  // Live deployed Soroban stack (soroban-sdk v27, wasm32v1-none)
  parallaxBookContractId: 'CBQBFMUKKWW5P6Y37NKRM77PSGZGAGXQKUE2LWKVJ34MUFGYY2OPES4G',
  wrapperRegistryContractId: 'CCMRGJKG2OCHEK47CIWYDEMJIEXGFGZR3MSHCC3JFQSJ3AM55II5ZIZ4',
  parallaxRouterContractId: 'CBWWSPN2I662A5MB2RKZ55I7YCATWQJXDWFYATLF2SK3N5WAVA6DNZP5',
  parallaxOracleContractId: 'CBTJKZKIOEJUV2ELX7L3NB6D3W2KT7OPLBRGT2ZIC3TORNJFPMF54L42',
  parallaxCctpEntryContractId: 'CAKKM3V7OS7X5I76GNWHUCU4243KBCZ3G6CKGXEV34MZCIBYUJCBLT37',
  mockCctpMessengerContractId: 'CBNVUPC44B2JWP3MUSC2VIGRLT2WA6EM4L657HCTXISVFIQ33XMURETI',
  nativeXlmContractId: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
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
  parallaxRouterContractId: '',
  parallaxOracleContractId: '',
  parallaxCctpEntryContractId: '',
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
