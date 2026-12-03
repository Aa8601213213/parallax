import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
};

export async function GET() {
  return NextResponse.json(
    {
      error: 'SEP-38 indicative prices are not enabled in this non-custodial Testnet MVP.',
      detail:
        'Parallax does not serve hardcoded or synthetic anchor prices. Live on-chain multipliers are read directly from WrapperRegistry / SEP-40 Reflector oracle on Stellar RPC.',
      status: 'unimplemented_anchor_rail',
    },
    { status: 501, headers: CORS_HEADERS }
  );
}

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}
