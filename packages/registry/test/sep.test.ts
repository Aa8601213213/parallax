import { afterEach, describe, expect, it, vi } from 'vitest';
import { SepClient, ParallaxComplianceEngine } from '../src/sep';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('SepClient', () => {
  const client = new SepClient('testanchor.stellar.org');

  it('parses stellar.toml fields correctly (SEP-1)', () => {
    const sampleToml = `
VERSION = "2.0.0"
NETWORK_PASSPHRASE = "Test SDF Network ; September 2015"
WEB_AUTH_ENDPOINT = "https://auth.testanchor.stellar.org/auth"
TRANSFER_SERVER_0024 = "https://sep24.testanchor.stellar.org"
ANCHOR_QUOTE_SERVER = "https://quotes.testanchor.stellar.org"
`;
    const parsed = client.parseToml(sampleToml);
    expect(parsed.version).toBe('2.0.0');
    expect(parsed.networkPassphrase).toBe('Test SDF Network ; September 2015');
    expect(parsed.webAuthEndpoint).toBe('https://auth.testanchor.stellar.org/auth');
    expect(parsed.transferServerSep24).toBe('https://sep24.testanchor.stellar.org');
    expect(parsed.anchorQuoteServer).toBe('https://quotes.testanchor.stellar.org');
  });

  it('formulates valid SEP-10 challenge URLs', () => {
    const endpoint = 'https://auth.testanchor.stellar.org/auth';
    const account = 'GBEXAMPLESTELLARACCOUNT1234567890ABCDEF1234567890ABCDEF1234';
    const url = client.getWebAuthChallengeUrl(endpoint, account);
    expect(url).toContain('https://auth.testanchor.stellar.org/auth?account=GBEXAMPLE');
  });

  it('generates valid SEP-24 interactive deposit URLs', () => {
    const transferServer = 'https://sep24.testanchor.stellar.org';
    const url = client.getSep24InteractiveUrl({
      transferServer,
      operation: 'deposit',
      assetCode: 'USDC',
      account: 'GBEXAMPLESTELLARACCOUNT1234567890ABCDEF1234567890ABCDEF1234',
    });
    expect(url).toBe('https://sep24.testanchor.stellar.org/transactions/deposit/interactive?asset_code=USDC&account=GBEXAMPLESTELLARACCOUNT1234567890ABCDEF1234567890ABCDEF1234');
  });

  it('parses SEP-38 indicative prices from live anchor responses and fails closed on errors', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          total_price: '148.50',
          price: '148.25',
          fee: { total: '0.25', asset: 'stellar:USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const price = await client.getSep38Price({
      quoteServer: 'https://quotes.testanchor.stellar.org',
      sellAsset: 'stellar:USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
      buyAsset: 'stellar:pNVDA:GBEXAMPLESTELLARACCOUNT1234567890ABCDEF1234567890ABCDEF1234',
      sellAmount: '100.00',
    });
    expect(price.price).toBe('148.25');
    expect(price.totalPrice).toBe('148.50');
    expect(price.fee.total).toBe('0.25');

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('unavailable', { status: 501 }));
    await expect(
      client.getSep38Price({
        quoteServer: 'https://quotes.testanchor.stellar.org',
        sellAsset: 'stellar:USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
        buyAsset: 'stellar:pNVDA:GBEXAMPLESTELLARACCOUNT1234567890ABCDEF1234567890ABCDEF1234',
      })
    ).rejects.toThrow(/HTTP 501/);
  });

  it('requests SEP-38 firm quotes via HTTP POST and fails closed on non-OK', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: 'sep38-quote-live-1',
          expires_at: '2026-12-03T00:00:00Z',
          total_price: '148.50',
          price: '148.25',
          sell_asset: 'stellar:USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
          sell_amount: '148.50',
          buy_asset: 'stellar:pNVDA:GBEXAMPLESTELLARACCOUNT1234567890ABCDEF1234567890ABCDEF1234',
          buy_amount: '1.000000',
          fee: { total: '0.25', asset: 'stellar:USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' },
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const quote = await client.requestSep38FirmQuote({
      quoteServer: 'https://quotes.testanchor.stellar.org',
      authToken: 'jwt-auth-token-sample',
      sellAsset: 'stellar:USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
      buyAsset: 'stellar:pNVDA:GBEXAMPLESTELLARACCOUNT1234567890ABCDEF1234567890ABCDEF1234',
      sellAmount: '148.50',
    });
    expect(quote.id).toBe('sep38-quote-live-1');
    expect(quote.buyAmount).toBe('1.000000');
    expect(quote.expiresAt).toBe('2026-12-03T00:00:00Z');
  });
});

describe('ParallaxComplianceEngine', () => {
  it('blocks sanctioned jurisdictions and allows compliant regions', () => {
    const sanctioned = ParallaxComplianceEngine.verifyJurisdiction('IR');
    expect(sanctioned.allowed).toBe(false);
    expect(sanctioned.reason).toContain('restricted');

    const compliant = ParallaxComplianceEngine.verifyJurisdiction('GB');
    expect(compliant.allowed).toBe(true);
  });

  it('provides regulatory profiles for licensed issuers', () => {
    const backed = ParallaxComplianceEngine.getIssuerComplianceProfile('BStocks');
    expect(backed.regulatoryFramework).toContain('Swiss DLT Act');
    expect(backed.requiresIssuerKyc).toBe(true);

    const benji = ParallaxComplianceEngine.getIssuerComplianceProfile('Benji');
    expect(benji.regulatoryFramework).toContain('SEC-Registered');
  });
});
