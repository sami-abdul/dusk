import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Gauge, KeyRound, WifiOff } from 'lucide-react';
import {
  Banner,
  BannerAction,
  BannerActions,
  BannerDescription,
  BannerTitle,
} from '@/components/ui/banner';
import { formatRelativeTime } from '@/lib/api';
import type { ActiveSubscriptionLike } from '@/lib/pr11-types';
import { spring } from '@/lib/springs';

/** Browser online/offline status hook (safe in Node/Vitest environments). */
export function useOnlineStatus(): boolean {
  const [online, setOnline] = useState<boolean>(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine
  );
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);
  return online;
}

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
  /** Browser network status (`navigator.onLine`). Defaults to `useOnlineStatus()`. */
  online?: boolean;
  /** True while `/api/events` SSE connection is disconnected and reconnecting. */
  sseDisconnected?: boolean;
  /** Active provider/subscription serving this thread. */
  activeSub?: ActiveSubscriptionLike | null;
  /** Opens `ModelEffortPicker` directly so the operator can switch provider/model in one click. */
  onSwitchProvider?: () => void;
  /** Navigates to Health view so the operator can inspect/re-authenticate a signed-out account. */
  onOpenHealth?: () => void;
  /** Optional manual reconnect / sync trigger while SSE is disconnected. */
  onRetryConnection?: () => void;
}

/**
 * Unmistakable T3-style banners stacked directly above the composer for:
 * 1. Offline / Device disconnected
 * 2. Usage limit reached (`limited`) with 1-click button opening `ModelEffortPicker`
 * 3. Account signed out (`signed_out`) with 1-click switch + Health link
 */
export function ComposerEdgeBanners({
  online: onlineProp,
  sseDisconnected = false,
  activeSub,
  onSwitchProvider,
  onOpenHealth,
  onRetryConnection,
}: ComposerEdgeBannersProps) {
  const detectedOnline = useOnlineStatus();
  const online = onlineProp ?? detectedOnline;
  const sub = resolveActiveSubBannerState(activeSub);

  const showOffline = !online;
  const showDisconnected = online && sseDisconnected;
  const showSignedOut = sub?.status === 'signed_out';
  const showLimited = sub?.status === 'limited';

  if (!showOffline && !showDisconnected && !showSignedOut && !showLimited) {
    return null;
  }

  return (
    <div data-composer-edge-banners className="mb-2 flex flex-col gap-1.5">
      <AnimatePresence initial={false}>
        {showOffline && (
          <motion.div
            key="edge-offline"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={spring.fast}
            className="overflow-hidden"
          >
            <Banner status="error" contrast="high" size="compact" icon={WifiOff} data-edge-banner="offline">
              <BannerTitle>You are offline — messages cannot send until reconnected</BannerTitle>
              <BannerDescription>
                Drafts stay saved locally. Reconnect to dispatch replies to T3.
              </BannerDescription>
            </Banner>
          </motion.div>
        )}

        {showDisconnected && (
          <motion.div
            key="edge-disconnected"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={spring.fast}
            className="overflow-hidden"
          >
            <Banner status="warning" contrast="high" size="compact" icon={WifiOff} data-edge-banner="disconnected">
              <BannerTitle>Connection lost — reconnecting...</BannerTitle>
              <BannerDescription>
                Live updates are paused until the server stream reconnects.
              </BannerDescription>
              {onRetryConnection && (
                <BannerActions>
                  <BannerAction variant="secondary" onClick={onRetryConnection}>
                    Sync now
                  </BannerAction>
                </BannerActions>
              )}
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
                {sub.accountName} is signed out — re-authenticate or switch provider
              </BannerTitle>
              <BannerDescription>
                Replies on this provider cannot run until the session is restored or moved to another slot.
              </BannerDescription>
              {(onSwitchProvider || onOpenHealth) && (
                <BannerActions>
                  {onSwitchProvider && (
                    <BannerAction variant="primary" onClick={onSwitchProvider}>
                      Switch provider
                    </BannerAction>
                  )}
                  {onOpenHealth && (
                    <BannerAction variant="secondary" onClick={onOpenHealth}>
                      Open Health
                    </BannerAction>
                  )}
                </BannerActions>
              )}
            </Banner>
          </motion.div>
        )}

        {showLimited && sub && (
          <motion.div
            key="edge-limited"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={spring.fast}
            className="overflow-hidden"
          >
            <Banner status="warning" contrast="high" size="compact" icon={Gauge} data-edge-banner="limited">
              <BannerTitle>
                Usage limit reached on {sub.accountName}. Switch provider or model.
              </BannerTitle>
              {sub.resetsAt && (
                <BannerDescription>
                  Quota resets {formatRelativeTime(sub.resetsAt)}.
                </BannerDescription>
              )}
              {onSwitchProvider && (
                <BannerActions>
                  <BannerAction variant="primary" onClick={onSwitchProvider}>
                    Switch provider
                  </BannerAction>
                </BannerActions>
              )}
            </Banner>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
