import { CrossChainBuyClient } from '@/components/CrossChainBuyClient';

export const dynamic = 'force-dynamic';

export default function CrossChainBuyPage() {
  return (
    <main className="mx-auto w-[min(1180px,calc(100%-24px))] py-10">
      <CrossChainBuyClient />
    </main>
  );
}
