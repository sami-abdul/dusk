import { useSyncExternalStore } from 'react';
import { isInsideT3 } from './inside-t3';

/** How this browser tells of a new card: not at all, with notifications, or with notifications and a sound. */
export const ALERT_CHOICES = ['off', 'notices', 'sound'] as const;
export type AlertChoice = (typeof ALERT_CHOICES)[number];

export const ALERT_CHOICE_KEY = 'command-inbox-alert-choice';

/** The choice in a browser that keeps nothing. It lasts as long as the page. */
let unkept: AlertChoice | null = null;
const listeners = new Set<() => void>();

/**
 * What was chosen in this browser, in any of its windows. Null as long as nobody chose. T3's window tells of new cards from
 * the start, because it needs no yes for that.
 */
export function chosenAlerts(): AlertChoice | null {
  if (unkept) return unkept;
  const unchosen = isInsideT3() ? 'notices' : null;
  try {
    const kept = localStorage.getItem(ALERT_CHOICE_KEY);
    return ALERT_CHOICES.find((choice) => choice === kept) ?? unchosen;
  } catch {
    return unchosen;
  }
}

export function chooseAlerts(choice: AlertChoice): void {
  unkept = null;
  try {
    localStorage.setItem(ALERT_CHOICE_KEY, choice);
  } catch {
    unkept = choice;
  }
  for (const listener of listeners) listener();
}

function follow(listener: () => void): () => void {
  // Only the other windows of the browser hear this one. Without a name everything was removed.
  const elsewhere = ({ key }: StorageEvent) => {
    if (key === ALERT_CHOICE_KEY || key === null) listener();
  };
  listeners.add(listener);
  window.addEventListener('storage', elsewhere);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', elsewhere);
  };
}

export const useAlertChoice = (): AlertChoice | null => useSyncExternalStore(follow, chosenAlerts, () => null);
