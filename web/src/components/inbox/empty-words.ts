import { BRAND, type DashboardSnapshot } from '@dusk/shared';
import { nothingComesIn, partlyMissing } from '@/components/health/t3-words';
import type { EmptyInboxWords } from '@/components/inbox/EmptyInbox';
import type { QueueStatusTab } from '@/components/inbox/InboxQueue';

const NOTHING: Record<QueueStatusTab, EmptyInboxWords> = {
  open: { kind: 'clear', title: "You're caught up", line: 'Nothing waits on your decision right now.' },
  later: { kind: 'clear', title: 'Nothing snoozed', line: 'Snoozed items return here until their reminder arrives.' },
  closed: { kind: 'clear', title: 'Nothing closed', line: 'Completed and hidden cards appear here.' },
};

/** The cards of a tab that the list leaves out. */
const OUTSIDE: Record<QueueStatusTab, [one: string, many: string]> = {
  open: ['One card waits', 'cards wait'], later: ['One snoozed card is', 'snoozed cards are'], closed: ['One closed card is', 'closed cards are'],
};

/** Neither a T3 nor a tool is connected, so nothing can come in: the two ways out. */
function unconnectedWords(t3: NonNullable<DashboardSnapshot['unconnected']>, there: string | null): EmptyInboxWords {
  const where = there ? ` on ${there},` : '';
  const ways = t3 === 'not_opened' ? `Open T3 Code once${where} or connect a tool` : `Connect T3${where} or a tool`;
  return {
    kind: 'unconnected', title: 'Nothing is connected yet', line: `${ways}, and what needs you comes in here.`,
    getT3: t3 === 'not_installed', fix: { text: 'Connect a tool', to: 'connectors' },
  };
}

/**
 * What a list without cards says. "Caught up" is true only of what can be read and of what the list shows, so
 * this names whatever is in the way: a T3 that is not connected, cards outside the view that the person picked,
 * older threads that were left out, and a machine that does not answer.
 */
export function emptyWords({ tab, searched, outside, leftOut, t3, unconnected, there }: {
  tab: QueueStatusTab;
  /** The person typed a search. */
  searched: boolean;
  /** How many cards of this tab the list leaves out, such as those of another group. */
  outside: number;
  /** Threads or questions of T3 were not read, which a line on top of the Inbox says. */
  leftOut: boolean;
  /** The computer the app runs on, while the page is open on another one. */
  there: string | null;
} & Pick<DashboardSnapshot, 't3' | 'unconnected'>): EmptyInboxWords {
  if (searched) return { kind: 'clear', title: 'No matching cards', line: 'Try clearing or widening your queue filter.' };
  const [one, many] = OUTSIDE[tab];
  const elsewhere = outside > 0 && `${outside === 1 ? one : `${outside} ${many}`} outside this view.`;
  if (tab !== 'open') return elsewhere ? { kind: 'clear', title: `${NOTHING[tab].title} here`, line: elsewhere } : NOTHING[tab];

  const say = (...lines: (string | false | undefined)[]) => lines.filter(Boolean).join(' ');
  const nothingIn = unconnected ? unconnectedWords(unconnected, there) : nothingComesIn(t3);
  if (nothingIn) return { ...nothingIn, line: say(nothingIn.line, elsewhere) };
  const missing = partlyMissing(t3);
  const older = leftOut && 'An older question may still wait in T3. The line above says what was left out.';
  return {
    kind: leftOut ? 'partial' : 'clear',
    title: elsewhere ? 'Nothing waits here' : leftOut ? `Nothing waits in what ${BRAND.name} read` : NOTHING.open.title,
    line: say(elsewhere || (!leftOut && NOTHING.open.line), older, missing?.line),
    ...(missing?.fix && { fix: missing.fix }),
  };
}
