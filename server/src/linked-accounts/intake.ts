import type { HealthCheck, ToolIntake, TrackerItem } from '@dusk/shared/types';
import { BRAND } from '@dusk/shared/brand';
import { isTrackerAuthError } from '../collectors/health.js';
import { CONNECTOR_CATALOG } from '../connectors/catalog.js';
import { connectorName, linkedCheckId, linkedItemFingerprint } from './cards.js';
import { MAX_ITEMS_PER_ACCOUNT } from './feed.js';

/**
 * What a connected tool brought in, for its row in setup and Settings. It is counted from what the
 * inbox holds, and only once a sync pass that began after the connect has stored all it read. Until
 * then the row says that Dusk is reading, so no row shows a count that is about to change.
 */

/** `refused`: the tracker turned down the key in Dusk's settings file, which files no sign-in alert of its own. */
export type ToolRead = ToolIntake | 'refused' | null;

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
  private started: ReadonlyMap<string, number> | null = null;
  private stored: {
    generations: ReadonlyMap<string, number>;
    health: ReadonlyMap<string, HealthCheck>;
    cutShort: ReadonlySet<string>;
  } | null = null;

  constructor(private readonly deps: ToolReadsDeps) {}

  /** A full sync pass begins to read accounts. Passes never overlap. */
  passStarted(): void {
    this.started = new Map(CONNECTOR_CATALOG.map(({ id }) => [id, this.deps.generation(id)]));
  }

  /**
   * That pass has stored its cards and tracker items. One that failed never gets here. `cutShort`
   * names the trackers whose read left some items out and stored the others.
   */
  passStored(health: readonly HealthCheck[], cutShort: readonly string[] = []): void {
    if (!this.started) return;
    this.stored = {
      generations: this.started,
      health: new Map(health.map((row) => [row.id, row])),
      cutShort: new Set(cutShort),
    };
  }

  /** What came in from a connected tool. Null for a tool Dusk reads nothing from. */
  of(id: string): ToolRead {
    if (!LINKED[id] && !isTracker(id)) return null;
    if (this.stored?.generations.get(id) !== this.deps.generation(id)) {
      return { state: 'reading', line: 'Reading what waits on you…' };
    }
    const row = this.stored.health.get(isTracker(id) ? `connector:${id}` : linkedCheckId(id));
    if (row?.state === 'ok' || this.stored.cutShort.has(id)) {
      return { state: 'read', line: isTracker(id) ? this.assigned(id) : this.waiting(id) };
    }
    // One project that refuses says nothing about the key when the others were read.
    if (isTracker(id) && row && !/\bpartial\b/i.test(row.summary) && isTrackerAuthError(row.summary)) return 'refused';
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
