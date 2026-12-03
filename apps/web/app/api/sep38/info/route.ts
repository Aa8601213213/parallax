import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
};

export async function GET() {
  return NextResponse.json(
    {
      error: 'SEP-38 anchor quote service is not enabled in this non-custodial Testnet MVP.',
      detail:
        'Parallax does not advertise fabricated anchor asset contracts. Live Testnet contracts are published in .deployments/testnet.json.',
      status: 'unimplemented_anchor_rail',
    },
    { status: 501, headers: CORS_HEADERS }
  );
}

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}
