'use client';

import { ConnectButton } from '@rainbow-me/rainbowkit';
import { requestAccess, signTransaction } from '@stellar/freighter-api';
import {
  Address,
  Contract,
  TransactionBuilder,
  nativeToScVal,
  rpc,
} from '@stellar/stellar-sdk';
import { STELLAR_TESTNET, getStellarWrapper } from '@parallax/registry';
import { ExternalLink, Loader2 } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { useAccount, usePublicClient, useSendTransaction } from 'wagmi';
import { bsc } from 'wagmi/chains';
import { explainRevert, explainSorobanError } from '@/lib/errors';
import { dec } from '@/lib/format';

interface Order {
  id: string;
  side: 'BUY' | 'SELL';
  status: 'open' | 'filled' | 'cancelled' | 'expired';
  ticker: string | null;
  amount: string;
  limit: string;
  deadline: string;
  diary: string[];
  reconciliation?: {
    tx: string;
    state: 'MATCH' | 'MISMATCH' | 'NOT_INDEXED' | 'UNAVAILABLE';
    txStatus: string | null;
    block: string | null;
    feeBnb: string | null;
  }[];
}
interface Payload {
  deployed: boolean;
  orders: Order[];
  keeper: string;
}

const TONE: Record<string, string> = {
  open: 'bg-session/25',
  filled: 'bg-net/20',
  cancelled: 'bg-paper-2',
  expired: 'bg-paper-2',
};
const LABEL: Record<string, string> = {
  open: 'watching',
  filled: 'filled',
  cancelled: 'cancelled',
  expired: 'expired',
};

function fmtStroops(raw: string, dp = 2): string {
  try {
    return (Number(BigInt(raw)) / 1e7).toFixed(dp);
  } catch {
    return raw;
  }
}

export function OrdersClient() {
  const [net, setNet] = useState<'stellar' | 'evm'>('stellar');
  const [stellarAddress, setStellarAddress] = useState<string | null>(null);
  const [stellarBusy, setStellarBusy] = useState(false);
  const [lastTxHash, setLastTxHash] = useState<string | null>(null);

  const { address, isConnected } = useAccount();
  const pc = usePublicClient({ chainId: bsc.id });
  const { sendTransactionAsync } = useSendTransaction();
  const [data, setData] = useState<Payload | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const cancelParam = useSearchParams().get('cancel');

  const activeOwner = net === 'stellar' ? stellarAddress : address ?? null;
  const bookId = process.env.NEXT_PUBLIC_STELLAR_BOOK_ID || STELLAR_TESTNET.parallaxBookContractId;
  const routerId =
    process.env.NEXT_PUBLIC_STELLAR_ROUTER_ID || STELLAR_TESTNET.parallaxRouterContractId || '';
  const rpcUrl = process.env.NEXT_PUBLIC_STELLAR_RPC_URL || STELLAR_TESTNET.rpcUrl;
  const passphrase =
    process.env.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE || STELLAR_TESTNET.networkPassphrase;

  const load = useCallback(async () => {
    if (!activeOwner) {
      setData(null);
      return;
    }
    setErr(null);
    try {
      const r = await fetch(`/api/orders?owner=${encodeURIComponent(activeOwner)}`, {
        cache: 'no-store',
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.message ?? j.error ?? 'orders unavailable');
      setData(j as Payload);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'The orders could not be read.');
    }
  }, [activeOwner]);

  useEffect(() => {
    void load();
    const t = setInterval(load, 30_000);
    return () => clearInterval(t);
  }, [load]);

  const connectFreighter = async () => {
    setStellarBusy(true);
    setErr(null);
    try {
      const res = await requestAccess();
      if (res.error || !res.address) {
        throw new Error(res.error?.message || 'Freighter connection rejected');
      }
      setStellarAddress(res.address);
    } catch (e) {
      setErr(explainSorobanError(e));
    } finally {
      setStellarBusy(false);
    }
  };

  const runStellarAction = async (
    label: string,
    op: ReturnType<Contract['call']>
  ) => {
    if (!stellarAddress) return;
    setStellarBusy(true);
    setMsg(null);
    setLastTxHash(null);
    try {
      const server = new rpc.Server(rpcUrl);
      const source = await server.getAccount(stellarAddress);
      const rawTx = new TransactionBuilder(source, { fee: '100000', networkPassphrase: passphrase })
        .addOperation(op)
        .setTimeout(180)
        .build();
      const prepared = await server.prepareTransaction(rawTx);
      const signed = await signTransaction(prepared.toXDR(), {
        networkPassphrase: passphrase,
        address: stellarAddress,
      });
      if (signed.error || !signed.signedTxXdr) {
        throw new Error(signed.error?.message || 'Wallet rejected signature');
      }
      const sent = await server.sendTransaction(
        TransactionBuilder.fromXDR(signed.signedTxXdr, passphrase)
      );
      if (sent.status === 'ERROR') throw new Error(`${label} rejected by RPC`);
      setLastTxHash(sent.hash);
      const polled = await server.pollTransaction(sent.hash, { attempts: 15 });
      if (polled.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
        throw new Error(`${label} finished with status ${polled.status}`);
      }
      setMsg(`${label} confirmed on Stellar Testnet!`);
      void load();
    } catch (e) {
      setMsg(explainSorobanError(e));
    } finally {
      setStellarBusy(false);
    }
  };

  const cancelOrder = useCallback(
    async (id: string) => {
      if (net === 'stellar') {
        await runStellarAction(
          `Cancel Order #${id}`,
          new Contract(bookId).call('cancel', nativeToScVal(BigInt(id), { type: 'u64' }))
        );
        return;
      }
      if (!address || !pc) return;
      setMsg(null);
      try {
        const r = await fetch('/api/plan', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ intent: 'cancel', orderId: id }),
        });
        const j = await r.json();
        if (!j.ok) throw new Error(j.message);
        const c = j.calls[0] as { to: `0x${string}`; data: `0x${string}` };
        await pc.call({ account: address, to: c.to, data: c.data });
        const hash = await sendTransactionAsync({ to: c.to, data: c.data, chainId: bsc.id });
        await pc.waitForTransactionReceipt({ hash });
        setMsg(`Order ${id} cancelled.`);
        void load();
      } catch (e) {
        const d = (e as { data?: `0x${string}` }).data;
        setMsg(explainRevert(d, e instanceof Error ? e.message.split('\n')[0] : 'Cancel failed.'));
      }
    },
    [net, bookId, address, pc, sendTransactionAsync, load, stellarAddress, rpcUrl, passphrase]
  );

  const fillStellarOrder = async (o: Order) => {
    if (!stellarAddress || !routerId) return;
    const wrapper = o.ticker ? getStellarWrapper(o.ticker) : undefined;
    const routeBytes =
      o.side === 'SELL' && wrapper?.tokenAddress
        ? new Address(wrapper.tokenAddress).toScVal().toXDR()
        : Buffer.alloc(0);

    await runStellarAction(
      `Fill Order #${o.id}`,
      new Contract(bookId).call(
        'fill',
        new Address(stellarAddress).toScVal(),
        nativeToScVal(BigInt(o.id), { type: 'u64' }),
        nativeToScVal(0, { type: 'u32' }),
        new Address(routerId).toScVal(),
        nativeToScVal(routeBytes, { type: 'bytes' })
      )
    );
  };

  const switcher = (
    <div className="mb-6 flex items-center justify-between rounded-[14px] border border-rule bg-paper-3 p-3">
      <span className="font-mono text-xs uppercase tracking-widest text-graphite">Orderbook Network</span>
      <div className="flex rounded-lg bg-paper-2 p-0.5 text-xs">
        <button
          onClick={() => { setNet('stellar'); setMsg(null); setErr(null); }}
          className={`rounded-md px-3 py-1 font-medium transition ${
            net === 'stellar' ? 'bg-[#7D00FF] text-white' : 'text-graphite hover:text-ink'
          }`}
        >
          Stellar Testnet
        </button>
        <button
          onClick={() => { setNet('evm'); setMsg(null); setErr(null); }}
          className={`rounded-md px-3 py-1 font-medium transition ${
            net === 'evm' ? 'bg-ink text-paper' : 'text-graphite hover:text-ink'
          }`}
        >
          Multi-Chain (BSC)
        </button>
      </div>
    </div>
  );

  if (net === 'stellar' && !stellarAddress) {
    return (
      <div>
        {switcher}
        <div className="rounded-[var(--radius-card)] border border-rule bg-paper-3 p-8 text-center">
          <p className="mb-4">Connect your Freighter wallet to inspect, fill, or cancel live Stellar Testnet standing orders.</p>
          <button
            onClick={connectFreighter}
            disabled={stellarBusy}
            className="inline-flex items-center gap-2 rounded-[14px] bg-[#7D00FF] px-6 py-3 font-medium text-white hover:bg-[#6800D6]"
          >
            {stellarBusy ? <Loader2 className="size-4 animate-spin" /> : null} Connect Freighter (Stellar Testnet)
          </button>
          {err && <p className="mt-4 text-xs text-red-600">{err}</p>}
        </div>
      </div>
    );
  }

  if (net === 'evm' && !isConnected) {
    return (
      <div>
        {switcher}
        <div className="rounded-[var(--radius-card)] border border-rule bg-paper-3 p-8 text-center">
          <p className="mb-4">Connect the EVM wallet that placed the orders to see them. Reading is free; nothing is signed.</p>
          <div className="flex justify-center"><ConnectButton /></div>
        </div>
      </div>
    );
  }

  return (
    <div>
      {switcher}
      {err && <p role="alert" className="mb-4 rounded-[14px] bg-gross/10 p-4">Orders unavailable: {err}</p>}
      {!data && !err && <div className="skeleton h-40 w-full" aria-label="Loading orders" />}
      {data && !data.deployed && (
        <p className="rounded-[14px] bg-paper-2 p-4">
          The ParallaxBook contract address is not configured yet, so there are no standing orders to show.
        </p>
      )}
      {data && data.deployed && data.orders.length === 0 && (
        <p className="rounded-[14px] bg-paper-2 p-4">
          No standing orders found on-chain for {activeOwner?.slice(0, 8)}…. Open a ticker to place a Buy or Sell order.
        </p>
      )}
      {cancelParam && (
        <p className="mb-4 rounded-[14px] bg-session/20 p-3 text-sm">
          A link asked to cancel order {cancelParam}. Use the Cancel button below; your wallet signs.
        </p>
      )}
      {msg && <p role="status" className="mb-4 rounded-[14px] bg-paper-2 p-3 text-sm">{msg}</p>}
      {lastTxHash && (
        <p className="mb-4">
          <a
            href={`https://stellar.expert/explorer/testnet/tx/${lastTxHash}`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 font-mono text-xs text-[#7D00FF] underline"
          >
            View transaction on StellarExpert Testnet ({lastTxHash.slice(0, 12)}…) <ExternalLink className="size-3.5" />
          </a>
        </p>
      )}
      {data?.keeper === 'unreachable' && (
        <p className="mb-4 rounded-[14px] bg-gross/10 p-3 text-sm">
          The keeper did not answer, so the diary below is incomplete. The chain state is current.
        </p>
      )}
      {data && data.orders.length > 0 && (
        <ul className="grid gap-4">
          {data.orders.map((o) => {
            const isStellar = net === 'stellar';
            const summary =
              o.side === 'BUY'
                ? `$${isStellar ? fmtStroops(o.amount, 2) : dec(o.amount, 2)} for at least ${dec(o.limit, 4)} shares`
                : `${dec(o.amount, 4)} shares at no less than $${isStellar ? fmtStroops(o.limit, 2) : dec(o.limit, 2)} each`;

            return (
              <li
                key={o.id}
                className="rounded-[var(--radius-card)] border border-rule bg-paper-3 p-5 shadow-[var(--shadow-lift)]"
              >
                <div className="flex flex-wrap items-center gap-3">
                  <span className="font-mono text-sm text-graphite">#{o.id}</span>
                  <span className="font-display text-xl font-semibold">
                    {o.side === 'BUY' ? 'Buy' : 'Sell'} {o.ticker ?? 'unknown'}
                  </span>
                  <span className={`rounded-full px-3 py-1 font-mono text-xs ${TONE[o.status]}`}>
                    {LABEL[o.status]}
                  </span>
                  {o.status === 'open' && (
                    <div className="ml-auto flex items-center gap-2">
                      {isStellar && routerId && (
                        <button
                          onClick={() => void fillStellarOrder(o)}
                          disabled={stellarBusy}
                          className="rounded-[12px] bg-net px-3 py-1.5 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
                        >
                          Fill &amp; Send Stocks
                        </button>
                      )}
                      <button
                        onClick={() => void cancelOrder(o.id)}
                        disabled={stellarBusy}
                        className="rounded-[12px] border border-rule px-3 py-1.5 text-sm hover:bg-paper-2 disabled:opacity-50"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </div>
                <p className="num mt-2 text-sm text-graphite">
                  {summary}, until {new Date(o.deadline).toUTCString().slice(5, 22)} UTC
                </p>
                {o.diary.length > 0 ? (
                  <ol className="mt-3 space-y-1 border-l border-rule pl-4 text-sm">
                    {o.diary.map((d) => (
                      <li key={d}>{d}</li>
                    ))}
                  </ol>
                ) : (
                  <p className="mt-3 text-sm text-graphite">
                    The keeper has not written a line for this order yet. It is being watched.
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
