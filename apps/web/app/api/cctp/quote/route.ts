import { NextResponse } from 'next/server';
import {
  DESTINATION_NETWORKS,
  STELLAR_MAINNET_CCTP,
  STELLAR_TESTNET,
  computeCrossChainStockQuote,
  type DestinationNetworkId,
} from '@parallax/registry';
import { Address, Contract, Keypair, TransactionBuilder, rpc, scValToNative } from '@stellar/stellar-sdk';

export const dynamic = 'force-dynamic';

const DEFAULT_PRICES: Record<string, number> = {
  NVDA: 145,
  AAPL: 225,
  TSLA: 250,
  MSFT: 400,
};

const TOKEN_BY_TICKER: Record<string, string> = {
  NVDA: 'CAOZ7W4UWQABE4ODOEJXTHLAJABBQCFN5QWTHYCBN6YV7HEKAQNXUEQ4',
  AAPL: 'CD7J2P4S6PL6ARDWJBPZQZDMNQWOOKIP5UHKW3RPU2YGOE2FTRDYBATZ',
  TSLA: 'CBRULU2SD2XEQNXMUV47L373U6XNUW2T7SS2OHNS2AQV4GLBZEI37EJC',
  MSFT: 'CA7CQP2PQEQ2NBHPKUJSAS4NDUR7NMFZYSDJVJD3DYIJQDVID54RZ6QB',
};

const TESTNET_XLM_SAC = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

async function readRouterPriceUsd(tokenId: string, fallback: number): Promise<number> {
  try {
    const rpcUrl = process.env.NEXT_PUBLIC_STELLAR_RPC_URL || STELLAR_TESTNET.rpcUrl;
    const routerId = process.env.NEXT_PUBLIC_STELLAR_ROUTER_ID || STELLAR_TESTNET.parallaxRouterContractId;
    if (!routerId) return fallback;

    const server = new rpc.Server(rpcUrl);
    const dummy = Keypair.random();
    const acct = {
      accountId: () => dummy.publicKey(),
      sequenceNumber: () => '0',
      incrementSequenceNumber: () => {},
    };
    const tx = new TransactionBuilder(acct, {
      fee: '100',
      networkPassphrase: STELLAR_TESTNET.networkPassphrase,
    })
      .addOperation(new Contract(routerId).call('get_rate', new Address(tokenId).toScVal()))
      .setTimeout(30)
      .build();
    const sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationSuccess(sim) && sim.result) {
      const raw = scValToNative(sim.result.retval);
      if (raw !== null && raw !== undefined) {
        const val = Number(BigInt(raw)) / 1e7;
        if (val > 0) return val;
      }
    }
  } catch {
    // Fall back to registered rate
  }
  return fallback;
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const ticker = (searchParams.get('ticker') || 'NVDA').toUpperCase();
  const payAsset = (searchParams.get('payAsset') || 'USDC').toUpperCase() === 'XLM' ? 'XLM' : 'USDC';
  const payAmount = Math.max(0, Number(searchParams.get('amount') || '100') || 0);
  const slippageBps = Math.min(1000, Math.max(25, Number(searchParams.get('slippageBps') || '200') || 200));

  const tokenId = TOKEN_BY_TICKER[ticker];
  const [stockPriceUsd, xlmPriceUsd] = await Promise.all([
    tokenId ? readRouterPriceUsd(tokenId, DEFAULT_PRICES[ticker] ?? 150) : Promise.resolve(DEFAULT_PRICES[ticker] ?? 150),
    readRouterPriceUsd(TESTNET_XLM_SAC, 0.25),
  ]);

  const networkIds: DestinationNetworkId[] = ['base', 'solana', 'bsc', 'stellar'];
  const quotes = networkIds.map((networkId) =>
    computeCrossChainStockQuote({
      networkId,
      ticker,
      payAsset,
      payAmount,
      xlmPriceUsd,
      stockPriceUsd,
      slippageBps,
    })
  );

  const isMainnet = process.env.NEXT_PUBLIC_STELLAR_NETWORK === 'mainnet';
  return NextResponse.json({
    ok: true,
    mode: isMainnet ? 'mainnet' : 'testnet',
    ticker,
    payAsset,
    payAmount,
    xlmPriceUsd,
    stockPriceUsd,
    cctpMainnet: STELLAR_MAINNET_CCTP,
    networks: DESTINATION_NETWORKS,
    quotes,
  });
}
