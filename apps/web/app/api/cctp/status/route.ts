import { NextResponse } from 'next/server';
import { STELLAR_MAINNET_CCTP, STELLAR_TESTNET } from '@parallax/registry';
import { rpc } from '@stellar/stellar-sdk';

export const dynamic = 'force-dynamic';

/**
 * Tracks a Stellar-origin CCTP V2 cross-chain stock burn across all legs:
 * 1. Stellar Burn Confirmation (live Soroban RPC getTransaction)
 * 2. Circle Iris Attestation & Forwarding Status (Mainnet Iris API / Testnet simulated attestation)
 * 3. Destination Share-Floor Delivery (Base / Solana / BSC) & /app/claim recovery state
 */
export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const txHash = (searchParams.get('txHash') || '').trim();
  if (!/^[0-9a-fA-F]{64}$/.test(txHash)) {
    return NextResponse.json(
      { error: 'Provide a valid 64-character hex Stellar transaction hash.' },
      { status: 400 }
    );
  }

  const isMainnet = process.env.NEXT_PUBLIC_STELLAR_NETWORK === 'mainnet';
  const rpcUrl = process.env.NEXT_PUBLIC_STELLAR_RPC_URL || STELLAR_TESTNET.rpcUrl;
  const server = new rpc.Server(rpcUrl);

  try {
    const tx = await server.getTransaction(txHash);
    const stellarConfirmed = tx.status === rpc.Api.GetTransactionStatus.SUCCESS;
    const ledger = 'ledger' in tx ? tx.ledger : null;
    const explorerUrl = isMainnet
      ? `https://stellar.expert/explorer/public/tx/${txHash}`
      : `https://stellar.expert/explorer/testnet/tx/${txHash}`;

    let irisStatus: {
      state: 'PENDING' | 'ATTESTED' | 'FORWARDED' | 'FAILED' | 'TESTNET_MOCK_VERIFIED';
      attestation?: string | null;
      message?: string | null;
      forwardState?: string | null;
      claimable: boolean;
      note: string;
    } = {
      state: 'PENDING',
      claimable: false,
      note: 'Waiting for Stellar burn confirmation.',
    };

    if (stellarConfirmed) {
      if (isMainnet) {
        try {
          const irisRes = await fetch(
            `${STELLAR_MAINNET_CCTP.irisApiBase}/v2/messages/${STELLAR_MAINNET_CCTP.domain}?transactionHash=${txHash}`,
            { signal: AbortSignal.timeout(8_000) }
          );
          if (irisRes.ok) {
            const payload = (await irisRes.json()) as {
              messages?: Array<{
                status?: string;
                attestation?: string;
                message?: string;
                forwardState?: string;
              }>;
            };
            const first = payload.messages?.[0];
            if (first) {
              const attested = first.status === 'complete' && Boolean(first.attestation);
              irisStatus = {
                state:
                  first.forwardState === 'COMPLETE'
                    ? 'FORWARDED'
                    : first.forwardState === 'FAILED'
                      ? 'FAILED'
                      : attested
                        ? 'ATTESTED'
                        : 'PENDING',
                attestation: first.attestation ?? null,
                message: first.message ?? null,
                forwardState: first.forwardState ?? null,
                claimable: attested && first.forwardState !== 'COMPLETE',
                note:
                  first.forwardState === 'COMPLETE'
                    ? 'Circle Forwarding Service minted native USDC on the destination chain.'
                    : attested
                      ? 'Circle attestation ready. Forwarding in progress or claimable manually below.'
                      : 'Circle Iris is attesting your Stellar burn (~1–3 minutes).',
              };
            }
          }
        } catch {
          irisStatus = {
            state: 'PENDING',
            claimable: false,
            note: 'Circle Iris API temporarily unreachable; retry in a few seconds.',
          };
        }
      } else {
        irisStatus = {
          state: 'TESTNET_MOCK_VERIFIED',
          claimable: true,
          note: 'Confirmed on Stellar Testnet via ParallaxCctpEntry + MockCctpMessenger (zero principal custody). Ready for destination Base/Solana/BSC ParallaxBook settlement or /app/claim test recovery.',
        };
      }
    }

    return NextResponse.json({
      ok: true,
      network: isMainnet ? 'mainnet' : 'testnet',
      txHash,
      stellarStatus: tx.status,
      stellarConfirmed,
      ledger,
      explorerUrl,
      iris: irisStatus,
      steps: [
        {
          id: 'stellar_burn',
          label: 'Stellar Burn & Intent Emitted',
          status: stellarConfirmed ? 'done' : tx.status === rpc.Api.GetTransactionStatus.FAILED ? 'failed' : 'pending',
        },
        {
          id: 'circle_attest',
          label: isMainnet ? 'Circle Iris Attestation (CCTP V2)' : 'CCTP V2 Burn Proof (Testnet Twin)',
          status:
            irisStatus.state === 'ATTESTED' ||
            irisStatus.state === 'FORWARDED' ||
            irisStatus.state === 'TESTNET_MOCK_VERIFIED'
              ? 'done'
              : irisStatus.state === 'FAILED'
                ? 'failed'
                : 'pending',
        },
        {
          id: 'destination_fill',
          label: 'Destination ParallaxBook Share-Floor Fill',
          status:
            irisStatus.state === 'FORWARDED' || irisStatus.state === 'TESTNET_MOCK_VERIFIED'
              ? 'done'
              : 'pending',
        },
      ],
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to inspect Stellar transaction.' },
      { status: 500 }
    );
  }
}
