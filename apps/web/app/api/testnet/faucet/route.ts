import { NextResponse } from 'next/server';
import { STELLAR_TESTNET } from '@parallax/registry';
import {
  Address,
  Contract,
  Keypair,
  TransactionBuilder,
  nativeToScVal,
  rpc,
} from '@stellar/stellar-sdk';

export const dynamic = 'force-dynamic';

/**
 * Testnet-only account funding helper.
 * 1. Requests Testnet XLM from Stellar Friendbot.
 * 2. If `STELLAR_TESTNET_FAUCET_SECRET` is configured in server env, mints 1,000 Testnet pUSDC.
 * Never embeds any private key in source code.
 */
export async function POST(req: Request) {
  try {
    const body = (await req.json()) as { address?: string };
    const address = (body?.address ?? '').trim();
    if (!/^G[A-Z2-7]{55}$/.test(address)) {
      return NextResponse.json(
        { error: 'Valid Stellar public key (G...) is required.' },
        { status: 400 }
      );
    }

    // 1. Fund XLM via Friendbot
    let friendbotOk = false;
    try {
      const fb = await fetch(`https://friendbot.stellar.org?addr=${encodeURIComponent(address)}`, {
        signal: AbortSignal.timeout(10_000),
      });
      friendbotOk = fb.ok;
    } catch {
      friendbotOk = false;
    }

    // 2. Mint 1,000 Testnet pUSDC if server faucet key is configured
    const faucetSecret = process.env.STELLAR_TESTNET_FAUCET_SECRET;
    const usdcId = process.env.NEXT_PUBLIC_STELLAR_USDC_ID || STELLAR_TESTNET.usdcContractId;
    if (!faucetSecret || !usdcId) {
      return NextResponse.json({
        ok: true,
        address,
        xlmFunded: friendbotOk,
        usdcMinted: false,
        note: 'Friendbot XLM requested. Server STELLAR_TESTNET_FAUCET_SECRET is not set; mint Testnet pUSDC via `npx tsx scripts/testnet/full_channel_run.ts` or set the env var.',
      });
    }

    const kp = Keypair.fromSecret(faucetSecret);
    const server = new rpc.Server(process.env.NEXT_PUBLIC_STELLAR_RPC_URL || STELLAR_TESTNET.rpcUrl);
    const source = await server.getAccount(kp.publicKey());
    const mintAmount = 1_000n * 10_000_000n; // 1,000 pUSDC (7 decimals)

    const rawTx = new TransactionBuilder(source, {
      fee: '100000',
      networkPassphrase: STELLAR_TESTNET.networkPassphrase,
    })
      .addOperation(
        new Contract(usdcId).call(
          'mint',
          new Address(address).toScVal(),
          nativeToScVal(mintAmount, { type: 'i128' })
        )
      )
      .setTimeout(60)
      .build();

    const prepared = await server.prepareTransaction(rawTx);
    prepared.sign(kp);
    const sent = await server.sendTransaction(prepared);
    if (sent.status === 'ERROR') {
      return NextResponse.json(
        {
          ok: false,
          xlmFunded: friendbotOk,
          usdcMinted: false,
          error: 'Mint transaction rejected (ensure trustline exists for pUSDC on the account).',
        },
        { status: 400 }
      );
    }
    const polled = await server.pollTransaction(sent.hash, { attempts: 15 });
    return NextResponse.json({
      ok: polled.status === rpc.Api.GetTransactionStatus.SUCCESS,
      address,
      xlmFunded: friendbotOk,
      usdcMinted: polled.status === rpc.Api.GetTransactionStatus.SUCCESS,
      amountUsdc: '1000.00',
      txHash: sent.hash,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Testnet faucet error' },
      { status: 500 }
    );
  }
}
