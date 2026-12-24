import { useEffect, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { ChatAvatar } from '@/components/chat/ChatBubble';
import { spring } from '@/lib/springs';
import type { ActiveRunInfo } from '@/lib/types';

export function formatWorkingElapsed(
  startedAtIso: string | null | undefined,
  nowMs = Date.now()
): string | null {
  if (!startedAtIso) return null;
  const startMs = Date.parse(startedAtIso);
  if (!Number.isFinite(startMs)) return null;
  const sec = Math.max(0, Math.floor((nowMs - startMs) / 1000));
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) {
    const mins = Math.floor(sec / 60);
    const remSec = sec % 60;
    return `${mins}m ${remSec}s`;
  }
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  return `${hrs}h ${mins}m`;
}

/** Says under a conversation that the agent is at work, and since when. `nowMs` is a fixed clock for tests. */
export function AgentWorkingRow({ run, nowMs }: { run: ActiveRunInfo | null; nowMs?: number }) {
  const reducedMotion = useReducedMotion();
  const startedAt = run?.startedAt ?? null;
  const [liveNowMs, setLiveNowMs] = useState<number>(() => nowMs ?? Date.now());

  useEffect(() => {
    if (nowMs !== undefined || !startedAt) return;
    setLiveNowMs(Date.now());
    const timer = setInterval(() => setLiveNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [nowMs, startedAt]);

  const elapsed = formatWorkingElapsed(startedAt, nowMs ?? liveNowMs);

  return (
    <AnimatePresence initial={false}>
      {run && (
        <motion.div
          key="agent-working-bubble"
          role="status"
          aria-live="polite"
          data-agent-working
          data-run-status={run.status}
          initial={reducedMotion ? false : { opacity: 0, y: 6, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={reducedMotion ? undefined : { opacity: 0, y: 4, scale: 0.97, transition: spring.fast.exit }}
          transition={reducedMotion ? { duration: 0 } : spring.fast}
          className="mt-2.5 flex items-end justify-start gap-2"
        >
          <ChatAvatar name="Agent" />
          <div
            style={{ borderRadius: '18px 18px 18px 5px' }}
            className="inline-flex items-center gap-2.5 bg-[var(--bubble-in)] px-3.5 py-2.5 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]"
          >
            <span aria-hidden className="inline-flex items-center gap-1">
              <span className="ci-breathe size-1.5 rounded-full bg-[var(--brand)]" />
              <span
                className="ci-breathe size-1.5 rounded-full bg-[var(--brand)]"
                style={{ animationDelay: '220ms' }}
              />
              <span
                className="ci-breathe size-1.5 rounded-full bg-[var(--brand)]"
                style={{ animationDelay: '440ms' }}
              />
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span>{elapsed === null ? 'Agent is working...' : run.status === 'starting' ? 'Agent is starting' : 'Agent is working'}</span>
              {elapsed !== null && (
                <>
                  <span aria-hidden className="text-[var(--ink-tertiary)]">
                    ·
                  </span>
                  <span
                    data-working-elapsed
                    className="font-mono text-[11.5px] tabular-nums text-[var(--ink-tertiary)]"
                  >
                    {elapsed}
                  </span>
                </>
              )}
            </span>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
