'use client';

import { useCallback, useEffect, useState } from 'react';
import { useAccount, usePublicClient, useSendTransaction, useSwitchChain } from 'wagmi';
import { bsc } from 'wagmi/chains';
import { ConnectButton } from '@rainbow-me/rainbowkit';
import { Check, ExternalLink, Loader2, ShieldCheck } from 'lucide-react';
import { requestAccess, signTransaction } from '@stellar/freighter-api';
import {
  Address,
  Contract,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import { STELLAR_TESTNET } from '@parallax/registry';
import { explainRevert, explainSorobanError } from '@/lib/errors';
import { bscscan, bps, dec, usd as fmtUsd } from '@/lib/format';

type Mode = 'instant-buy' | 'standing-buy' | 'standing-sell';

interface PlanCall { label: string; to: `0x${string}`; data: `0x${string}`; decoded: string }
interface Plan {
  ok: true;
  calls: PlanCall[];
  why: string[];
  wrapper: { symbol: string; issuer: string } | null;
  decomposition: { grossBps: number; unitBps: number; netBps: number | null; unit: string; usdPerShare: string } | null;
  minShares: string | null;
  session: { session: string; referenceAgeSec: number; referenceNote: string };
}
interface PlanErr { ok: false; code: string; message: string }

type Step = { label: string; state: 'idle' | 'simulating' | 'signing' | 'pending' | 'done' | 'failed'; hash?: string; message?: string };

export function TradePanel({ ticker, bookDeployed }: { ticker: string; bookDeployed: boolean }) {
  const [network, setNetwork] = useState<'stellar' | 'evm'>('stellar');
  const [stellarAddress, setStellarAddress] = useState<string | null>(null);
  const [stellarSide, setStellarSide] = useState<'BUY' | 'SELL'>('BUY');
  const [stellarMinFloor, setStellarMinFloor] = useState('0.50');
  const [stellarBusy, setStellarBusy] = useState(false);
  const [stellarStatus, setStellarStatus] = useState<string | null>(null);
  const [stellarTxHashes, setStellarTxHashes] = useState<Array<{ label: string; hash: string }>>([]);
  const [stellarError, setStellarError] = useState<string | null>(null);
  const [lastPlacedOrderId, setLastPlacedOrderId] = useState<bigint | null>(null);
  const [liveWrapper, setLiveWrapper] = useState<{
    tokenAddress: string;
    symbol: string;
    multiplier: number | null;
    priceUsd: number | null;
    routerInventoryTokens: number | null;
  } | null>(null);

  const stellarBookId =
    process.env.NEXT_PUBLIC_STELLAR_BOOK_ID || STELLAR_TESTNET.parallaxBookContractId;
  const stellarRouterId =
    process.env.NEXT_PUBLIC_STELLAR_ROUTER_ID || STELLAR_TESTNET.parallaxRouterContractId || '';
  const stellarUsdcId =
    process.env.NEXT_PUBLIC_STELLAR_USDC_ID || STELLAR_TESTNET.usdcContractId;
  const stellarRpcUrl =
    process.env.NEXT_PUBLIC_STELLAR_RPC_URL || STELLAR_TESTNET.rpcUrl;
  const stellarPassphrase =
    process.env.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE || STELLAR_TESTNET.networkPassphrase;

  useEffect(() => {
    let active = true;
    fetch(`/api/stellar/wrappers?tickers=${encodeURIComponent(ticker.toUpperCase())}`, {
      cache: 'no-store',
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!active || !j?.wrappers) return;
        const found = (j.wrappers as Array<{
          ticker: string;
          tokenAddress: string;
          symbol: string;
          multiplier: number | null;
          priceUsd: number | null;
          routerInventoryTokens: number | null;
        }>).find((w) => w.ticker.toUpperCase() === ticker.toUpperCase());
        if (found) setLiveWrapper(found);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [ticker]);

  const { address, chainId, isConnected } = useAccount();
  const pc = usePublicClient({ chainId: bsc.id });
  const { sendTransactionAsync } = useSendTransaction();
  const { switchChain } = useSwitchChain();

  const [mode, setMode] = useState<Mode>('instant-buy');
  const [amount, setAmount] = useState('20');
  const [tol, setTol] = useState(50);
  const [floor, setFloor] = useState('');
  const [plan, setPlan] = useState<Plan | null>(null);
  const [planErr, setPlanErr] = useState<PlanErr | null>(null);
  const [busy, setBusy] = useState(false);
  const [steps, setSteps] = useState<Step[]>([]);

  const connectFreighter = async () => {
    setStellarBusy(true);
    setStellarStatus(null);
    setStellarError(null);
    try {
      const access = await requestAccess();
      if (access.error) {
        setStellarError(
          `Freighter wallet unavailable or rejected (${access.error.message || String(access.error)}). Install Freighter and switch to Stellar Testnet.`
        );
        return;
      }
      if (!access.address) {
        setStellarError('Freighter did not return a public key. Unlock Freighter and retry.');
        return;
      }
      setStellarAddress(access.address);
      setStellarStatus(`Connected Freighter (Testnet): ${access.address.slice(0, 6)}...${access.address.slice(-4)}`);
    } catch (err) {
      setStellarError(
        `Freighter connection failed: ${err instanceof Error ? err.message : String(err)}. Install Freighter extension to sign Stellar Testnet transactions.`
      );
    } finally {
      setStellarBusy(false);
    }
  };

  const submitStellarCall = async (
    label: string,
    contractId: string,
    method: string,
    args: xdr.ScVal[]
  ): Promise<{ hash: string; returnValue: unknown }> => {
    if (!stellarAddress) throw new Error('Connect your Freighter wallet first.');
    const server = new rpc.Server(stellarRpcUrl);
    const account = await server.getAccount(stellarAddress);
    const rawTx = new TransactionBuilder(account, {
      fee: '100000',
      networkPassphrase: stellarPassphrase,
    })
      .addOperation(new Contract(contractId).call(method, ...args))
      .setTimeout(180)
      .build();

    setStellarStatus(`Simulating ${label} on Stellar Testnet RPC...`);
    const preparedTx = await server.prepareTransaction(rawTx);
    setStellarStatus(`Sign ${label} in Freighter...`);

    const signed = await signTransaction(preparedTx.toXDR(), {
      networkPassphrase: stellarPassphrase,
      address: stellarAddress,
    });
    if (signed.error || !signed.signedTxXdr) {
      throw new Error(signed.error?.message || `Signature rejected for ${label}`);
    }

    setStellarStatus(`Submitting ${label} to Stellar Testnet...`);
    const txToSend = TransactionBuilder.fromXDR(signed.signedTxXdr, stellarPassphrase);
    const sendRes = await server.sendTransaction(txToSend);
    if (sendRes.status === 'ERROR') {
      throw new Error(`${label} rejected by RPC. Ensure wallet is funded on Testnet.`);
    }

    setStellarTxHashes((prev) => [...prev, { label, hash: sendRes.hash }]);
    setStellarStatus(`Polling ledger confirmation for ${label} (${sendRes.hash.slice(0, 8)}...)`);

    const finalRes = await server.pollTransaction(sendRes.hash, { attempts: 15 });
    if (finalRes.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
      throw new Error(`${label} finished with status ${finalRes.status}`);
    }
    const returnValue =
      'returnValue' in finalRes && finalRes.returnValue
        ? scValToNative(finalRes.returnValue)
        : null;
    return { hash: sendRes.hash, returnValue };
  };

  const executeStellarOrder = async () => {
    if (!stellarAddress) {
      setStellarError('Connect your Freighter wallet first.');
      return;
    }
    if (!stellarBookId || !/^C[A-Z2-7]{55}$/.test(stellarBookId)) {
      setStellarError('ParallaxBook Testnet contract ID is not configured.');
      return;
    }

    const numericAmount = parseFloat(amount);
    const numericFloor = parseFloat(stellarMinFloor);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      setStellarError('Enter a valid positive amount.');
      return;
    }
    if (!Number.isFinite(numericFloor) || numericFloor <= 0) {
      setStellarError('Enter a valid positive share/price floor.');
      return;
    }

    setStellarBusy(true);
    setStellarError(null);
    setStellarTxHashes([]);
    setLastPlacedOrderId(null);

    try {
      const server = new rpc.Server(stellarRpcUrl);
      const latest = await server.getLatestLedger();
      const expLedger = latest.sequence + 10_000;
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 86400);

      if (stellarSide === 'BUY') {
        const payStroops = BigInt(Math.round(numericAmount * 10_000_000));
        const minSharesWad = BigInt(Math.round(numericFloor * 1e6)) * 1_000_000_000_000n;

        // Tx 1: Approve ParallaxBook to pull settlement USDC upon fill
        await submitStellarCall('1/2 USDC.approve', stellarUsdcId, 'approve', [
          new Address(stellarAddress).toScVal(),
          new Address(stellarBookId).toScVal(),
          nativeToScVal(payStroops, { type: 'i128' }),
          nativeToScVal(expLedger, { type: 'u32' }),
        ]);

        // Tx 2: Place non-custodial standing buy order
        const placed = await submitStellarCall('2/2 ParallaxBook.place_buy', stellarBookId, 'place_buy', [
          new Address(stellarAddress).toScVal(),
          nativeToScVal(ticker.toUpperCase(), { type: 'symbol' }),
          nativeToScVal(payStroops, { type: 'i128' }),
          nativeToScVal(minSharesWad, { type: 'i128' }),
          nativeToScVal(deadline, { type: 'u64' }),
          nativeToScVal(1, { type: 'u32' }),
        ]);

        const orderId = placed.returnValue != null ? BigInt(String(placed.returnValue)) : null;
        setLastPlacedOrderId(orderId);
        setStellarStatus(
          `Buy Order ${orderId !== null ? `#${orderId} ` : ''}confirmed on Stellar Testnet! Click "Fill & Send Stocks Out Now" below (or let the keeper fill it).`
        );
      } else {
        if (!liveWrapper?.tokenAddress) {
          throw new Error(`No registered Stellar Testnet wrapper found for ${ticker.toUpperCase()}.`);
        }
        const sharesWad = BigInt(Math.round(numericAmount * 1e6)) * 1_000_000_000_000n;
        const minUsdcPerShare = BigInt(Math.round(numericFloor * 10_000_000));
        const mult = liveWrapper.multiplier ?? 1.0;
        const approveTokens = BigInt(Math.ceil((numericAmount / mult) * 10_000_000)) + 10n;

        // Tx 1: Approve stock SAC to ParallaxBook
        await submitStellarCall(`1/2 ${liveWrapper.symbol}.approve`, liveWrapper.tokenAddress, 'approve', [
          new Address(stellarAddress).toScVal(),
          new Address(stellarBookId).toScVal(),
          nativeToScVal(approveTokens, { type: 'i128' }),
          nativeToScVal(expLedger, { type: 'u32' }),
        ]);

        // Tx 2: Place non-custodial standing sell order
        const placed = await submitStellarCall('2/2 ParallaxBook.place_sell', stellarBookId, 'place_sell', [
          new Address(stellarAddress).toScVal(),
          nativeToScVal(ticker.toUpperCase(), { type: 'symbol' }),
          nativeToScVal(sharesWad, { type: 'i128' }),
          nativeToScVal(minUsdcPerShare, { type: 'i128' }),
          nativeToScVal(deadline, { type: 'u64' }),
          nativeToScVal(1, { type: 'u32' }),
        ]);

        const orderId = placed.returnValue != null ? BigInt(String(placed.returnValue)) : null;
        setLastPlacedOrderId(orderId);
        setStellarStatus(
          `Sell Order ${orderId !== null ? `#${orderId} ` : ''}confirmed on Stellar Testnet! Click "Fill & Settle Now" below.`
        );
      }
    } catch (err) {
      setStellarError(explainSorobanError(err));
    } finally {
      setStellarBusy(false);
    }
  };

  const executeStellarFillNow = async () => {
    if (!stellarAddress || lastPlacedOrderId === null || !stellarRouterId) return;
    setStellarBusy(true);
    setStellarError(null);
    try {
      const routeBytes =
        stellarSide === 'SELL' && liveWrapper?.tokenAddress
          ? new Address(liveWrapper.tokenAddress).toScVal().toXDR()
          : Buffer.alloc(0);

      await submitStellarCall(
        `ParallaxBook.fill (#${lastPlacedOrderId})`,
        stellarBookId,
        'fill',
        [
          new Address(stellarAddress).toScVal(),
          nativeToScVal(lastPlacedOrderId, { type: 'u64' }),
          nativeToScVal(0, { type: 'u32' }),
          new Address(stellarRouterId).toScVal(),
          nativeToScVal(routeBytes, { type: 'bytes' }),
        ]
      );

      setStellarStatus(
        stellarSide === 'BUY'
          ? `Order #${lastPlacedOrderId} filled on-chain! Real ${liveWrapper?.symbol ?? ticker} stock tokens have been delivered to your wallet.`
          : `Sell Order #${lastPlacedOrderId} filled on-chain! Settlement USDC delivered to your wallet.`
      );
      setLastPlacedOrderId(null);
    } catch (err) {
      setStellarError(explainSorobanError(err));
    } finally {
      setStellarBusy(false);
    }
  };

  const wrongChain = isConnected && chainId !== bsc.id;
  const standingBlocked = (mode === 'standing-buy' || mode === 'standing-sell') && !bookDeployed;

  const getPlan = useCallback(async () => {
    if (!address) return;
    setBusy(true); setPlan(null); setPlanErr(null); setSteps([]);
    try {
      const body = mode === 'standing-sell'
        ? { intent: mode, ticker, shares: amount, floorUsdPerShare: floor, owner: address }
        : { intent: mode, ticker, usd: amount, owner: address, toleranceBps: tol };
      const r = await fetch('/api/plan', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const j = (await r.json()) as Plan | PlanErr;
      if (j.ok) { setPlan(j); setSteps(j.calls.map((c) => ({ label: c.label, state: 'idle' as const }))); } else setPlanErr(j);
    } catch (e) {
      setPlanErr({ ok: false, code: 'UNREACHABLE', message: e instanceof Error ? e.message : 'The planner is unreachable.' });
    } finally { setBusy(false); }
  }, [address, amount, floor, mode, ticker, tol]);

  const run = useCallback(async () => {
    if (!plan || !address || !pc) return;
    const set = (i: number, patch: Partial<Step>) => setSteps((s) => s.map((x, j) => (j === i ? { ...x, ...patch } : x)));
    for (let i = 0; i < plan.calls.length; i++) {
      const c = plan.calls[i]!;
      set(i, { state: 'simulating' });
      try {
        await pc.call({ account: address, to: c.to, data: c.data });
      } catch (e) {
        const data = (e as { data?: `0x${string}`; cause?: { data?: `0x${string}` } }).data ?? (e as { cause?: { data?: `0x${string}` } }).cause?.data;
        set(i, { state: 'failed', message: explainRevert(data, 'The pre-flight simulation failed, so nothing was sent.') });
        return;
      }
      set(i, { state: 'signing' });
      try {
        const hash = await sendTransactionAsync({ to: c.to, data: c.data, chainId: bsc.id });
        set(i, { state: 'pending', hash });
        const rc = await pc.waitForTransactionReceipt({ hash });
        if (rc.status !== 'success') { set(i, { state: 'failed', hash, message: 'The transaction reverted on-chain.' }); return; }
        set(i, { state: 'done', hash });
      } catch (e) {
        set(i, { state: 'failed', message: e instanceof Error ? e.message.split('\n')[0] : 'Rejected in wallet.' });
        return;
      }
    }
  }, [plan, address, pc, sendTransactionAsync]);

  const mine = { instant: mode === 'instant-buy', standingBuy: mode === 'standing-buy', sell: mode === 'standing-sell' };

  return (
    <section aria-labelledby="trade" className="rounded-[var(--radius-card)] border border-rule bg-paper-3 p-5 shadow-[var(--shadow-lift)]">
      <div className="flex items-center justify-between mb-3 border-b border-rule pb-3">
        <span className="text-xs font-semibold uppercase tracking-wider text-graphite">Network</span>
        <div className="flex rounded-lg bg-paper-2 p-0.5 text-xs">
          <button
            onClick={() => setNetwork('stellar')}
            className={`rounded-md px-3 py-1 font-medium transition ${
              network === 'stellar' ? 'bg-[#7D00FF] text-white shadow-sm' : 'text-graphite hover:text-ink'
            }`}
          >
            Stellar Soroban
          </button>
          <button
            onClick={() => setNetwork('evm')}
            className={`rounded-md px-3 py-1 font-medium transition ${
              network === 'evm' ? 'bg-ink text-paper shadow-sm' : 'text-graphite hover:text-ink'
            }`}
          >
            Multi-Chain
          </button>
        </div>
      </div>

      <div className="flex items-center justify-between">
        <h2 id="trade" className="font-display text-xl font-semibold">Get shares</h2>
        {network === 'stellar' && (
          <span className="rounded-full bg-[#7D00FF]/15 px-2.5 py-0.5 text-xs font-medium text-[#7D00FF]">
            Circle USDC (SAC)
          </span>
        )}
      </div>

      {network === 'stellar' ? (
        <div className="mt-4 space-y-4">
          <div className="rounded-[14px] bg-paper p-3 text-xs space-y-1.5 border border-rule">
            <div className="flex justify-between">
              <span className="text-graphite">Stellar Orderbook (Testnet MVP):</span>
              <span className="font-mono text-[11px] text-[#7D00FF]">
                {stellarBookId ? `${stellarBookId.slice(0, 8)}...${stellarBookId.slice(-6)}` : 'Unconfigured'}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-graphite">Settlement Asset:</span>
              <span className="font-mono text-[11px]">USDC (Stroop 7 Decimals)</span>
            </div>
            <div className="flex justify-between">
              <span className="text-graphite">Share Floor Precision:</span>
              <span className="font-mono text-[11px]">WAD (18 Decimals Normalized)</span>
            </div>
            <div className="flex justify-between">
              <span className="text-graphite">Live SEP-40 Multiplier:</span>
              <span className="font-mono text-[11px] text-net">
                {liveWrapper?.multiplier != null ? `${liveWrapper.multiplier.toFixed(4)}x shares/token` : 'Loading…'}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-graphite">Router Quote / Inventory:</span>
              <span className="font-mono text-[11px]">
                {liveWrapper?.priceUsd != null
                  ? `$${liveWrapper.priceUsd.toFixed(2)} (${liveWrapper.routerInventoryTokens?.toLocaleString() ?? 0} ${liveWrapper.symbol})`
                  : 'Unpriced on Testnet'}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-1 rounded-[12px] bg-paper-2 p-1 text-xs font-medium">
            <button
              type="button"
              onClick={() => { setStellarSide('BUY'); setStellarMinFloor('0.50'); setLastPlacedOrderId(null); }}
              className={`rounded-[9px] py-2 transition ${stellarSide === 'BUY' ? 'bg-[#7D00FF] text-white' : 'text-graphite hover:text-ink'}`}
            >
              Standing Buy (Receive Stocks)
            </button>
            <button
              type="button"
              onClick={() => { setStellarSide('SELL'); setStellarMinFloor('100'); setLastPlacedOrderId(null); }}
              className={`rounded-[9px] py-2 transition ${stellarSide === 'SELL' ? 'bg-ink text-paper' : 'text-graphite hover:text-ink'}`}
            >
              Standing Sell (Receive USDC)
            </button>
          </div>

          <label className="block text-sm text-graphite" htmlFor="stellarAmt">
            {stellarSide === 'BUY' ? 'Spend (Testnet pUSDC)' : `Shares to Sell (${ticker})`}
          </label>
          <input
            id="stellarAmt"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))}
            className="num w-full rounded-[14px] border border-rule bg-paper px-4 py-3 text-2xl font-display"
          />

          <label className="block text-sm text-graphite" htmlFor="stellarFloor">
            {stellarSide === 'BUY' ? `Minimum Real Shares Floor (${ticker} WAD)` : 'Minimum pUSDC per Share'}
          </label>
          <input
            id="stellarFloor"
            inputMode="decimal"
            value={stellarMinFloor}
            onChange={(e) => setStellarMinFloor(e.target.value.replace(/[^0-9.]/g, ''))}
            className="num w-full rounded-[14px] border border-rule bg-paper px-4 py-2.5 text-lg font-mono"
          />

          {!stellarAddress ? (
            <button
              onClick={connectFreighter}
              disabled={stellarBusy}
              className="flex w-full items-center justify-center gap-2 rounded-[14px] bg-[#7D00FF] py-3 font-medium text-white transition hover:bg-[#6800D6]"
            >
              {stellarBusy ? <Loader2 className="size-4 animate-spin" /> : null} Connect Freighter (Stellar Testnet)
            </button>
          ) : (
            <div className="space-y-2">
              <button
                onClick={executeStellarOrder}
                disabled={stellarBusy || !amount || !stellarMinFloor}
                className="flex w-full items-center justify-center gap-2 rounded-[14px] bg-[#7D00FF] py-3 font-medium text-white transition hover:bg-[#6800D6] disabled:opacity-50"
              >
                {stellarBusy ? <Loader2 className="size-4 animate-spin" /> : <ShieldCheck className="size-4" />}
                {stellarSide === 'BUY' ? '1. Approve pUSDC & Place Buy Order' : `1. Approve ${ticker} & Place Sell Order`}
              </button>

              {lastPlacedOrderId !== null && stellarRouterId && (
                <button
                  onClick={executeStellarFillNow}
                  disabled={stellarBusy}
                  className="flex w-full items-center justify-center gap-2 rounded-[14px] bg-net py-3 font-medium text-white transition hover:opacity-90 disabled:opacity-50"
                >
                  {stellarBusy ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
                  {stellarSide === 'BUY'
                    ? `2. Fill Order #${lastPlacedOrderId} & Send Stocks Out`
                    : `2. Fill Sell Order #${lastPlacedOrderId} & Receive pUSDC`}
                </button>
              )}

              <button
                onClick={async () => {
                  if (!stellarAddress) return;
                  setStellarBusy(true);
                  setStellarError(null);
                  try {
                    const res = await fetch('/api/testnet/faucet', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ address: stellarAddress }),
                    });
                    const j = (await res.json()) as {
                      ok?: boolean;
                      xlmFunded?: boolean;
                      usdcMinted?: boolean;
                      note?: string;
                      error?: string;
                    };
                    if (!res.ok) throw new Error(j.error || 'Faucet error');
                    setStellarStatus(
                      j.usdcMinted
                        ? `Funded ${stellarAddress.slice(0, 6)}...${stellarAddress.slice(-4)} with Testnet XLM + 1,000 pUSDC.`
                        : j.note || 'Testnet Friendbot XLM requested.'
                    );
                  } catch (err) {
                    setStellarError(explainSorobanError(err));
                  } finally {
                    setStellarBusy(false);
                  }
                }}
                disabled={stellarBusy}
                className="flex w-full items-center justify-center gap-2 rounded-[14px] border border-[#7D00FF]/30 bg-[#7D00FF]/10 py-2.5 text-xs font-medium text-[#7D00FF] hover:bg-[#7D00FF]/20"
              >
                ⚡ Fund Testnet Wallet (XLM + pUSDC Faucet)
              </button>
            </div>
          )}

          {stellarError && (
            <p className="rounded-[12px] border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-600">
              {stellarError}
            </p>
          )}
          {stellarTxHashes.length > 0 && (
            <ul className="space-y-1">
              {stellarTxHashes.map((tx) => (
                <li key={tx.hash}>
                  <a
                    href={`https://stellar.expert/explorer/testnet/tx/${tx.hash}`}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center gap-1.5 font-mono text-xs text-[#7D00FF] underline"
                  >
                    {tx.label}: {tx.hash.slice(0, 10)}… <ExternalLink className="size-3.5" />
                  </a>
                </li>
              ))}
            </ul>
          )}

          {stellarStatus && (
            <p className="rounded-[12px] bg-paper-2 p-2.5 text-xs font-mono text-graphite border border-rule">
              {stellarStatus}
            </p>
          )}

          <div className="rounded-[12px] bg-paper-2 p-3 text-[11px] text-graphite leading-relaxed border border-rule/50">
            <strong>Non-Custodial Architecture:</strong> Parallax settles limit orders through immutable Soroban smart contracts. Asset custody and KYC compliance remain strictly with regulated Stellar Anchors and token issuers (SEP-24 / SEP-38).
          </div>
        </div>
      ) : (
        <>
          <div role="tablist" aria-label="Order type" className="mt-3 grid grid-cols-3 gap-1 rounded-[14px] bg-paper-2 p-1 text-sm">
        {([['instant-buy', 'Buy now'], ['standing-buy', 'Standing buy'], ['standing-sell', 'Standing sell']] as [Mode, string][]).map(([m, l]) => (
          <button key={m} role="tab" aria-selected={mode === m} onClick={() => { setMode(m); setPlan(null); setPlanErr(null); setSteps([]); }} className={`rounded-[10px] px-2 py-2 transition ${mode === m ? 'bg-ink text-paper' : 'hover:bg-paper-3'}`}>{l}</button>
        ))}
      </div>

      <label className="mt-4 block text-sm text-graphite" htmlFor="amt">{mine.sell ? 'Shares to sell' : 'Spend (USDT)'}</label>
      <input id="amt" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))} className="num mt-1 w-full rounded-[14px] border border-rule bg-paper px-4 py-3 text-2xl font-display" />

      {mine.sell ? (
        <>
          <label className="mt-4 block text-sm text-graphite" htmlFor="floor">Lowest price per share you accept (USDT)</label>
          <input id="floor" inputMode="decimal" value={floor} onChange={(e) => setFloor(e.target.value.replace(/[^0-9.]/g, ''))} className="num mt-1 w-full rounded-[14px] border border-rule bg-paper px-4 py-3 text-lg" />
        </>
      ) : (
        <fieldset className="mt-4">
          <legend className="text-sm text-graphite">Never pay more than this over the real price</legend>
          <div className="mt-1 flex gap-2">
            {[25, 50, 100, 200].map((t) => (
              <button key={t} onClick={() => setTol(t)} aria-pressed={tol === t} className={`rounded-full px-3 py-1.5 text-sm ${tol === t ? 'bg-ink text-paper' : 'bg-paper-2'}`}>{(t / 100).toFixed(2)}%</button>
            ))}
          </div>
        </fieldset>
      )}

      {!isConnected ? (
        <div className="mt-5"><ConnectButton label="Connect wallet to continue" /></div>
      ) : wrongChain ? (
        <button onClick={() => switchChain({ chainId: bsc.id })} className="mt-5 w-full rounded-[14px] bg-gross py-3 font-medium text-white">Switch to BNB Chain to continue</button>
      ) : standingBlocked ? (
        <p className="mt-5 rounded-[14px] bg-paper-2 p-3 text-sm">Standing orders go live as soon as the ParallaxBook contract address is set. Buy now works today.</p>
      ) : (
        <button onClick={getPlan} disabled={busy || !amount || (mine.sell && !floor)} className="mt-5 flex w-full items-center justify-center gap-2 rounded-[14px] bg-ink py-3 font-medium text-paper disabled:opacity-50">
          {busy ? <Loader2 className="size-4 animate-spin" /> : null} Plan it
        </button>
      )}

      {planErr && <p role="alert" className="mt-4 rounded-[14px] bg-gross/10 p-3 text-sm"><strong>{planErr.code.replace(/_/g, ' ').toLowerCase()}.</strong> {planErr.message}</p>}

      {plan && (
        <div className="mt-5 space-y-4" aria-live="polite">
          <div className="rounded-[14px] bg-paper p-4">
            <p className="font-medium">{plan.wrapper ? `${plan.wrapper.symbol} gives you the most shares` : 'Cancel order'}</p>
            <ul className="mt-2 space-y-1 text-sm text-graphite">{plan.why.map((w) => <li key={w}>{w}</li>)}</ul>
            {plan.minShares && <p className="mt-3 text-sm"><ShieldCheck className="mr-1 inline size-4 text-net" />Floor you sign: <span className="num font-medium">{dec(plan.minShares, 4)} shares</span></p>}
            {plan.decomposition && (
              <dl className="mt-3 grid grid-cols-3 gap-2 text-center text-xs">
                <div className="rounded-[10px] bg-gross/15 p-2"><dt>Gross</dt><dd className="num text-base font-medium">{bps(plan.decomposition.grossBps)}</dd></div>
                <div className="rounded-[10px] bg-unit/15 p-2"><dt>Unit</dt><dd className="num text-base font-medium">{bps(plan.decomposition.unitBps)}</dd></div>
                <div className="rounded-[10px] bg-net/15 p-2"><dt>Net</dt><dd className="num text-base font-medium">{bps(plan.decomposition.netBps)}</dd></div>
              </dl>
            )}
            <p className="mt-2 text-xs text-graphite">{plan.session.referenceNote} {plan.decomposition ? `Paying ${fmtUsd(plan.decomposition.usdPerShare)} per share.` : ''}</p>
          </div>
          <ol className="space-y-2">
            {plan.calls.map((c, i) => (
              <li key={c.label} className="rounded-[14px] border border-rule p-3 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium">{i + 1}. {c.label}</span>
                  <StepBadge s={steps[i]} />
                </div>
                <code className="mt-1 block break-words font-mono text-[11px] text-graphite">{c.decoded}</code>
                {steps[i]?.message && <p role="alert" className="mt-1 text-gross">{steps[i]?.message}</p>}
                {steps[i]?.hash && <a className="mt-1 inline-block font-mono text-xs underline" href={bscscan('tx', steps[i]!.hash!)} target="_blank" rel="noreferrer">BscScan</a>}
              </li>
            ))}
          </ol>
          <button onClick={run} disabled={steps.some((s) => ['simulating', 'signing', 'pending'].includes(s.state)) || steps.every((s) => s.state === 'done')} className="w-full rounded-[14px] bg-net py-3 font-medium text-white disabled:opacity-50">
            Simulate, then sign in your wallet
          </button>
        </div>
      )}
      </>
      )}
    </section>
  );
}

function StepBadge({ s }: { s?: Step }) {
  if (!s || s.state === 'idle') return <span className="font-mono text-xs text-graphite">ready</span>;
  if (s.state === 'done') return <span className="flex items-center gap-1 font-mono text-xs text-net"><Check className="size-3" />confirmed</span>;
  if (s.state === 'failed') return <span className="font-mono text-xs text-gross">failed</span>;
  return <span className="flex items-center gap-1 font-mono text-xs"><Loader2 className="size-3 animate-spin" />{s.state}</span>;
}
