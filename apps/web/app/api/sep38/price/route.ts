import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
};

export async function GET() {
  return NextResponse.json(
    {
      error: 'SEP-38 indicative price endpoint is not enabled in this non-custodial Testnet MVP.',
      detail:
        'Parallax refuses to return hardcoded prices. Integrate a licensed SEP-38 Stellar Anchor or query on-chain SEP-40 Reflector oracle feeds directly.',
      status: 'unimplemented_anchor_rail',
    },
    { status: 501, headers: CORS_HEADERS }
  );
}

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}
