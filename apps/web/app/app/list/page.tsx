import { ListStockClient } from '@/components/ListStockClient';

export const dynamic = 'force-dynamic';

export default function ListStockPage() {
  return (
    <main className="mx-auto w-[min(1180px,calc(100%-24px))] py-12">
      <div className="mb-8">
        <p className="font-mono text-xs uppercase tracking-widest text-graphite">
          Parallax Protocol · Stellar Testnet MVP
        </p>
        <h1 className="h2 mt-2">List &amp; Manage Tokenized Stocks</h1>
        <p className="mt-2 max-w-2xl text-graphite">
          Inspect live equity wrappers registered on <code className="font-mono text-xs">WrapperRegistry</code>,
          verify live SEP-40 share multipliers and <code className="font-mono text-xs">ParallaxRouter</code> stock
          inventory, or onboard a new Stellar Asset Contract (SAC) directly on Stellar Testnet.
        </p>
      </div>
      <ListStockClient />
    </main>
  );
}
