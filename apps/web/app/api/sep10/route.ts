import { createHmac } from 'node:crypto';
import { NextResponse } from 'next/server';
import { WebAuth, Keypair } from '@stellar/stellar-sdk';

export const dynamic = 'force-dynamic';

const NETWORK_PASSPHRASE =
  process.env.STELLAR_NETWORK_PASSPHRASE || 'Test SDF Network ; September 2015';
const HOME_DOMAIN =
  process.env.NEXT_PUBLIC_APP_DOMAIN || 'web-mu-rosy-80.vercel.app';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

function getServerConfig(): { keypair: Keypair; jwtSecret: string } | null {
  const signingSecret = process.env.STELLAR_SIGNING_SECRET;
  const jwtSecret = process.env.JWT_SECRET;
  if (!signingSecret || !jwtSecret) {
    return null;
  }
  return {
    keypair: Keypair.fromSecret(signingSecret),
    jwtSecret,
  };
}

function signHs256Jwt(payload: Record<string, unknown>, secret: string): string {
  const headerB64 = Buffer.from(
    JSON.stringify({ alg: 'HS256', typ: 'JWT' })
  ).toString('base64url');
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signingInput = `${headerB64}.${payloadB64}`;
  const signature = createHmac('sha256', secret)
    .update(signingInput)
    .digest('base64url');
  return `${signingInput}.${signature}`;
}

export async function GET(req: Request) {
  const cfg = getServerConfig();
  if (!cfg) {
    return NextResponse.json(
      {
        error:
          'SEP-10 server signing secret is not configured. Set STELLAR_SIGNING_SECRET and JWT_SECRET in environment variables.',
      },
      { status: 503, headers: CORS_HEADERS }
    );
  }

  const { searchParams } = new URL(req.url);
  const account = searchParams.get('account') ?? '';

  if (!/^G[A-Z2-7]{55}$/.test(account)) {
    return NextResponse.json(
      { error: 'Valid Stellar account public key (G...) is required' },
      { status: 400, headers: CORS_HEADERS }
    );
  }

  const challengeXdr = WebAuth.buildChallengeTx(
    cfg.keypair,
    account,
    HOME_DOMAIN,
    300,
    NETWORK_PASSPHRASE,
    HOME_DOMAIN
  );

  return NextResponse.json(
    {
      transaction: challengeXdr,
      network_passphrase: NETWORK_PASSPHRASE,
    },
    { headers: CORS_HEADERS }
  );
}

export async function POST(req: Request) {
  const cfg = getServerConfig();
  if (!cfg) {
    return NextResponse.json(
      {
        error:
          'SEP-10 server signing secret is not configured. Set STELLAR_SIGNING_SECRET and JWT_SECRET in environment variables.',
      },
      { status: 503, headers: CORS_HEADERS }
    );
  }

  try {
    const body = (await req.json()) as { transaction?: string };
    if (!body?.transaction || typeof body.transaction !== 'string') {
      return NextResponse.json(
        { error: 'Signed challenge transaction XDR is required' },
        { status: 400, headers: CORS_HEADERS }
      );
    }

    const parsed = WebAuth.readChallengeTx(
      body.transaction,
      cfg.keypair.publicKey(),
      NETWORK_PASSPHRASE,
      HOME_DOMAIN,
      HOME_DOMAIN
    );

    const verifiedSigners = WebAuth.verifyChallengeTxSigners(
      body.transaction,
      cfg.keypair.publicKey(),
      NETWORK_PASSPHRASE,
      [parsed.clientAccountID],
      HOME_DOMAIN,
      HOME_DOMAIN
    );

    if (!verifiedSigners.includes(parsed.clientAccountID)) {
      return NextResponse.json(
        { error: 'Client signature verification failed for SEP-10 challenge' },
        { status: 401, headers: CORS_HEADERS }
      );
    }

    const now = Math.floor(Date.now() / 1000);
    const token = signHs256Jwt(
      {
        sub: parsed.clientAccountID,
        iss: `https://${HOME_DOMAIN}`,
        iat: now,
        exp: now + 86400,
        jti: `sep10_${now}_${Buffer.from(parsed.tx.hash()).toString('hex').slice(0, 12)}`,
      },
      cfg.jwtSecret
    );

    return NextResponse.json({ token }, { headers: CORS_HEADERS });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? `SEP-10 verification failed: ${err.message}`
            : 'Invalid SEP-10 signed transaction',
      },
      { status: 401, headers: CORS_HEADERS }
    );
  }
}

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}
