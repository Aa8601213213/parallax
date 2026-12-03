import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export async function POST() {
  return NextResponse.json(
    {
      error: 'SEP-38 firm RFQ quotes are not enabled in this non-custodial Testnet MVP.',
      detail:
        'Binding anchor RFQ quotes require a licensed SEP-38 Stellar Anchor backend. Parallax enforces share-equivalence on-chain via ParallaxBook and WrapperRegistry.',
      status: 'unimplemented_anchor_rail',
    },
    { status: 501, headers: CORS_HEADERS }
  );
}

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}
