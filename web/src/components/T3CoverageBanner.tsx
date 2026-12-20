import { AlertTriangle } from 'lucide-react';
import { Banner, BannerDescription, BannerTitle } from '@/components/ui/banner';
import type { T3Coverage } from '@/lib/types';

export function T3CoverageBanner({
  coverage,
  className,
}: {
  coverage?: T3Coverage | null;
  className?: string;
}) {
  if (!coverage?.incomplete) return null;
  const parts: string[] = [];
  if (coverage.threadsOmitted > 0) {
    parts.push(`${coverage.threadsOmitted} older thread${coverage.threadsOmitted === 1 ? '' : 's'} outside the scan limit`);
  }
  if (coverage.messageWindowsTruncated > 0) {
    parts.push(`${coverage.messageWindowsTruncated} thread${coverage.messageWindowsTruncated === 1 ? '' : 's'} with older messages truncated`);
  }
  if (coverage.asksOmitted > 0) {
    parts.push(`${coverage.asksOmitted} additional ask${coverage.asksOmitted === 1 ? '' : 's'} omitted`);
  }
  const detail =
    parts.length > 0
      ? `Scanned ${coverage.threadsScanned} threads (${parts.join(', ')}). Check T3 directly for omitted asks.`
      : `Scanned ${coverage.threadsScanned} threads; additional T3 activity may be omitted.`;

  return (
    <Banner
      status="warning"
      size="compact"
      icon={AlertTriangle}
      data-t3-coverage-warning
      className={className}
    >
      <BannerTitle>Partial T3 coverage</BannerTitle>
      <BannerDescription>{detail}</BannerDescription>
    </Banner>
  );
}
