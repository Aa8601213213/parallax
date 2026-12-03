import { NextResponse } from 'next/server';
import { STELLAR_TESTNET, STELLAR_WRAPPERS } from '@parallax/registry';
import {
  Account,
  Address,
  Contract,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
} from '@stellar/stellar-sdk';

export const dynamic = 'force-dynamic';

const SIM_SOURCE = new Account('GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF', '0');

async function simRead<T>(
  server: rpc.Server,
  contractId: string,
  method: string,
  ...args: Parameters<Contract['call']>[1][]
): Promise<T | null> {
  if (!contractId || !/^C[A-Z2-7]{55}$/.test(contractId)) return null;
  const tx = new TransactionBuilder(SIM_SOURCE, {
    fee: '100',
    networkPassphrase: STELLAR_TESTNET.networkPassphrase,
  })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationSuccess(sim) && sim.result?.retval) {
    return scValToNative(sim.result.retval) as T;
  }
  return null;
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const extra = (searchParams.get('tickers') ?? '')
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);

  const registryId =
    process.env.NEXT_PUBLIC_STELLAR_REGISTRY_ID || STELLAR_TESTNET.wrapperRegistryContractId;
  const routerId =
    process.env.NEXT_PUBLIC_STELLAR_ROUTER_ID || STELLAR_TESTNET.parallaxRouterContractId || '';
  const oracleId =
    process.env.NEXT_PUBLIC_STELLAR_ORACLE_ID || STELLAR_TESTNET.parallaxOracleContractId || '';
  const rpcUrl = process.env.NEXT_PUBLIC_STELLAR_RPC_URL || STELLAR_TESTNET.rpcUrl;

  const tickerSet = new Set<string>([
    ...STELLAR_WRAPPERS.map((w) => w.ticker.toUpperCase()),
    ...extra,
  ]);

  try {
    const server = new rpc.Server(rpcUrl);
    const items = await Promise.all(
      Array.from(tickerSet).map(async (ticker) => {
        const count =
          (await simRead<number>(
            server,
            registryId,
            'wrapper_count',
            nativeToScVal(ticker, { type: 'symbol' })
          )) ?? 0;

        if (count === 0) return null;

        const wrapper = await simRead<{
          token: string;
          issuer: unknown;
          instant_only: boolean;
          active: boolean;
        }>(
          server,
          registryId,
          'wrapper_at',
          nativeToScVal(ticker, { type: 'symbol' }),
          nativeToScVal(0, { type: 'u32' })
        );
        if (!wrapper?.token) return null;

        const [sharesPerToken, isPaused, routerRate, routerInventory] = await Promise.all([
          simRead<bigint>(
            server,
            registryId,
            'shares_per_token',
            new Address(wrapper.token).toScVal()
          ),
          simRead<boolean>(
            server,
            registryId,
            'is_paused',
            new Address(wrapper.token).toScVal()
          ),
          routerId
            ? simRead<bigint>(
                server,
                routerId,
                'get_rate',
                new Address(wrapper.token).toScVal()
              )
            : Promise.resolve(null),
          routerId
            ? simRead<bigint>(
                server,
                wrapper.token,
                'balance',
                new Address(routerId).toScVal()
              )
            : Promise.resolve(null),
        ]);

        const catalogMeta = STELLAR_WRAPPERS.find((w) => w.ticker.toUpperCase() === ticker);

        return {
          ticker,
          symbol: catalogMeta?.symbol ?? `p${ticker}`,
          tokenAddress: wrapper.token,
          active: Boolean(wrapper.active),
          instantOnly: Boolean(wrapper.instant_only),
          paused: Boolean(isPaused),
          sharesPerTokenWad: sharesPerToken ? sharesPerToken.toString() : null,
          multiplier: sharesPerToken ? Number(sharesPerToken) / 1e18 : null,
          priceUsdcStroops: routerRate ? routerRate.toString() : null,
          priceUsd: routerRate ? Number(routerRate) / 1e7 : null,
          routerInventoryStroops: routerInventory ? routerInventory.toString() : null,
          routerInventoryTokens: routerInventory ? Number(routerInventory) / 1e7 : null,
        };
      })
    );

    return NextResponse.json({
      network: 'stellar-testnet',
      registryId,
      routerId,
      oracleId,
      usdcSacId: process.env.NEXT_PUBLIC_STELLAR_USDC_ID || STELLAR_TESTNET.usdcContractId,
      bookId: process.env.NEXT_PUBLIC_STELLAR_BOOK_ID || STELLAR_TESTNET.parallaxBookContractId,
      wrappers: items.filter(Boolean),
    });
  } catch (err) {
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : 'Failed to query Stellar Testnet wrappers',
      },
      { status: 502 }
    );
  }
}
