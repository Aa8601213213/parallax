'use client';

import {
  Asset,
  Keypair,
  Operation,
  TransactionBuilder,
  rpc,
} from '@stellar/stellar-sdk';
import { STELLAR_TESTNET } from '@parallax/registry';

export type StellarSignerMode = 'freighter' | 'instant-testnet';

export interface ActiveStellarWallet {
  publicKey: string;
  mode: StellarSignerMode;
}

const STORAGE_KEY = 'parallax_instant_testnet_secret_v1';
const TESTNET_ISSUER = 'GAUE4N72VRMLJQ6Q2UVM3WO3NG7RUUIJQP66BHGTERQG2M6W2OZAYANK';

export function isMainnetMode(): boolean {
  return process.env.NEXT_PUBLIC_STELLAR_NETWORK === 'mainnet';
}

export function getRpcUrl(): string {
  return process.env.NEXT_PUBLIC_STELLAR_RPC_URL || STELLAR_TESTNET.rpcUrl;
}

export function getHorizonUrl(): string {
  return STELLAR_TESTNET.horizonUrl;
}

export function getNetworkPassphrase(): string {
  return STELLAR_TESTNET.networkPassphrase;
}

/** Reads an already-created Instant Testnet Wallet from localStorage (never active on Mainnet). */
export function loadInstantTestnetWallet(): ActiveStellarWallet | null {
  if (typeof window === 'undefined' || isMainnetMode()) return null;
  try {
    const secret = window.localStorage.getItem(STORAGE_KEY);
    if (!secret) return null;
    const kp = Keypair.fromSecret(secret);
    return { publicKey: kp.publicKey(), mode: 'instant-testnet' };
  } catch {
    return null;
  }
}

/**
 * Creates (or loads) a real Ed25519 Stellar Testnet keypair in localStorage,
 * funds it with 10,000 XLM via Friendbot, and opens pUSDC + stock trustlines
 * so anyone can test real on-chain Stellar transactions with zero browser extension.
 */
export async function createAndFundInstantTestnetWallet(
  onProgress?: (msg: string) => void
): Promise<ActiveStellarWallet> {
  if (isMainnetMode()) {
    throw new Error('Instant browser wallet is disabled on Mainnet. Please use Freighter.');
  }

  let secret = window.localStorage.getItem(STORAGE_KEY);
  let kp: Keypair;
  if (secret) {
    kp = Keypair.fromSecret(secret);
  } else {
    kp = Keypair.random();
    secret = kp.secret();
    window.localStorage.setItem(STORAGE_KEY, secret);
  }
  const publicKey = kp.publicKey();

  // 1. Check if account exists on Horizon; if not, fund via Friendbot (10,000 XLM)
  onProgress?.('Funding instant Stellar Testnet wallet via Friendbot (10,000 XLM)...');
  const acctCheck = await fetch(`${getHorizonUrl()}/accounts/${publicKey}`);
  if (!acctCheck.ok) {
    const fb = await fetch(`https://friendbot.stellar.org?addr=${encodeURIComponent(publicKey)}`);
    if (!fb.ok) {
      throw new Error('Stellar Friendbot failed to fund the Testnet account. Please retry.');
    }
  }

  // 2. Ensure trustlines exist for pUSDC + Testnet stock SACs so SAC balances & swaps work seamlessly
  onProgress?.('Opening pUSDC and Testnet stock trustlines on-chain...');
  await ensureTestnetTrustlines(kp);

  // 3. Request Testnet pUSDC faucet if configured on server (optional; XLM->pUSDC swap works even without it!)
  try {
    onProgress?.('Checking Testnet pUSDC faucet...');
    await fetch('/api/testnet/faucet', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address: publicKey }),
    });
  } catch {
    // Non-fatal: user still has 10,000 XLM and can swap XLM -> pUSDC directly on ParallaxRouter!
  }

  return { publicKey, mode: 'instant-testnet' };
}

async function ensureTestnetTrustlines(kp: Keypair): Promise<void> {
  const pub = kp.publicKey();
  const res = await fetch(`${getHorizonUrl()}/accounts/${pub}`);
  if (!res.ok) return;
  const data = (await res.json()) as {
    balances?: Array<{ asset_code?: string; asset_issuer?: string }>;
  };
  const existing = new Set(
    (data.balances ?? [])
      .filter((b) => b.asset_code && b.asset_issuer)
      .map((b) => `${b.asset_code}:${b.asset_issuer}`)
  );

  const neededCodes = ['pUSDC', 'pNVDA', 'pAAPL', 'pTSLA', 'pMSFT'].filter(
    (code) => !existing.has(`${code}:${TESTNET_ISSUER}`)
  );
  if (neededCodes.length === 0) return;

  const server = new rpc.Server(getRpcUrl());
  const source = await server.getAccount(pub);
  const builder = new TransactionBuilder(source, {
    fee: '100000',
    networkPassphrase: getNetworkPassphrase(),
  });
  for (const code of neededCodes) {
    builder.addOperation(
      Operation.changeTrust({ asset: new Asset(code, TESTNET_ISSUER) })
    );
  }
  const tx = builder.setTimeout(60).build();
  tx.sign(kp);
  const sent = await server.sendTransaction(tx);
  if (sent.status !== 'ERROR') {
    await server.pollTransaction(sent.hash, { attempts: 15 });
  }
}

export function clearInstantTestnetWallet(): void {
  if (typeof window !== 'undefined') {
    window.localStorage.removeItem(STORAGE_KEY);
  }
}

/** Connects Freighter browser extension if installed. */
export async function connectFreighterWallet(): Promise<ActiveStellarWallet> {
  const freighter = await import('@stellar/freighter-api');
  const connected = await freighter.isConnected();
  if (!connected?.isConnected) {
    throw new Error(
      'Freighter extension not detected. Install Freighter or click "Use Instant Testnet Wallet" to test immediately with zero extension.'
    );
  }
  const access = await freighter.requestAccess();
  if (access?.error || !access?.address) {
    throw new Error(access?.error || 'Freighter connection rejected.');
  }
  return { publicKey: access.address, mode: 'freighter' };
}

/** Signs a prepared XDR transaction using either Freighter or the Instant Testnet Browser Wallet. */
export async function signStellarTransactionXdr(
  xdr: string,
  wallet: ActiveStellarWallet
): Promise<string> {
  if (wallet.mode === 'instant-testnet') {
    if (isMainnetMode()) {
      throw new Error('Instant browser wallet cannot sign on Mainnet.');
    }
    const secret = window.localStorage.getItem(STORAGE_KEY);
    if (!secret) throw new Error('Instant Testnet Wallet key not found in browser storage.');
    const kp = Keypair.fromSecret(secret);
    const tx = TransactionBuilder.fromXDR(xdr, getNetworkPassphrase());
    tx.sign(kp);
    return tx.toXDR();
  }

  const freighter = await import('@stellar/freighter-api');
  const signed = await freighter.signTransaction(xdr, {
    networkPassphrase: getNetworkPassphrase(),
    address: wallet.publicKey,
  });
  if (signed?.error || !signed?.signedTxXdr) {
    throw new Error(signed?.error || 'Freighter declined signature.');
  }
  return signed.signedTxXdr;
}

/** Fetches live XLM and pUSDC balances for any Stellar Testnet account via Horizon. */
export async function fetchStellarWalletBalances(publicKey: string): Promise<{
  xlm: number;
  usdc: number;
  stocks: Record<string, number>;
}> {
  try {
    const res = await fetch(`${getHorizonUrl()}/accounts/${publicKey}`, { cache: 'no-store' });
    if (!res.ok) return { xlm: 0, usdc: 0, stocks: {} };
    const data = (await res.json()) as {
      balances?: Array<{ asset_type: string; asset_code?: string; asset_issuer?: string; balance: string }>;
    };
    let xlm = 0;
    let usdc = 0;
    const stocks: Record<string, number> = {};
    for (const b of data.balances ?? []) {
      const val = Number(b.balance) || 0;
      if (b.asset_type === 'native') xlm = val;
      else if (b.asset_code === 'pUSDC' || b.asset_code === 'USDC') usdc += val;
      else if (b.asset_code) stocks[b.asset_code] = val;
    }
    return { xlm, usdc, stocks };
  } catch {
    return { xlm: 0, usdc: 0, stocks: {} };
  }
}
