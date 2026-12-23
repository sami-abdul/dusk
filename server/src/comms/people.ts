import { groupCommsRows, readCommsRow, type CommsRow } from '@dusk/shared/comms-people';
import type { Store } from '../db.js';
import type { CommsPerson } from '../types.js';

/** Everyone who waits or has a draft is always listed. The rest is cut here, newest first. */
const LISTED_PEOPLE = 500;

type Groups = ReturnType<typeof groupCommsRows>;

/**
 * The people in Comms, over every stored conversation. Kept in memory and brought up to date from
 * the rows that changed, so a snapshot does not read every conversation again.
 */
export class CommsPeople {
  private readonly rows = new Map<string, { order: number; row: CommsRow }>();
  private groups: Groups = { people: [], personOf: new Map() };

  constructor(private readonly store: Store) {}

  private current(): Groups {
    const changed = this.store.takeChangedComms();
    if (changed !== 'all' && changed.size === 0) return this.groups;
    if (changed === 'all') this.rows.clear();
    else for (const id of changed) this.rows.delete(id);
    for (const { order, item } of this.store.readCommsInOrder(changed)) {
      this.rows.set(item.id, { order, row: readCommsRow(item) });
    }
    const inOrder = [...this.rows.values()].sort((a, b) => a.order - b.order);
    this.groups = groupCommsRows(inOrder.map(({ row }) => row));
    return this.groups;
  }

  /** The people of the workspaces that are shown, newest first. */
  list(hiddenWorkspaces: readonly string[] = [], limit = LISTED_PEOPLE): CommsPerson[] {
    const hidden = new Set(hiddenWorkspaces);
    let others = limit;
    return this.current().people.filter((person) => !hidden.has(person.workspace) &&
      (person.conversations.some(({ next }) => next === 'you' || next === 'draft') || others-- > 0));
  }

  /** The person a stored conversation belongs to, also one that is not listed, such as a replaced draft. */
  personIdOf(itemId: string): string | null {
    return this.current().personOf.get(itemId) ?? null;
  }
}
