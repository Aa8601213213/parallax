import { describe, expect, it } from 'vitest';
import {
  CCTP_DOMAIN,
  DESTINATION_NETWORKS,
  STELLAR_MAINNET_CCTP,
  computeCrossChainStockQuote,
  encodeEvmRecipient32,
  encodeSolanaRecipient32,
} from '../src/cctp';

describe('Parallax Cross-Chain CCTP V2 Registry & Quotes', () => {
  it('pins verified Circle Mainnet CCTP V2 Stellar constants', () => {
    expect(STELLAR_MAINNET_CCTP.domain).toBe(27);
    expect(STELLAR_MAINNET_CCTP.tokenMessengerMinter).toBe(
      'CAE2G5Z77UP7GYPYGFOWFGW7C7J6I4YP2AFGSADRKQY62SYUFLPNFTXL'
    );
    expect(DESTINATION_NETWORKS.base.cctpDomain).toBe(CCTP_DOMAIN.base);
    expect(DESTINATION_NETWORKS.solana.cctpDomain).toBe(CCTP_DOMAIN.solana);
    expect(DESTINATION_NETWORKS.bsc.routeMode).toBe('BaseToBscIntent');
  });

  it('computes XLM -> Base NVDA quote with 10-stroop canonical rounding and real-share floor', () => {
    const q = computeCrossChainStockQuote({
      networkId: 'base',
      ticker: 'NVDA',
      payAsset: 'XLM',
      payAmount: 400,
      xlmPriceUsd: 0.25,
      stockPriceUsd: 145,
      slippageBps: 200,
    });
    expect(q.usdcEquivalent).toBeCloseTo(100, 6);
    expect(q.forwardFeeUsd).toBe(0.05);
    expect(q.totalFeeUsd).toBe(0.3);
    expect(q.wrapperFeeUsd).toBeCloseTo(0.25, 6);
    expect(q.netUsdcBridged).toBeCloseTo(99.7, 6);
    expect(q.estimatedRealShares).toBeCloseTo(99.7 / 145, 6);
    expect(q.recommendedMinShares).toBeLessThan(q.estimatedRealShares);
  });

  it('encodes EVM 20-byte addresses left-padded to 32 bytes and rejects bad inputs', () => {
    const out = encodeEvmRecipient32('0x70997970C51812dc3A010C7d01b50e0d17dc79C8');
    expect(out.length).toBe(32);
    expect(Array.from(out.slice(0, 12)).every((b) => b === 0)).toBe(true);
    expect(out[12]).toBe(0x70);
    expect(out[31]).toBe(0xc8);
    expect(() => encodeEvmRecipient32('not-an-address')).toThrow();
  });

  it('encodes Base58 Solana public keys to 32 bytes', () => {
    const out = encodeSolanaRecipient32('9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin');
    expect(out.length).toBe(32);
    expect(out.some((b) => b !== 0)).toBe(true);
  });
});
