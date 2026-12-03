'use client';

import { useCallback, useEffect, useState } from 'react';
import { ExternalLink, Loader2, PlusCircle, RefreshCw, ShieldCheck } from 'lucide-react';
import { requestAccess, signTransaction } from '@stellar/freighter-api';
import {
  Address,
  Contract,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  xdr,
} from '@stellar/stellar-sdk';
import { STELLAR_TESTNET } from '@parallax/registry';
import { explainSorobanError } from '@/lib/errors';

interface LiveWrapper {
  ticker: string;
  symbol: string;
  tokenAddress: string;
  active: boolean;
  paused: boolean;
  multiplier: number | null;
  priceUsd: number | null;
  routerInventoryTokens: number | null;
}

interface WrappersPayload {
  registryId: string;
  routerId: string;
  oracleId: string;
  bookId: string;
  usdcSacId: string;
  wrappers: LiveWrapper[];
}

export function ListStockClient() {
  const [wallet, setWallet] = useState<string | null>(null);
  const [data, setData] = useState<WrappersPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [txHashes, setTxHashes] = useState<Array<{ label: string; hash: string }>>([]);

  const [ticker, setTicker] = useState('MSFT');
  const [tokenAddress, setTokenAddress] = useState('');
  const [priceUsd, setPriceUsd] = useState('400');
  const [multiplier, setMultiplier] = useState('1.0');
  const [issuerIdx, setIssuerIdx] = useState(0);

  const rpcUrl = process.env.NEXT_PUBLIC_STELLAR_RPC_URL || STELLAR_TESTNET.rpcUrl;
  const passphrase =
    process.env.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE || STELLAR_TESTNET.networkPassphrase;

  const loadWrappers = useCallback(async (extraTicker?: string) => {
    setLoading(true);
    try {
      const qs = extraTicker ? `?tickers=${encodeURIComponent(extraTicker)}` : '';
      const r = await fetch(`/api/stellar/wrappers${qs}`, { cache: 'no-store' });
      const j = (await r.json()) as WrappersPayload & { error?: string };
      if (!r.ok) throw new Error(j.error || 'Could not load on-chain wrappers');
      setData(j);
    } catch (e) {
      setError(explainSorobanError(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadWrappers();
  }, [loadWrappers]);

  const connect = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await requestAccess();
      if (res.error || !res.address) {
        throw new Error(res.error?.message || 'Freighter connection rejected');
      }
      setWallet(res.address);
      setStatus(`Connected Freighter: ${res.address.slice(0, 6)}...${res.address.slice(-4)}`);
    } catch (e) {
      setError(explainSorobanError(e));
    } finally {
      setBusy(false);
    }
  };

  const submitCall = async (
    label: string,
    contractId: string,
    method: string,
    args: xdr.ScVal[]
  ): Promise<string> => {
    if (!wallet) throw new Error('Connect Freighter wallet first.');
    const server = new rpc.Server(rpcUrl);
    const source = await server.getAccount(wallet);
    const rawTx = new TransactionBuilder(source, { fee: '100000', networkPassphrase: passphrase })
      .addOperation(new Contract(contractId).call(method, ...args))
      .setTimeout(180)
      .build();

    setStatus(`Simulating ${label}...`);
    const prepared = await server.prepareTransaction(rawTx);
    setStatus(`Sign ${label} in Freighter...`);
    const signed = await signTransaction(prepared.toXDR(), {
      networkPassphrase: passphrase,
      address: wallet,
    });
    if (signed.error || !signed.signedTxXdr) {
      throw new Error(signed.error?.message || `Signature rejected for ${label}`);
    }
    setStatus(`Submitting ${label} to Stellar Testnet...`);
    const sent = await server.sendTransaction(
      TransactionBuilder.fromXDR(signed.signedTxXdr, passphrase)
    );
    if (sent.status === 'ERROR') {
      throw new Error(`${label} rejected by RPC`);
    }
    const polled = await server.pollTransaction(sent.hash, { attempts: 15 });
    if (polled.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
      throw new Error(`${label} failed with status ${polled.status}`);
    }
    setTxHashes((prev) => [...prev, { label, hash: sent.hash }]);
    return sent.hash;
  };

  const handleListStock = async () => {
    const cleanTicker = ticker.trim().toUpperCase();
    const cleanToken = tokenAddress.trim();
    const pUsd = parseFloat(priceUsd);
    const mult = parseFloat(multiplier);

    if (!cleanTicker || cleanTicker.length > 10) {
      setError('Enter a valid ticker symbol (1–10 characters, e.g. MSFT).');
      return;
    }
    if (!/^C[A-Z2-7]{55}$/.test(cleanToken)) {
      setError('Enter a valid 56-character Stellar Asset Contract ID (C...).');
      return;
    }
    if (!Number.isFinite(pUsd) || pUsd <= 0) {
      setError('Enter a valid positive USD price.');
      return;
    }
    if (!Number.isFinite(mult) || mult <= 0) {
      setError('Enter a valid positive share multiplier (e.g. 1.0).');
      return;
    }
    if (!data?.registryId || !data?.oracleId || !data?.routerId) {
      setError('Testnet contract manifest not loaded.');
      return;
    }

    setBusy(true);
    setError(null);
    setTxHashes([]);

    try {
      // 1. Register wrapper on WrapperRegistry
      await submitCall('1/4 WrapperRegistry.add_wrapper', data.registryId, 'add_wrapper', [
        nativeToScVal(cleanTicker, { type: 'symbol' }),
        new Address(cleanToken).toScVal(),
        nativeToScVal(issuerIdx, { type: 'u32' }),
        nativeToScVal(false, { type: 'bool' }),
      ]);

      // 2. Publish initial SEP-40 multiplier on ParallaxOracle (7 decimals)
      const oracleAssetScVal = xdr.ScVal.scvVec([
        xdr.ScVal.scvSymbol('Stellar'),
        new Address(cleanToken).toScVal(),
      ]);
      const multStroops = BigInt(Math.round(mult * 10_000_000));
      await submitCall('2/4 ParallaxOracle.set_price', data.oracleId, 'set_price', [
        oracleAssetScVal,
        nativeToScVal(multStroops, { type: 'i128' }),
        nativeToScVal(0n, { type: 'u64' }),
      ]);

      // 3. Link token -> SEP-40 oracle asset on WrapperRegistry
      await submitCall('3/4 WrapperRegistry.set_oracle_asset', data.registryId, 'set_oracle_asset', [
        new Address(cleanToken).toScVal(),
        oracleAssetScVal,
      ]);

      // 4. Configure USD swap rate on ParallaxRouter
      const priceStroops = BigInt(Math.round(pUsd * 10_000_000));
      await submitCall('4/4 ParallaxRouter.set_rate', data.routerId, 'set_rate', [
        new Address(cleanToken).toScVal(),
        nativeToScVal(priceStroops, { type: 'i128' }),
      ]);

      setStatus(`Listed ${cleanTicker} (${cleanToken.slice(0, 8)}...) live on Stellar Testnet! Transfer stock tokens to ParallaxRouter (${data.routerId.slice(0, 8)}...) to seed fill liquidity.`);
      await loadWrappers(cleanTicker);
    } catch (e) {
      setError(explainSorobanError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-8">
      <div className="rounded-[var(--radius-card)] border border-rule bg-paper-3 p-6 shadow-[var(--shadow-lift)]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="font-mono text-xs uppercase tracking-widest text-graphite">
              Live On-Chain Catalog · Stellar Testnet
            </p>
            <h2 className="mt-1 font-display text-2xl font-semibold">Registered Stocks &amp; Router Inventory</h2>
          </div>
          <button
            onClick={() => void loadWrappers()}
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-[12px] border border-rule px-3 py-1.5 text-sm hover:bg-paper-2"
          >
            <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} /> Refresh Chain State
          </button>
        </div>

        {loading && !data ? (
          <div className="mt-6 h-32 animate-pulse rounded-[14px] bg-paper-2" />
        ) : (
          <div className="mt-6 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-rule font-mono text-xs uppercase text-graphite">
                <tr>
                  <th className="py-2 pr-4">Ticker</th>
                  <th className="py-2 pr-4">Token SAC</th>
                  <th className="py-2 pr-4">SEP-40 Multiplier</th>
                  <th className="py-2 pr-4">Router Price</th>
                  <th className="py-2 pr-4">Router Inventory</th>
                  <th className="py-2">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-rule/60">
                {(data?.wrappers ?? []).map((w) => (
                  <tr key={`${w.ticker}-${w.tokenAddress}`}>
                    <td className="py-3 pr-4 font-display font-semibold">{w.ticker} ({w.symbol})</td>
                    <td className="py-3 pr-4 font-mono text-xs text-graphite">
                      {w.tokenAddress.slice(0, 8)}…{w.tokenAddress.slice(-6)}
                    </td>
                    <td className="py-3 pr-4 font-mono">
                      {w.multiplier !== null ? `${w.multiplier.toFixed(4)}x` : '—'}
                    </td>
                    <td className="py-3 pr-4 font-mono">
                      {w.priceUsd !== null ? `$${w.priceUsd.toFixed(2)}` : 'Unpriced'}
                    </td>
                    <td className="py-3 pr-4 font-mono">
                      {w.routerInventoryTokens !== null ? `${w.routerInventoryTokens.toLocaleString()} ${w.symbol}` : '—'}
                    </td>
                    <td className="py-3">
                      <span className={`rounded-full px-2.5 py-0.5 font-mono text-xs ${w.active && !w.paused ? 'bg-net/20 text-net' : 'bg-paper-2 text-graphite'}`}>
                        {w.paused ? 'paused' : w.active ? 'live' : 'inactive'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="rounded-[var(--radius-card)] border border-rule bg-paper-3 p-6 shadow-[var(--shadow-lift)]">
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="font-mono text-xs uppercase tracking-widest text-graphite">
              Put a New Stock on Parallax (Admin Channel)
            </p>
            <h2 className="mt-1 font-display text-2xl font-semibold">Register Equity SAC + SEP-40 Oracle + Router Price</h2>
          </div>
          {!wallet ? (
            <button
              onClick={connect}
              disabled={busy}
              className="rounded-[12px] bg-[#7D00FF] px-4 py-2 text-sm font-medium text-white hover:bg-[#6800D6]"
            >
              Connect Admin Freighter
            </button>
          ) : (
            <span className="rounded-full bg-[#7D00FF]/15 px-3 py-1 font-mono text-xs text-[#7D00FF]">
              {wallet.slice(0, 6)}…{wallet.slice(-4)}
            </span>
          )}
        </div>

        <div className="mt-6 grid gap-4 md:grid-cols-2">
          <div>
            <label className="block text-xs font-medium uppercase text-graphite">Equity Ticker</label>
            <input
              value={ticker}
              onChange={(e) => setTicker(e.target.value.toUpperCase())}
              placeholder="MSFT"
              className="mt-1 w-full rounded-[12px] border border-rule bg-paper px-3 py-2 font-mono text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium uppercase text-graphite">Issuer Category</label>
            <select
              value={issuerIdx}
              onChange={(e) => setIssuerIdx(Number(e.target.value))}
              className="mt-1 w-full rounded-[12px] border border-rule bg-paper px-3 py-2 text-sm"
            >
              <option value={0}>BStocks (0)</option>
              <option value={1}>Ondo (1)</option>
              <option value={2}>XStocks (2)</option>
              <option value={3}>Benji (3)</option>
              <option value={4}>Custom (4)</option>
            </select>
          </div>
          <div className="md:col-span-2">
            <label className="block text-xs font-medium uppercase text-graphite">Stellar Asset Contract ID (C...)</label>
            <input
              value={tokenAddress}
              onChange={(e) => setTokenAddress(e.target.value.trim())}
              placeholder="C..."
              className="mt-1 w-full rounded-[12px] border border-rule bg-paper px-3 py-2 font-mono text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium uppercase text-graphite">Initial Router Price (USD / Token)</label>
            <input
              value={priceUsd}
              onChange={(e) => setPriceUsd(e.target.value.replace(/[^0-9.]/g, ''))}
              className="mt-1 w-full rounded-[12px] border border-rule bg-paper px-3 py-2 font-mono text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium uppercase text-graphite">Initial SEP-40 Share Multiplier (1.0 = 1:1)</label>
            <input
              value={multiplier}
              onChange={(e) => setMultiplier(e.target.value.replace(/[^0-9.]/g, ''))}
              className="mt-1 w-full rounded-[12px] border border-rule bg-paper px-3 py-2 font-mono text-sm"
            />
          </div>
        </div>

        <button
          onClick={handleListStock}
          disabled={busy || !wallet}
          className="mt-6 flex w-full items-center justify-center gap-2 rounded-[14px] bg-[#7D00FF] py-3 font-medium text-white transition hover:bg-[#6800D6] disabled:opacity-50"
        >
          {busy ? <Loader2 className="size-4 animate-spin" /> : <PlusCircle className="size-4" />}
          List Stock On-Chain (4 Atomic Soroban Calls)
        </button>

        {status && (
          <p className="mt-4 flex items-center gap-2 rounded-[12px] bg-paper-2 p-3 text-xs text-ink">
            <ShieldCheck className="size-4 shrink-0 text-net" /> {status}
          </p>
        )}
        {error && (
          <p className="mt-4 rounded-[12px] border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-600">
            {error}
          </p>
        )}
        {txHashes.length > 0 && (
          <ul className="mt-4 space-y-1.5 text-xs font-mono">
            {txHashes.map((t) => (
              <li key={t.hash}>
                <a
                  href={`https://stellar.expert/explorer/testnet/tx/${t.hash}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 text-[#7D00FF] underline"
                >
                  {t.label}: {t.hash.slice(0, 12)}… <ExternalLink className="size-3.5" />
                </a>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
