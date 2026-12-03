/**
 * Parallax REAL Stellar Testnet Full-Stack Deployer (Stellar CLI v27+ / wasm32v1-none)
 *
 * Deploys and links all 4 Soroban contracts + Testnet SACs:
 * 1. pUSDC (mintable Testnet settlement USDC SAC) + pNVDA / pAAPL / pTSLA equity SACs
 * 2. ParallaxOracle (SEP-40 compliant live share-multiplier oracle)
 * 3. WrapperRegistry (linked to ParallaxOracle + active wrappers + allowlisted router)
 * 4. ParallaxRouter (SwapRouterTrait Testnet liquidity router seeded with stock & pUSDC inventory)
 * 5. ParallaxBook (non-custodial share-equivalence standing limit orderbook)
 *
 * Verifies every deployed contract live via `stellar contract info interface` and writes `.deployments/testnet.json`.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '../..');
const SOROBAN_DIR = resolve(ROOT, 'contracts/soroban');
const WASM_DIR = resolve(SOROBAN_DIR, 'target/wasm32v1-none/release');
const DEPLOYMENTS_DIR = resolve(ROOT, '.deployments');

const TESTNET_RPC_URL = 'https://soroban-testnet.stellar.org';
const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';
const MAX_WASM_BYTES = 128 * 1024;
const STROOP = 10_000_000n;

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

function lastLine(output: string): string {
  const lines = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return lines[lines.length - 1] ?? '';
}

function deployOrGetSac(symbol: string, issuer: string, identity: string): string {
  const assetStr = `${symbol}:${issuer}`;
  const contractId = lastLine(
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
    // Already deployed on Testnet for this issuer
  }
  return contractId;
}

export async function runTestnetDeployment() {
  const identity = process.env.STELLAR_DEPLOYER_IDENTITY || 'parallax-testnet';
  console.log('=== PARALLAX REAL STELLAR TESTNET 4-CONTRACT DEPLOYMENT ===');

  const wasmFiles = {
    oracle: resolve(WASM_DIR, 'parallax_oracle.wasm'),
    registry: resolve(WASM_DIR, 'parallax_registry.wasm'),
    router: resolve(WASM_DIR, 'parallax_router.wasm'),
    book: resolve(WASM_DIR, 'parallax_book.wasm'),
  };

  if (Object.values(wasmFiles).some((p) => !existsSync(p))) {
    console.log('Building wasm32v1-none release artifacts...');
    run('cargo', ['build', '--target', 'wasm32v1-none', '--release'], SOROBAN_DIR);
  }

  for (const [label, wasmPath] of Object.entries(wasmFiles)) {
    const size = statSync(wasmPath).size;
    console.log(`Built parallax_${label}.wasm: ${(size / 1024).toFixed(2)} KB`);
    if (size > MAX_WASM_BYTES) {
      throw new Error(`parallax_${label}.wasm exceeds 128 KB Stellar WASM limit (${size} bytes)`);
    }
  }

  // Ensure funded testnet admin identity exists
  let adminAddress: string;
  try {
    adminAddress = lastLine(run('stellar', ['keys', 'address', identity]));
  } catch {
    console.log(`Generating and funding Stellar Testnet identity "${identity}"...`);
    run('stellar', ['keys', 'generate', identity, '--network', 'testnet', '--fund']);
    adminAddress = lastLine(run('stellar', ['keys', 'address', identity]));
  }
  console.log(`Deployer / Admin: ${adminAddress}`);

  // 1. Deploy mintable Testnet pUSDC SAC + initial 3 stock SACs
  const usdcSacId = deployOrGetSac('pUSDC', adminAddress, identity);
  console.log(`Testnet Settlement pUSDC SAC: ${usdcSacId}`);

  // 2. Upload all 4 WASMs
  const upload = (wasmPath: string) =>
    lastLine(
      run('stellar', [
        'contract',
        'upload',
        '--wasm',
        wasmPath,
        '--source-account',
        identity,
        '--network',
        'testnet',
      ])
    );

  const oracleWasmHash = upload(wasmFiles.oracle);
  const registryWasmHash = upload(wasmFiles.registry);
  const routerWasmHash = upload(wasmFiles.router);
  const bookWasmHash = upload(wasmFiles.book);

  // 3. Deploy ParallaxOracle (SEP-40, 7 decimals)
  const oracleContractId = lastLine(
    run('stellar', [
      'contract',
      'deploy',
      '--wasm-hash',
      oracleWasmHash,
      '--source-account',
      identity,
      '--network',
      'testnet',
      '--',
      '--admin',
      adminAddress,
      '--decimals',
      '7',
    ])
  );
  console.log(`Deployed ParallaxOracle:  ${oracleContractId}`);

  // 4. Deploy WrapperRegistry (linked to ParallaxOracle, max_oracle_age = 86400s for Testnet demos)
  const registryContractId = lastLine(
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
      '--oracle',
      JSON.stringify(oracleContractId),
      '--max_oracle_age',
      '86400',
    ])
  );
  console.log(`Deployed WrapperRegistry: ${registryContractId}`);

  // 5. Deploy ParallaxRouter (linked to pUSDC) & allowlist in WrapperRegistry
  const routerContractId = lastLine(
    run('stellar', [
      'contract',
      'deploy',
      '--wasm-hash',
      routerWasmHash,
      '--source-account',
      identity,
      '--network',
      'testnet',
      '--',
      '--admin',
      adminAddress,
      '--usdc',
      usdcSacId,
    ])
  );
  console.log(`Deployed ParallaxRouter:  ${routerContractId}`);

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
    'set_router',
    '--router',
    routerContractId,
    '--allowed',
    'true',
  ]);

  // Seed ParallaxRouter with 1,000,000 pUSDC liquidity for Sell fills
  run('stellar', [
    'contract',
    'invoke',
    '--id',
    usdcSacId,
    '--source-account',
    identity,
    '--network',
    'testnet',
    '--',
    'mint',
    '--to',
    routerContractId,
    '--amount',
    String(1_000_000n * STROOP),
  ]);

  // 6. Deploy ParallaxBook (linked to pUSDC + WrapperRegistry)
  const bookContractId = lastLine(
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
      usdcSacId,
      '--registry',
      registryContractId,
    ])
  );
  console.log(`Deployed ParallaxBook:    ${bookContractId}`);

  // 7. Deploy, register, oracle-link, price, and seed inventory for pNVDA, pAAPL, pTSLA
  const equitySpecs = [
    { ticker: 'NVDA', symbol: 'pNVDA', priceUsd: 145 },
    { ticker: 'AAPL', symbol: 'pAAPL', priceUsd: 225 },
    { ticker: 'TSLA', symbol: 'pTSLA', priceUsd: 250 },
  ];

  const deployedWrappers: Array<{
    ticker: string;
    symbol: string;
    tokenAddress: string;
    issuer: string;
    initialPriceUsd: number;
  }> = [];

  for (const eq of equitySpecs) {
    const tokenAddress = deployOrGetSac(eq.symbol, adminAddress, identity);
    const oracleAssetJson = JSON.stringify({ Stellar: tokenAddress });

    // Register in WrapperRegistry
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

    // Publish 1.0x share multiplier (10_000_000 in 7-dec SEP-40 scale) on ParallaxOracle
    run('stellar', [
      'contract',
      'invoke',
      '--id',
      oracleContractId,
      '--source-account',
      identity,
      '--network',
      'testnet',
      '--',
      'set_price',
      '--asset',
      oracleAssetJson,
      '--price',
      String(STROOP),
      '--timestamp',
      '0',
    ]);

    // Link token -> SEP-40 oracle asset on WrapperRegistry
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
      'set_oracle_asset',
      '--token',
      tokenAddress,
      '--asset',
      oracleAssetJson,
    ]);

    // Configure USD quote rate on ParallaxRouter & seed 10,000 stock tokens
    run('stellar', [
      'contract',
      'invoke',
      '--id',
      routerContractId,
      '--source-account',
      identity,
      '--network',
      'testnet',
      '--',
      'set_rate',
      '--stock_token',
      tokenAddress,
      '--price_usdc_stroops',
      String(BigInt(eq.priceUsd) * STROOP),
    ]);

    run('stellar', [
      'contract',
      'invoke',
      '--id',
      tokenAddress,
      '--source-account',
      identity,
      '--network',
      'testnet',
      '--',
      'mint',
      '--to',
      routerContractId,
      '--amount',
      String(10_000n * STROOP),
    ]);

    deployedWrappers.push({
      ticker: eq.ticker,
      symbol: eq.symbol,
      tokenAddress,
      issuer: adminAddress,
      initialPriceUsd: eq.priceUsd,
    });
    console.log(`Listed & seeded ${eq.ticker} (${eq.symbol}) @ $${eq.priceUsd}: ${tokenAddress}`);
  }

  // 8. Verify all 4 contract interfaces live on Stellar Testnet
  for (const id of [oracleContractId, registryContractId, routerContractId, bookContractId]) {
    run('stellar', ['contract', 'info', 'interface', '--id', id, '--network', 'testnet']);
  }

  // 9. Persist verified manifest to .deployments/testnet.json
  mkdirSync(DEPLOYMENTS_DIR, { recursive: true });
  const manifest = {
    network: 'testnet',
    networkPassphrase: TESTNET_PASSPHRASE,
    rpcUrl: TESTNET_RPC_URL,
    deployedAt: new Date().toISOString(),
    deployer: adminAddress,
    contracts: {
      parallaxBook: { contractId: bookContractId, wasmHash: bookWasmHash },
      wrapperRegistry: { contractId: registryContractId, wasmHash: registryWasmHash },
      parallaxRouter: { contractId: routerContractId, wasmHash: routerWasmHash },
      parallaxOracle: { contractId: oracleContractId, wasmHash: oracleWasmHash },
      usdcSac: usdcSacId,
      circleTestnetUsdcSac: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
    },
    wrappers: deployedWrappers,
  };

  const outPath = resolve(DEPLOYMENTS_DIR, 'testnet.json');
  writeFileSync(outPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log(`Wrote verified 4-contract deployment manifest to ${outPath}`);
  return manifest;
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/')}`) {
  runTestnetDeployment().catch((err) => {
    console.error('Deployment failed:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
