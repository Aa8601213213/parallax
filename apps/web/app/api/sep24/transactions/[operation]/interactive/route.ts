import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ operation: string }> }
) {
  const { operation } = await params;
  if (!['deposit', 'withdraw'].includes(operation.toLowerCase())) {
    return NextResponse.json(
      { error: 'Invalid operation: must be deposit or withdraw' },
      { status: 400, headers: CORS_HEADERS }
    );
  }

  return NextResponse.json(
    {
      error: `SEP-24 interactive ${operation} is not enabled in this non-custodial Testnet MVP.`,
      detail:
        'Parallax is a non-custodial on-chain order book and does not operate a hosted fiat ramp. Connect a licensed Stellar SEP-24 Anchor for deposit/withdrawal flows.',
      status: 'unimplemented_anchor_rail',
    },
    { status: 501, headers: CORS_HEADERS }
  );
}

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}
