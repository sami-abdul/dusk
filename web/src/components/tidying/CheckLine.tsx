import { useEffect, useRef, useState } from 'react';
import { readWords } from '@/lib/comms-words';
import './plan-cards.css';

/** T3 often answers at once. That it is being checked stays for this long all the same, so a press shows. */
const SHOWN_MS = 600;
const MINUTE = 60_000;

/**
 * Follows "Check again". `checking` is on from a press until the read has ended, and long enough to be seen.
 * `at` is when the list was read last: as this page saw a read end, or `readAt`, the time that came with it.
 */
export function useChecks(reading: boolean, readAt: string | null = null) {
  const [ended, setEnded] = useState<string | null>(null);
  const [pressed, setPressed] = useState<number | null>(null);
  const wasReading = useRef(reading);
  useEffect(() => {
    if (wasReading.current && !reading) setEnded(new Date().toISOString());
    wasReading.current = reading;
  }, [reading]);
  useEffect(() => {
    if (pressed === null || reading) return;
    const timer = setTimeout(() => setPressed(null), pressed + SHOWN_MS - Date.now());
    return () => clearTimeout(timer);
  }, [pressed, reading]);
  const at = [ended, readAt].filter((time) => time !== null).sort().at(-1) ?? null;
  return { checking: pressed !== null, at, press: () => setPressed(Date.now()) };
}

/** Beside "Check again": that T3 is being checked, then when that was last and what came of it. */
export function CheckLine({ checking, at, found }: Omit<ReturnType<typeof useChecks>, 'press'> & { found?: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), MINUTE / 2);
    return () => clearInterval(timer);
  }, [at]);
  const last = at && readWords(at, now);
  return (
    // Read out after a press, and not again each time the minutes go on.
    <span role="status" aria-live={checking || now - Date.parse(at ?? '') < MINUTE ? 'polite' : 'off'} className="plan-checked" data-plan-checked>
      {checking ? 'Checking T3…' : last && (found ? `${last}. ${found}` : last)}
    </span>
  );
}
