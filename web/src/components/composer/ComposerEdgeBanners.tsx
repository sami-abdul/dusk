import { AnimatePresence, motion } from 'motion/react';
import { KeyRound, WifiOff } from 'lucide-react';
import { BRAND } from '@dusk/shared';
import {
  Banner,
  BannerAction,
  BannerActions,
  BannerDescription,
  BannerTitle,
} from '@/components/ui/banner';
import type { ActiveSubscriptionLike } from '@/lib/pr11-types';
import { useCanReach } from '@/lib/reach';
import { spring } from '@/lib/springs';

export interface ResolvedSubBannerState {
  accountName: string;
  status: 'ok' | 'limited' | 'signed_out' | 'unknown';
  resetsAt: string | null;
}

/** Normalizes either `SubscriptionStatus` or `ProviderCatalogEntry` for edge banners. */
export function resolveActiveSubBannerState(
  activeSub: ActiveSubscriptionLike | null | undefined
): ResolvedSubBannerState | null {
  if (!activeSub) return null;
  const accountName =
    'label' in activeSub && activeSub.label
      ? activeSub.label
      : 'name' in activeSub && activeSub.name
        ? activeSub.name
        : activeSub.providerId;
  const rawState = 'status' in activeSub ? activeSub.status : activeSub.state;
  const fiveHourFull = (activeSub.fiveHourPct ?? 0) >= 100;
  const sevenDayFull = (activeSub.sevenDayPct ?? 0) >= 100;
  const exhausted = fiveHourFull || sevenDayFull || ('quotaExhausted' in activeSub && activeSub.quotaExhausted);
  const canServe = 'canServe' in activeSub && activeSub.canServe;
  const status: ResolvedSubBannerState['status'] =
    rawState === 'limited' && exhausted && !canServe
      ? 'limited'
      : rawState === 'signed_out'
        ? 'signed_out'
        : rawState === 'ok' || rawState === 'can_serve'
          ? 'ok'
          : 'unknown';
  const resetsAt = sevenDayFull
    ? activeSub.sevenDayResetsAt ?? null
    : activeSub.fiveHourResetsAt ?? activeSub.sevenDayResetsAt ?? null;
  return { accountName, status, resetsAt };
}

export interface ComposerEdgeBannersProps {
  /** Active provider/subscription serving this thread. */
  activeSub?: ActiveSubscriptionLike | null;
  /** The other computer that this plan is on, or null for one of this computer. */
  elsewhere?: string | null;
  /** Opens `ModelEffortPicker` directly so the operator can switch provider/model in one click. */
  onSwitchProvider?: () => void;
  /** Navigates to Health view so the operator can inspect/re-authenticate a signed-out account. */
  onOpenHealth?: () => void;
  /** What is sent now goes out by itself later. */
  waits?: boolean;
}

/**
 * What keeps an answer from going out: Dusk is away, or the plan is signed out. The page itself says
 * why Dusk is away. Quota stays in the provider picker.
 */
export function ComposerEdgeBanners({
  activeSub,
  elsewhere = null,
  onSwitchProvider,
  onOpenHealth,
  waits = false,
}: ComposerEdgeBannersProps) {
  const reachable = useCanReach();
  const sub = resolveActiveSubBannerState(activeSub);
  const showSignedOut = sub?.status === 'signed_out';

  if (reachable && !showSignedOut) {
    return null;
  }

  return (
    <div data-composer-edge-banners className="mb-2 flex flex-col gap-1.5">
      <AnimatePresence initial={false}>
        {!reachable && (
          <motion.div
            key="edge-away"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={spring.fast}
            className="overflow-hidden"
          >
            <Banner status="warning" contrast="high" size="compact" icon={WifiOff} data-edge-banner="away">
              <BannerTitle>
                {waits
                  ? `What you send waits here. It goes out once ${BRAND.name} answers again, while this page is open.`
                  : `What you type here is kept. You can send it when ${BRAND.name} answers again.`}
              </BannerTitle>
            </Banner>
          </motion.div>
        )}

        {showSignedOut && sub && (
          <motion.div
            key="edge-signed-out"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={spring.fast}
            className="overflow-hidden"
          >
            <Banner status="error" contrast="high" size="compact" icon={KeyRound} data-edge-banner="signed_out">
              <BannerTitle>
                {sub.accountName} is signed out{elsewhere && ` on ${elsewhere}`}
              </BannerTitle>
              <BannerDescription>
                The agent cannot answer until you sign in {elsewhere ? 'there' : 'again'} or pick another plan.
              </BannerDescription>
              {(onSwitchProvider || onOpenHealth) && (
                <BannerActions>
                  {onSwitchProvider && (
                    <BannerAction variant="primary" onClick={onSwitchProvider}>
                      Pick another plan
                    </BannerAction>
                  )}
                  {/* Of a plan elsewhere Health says no more than this line does, and of one it never saw signed in, nothing. */}
                  {onOpenHealth && !elsewhere && (
                    <BannerAction variant="secondary" onClick={onOpenHealth}>
                      Open Health
                    </BannerAction>
                  )}
                </BannerActions>
              )}
            </Banner>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
