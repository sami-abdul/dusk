import { commsItemIdOf, groupCommsRows, readCommsRow, type CommsRow } from '@dusk/shared/comms-people';
import { isWaitingOnOperator } from '@dusk/shared/sorting';
import { isOperatorSender, openMessages } from '../collectors/comms.js';
import type { Store } from '../db.js';
import type { CommsItem, CommsPerson, RuntimeConfig } from '../types.js';

/** Everyone who waits or has a draft is always listed. The rest is cut here, newest first. */
const LISTED_PEOPLE = 500;

/**
 * The people in Comms, over every stored conversation. Kept in memory and brought up to date from
 * the rows that changed, so a snapshot does not read every conversation again.
 */
export class CommsPeople {
  private readonly rows = new Map<string, { order: number; row: CommsRow }>();
  private groups: ReturnType<typeof groupCommsRows> = { people: [], personOf: new Map() };
  /** False until a read went through to the end, so a failed one is made again in full. */
  private complete = false;

  constructor(
    private readonly store: Store,
    private readonly config: Pick<RuntimeConfig, 'operatorNames' | 'workspaces'>
  ) {}

  private current(): typeof this.groups {
    const noted = this.store.takeChangedComms();
    const changed = this.complete ? noted : 'all';
    if (changed !== 'all' && changed.size === 0) return this.groups;
    this.complete = false;
    if (changed === 'all') this.rows.clear();
    else for (const id of changed) this.rows.delete(id);
    for (const { order, item } of this.store.readCommsInOrder(changed)) {
      this.rows.set(item.id, { order, row: this.read(item) });
    }
    const inOrder = [...this.rows.values()].sort((a, b) => a.order - b.order);
    this.groups = groupCommsRows(inOrder.map(({ row }) => row));
    this.complete = true;
    return this.groups;
  }

  private read(item: CommsItem): CommsRow {
    const team = this.config.workspaces.find((workspace) => workspace.id === item.workspace)?.teamMemberNames ?? [];
    const open = isWaitingOnOperator(item) ? openMessages(item, this.config.operatorNames, team) : [];
    return readCommsRow(item, {
      waitingSince: open.find(({ message }) => message.sentAt)?.message.sentAt,
      isTeammate: (sender) => isOperatorSender(sender, team),
    });
  }

  /** The people of the workspaces that are shown, newest first. */
  list(hiddenWorkspaces: readonly string[] = [], limit = LISTED_PEOPLE): CommsPerson[] {
    const hidden = new Set(hiddenWorkspaces);
    let others = limit;
    return this.current().people.filter((person) => !hidden.has(person.workspace) &&
      (person.conversations.some(({ next }) => next === 'you' || next === 'draft') || others-- > 0));
  }

  /**
   * The person of a stored conversation, also when the list leaves them out. Takes a person's ID too,
   * also one from before two rows became one.
   */
  personOf(id: string): CommsPerson | null {
    const { people, personOf } = this.current();
    const personId = personOf.get(commsItemIdOf(id));
    return people.find((person) => person.id === personId) ?? null;
  }
}
