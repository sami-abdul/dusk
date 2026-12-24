import type { ToolIntake, TrackerItem } from '@dusk/shared/types';
import { BRAND } from '@dusk/shared/brand';
import { isTrackerAuthError } from '../collectors/health.js';
import type { FiledAccount } from './account-reads.js';
import { connectorName, linkedItemFingerprint } from './cards.js';
import { MAX_ITEMS_PER_ACCOUNT } from './feed.js';

/**
 * What a connected tool brought in, for its row in setup and Settings. It is counted from what the
 * inbox holds, and only once a read that began after the connect has stored all it brought. Until
 * then the row says that Dusk is reading, so no row shows a count that is about to change.
 */

/** `refused`: the tracker turned down the key in Dusk's settings file, which files no sign-in alert of its own. */
export type ToolRead = ToolIntake | 'refused' | null;

/** What the last read of one account came to. */
type StoredRead = Pick<FiledAccount, 'id' | 'generation' | 'health' | 'read'>;

export interface ToolReadsDeps {
  /** Moves on with every connect and Disconnect of a tool. */
  generation(connectorId: string): number;
  /** Fingerprints of the open cards that start with `prefix`. */
  openFingerprints(prefix: string): string[];
  trackerItems(): Pick<TrackerItem, 'source' | 'ownerBucket' | 'isOverdue' | 'isDueToday'>[];
}

const some = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;
const NOTHING = 'Nothing waits on you now';

/** The kinds of things one account's cards are, from the ids after `linked:<connector>:`. */
type Kinds = (ids: string[]) => string[];
const kind = (one: string): Kinds => (ids) => (ids.length > 0 ? [some(ids.length, one)] : []);

const LINKED: Readonly<Record<string, { kinds: Kinds; on: string }>> = {
  github: {
    kinds: (ids) => {
      const pulls = ids.filter((id) => /\/pull\/\d+$/.test(id)).length;
      return [
        ...(pulls > 0 ? [some(pulls, 'pull request')] : []),
        ...(ids.length > pulls ? [some(ids.length - pulls, 'issue')] : []),
      ];
    },
    on: 'you',
  },
  gitlab: { kinds: kind('to-do'), on: 'you' },
  jira: { kinds: kind('ticket'), on: 'you' },
  slack: { kinds: kind('message'), on: 'your reply' },
  missive: { kinds: kind('conversation'), on: 'your reply' },
  'outlook-zoho': { kinds: kind('email'), on: 'your reply' },
};
const isTracker = (id: string): id is 'linear' | 'plane' => id === 'linear' || id === 'plane';

export class ToolReads {
  private readonly reads = new Map<string, StoredRead>();

  constructor(private readonly deps: ToolReadsDeps) {}

  /** A read of this account has stored its cards or tracker items, or that it failed. */
  stored(read: StoredRead): void {
    this.reads.set(read.id, read);
  }

  /** A new read of this account begins, because the person asked for one. */
  again(id: string): void {
    this.reads.delete(id);
  }

  /** What came in from a connected tool. Null for a tool Dusk reads nothing from. */
  of(id: string): ToolRead {
    if (!LINKED[id] && !isTracker(id)) return null;
    const last = this.reads.get(id);
    if (last?.generation !== this.deps.generation(id)) return { state: 'reading', line: 'Reading what waits on you…' };
    if (last.read) return { state: 'read', line: isTracker(id) ? this.assigned(id) : this.waiting(id) };
    // One project that refuses says nothing about the key when the others were read.
    const summary = last.health?.summary ?? '';
    if (isTracker(id) && !/\bpartial\b/i.test(summary) && isTrackerAuthError(summary)) return 'refused';
    return { state: 'failed', line: `${BRAND.name} could not read ${connectorName(id)} just now. It tries again by itself.` };
  }

  private waiting(id: string): string {
    const prefix = linkedItemFingerprint({ connectorId: id, externalId: '' });
    const ids = this.deps.openFingerprints(prefix).map((fingerprint) => fingerprint.slice(prefix.length));
    if (ids.length === 0) return NOTHING;
    const { kinds, on } = LINKED[id];
    // A long list is cut short when it is read, so its count is only the least there is.
    const least = ids.length >= MAX_ITEMS_PER_ACCOUNT ? 'At least ' : '';
    return `${least}${kinds(ids).join(' and ')} ${ids.length === 1 ? 'waits' : 'wait'} on ${on}`;
  }

  private assigned(source: 'linear' | 'plane'): string {
    const mine = this.deps.trackerItems().filter((item) => item.source === source && item.ownerBucket === 'me');
    if (mine.length === 0) return 'No open issues for you now';
    const due = mine.filter((item) => item.isOverdue || item.isDueToday).length;
    const issues = `${some(mine.length, 'open issue')} ${mine.length === 1 ? 'is' : 'are'} assigned to you`;
    return due > 0 ? `${issues}, ${due} ${due === 1 ? 'is' : 'are'} due` : issues;
  }
}
