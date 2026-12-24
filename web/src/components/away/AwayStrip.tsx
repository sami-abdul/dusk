import { useLayoutEffect, useRef } from 'react';
import { CopyAction } from '@/components/rich/CopyAction';
import { useVisualViewport } from '@/hooks/useVisualViewport';
import { formatLocalTime } from '@/lib/api';
import { lastAlive, useAwayToTell } from '@/lib/away';
import { awayWords, START_WITH, type Away } from '@/lib/away-words';
import { duskAbout } from '@/lib/dusk-about';
import { onDuskComputer } from '@/lib/dusk-computer';
import './away.css';

/**
 * Says on top of everything that Dusk is away. The rest of the page moves down by the height of the
 * line, so it covers nothing. `hasState` is false while the page has nothing of Dusk's to show.
 */
export function AwayStrip({ hasState }: { hasState: boolean }) {
  const away = useAwayToTell();
  const line = useRef<HTMLDivElement>(null);
  // An iPhone pushes the page up under its keyboard. The line stays on what is seen of it.
  const top = useVisualViewport(away !== null)?.top;

  useLayoutEffect(() => {
    const box = line.current;
    if (!away || !box) return;
    const root = document.documentElement;
    const fit = () => root.style.setProperty('--away-height', `${box.offsetHeight}px`);
    fit();
    root.toggleAttribute('data-away', true);
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit);
    watch?.observe(box);
    return () => {
      watch?.disconnect();
      root.removeAttribute('data-away');
      root.style.removeProperty('--away-height');
    };
  }, [away]);

  return (
    <div ref={line} role="status" data-away-strip={away ?? undefined} className={away ? 'away-strip' : undefined} style={top ? { top } : undefined}>
      {away && <Line away={away} hasState={hasState} />}
    </div>
  );
}

/** The hour, and the day too once that was another day. */
function when(at: number): string {
  const then = new Date(at);
  return then.toDateString() === new Date().toDateString()
    ? then.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
    : formatLocalTime(then.toISOString());
}

function Line({ away, hasState }: { away: Away; hasState: boolean }) {
  const here = onDuskComputer();
  const { name, command } = duskAbout();
  const { title, hint } = awayWords(away, here ? null : name);
  const start = here && away !== 'silent' ? command : '';
  return (
    <>
      <p>
        <strong>{title}.</strong> {start ? START_WITH : hint}
      </p>
      {start && (
        <span className="away-start">
          <code>{start}</code>
          <CopyAction label="Copy" getText={() => start} />
        </span>
      )}
      <p>
        {hasState && `What you see is from ${when(lastAlive())}. `}
        This page carries on by itself.
      </p>
    </>
  );
}
