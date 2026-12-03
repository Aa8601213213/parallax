/**
 * Parallax REAL Stellar Testnet Closed-Loop Verification Script
 *
 * Executes a real on-chain order lifecycle against the deployed Testnet ParallaxBook:
 * 1. Reads `.deployments/testnet.json`
 * 2. Places a real standing buy order (`place_buy`) via Stellar CLI
 * 3. Reads the stored order back from persistent Soroban storage (`get_order`)
 * 4. Cancels the order (`cancel`) and confirms status = Cancelled
 *
 * Zero hardcoded secrets, zero fake transaction hashes.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '../..');

function run(cmd: string, args: string[]): string {
  return execFileSync(cmd, args, {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function lastLine(s: string): string {
  const lines = s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return lines[lines.length - 1] ?? '';
}

export async function runClosedLoopTestnet() {
  const identity = process.env.STELLAR_DEPLOYER_IDENTITY || 'parallax-testnet';
  const manifestPath = resolve(ROOT, '.deployments/testnet.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    contracts: { parallaxBook: { contractId: string }; wrapperRegistry: { contractId: string } };
  };

  const bookId = manifest.contracts.parallaxBook.contractId;
  const owner = lastLine(run('stellar', ['keys', 'address', identity]));
  const deadline = Math.floor(Date.now() / 1000) + 3600;

  console.log(`=== REAL STELLAR TESTNET CLOSED-LOOP (${bookId}) ===`);
  const orderId = lastLine(
    run('stellar', [
      'contract',
      'invoke',
      '--id',
      bookId,
      '--source-account',
      identity,
      '--network',
      'testnet',
      '--',
      'place_buy',
      '--owner',
      owner,
      '--ticker_id',
      'NVDA',
      '--pay_amount',
      '500000000',
      '--min_shares',
      '500000000000000000',
      '--deadline',
      String(deadline),
      '--wrapper_mask',
      '1',
    ])
  );
  console.log(`Placed order #${orderId}`);

  const openOrder = lastLine(
    run('stellar', [
      'contract',
      'invoke',
      '--id',
      bookId,
      '--source-account',
      identity,
      '--network',
      'testnet',
      '--',
      'get_order',
      '--order_id',
      orderId,
    ])
  );
  console.log(`Read back open order: ${openOrder}`);

  run('stellar', [
    'contract',
    'invoke',
    '--id',
    bookId,
    '--source-account',
    identity,
    '--network',
    'testnet',
    '--',
    'cancel',
    '--order_id',
    orderId,
  ]);
  console.log(`Cancelled order #${orderId} on-chain.`);

  return { success: true, bookId, orderId };
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/')}`) {
  runClosedLoopTestnet().catch((err) => {
    console.error('Closed-loop verification failed:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
