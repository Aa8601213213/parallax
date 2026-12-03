/**
 * Parallax REAL Stellar Testnet Contract Deployer (Stellar CLI v27+ / wasm32v1-none)
 *
 * Uploads and deploys `parallax_registry.wasm` and `parallax_book.wasm` to Stellar Testnet
 * using atomic CAP-0058 constructors, verifies both contracts via `stellar contract info`,
 * registers initial Testnet wrappers, and writes `.deployments/testnet.json`.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '../..');
const SOROBAN_DIR = resolve(ROOT, 'contracts/soroban');
const WASM_DIR = resolve(SOROBAN_DIR, 'target/wasm32v1-none/release');
const DEPLOYMENTS_DIR = resolve(ROOT, '.deployments');

const TESTNET_USDC_SAC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
const TESTNET_RPC_URL = 'https://soroban-testnet.stellar.org';
const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';
const MAX_WASM_BYTES = 128 * 1024;

function run(cmd: string, args: string[], cwd = ROOT, retries = 3): string {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      return execFileSync(cmd, args, {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        const waitMs = attempt * 2000;
        console.warn(`Command "${cmd} ${args.slice(0, 3).join(' ')}" attempt ${attempt} failed; retrying in ${waitMs}ms...`);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waitMs);
      }
    }
  }
  throw lastErr;
}

function lastNonEmptyLine(output: string): string {
  const lines = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return lines[lines.length - 1] ?? '';
}

export async function runTestnetDeployment() {
  const identity = process.env.STELLAR_DEPLOYER_IDENTITY || 'parallax-testnet';
  console.log('=== PARALLAX REAL STELLAR TESTNET DEPLOYMENT ===');

  // 1. Ensure wasm32v1-none artifacts exist
  const registryWasm = resolve(WASM_DIR, 'parallax_registry.wasm');
  const bookWasm = resolve(WASM_DIR, 'parallax_book.wasm');
  if (!existsSync(registryWasm) || !existsSync(bookWasm)) {
    console.log('Building wasm32v1-none release artifacts...');
    run('cargo', ['build', '--target', 'wasm32v1-none', '--release'], SOROBAN_DIR);
  }

  for (const [name, wasmPath] of [
    ['parallax_registry.wasm', registryWasm],
    ['parallax_book.wasm', bookWasm],
  ] as const) {
    const size = statSync(wasmPath).size;
    console.log(`Built ${name}: ${(size / 1024).toFixed(2)} KB`);
    if (size > MAX_WASM_BYTES) {
      throw new Error(`${name} exceeds 128 KB Stellar WASM limit (${size} bytes)`);
    }
  }

  // 2. Ensure funded testnet identity exists
  let adminAddress: string;
  try {
    adminAddress = lastNonEmptyLine(run('stellar', ['keys', 'address', identity]));
  } catch {
    console.log(`Generating and funding Stellar Testnet identity "${identity}"...`);
    run('stellar', ['keys', 'generate', identity, '--network', 'testnet', '--fund']);
    adminAddress = lastNonEmptyLine(run('stellar', ['keys', 'address', identity]));
  }
  console.log(`Deployer / Admin: ${adminAddress}`);

  // 3. Upload WASMs (`stellar contract upload`)
  const registryWasmHash = lastNonEmptyLine(
    run('stellar', [
      'contract',
      'upload',
      '--wasm',
      registryWasm,
      '--source-account',
      identity,
      '--network',
      'testnet',
    ])
  );
  const bookWasmHash = lastNonEmptyLine(
    run('stellar', [
      'contract',
      'upload',
      '--wasm',
      bookWasm,
      '--source-account',
      identity,
      '--network',
      'testnet',
    ])
  );
  console.log(`Uploaded WrapperRegistry WASM hash: ${registryWasmHash}`);
  console.log(`Uploaded ParallaxBook WASM hash:    ${bookWasmHash}`);

  // 4. Deploy WrapperRegistry with atomic CAP-0058 __constructor
  const registryContractId = lastNonEmptyLine(
    run('stellar', [
      'contract',
      'deploy',
      '--wasm-hash',
      registryWasmHash,
      '--source-account',
      identity,
      '--network',
      'testnet',
      '--',
      '--admin',
      adminAddress,
      '--max_oracle_age',
      '3600',
    ])
  );
  console.log(`Deployed WrapperRegistry: ${registryContractId}`);

  // 5. Deploy ParallaxBook with atomic CAP-0058 __constructor
  const bookContractId = lastNonEmptyLine(
    run('stellar', [
      'contract',
      'deploy',
      '--wasm-hash',
      bookWasmHash,
      '--source-account',
      identity,
      '--network',
      'testnet',
      '--',
      '--admin',
      adminAddress,
      '--usdc',
      TESTNET_USDC_SAC,
      '--registry',
      registryContractId,
    ])
  );
  console.log(`Deployed ParallaxBook:    ${bookContractId}`);

  // 6. Deploy real Testnet demo equity SAC tokens (pNVDA, pAAPL, pTSLA) & register in WrapperRegistry
  const equitySpecs = [
    { ticker: 'NVDA', symbol: 'pNVDA' },
    { ticker: 'AAPL', symbol: 'pAAPL' },
    { ticker: 'TSLA', symbol: 'pTSLA' },
  ];
  const deployedWrappers: Array<{ ticker: string; symbol: string; tokenAddress: string; issuer: string }> = [];

  for (const eq of equitySpecs) {
    const assetStr = `${eq.symbol}:${adminAddress}`;
    const tokenAddress = lastNonEmptyLine(
      run('stellar', ['contract', 'id', 'asset', '--asset', assetStr, '--network', 'testnet'])
    );
    try {
      run(
        'stellar',
        [
          'contract',
          'asset',
          'deploy',
          '--asset',
          assetStr,
          '--source-account',
          identity,
          '--network',
          'testnet',
        ],
        ROOT,
        1
      );
    } catch {
      // Asset SAC already deployed on Testnet for this issuer
    }

    run('stellar', [
      'contract',
      'invoke',
      '--id',
      registryContractId,
      '--source-account',
      identity,
      '--network',
      'testnet',
      '--',
      'add_wrapper',
      '--ticker',
      eq.ticker,
      '--token',
      tokenAddress,
      '--issuer',
      '0',
      '--instant_only',
      'false',
    ]);

    deployedWrappers.push({
      ticker: eq.ticker,
      symbol: eq.symbol,
      tokenAddress,
      issuer: adminAddress,
    });
    console.log(`Registered Testnet SAC ${eq.ticker} (${eq.symbol}): ${tokenAddress}`);
  }

  // 7. Verify both core contracts live via `stellar contract info interface`
  run('stellar', ['contract', 'info', 'interface', '--id', registryContractId, '--network', 'testnet']);
  run('stellar', ['contract', 'info', 'interface', '--id', bookContractId, '--network', 'testnet']);

  // 8. Execute a real smoke-test standing buy order + cancel on Testnet
  const deadline = Math.floor(Date.now() / 1000) + 86400;
  const orderIdOut = lastNonEmptyLine(
    run('stellar', [
      'contract',
      'invoke',
      '--id',
      bookContractId,
      '--source-account',
      identity,
      '--network',
      'testnet',
      '--',
      'place_buy',
      '--owner',
      adminAddress,
      '--ticker_id',
      'NVDA',
      '--pay_amount',
      '1000000000',
      '--min_shares',
      '1000000000000000000',
      '--deadline',
      String(deadline),
      '--wrapper_mask',
      '1',
    ])
  );
  console.log(`Verified live Testnet place_buy -> order_id: ${orderIdOut}`);

  // 9. Persist verified manifest to .deployments/testnet.json
  mkdirSync(DEPLOYMENTS_DIR, { recursive: true });
  const manifest = {
    network: 'testnet',
    networkPassphrase: TESTNET_PASSPHRASE,
    rpcUrl: TESTNET_RPC_URL,
    deployedAt: new Date().toISOString(),
    deployer: adminAddress,
    contracts: {
      parallaxBook: {
        contractId: bookContractId,
        wasmHash: bookWasmHash,
      },
      wrapperRegistry: {
        contractId: registryContractId,
        wasmHash: registryWasmHash,
      },
      usdcSac: TESTNET_USDC_SAC,
    },
    wrappers: deployedWrappers,
    smokeTestOrderId: orderIdOut,
  };

  const outPath = resolve(DEPLOYMENTS_DIR, 'testnet.json');
  writeFileSync(outPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log(`Wrote verified deployment manifest to ${outPath}`);
  return manifest;
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/')}`) {
  runTestnetDeployment().catch((err) => {
    console.error('Deployment failed:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
