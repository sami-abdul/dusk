import { useEffect, useState } from 'react';

/** Longer than the second press of a double click, and shorter than it takes to read what a button does. */
const IN_SIGHT_MS = 1000;

/**
 * Whether a person can have read something before they press a button after its end. `startRef` goes to a mark before the
 * first word, and `endRef` to the row of buttons, which has to be in sight for a moment: the next card opens in the place
 * of the one that was answered, so a press that comes sooner was meant for that one.
 */
export function useReadThrough() {
  const [start, startRef] = useState<HTMLElement | null>(null);
  const [end, endRef] = useState<HTMLElement | null>(null);
  const [seen, setSeen] = useState({ start: false, end: false });
  const [isRead, setIsRead] = useState(false);
  useEffect(() => {
    if (!start || !end) return;
    if (typeof IntersectionObserver === 'undefined') return setSeen({ start: true, end: true });
    const observer = new IntersectionObserver((entries) => setSeen((before) => entries.reduce((now, { target, isIntersecting }) => (target === start
      ? { ...now, start: now.start || isIntersecting } : { ...now, end: isIntersecting }), before)));
    observer.observe(start);
    observer.observe(end);
    return () => {
      observer.disconnect();
      setSeen({ start: false, end: false });
    };
  }, [start, end]);
  const isBoth = seen.start && seen.end;
  useEffect(() => {
    if (!isBoth) return;
    const timer = setTimeout(() => setIsRead(true), IN_SIGHT_MS);
    return () => {
      clearTimeout(timer);
      setIsRead(false);
    };
  }, [isBoth]);
  return {
    startRef, endRef, isRead,
    /** Leads to the first word. Null unless the buttons are in sight and that word never was. */
    toStart: start && seen.end && !seen.start ? () => start.scrollIntoView({ block: 'center' }) : null,
  };
}
