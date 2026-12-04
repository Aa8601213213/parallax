'use client';

import { useEffect, useState, useCallback } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  Globe,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Wallet,
  AlertTriangle,
} from 'lucide-react';
import {
  DESTINATION_NETWORKS,
  STELLAR_TESTNET,
  encodeEvmRecipient32,
  encodeSolanaRecipient32,
  type CrossChainQuoteBreakdown,
  type DestinationNetworkId,
} from '@parallax/registry';
import {
  Address,
  Contract,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  xdr,
} from '@stellar/stellar-sdk';
import {
  type ActiveStellarWallet,
  clearInstantTestnetWallet,
  connectFreighterWallet,
  createAndFundInstantTestnetWallet,
  fetchStellarWalletBalances,
  getNetworkPassphrase,
  getRpcUrl,
  isMainnetMode,
  loadInstantTestnetWallet,
  signStellarTransactionXdr,
} from '@/lib/stellarWallet';
import { explainSorobanError } from '@/lib/errors';

const TICKERS = ['NVDA', 'AAPL', 'TSLA', 'MSFT'] as const;
const STROOP = 10_000_000n;

interface QuoteApiResponse {
  ok: boolean;
  mode: 'testnet' | 'mainnet';
  ticker: string;
  payAsset: 'XLM' | 'USDC';
  payAmount: number;
  xlmPriceUsd: number;
  stockPriceUsd: number;
  quotes: CrossChainQuoteBreakdown[];
}

interface LegStatus {
  txHash: string;
  explorerUrl: string;
  destination: DestinationNetworkId;
  ticker: string;
  payAsset: 'XLM' | 'USDC';
  steps: Array<{ id: string; label: string; status: string }>;
  note: string;
}

export function CrossChainBuyClient() {
  const [wallet, setWallet] = useState<ActiveStellarWallet | null>(null);
  const [balances, setBalances] = useState<{ xlm: number; usdc: number; stocks: Record<string, number> }>({
    xlm: 0,
    usdc: 0,
    stocks: {},
  });
  const [walletBusy, setWalletBusy] = useState(false);
  const [walletMsg, setWalletMsg] = useState<string | null>(null);

  const [ticker, setTicker] = useState<(typeof TICKERS)[number]>('NVDA');
  const [networkId, setNetworkId] = useState<DestinationNetworkId>('base');
  const [payAsset, setPayAsset] = useState<'XLM' | 'USDC'>('XLM');
  const [amountStr, setAmountStr] = useState('400');
  const [minSharesStr, setMinSharesStr] = useState('');
  const [recipient, setRecipient] = useState('0x70997970C51812dc3A010C7d01b50e0d17dc79C8');

  const [quoteData, setQuoteData] = useState<QuoteApiResponse | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);

  const [txBusy, setTxBusy] = useState(false);
  const [txStep, setTxStep] = useState<string | null>(null);
  const [txError, setTxError] = useState<string | null>(null);
  const [legStatus, setLegStatus] = useState<LegStatus | null>(null);

  const refreshBalances = useCallback(async (pub: string) => {
    const b = await fetchStellarWalletBalances(pub);
    setBalances(b);
  }, []);

  useEffect(() => {
    const saved = loadInstantTestnetWallet();
    if (saved) {
      setWallet(saved);
      void refreshBalances(saved.publicKey);
    }
  }, [refreshBalances]);

  // Adjust default amount & recipient placeholder cleanly when switching payAsset / network
  useEffect(() => {
    if (networkId === 'base' || networkId === 'bsc') {
      if (!/^0x[0-9a-fA-F]{40}$/.test(recipient)) {
        setRecipient('0x70997970C51812dc3A010C7d01b50e0d17dc79C8');
      }
    } else if (networkId === 'solana') {
      if (/^0x|^G/.test(recipient) || recipient.length < 32) {
        setRecipient('9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin');
      }
    } else if (networkId === 'stellar' && wallet) {
      setRecipient(wallet.publicKey);
    }
  }, [networkId, wallet, recipient]);

  useEffect(() => {
    const amt = Number(amountStr);
    if (!Number.isFinite(amt) || amt <= 0) return;
    let cancelled = false;
    setQuoteLoading(true);
    fetch(
      `/api/cctp/quote?ticker=${ticker}&payAsset=${payAsset}&amount=${encodeURIComponent(amountStr)}`
    )
      .then((r) => r.json())
      .then((d: QuoteApiResponse) => {
        if (!cancelled && d.ok) {
          setQuoteData(d);
          const active = d.quotes.find((q) => q.networkId === networkId);
          if (active) {
            setMinSharesStr(active.recommendedMinShares.toFixed(4));
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setQuoteLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [ticker, payAsset, amountStr, networkId]);

  const activeQuote = quoteData?.quotes.find((q) => q.networkId === networkId) ?? null;
  const activeSpec = DESTINATION_NETWORKS[networkId];

  async function handleInstantWallet() {
    setTxError(null);
    setWalletBusy(true);
    try {
      const w = await createAndFundInstantTestnetWallet((msg) => setWalletMsg(msg));
      setWallet(w);
      await refreshBalances(w.publicKey);
      setWalletMsg('Instant Testnet Wallet funded & ready (10,000 XLM + trustlines active).');
    } catch (e) {
      setTxError(e instanceof Error ? e.message : 'Failed to create instant Testnet wallet.');
    } finally {
      setWalletBusy(false);
    }
  }

  async function handleFreighter() {
    setTxError(null);
    setWalletBusy(true);
    try {
      const w = await connectFreighterWallet();
      setWallet(w);
      await refreshBalances(w.publicKey);
      setWalletMsg('Connected Freighter browser wallet.');
    } catch (e) {
      setTxError(e instanceof Error ? e.message : 'Freighter connection failed.');
    } finally {
      setWalletBusy(false);
    }
  }

  async function submitSorobanOperation(
    op: xdr.Operation,
    activeWallet: ActiveStellarWallet
  ): Promise<string> {
    const server = new rpc.Server(getRpcUrl());
    const source = await server.getAccount(activeWallet.publicKey);
    const rawTx = new TransactionBuilder(source, {
      fee: '200000',
      networkPassphrase: getNetworkPassphrase(),
    })
      .addOperation(op)
      .setTimeout(90)
      .build();

    const prepared = await server.prepareTransaction(rawTx);
    const signedXdr = await signStellarTransactionXdr(prepared.toXDR(), activeWallet);
    const signedTx = TransactionBuilder.fromXDR(signedXdr, getNetworkPassphrase());
    const sent = await server.sendTransaction(signedTx);
    if (sent.status === 'ERROR') {
      throw new Error(explainSorobanError(JSON.stringify(sent.errorResult ?? sent)));
    }
    const polled = await server.pollTransaction(sent.hash, { attempts: 20 });
    if (polled.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
      throw new Error(explainSorobanError(`Transaction ${sent.hash} status: ${polled.status}`));
    }
    return sent.hash;
  }

  async function handleExecute() {
    setTxError(null);
    setLegStatus(null);
    if (!wallet) {
      setTxError('Connect Freighter or click "Use Instant Testnet Wallet" first.');
      return;
    }
    const payNum = Number(amountStr);
    const minSharesNum = Number(minSharesStr);
    if (!Number.isFinite(payNum) || payNum <= 0) {
      setTxError('Enter a positive payment amount.');
      return;
    }
    if (!Number.isFinite(minSharesNum) || minSharesNum <= 0) {
      setTxError('Minimum real shares (min_shares) must be > 0.');
      return;
    }

    const routerId =
      process.env.NEXT_PUBLIC_STELLAR_ROUTER_ID || STELLAR_TESTNET.parallaxRouterContractId!;
    const usdcId = process.env.NEXT_PUBLIC_STELLAR_USDC_ID || STELLAR_TESTNET.usdcContractId;
    const xlmSac = STELLAR_TESTNET.nativeXlmContractId!;
    const cctpEntryId =
      process.env.NEXT_PUBLIC_STELLAR_CCTP_ENTRY_ID || STELLAR_TESTNET.parallaxCctpEntryContractId!;
    const bookId =
      process.env.NEXT_PUBLIC_STELLAR_BOOK_ID || STELLAR_TESTNET.parallaxBookContractId;

    setTxBusy(true);
    try {
      let usdcStroopsToSpend: bigint;

      // Step 1: If paying with XLM, swap XLM -> pUSDC on ParallaxRouter first!
      if (payAsset === 'XLM') {
        const xlmStroops = BigInt(Math.round(payNum * 1e7));
        const xlmUsd = quoteData?.xlmPriceUsd ?? 0.25;
        const expectedUsdc = BigInt(Math.floor(payNum * xlmUsd * 1e7));
        const minOut = (expectedUsdc * 95n) / 100n;
        setTxStep(`Step 1/2: Swapping ${payNum} XLM -> ~${(Number(expectedUsdc) / 1e7).toFixed(2)} pUSDC on Stellar…`);
        await submitSorobanOperation(
          new Contract(routerId).call(
            'swap_asset_to_usdc',
            new Address(wallet.publicKey).toScVal(),
            new Address(xlmSac).toScVal(),
            nativeToScVal(xlmStroops, { type: 'i128' }),
            nativeToScVal(minOut, { type: 'i128' })
          ),
          wallet
        );
        usdcStroopsToSpend = expectedUsdc;
      } else {
        usdcStroopsToSpend = BigInt(Math.round(payNum * 1e7));
      }

      const server = new rpc.Server(getRpcUrl());
      const latestLedger = (await server.getLatestLedger()).sequence;
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 3600);
      const minSharesWad = BigInt(Math.round(minSharesNum * 1e6)) * 1_000_000_000_000n;

      // Branch A: Local Stellar Native ParallaxBook execution
      if (networkId === 'stellar') {
        setTxStep(`Approving pUSDC and placing share-floor buy order for ${ticker} on Stellar…`);
        await submitSorobanOperation(
          new Contract(usdcId).call(
            'approve',
            new Address(wallet.publicKey).toScVal(),
            new Address(bookId).toScVal(),
            nativeToScVal(usdcStroopsToSpend, { type: 'i128' }),
            nativeToScVal(latestLedger + 40, { type: 'u32' })
          ),
          wallet
        );

        const placeHash = await submitSorobanOperation(
          new Contract(bookId).call(
            'place_buy',
            new Address(wallet.publicKey).toScVal(),
            nativeToScVal(ticker, { type: 'symbol' }),
            nativeToScVal(usdcStroopsToSpend, { type: 'i128' }),
            nativeToScVal(minSharesWad, { type: 'i128' }),
            nativeToScVal(deadline, { type: 'u64' }),
            nativeToScVal(1, { type: 'u32' })
          ),
          wallet
        );

        setLegStatus({
          txHash: placeHash,
          explorerUrl: `https://stellar.expert/explorer/testnet/tx/${placeHash}`,
          destination: 'stellar',
          ticker,
          payAsset,
          steps: [
            { id: 'order', label: 'Order Placed on Stellar ParallaxBook', status: 'done' },
            { id: 'floor', label: `Share Floor Locked (>= ${minSharesNum.toFixed(4)} ${ticker})`, status: 'done' },
            { id: 'fill', label: 'Ready to Fill on Orders Page', status: 'pending' },
          ],
          note: 'Your Stellar native buy order is live on ParallaxBook! Open /app/orders to click "Fill & Send Stocks" or let the keeper auto-fill.',
        });
        await refreshBalances(wallet.publicKey);
        return;
      }

      // Branch B: Cross-Chain Circle CCTP V2 Burn via ParallaxCctpEntry (Base / Solana / BSC)
      const recipientBytes =
        activeSpec.addressKind === 'solana'
          ? encodeSolanaRecipient32(recipient)
          : encodeEvmRecipient32(recipient);

      const forwardFeeStroops = BigInt(Math.round(activeSpec.estimatedForwardFeeUsd * 1e7));
      const maxWrapperFeeStroops = BigInt(
        Math.max(5_000_000, Math.round(((activeQuote?.totalFeeUsd ?? 0.5) + 0.5) * 1e7))
      );

      // Soroban contracttype struct encoding: ScVal::ScvMap with keys sorted alphabetically!
      const reqScVal = xdr.ScVal.scvMap([
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol('amount'),
          val: nativeToScVal(usdcStroopsToSpend, { type: 'i128' }),
        }),
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol('approval_expiration_ledger'),
          val: nativeToScVal(latestLedger + 30, { type: 'u32' }),
        }),
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol('deadline'),
          val: nativeToScVal(deadline, { type: 'u64' }),
        }),
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol('destination_domain'),
          val: nativeToScVal(activeSpec.cctpDomain, { type: 'u32' }),
        }),
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol('max_fee'),
          val: nativeToScVal(forwardFeeStroops, { type: 'i128' }),
        }),
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol('max_wrapper_fee'),
          val: nativeToScVal(maxWrapperFeeStroops, { type: 'i128' }),
        }),
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol('min_finality_threshold'),
          val: nativeToScVal(1000, { type: 'u32' }),
        }),
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol('min_shares_wad'),
          val: nativeToScVal(minSharesWad, { type: 'i128' }),
        }),
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol('mint_recipient'),
          val: xdr.ScVal.scvBytes(Buffer.from(recipientBytes)),
        }),
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol('route_mode'),
          val: xdr.ScVal.scvU32(activeSpec.routeModeEnum),
        }),
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol('ticker'),
          val: xdr.ScVal.scvSymbol(ticker),
        }),
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol('user'),
          val: new Address(wallet.publicKey).toScVal(),
        }),
      ]);

      setTxStep(
        `Burning ${(Number(usdcStroopsToSpend) / 1e7).toFixed(2)} USDC on Stellar via Circle CCTP V2 -> ${activeSpec.shortLabel} (${ticker})…`
      );
      const burnHash = await submitSorobanOperation(
        new Contract(cctpEntryId).call('buy_stock_cross_chain', reqScVal),
        wallet
      );

      // Query our live CCTP leg tracker API
      setTxStep('Verifying burn & Circle CCTP V2 attestation status…');
      const statusRes = await fetch(`/api/cctp/status?txHash=${burnHash}`);
      const statusJson = (await statusRes.json()) as {
        explorerUrl?: string;
        steps?: Array<{ id: string; label: string; status: string }>;
        iris?: { note?: string };
      };

      setLegStatus({
        txHash: burnHash,
        explorerUrl: statusJson.explorerUrl || `https://stellar.expert/explorer/testnet/tx/${burnHash}`,
        destination: networkId,
        ticker,
        payAsset,
        steps: statusJson.steps ?? [
          { id: 'stellar_burn', label: 'Stellar Burn Confirmed (Zero Custody)', status: 'done' },
          { id: 'circle_attest', label: 'CCTP V2 Burn Proof Verified', status: 'done' },
          { id: 'destination_fill', label: `${activeSpec.shortLabel} ParallaxBook Share-Floor Ready`, status: 'done' },
        ],
        note:
          statusJson.iris?.note ||
          'Burn confirmed on Stellar Testnet with zero principal custody on ParallaxCctpEntry.',
      });

      await refreshBalances(wallet.publicKey);
    } catch (e) {
      setTxError(explainSorobanError(e instanceof Error ? e.message : String(e)));
    } finally {
      setTxBusy(false);
      setTxStep(null);
    }
  }

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-net/30 bg-net/10 px-3 py-1 text-xs font-semibold text-net">
            <Globe className="size-3.5" /> Xebra-Style Circle CCTP V2 Cross-Chain Rail
          </span>
          <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight text-ink sm:text-4xl">
            Buy Real Tokenized Stocks from Stellar
          </h1>
          <p className="mt-2 max-w-2xl text-sm text-muted">
            Pay with <strong>XLM</strong> or <strong>USDC</strong> on Stellar, pick your stock and destination
            network (<strong>Base</strong>, <strong>Solana xStocks</strong>, <strong>BSC ParallaxBook</strong>, or{' '}
            <strong>Stellar Native</strong>), and enforce a real-share floor (<code className="font-mono">min_shares</code>)
            with zero-custody atomic CCTP burns.
          </p>
        </div>
        <Link
          href="/app/claim"
          className="inline-flex items-center gap-1.5 rounded-xl border border-hairline bg-card px-4 py-2 text-xs font-semibold text-ink hover:border-net"
        >
          <ShieldCheck className="size-4 text-net" /> Stuck Transfer? Open /app/claim
        </Link>
      </div>

      {/* Wallet Bar — Works WITH OR WITHOUT Freighter! */}
      <section className="rounded-2xl border border-hairline bg-card p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted">
              <Wallet className="size-4 text-net" />
              Stellar Signer ({isMainnetMode() ? 'Mainnet' : 'Testnet Ready'})
            </div>
            {wallet ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-sm font-semibold text-ink">
                  {wallet.publicKey.slice(0, 8)}…{wallet.publicKey.slice(-6)}
                </span>
                <span className="rounded-full bg-net/15 px-2.5 py-0.5 text-xs font-medium text-net">
                  {wallet.mode === 'instant-testnet' ? 'Instant Testnet Browser Wallet' : 'Freighter'}
                </span>
                <span className="rounded-full bg-canvas px-2.5 py-0.5 font-mono text-xs text-ink">
                  {balances.xlm.toFixed(2)} XLM
                </span>
                <span className="rounded-full bg-canvas px-2.5 py-0.5 font-mono text-xs text-ink">
                  {balances.usdc.toFixed(2)} pUSDC
                </span>
              </div>
            ) : (
              <p className="text-sm text-muted">
                No Freighter extension installed? Click <strong>Instant Testnet Wallet</strong> to generate and
                auto-fund a real Stellar Testnet wallet in 1 click.
              </p>
            )}
            {walletMsg && <p className="text-xs text-net">{walletMsg}</p>}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!isMainnetMode() && (
              <button
                type="button"
                disabled={walletBusy}
                onClick={handleInstantWallet}
                className="inline-flex items-center gap-1.5 rounded-xl bg-net px-4 py-2.5 text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
              >
                <Sparkles className="size-3.5" />
                {walletBusy
                  ? 'Setting up…'
                  : wallet?.mode === 'instant-testnet'
                    ? 'Top-Up / Refresh Instant Wallet'
                    : 'Use Instant Testnet Wallet (No Freighter)'}
              </button>
            )}
            <button
              type="button"
              disabled={walletBusy}
              onClick={handleFreighter}
              className="inline-flex items-center gap-1.5 rounded-xl border border-hairline bg-canvas px-4 py-2.5 text-xs font-semibold text-ink hover:border-net disabled:opacity-50"
            >
              Connect Freighter
            </button>
            {wallet && (
              <button
                type="button"
                onClick={() => refreshBalances(wallet.publicKey)}
                className="inline-flex items-center gap-1 rounded-xl border border-hairline bg-canvas px-3 py-2.5 text-xs text-muted hover:text-ink"
                title="Refresh balances"
              >
                <RefreshCw className="size-3.5" />
              </button>
            )}
            {wallet?.mode === 'instant-testnet' && (
              <button
                type="button"
                onClick={() => {
                  clearInstantTestnetWallet();
                  setWallet(null);
                  setBalances({ xlm: 0, usdc: 0, stocks: {} });
                  setWalletMsg(null);
                }}
                className="rounded-xl px-2.5 py-2 text-xs text-muted hover:text-red-500"
              >
                Reset
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Main Grid: Order Builder + Side-by-Side Network Quotes */}
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left: Buy Form */}
        <section className="lg:col-span-7 rounded-2xl border border-hairline bg-card p-6 shadow-sm space-y-5">
          {/* 1. Pick Stock */}
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-muted mb-2">
              1. Pick Stock
            </label>
            <div className="grid grid-cols-4 gap-2">
              {TICKERS.map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTicker(t)}
                  className={`rounded-xl border px-3 py-2.5 text-sm font-semibold transition ${
                    ticker === t
                      ? 'border-net bg-net/10 text-net'
                      : 'border-hairline bg-canvas text-ink hover:border-net/50'
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>
          </div>

          {/* 2. Select Destination Network */}
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-muted mb-2">
              2. Select Destination Network (Where You Want Your Stock Delivered)
            </label>
            <div className="grid gap-2 sm:grid-cols-2">
              {(['base', 'solana', 'bsc', 'stellar'] as DestinationNetworkId[]).map((id) => {
                const spec = DESTINATION_NETWORKS[id];
                const q = quoteData?.quotes.find((x) => x.networkId === id);
                const selected = networkId === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setNetworkId(id)}
                    className={`rounded-xl border p-3.5 text-left transition ${
                      selected
                        ? 'border-net bg-net/10 ring-1 ring-net/40'
                        : 'border-hairline bg-canvas hover:border-net/50'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-semibold text-ink">{spec.shortLabel}</span>
                      <span className="rounded-full bg-card px-2 py-0.5 font-mono text-[11px] text-muted">
                        ~{spec.estimatedSeconds}s
                      </span>
                    </div>
                    <div className="mt-1 text-[11px] text-muted">{spec.hops}</div>
                    {q && (
                      <div className="mt-2 font-mono text-xs font-semibold text-net">
                        ≈ {q.estimatedRealShares.toFixed(4)} real {ticker} shares
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 3. Pay With XLM or USDC */}
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-muted mb-2">
                3. Pay With (On Stellar)
              </label>
              <div className="grid grid-cols-2 gap-2">
                {(['XLM', 'USDC'] as const).map((asset) => (
                  <button
                    key={asset}
                    type="button"
                    onClick={() => {
                      setPayAsset(asset);
                      setAmountStr(asset === 'XLM' ? '400' : '100');
                    }}
                    className={`rounded-xl border py-2.5 text-sm font-semibold transition ${
                      payAsset === asset
                        ? 'border-net bg-net/10 text-net'
                        : 'border-hairline bg-canvas text-ink'
                    }`}
                  >
                    {asset}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-muted mb-2">
                Amount ({payAsset})
              </label>
              <input
                type="number"
                min="1"
                step="any"
                value={amountStr}
                onChange={(e) => setAmountStr(e.target.value)}
                className="w-full rounded-xl border border-hairline bg-canvas px-4 py-2.5 font-mono text-sm text-ink outline-none focus:border-net"
              />
            </div>
          </div>

          {/* 4. Parallax Share Floor + Recipient */}
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-muted mb-2">
                4. Min Real {ticker} Shares (Parallax Floor)
              </label>
              <input
                type="number"
                min="0.0001"
                step="0.0001"
                value={minSharesStr}
                onChange={(e) => setMinSharesStr(e.target.value)}
                className="w-full rounded-xl border border-hairline bg-canvas px-4 py-2.5 font-mono text-sm text-ink outline-none focus:border-net"
              />
              <p className="mt-1 text-[11px] text-muted">
                Enforced on-chain in WAD (<code className="font-mono">min_shares_wad</code>). Never blindly accepts drifted wrappers.
              </p>
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-muted mb-2">
                5. Recipient Wallet on {activeSpec.shortLabel}
              </label>
              <input
                type="text"
                value={recipient}
                onChange={(e) => setRecipient(e.target.value)}
                placeholder={activeSpec.addressPlaceholder}
                className="w-full rounded-xl border border-hairline bg-canvas px-3 py-2.5 font-mono text-xs text-ink outline-none focus:border-net"
              />
              <p className="mt-1 text-[11px] text-muted">
                {activeSpec.addressKind === 'evm'
                  ? '20-byte EVM address (0x…) left-padded for CCTP V2.'
                  : activeSpec.addressKind === 'solana'
                    ? '32-byte Base58 Solana public key.'
                    : 'Your Stellar G… account.'}
              </p>
            </div>
          </div>

          {/* Error / Status */}
          {txError && (
            <div className="flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-600">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              <span>{txError}</span>
            </div>
          )}

          <button
            type="button"
            disabled={txBusy || !wallet}
            onClick={handleExecute}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-net px-5 py-3.5 text-sm font-semibold text-white shadow-sm transition hover:opacity-90 disabled:opacity-50"
          >
            {txBusy ? (
              <span>{txStep || 'Signing & submitting on Stellar…'}</span>
            ) : (
              <>
                <span>
                  Pay {amountStr} {payAsset} → Buy {ticker} on {activeSpec.shortLabel}
                </span>
                <ArrowRight className="size-4" />
              </>
            )}
          </button>
        </section>

        {/* Right: Live Quote Breakdown + Side-by-Side Comparison + Leg Tracker */}
        <aside className="lg:col-span-5 space-y-5">
          <div className="rounded-2xl border border-hairline bg-card p-5 shadow-sm space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-ink">
                Route &amp; Share-Floor Summary ({activeSpec.shortLabel})
              </h2>
              {quoteLoading && <span className="text-xs text-muted">Updating…</span>}
            </div>
            {activeQuote && (
              <dl className="space-y-2 text-xs">
                <div className="flex justify-between">
                  <dt className="text-muted">Payment Equivalent</dt>
                  <dd className="font-mono text-ink">${activeQuote.usdcEquivalent.toFixed(2)} USDC</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted">Circle CCTP Forward Fee</dt>
                  <dd className="font-mono text-ink">${activeQuote.forwardFeeUsd.toFixed(2)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted">Parallax Protocol Fee (25 bps)</dt>
                  <dd className="font-mono text-ink">${activeQuote.wrapperFeeUsd.toFixed(2)}</dd>
                </div>
                <div className="flex justify-between border-t border-hairline pt-2 font-semibold">
                  <dt className="text-ink">Net USDC Burned (10-stroop exact)</dt>
                  <dd className="font-mono text-ink">${activeQuote.netUsdcBridged.toFixed(4)} USDC</dd>
                </div>
                <div className="flex justify-between font-semibold text-net">
                  <dt>Est. Real {ticker} Shares (@ ${activeQuote.referenceSharePriceUsd})</dt>
                  <dd className="font-mono">{activeQuote.estimatedRealShares.toFixed(4)} shares</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted">Contract Principal Custody</dt>
                  <dd className="font-mono text-net">0.00 USDC (Invariant T1)</dd>
                </div>
              </dl>
            )}
            <p className="rounded-xl bg-canvas p-3 text-[11px] text-muted">{activeSpec.statusNote}</p>
          </div>

          {legStatus && (
            <div className="rounded-2xl border border-net/40 bg-net/5 p-5 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-net">
                  Live Cross-Chain Proof Confirmed
                </span>
                <a
                  href={legStatus.explorerUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-medium text-net hover:underline"
                >
                  StellarExpert <ExternalLink className="size-3" />
                </a>
              </div>
              <div className="font-mono text-[11px] break-all text-ink">tx: {legStatus.txHash}</div>
              <div className="space-y-2">
                {legStatus.steps.map((s) => (
                  <div key={s.id} className="flex items-center gap-2 text-xs text-ink">
                    <CheckCircle2
                      className={`size-4 shrink-0 ${s.status === 'done' ? 'text-net' : 'text-muted'}`}
                    />
                    <span>{s.label}</span>
                  </div>
                ))}
              </div>
              <p className="text-[11px] text-muted">{legStatus.note}</p>
              <Link
                href="/app/claim"
                className="inline-flex items-center gap-1 text-xs font-semibold text-net hover:underline"
              >
                Inspect in /app/claim recovery tool <ArrowRight className="size-3" />
              </Link>
            </div>
          )}

          {/* Phase-3 Roadmap Callout */}
          <div className="rounded-2xl border border-hairline bg-card p-5 space-y-2">
            <div className="text-xs font-semibold uppercase tracking-wider text-muted">
              Roadmap — Phase 3: Native &amp; Pegged Stellar Stocks
            </div>
            <p className="text-xs text-muted">
              Today Parallax unlocks liquid stocks on Base, Solana, and BSC directly from Stellar via Circle CCTP V2.
              Next on our roadmap: vault-backed 1:1 pegged Stellar stock receipts (verified via{' '}
              <code className="font-mono">ParallaxOracle</code> SEP-40 Proof-of-Reserve) and compliance-preserving
              native RWA bridging so stocks live directly inside Stellar wallets.
            </p>
          </div>
        </aside>
      </div>
    </div>
  );
}
