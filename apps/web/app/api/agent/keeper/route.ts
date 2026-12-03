import { NextResponse } from 'next/server';
import { STELLAR_TESTNET } from '@parallax/registry';
import {
  Account,
  Contract,
  TransactionBuilder,
  rpc,
  scValToNative,
} from '@stellar/stellar-sdk';

export const dynamic = 'force-dynamic';

/**
 * Honest Stellar Testnet keeper & contract telemetry route:
 * Queries live Soroban RPC (`getLatestLedger` + `ParallaxBook.next_order_id()`).
 * Never serves hardcoded fallback equity prices or fabricated DEX prices.
 */
export async function GET() {
  const url = process.env.KEEPER_URL;
  if (url) {
    try {
      const r = await fetch(`${url.replace(/\/$/, '')}/api/agent/keeper`, {
        signal: AbortSignal.timeout(4000),
        cache: 'no-store',
      });
      if (r.ok) {
        return NextResponse.json({ available: true, source: 'live', ...(await r.json()) });
      }
    } catch {
      /* fall through to direct Stellar Testnet RPC check */
    }
  }

  const rpcUrl = process.env.NEXT_PUBLIC_STELLAR_RPC_URL || STELLAR_TESTNET.rpcUrl;
  const bookContractId =
    process.env.NEXT_PUBLIC_STELLAR_BOOK_ID || STELLAR_TESTNET.parallaxBookContractId;
  const registryContractId =
    process.env.NEXT_PUBLIC_STELLAR_REGISTRY_ID || STELLAR_TESTNET.wrapperRegistryContractId;

  try {
    const server = new rpc.Server(rpcUrl);
    const latest = await server.getLatestLedger();

    let totalOrders: number | null = null;
    if (bookContractId && /^C[A-Z2-7]{55}$/.test(bookContractId)) {
      const simSource = new Account('GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF', '0');
      const tx = new TransactionBuilder(simSource, {
        fee: '100',
        networkPassphrase: STELLAR_TESTNET.networkPassphrase,
      })
        .addOperation(new Contract(bookContractId).call('next_order_id'))
        .setTimeout(30)
        .build();
      const sim = await server.simulateTransaction(tx);
      if (rpc.Api.isSimulationSuccess(sim) && sim.result?.retval) {
        totalOrders = Number(scValToNative(sim.result.retval));
      }
    }

    return NextResponse.json({
      available: true,
      source: 'live',
      network: 'stellar-testnet',
      mode: 'STELLAR_TESTNET_MVP',
      transactionApi: 'SOROBAN_RPC',
      book: bookContractId,
      registry: registryContractId,
      keeper: process.env.KEEPER_ADDRESS ?? null,
      latestLedger: latest.sequence,
      totalOrders,
      lastPassAt: new Date().toISOString(),
    });
  } catch (err) {
    return NextResponse.json(
      {
        available: false,
        source: 'unreachable',
        network: 'stellar-testnet',
        error: err instanceof Error ? err.message : 'Stellar Testnet RPC unreachable',
      },
      { status: 503 }
    );
  }
}
