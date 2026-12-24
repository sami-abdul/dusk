import { useMemo } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { getActionableHealthSummary } from '@/lib/badges';
import { spring } from '@/lib/springs';
import type { DashboardSnapshot } from '@/lib/types';
import { healthEntries } from './health-words';

/**
 * Over the pages while something needs the person: the worst thing on Health, in the words Health uses,
 * and how many more there are. A tool that only did not answer just now brings no strip by itself.
 */
export function HealthStrip({ snapshot, hidden, inert, onOpen }: {
  snapshot: DashboardSnapshot | null;
  /** On Health, which lists all of it. */
  hidden: boolean;
  inert?: boolean;
  onOpen: () => void;
}) {
  const words = useMemo(() => {
    const summary = getActionableHealthSummary(snapshot);
    if (summary.criticalCount === 0) return null;
    const { title } = healthEntries(summary)[0];
    return summary.count > 1 ? `${title}, and ${summary.count - 1} more` : title;
  }, [snapshot]);
  return (
    <AnimatePresence>
      {words && !hidden && (
        <motion.div
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: 'auto', opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={spring.fast}
          data-health-strip
          inert={inert}
          className="shrink-0 overflow-hidden border-b border-[var(--u-urgent-edge)] bg-[var(--u-urgent-soft)]"
        >
          <div className="flex items-center justify-between gap-3 px-4 py-1.5 text-[12.5px] leading-[18px] text-[var(--u-urgent-ink)]">
            <div className="flex min-w-0 items-center gap-2">
              <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
              <span className="min-w-0 [overflow-wrap:anywhere]">{words}</span>
            </div>
            <Button type="button" size="compact" variant="tertiary" className="shrink-0 pointer-coarse:h-11" onClick={onOpen}>
              Open Health
            </Button>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
