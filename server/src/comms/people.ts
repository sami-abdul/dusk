import { commsCallDay, commsItemIdOf, groupCommsRows, normalizeChannelGroup, readCommsRow, type CommsRow } from '@dusk/shared/comms-people';
import { isWaitingOnOperator } from '@dusk/shared/sorting';
import { openMessages, teamBesides, teamOrMachine } from '../collectors/comms.js';
import type { Store } from '../db.js';
import { momentOf } from '../person-time.js';
import type { CommsItem, CommsMessage, CommsPerson, CommsPersonConversation, RuntimeConfig } from '../types.js';

/** Everyone who waits or has a draft is always listed. The rest is cut here, newest first. */
const LISTED_PEOPLE = 500;
/** The same for one person's conversations on each channel. Slack files one per message. */
const LISTED_ON_CHANNEL = 10;

/** A stored conversation, draft or call, with what the panel needs from all of a person's at once. */
export interface StoredRow {
  order: number;
  row: CommsRow;
  /** The oldest message stored, and the newest of each side. */
  firstAt: string | null;
  theirsAt: string | null;
  yoursAt: string | null;
  /** When the newest contact in it was. The record of a call says no time, so there it is the latest possible one. */
  lastContact: number;
  /** The T3 thread that wrote a draft. */
  threadId: string | null;
  /** The messages that wait for an answer, with what they ask. */
  open: { message: CommsMessage; asks: string[] }[];
}

/** What the panel needs of a workspace besides the person's own rows. */
interface WorkspaceRows {
  calls: StoredRow[];
  /** The full names of everyone in it, as `commsFullName` spells them. */
  fullNames: Set<string>;
}

/** A person with all their rows, also drafts that were replaced, and what their workspace holds. */
export type PersonDetails = { person: CommsPerson; own: StoredRow[] } & WorkspaceRows;

const isOpen = ({ next }: CommsPersonConversation) => next === 'you' || next === 'draft';

/**
 * A message marked as internal was said among colleagues, not to the person. In Slack every message
 * is, and the other side is a colleague too, so there the mark says nothing.
 */
export function withoutSlackMarks(item: CommsItem): CommsItem {
  if (normalizeChannelGroup(item.channel) !== 'Slack') return item;
  return { ...item, messages: item.messages?.map(({ external: _internal, ...message }) => message) };
}

/** A call was on the day in the name of its file, on the person's clock, and before the file was written. */
function latestCallTime(item: CommsItem): number {
  const written = Date.parse(item.lastActivityAt ?? item.updatedAt);
  const day = commsCallDay(item);
  return day ? Math.min(written, momentOf(Date.parse(`${day}T24:00Z`))) : written;
}

function listed(person: CommsPerson): CommsPerson {
  const onChannel = new Map<string, number>();
  const conversations = person.conversations.filter((entry) => {
    const count = onChannel.get(entry.channelGroup) ?? 0;
    onChannel.set(entry.channelGroup, count + 1);
    return count < LISTED_ON_CHANNEL || isOpen(entry);
  });
  const older = person.conversations.length - conversations.length;
  return older > 0 ? { ...person, conversations, olderConversations: older } : person;
}

/**
 * The people in Comms, over every stored conversation. Kept in memory and brought up to date from
 * the rows that changed, so a snapshot does not read every conversation again.
 */
export class CommsPeople {
  private readonly rows = new Map<string, StoredRow>();
  private groups: ReturnType<typeof groupCommsRows> = { people: [], personOf: new Map() };
  /** The rows by person and by workspace. Made when a panel first asks after a change. */
  private index: { own: Map<string | undefined, StoredRow[]>; workspaces: Map<string, WorkspaceRows> } | null = null;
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
    this.index = null;
    if (changed === 'all') this.rows.clear();
    else for (const id of changed) this.rows.delete(id);
    for (const { order, item } of this.store.readCommsInOrder(changed)) {
      this.rows.set(item.id, this.read(order, item));
    }
    const inOrder = [...this.rows.values()].sort((a, b) => a.order - b.order);
    this.groups = groupCommsRows(inOrder.map(({ row }) => row));
    this.complete = true;
    return this.groups;
  }

  teamOf(workspaceId: string): string[] {
    return this.config.workspaces.find((workspace) => workspace.id === workspaceId)?.teamMemberNames ?? [];
  }

  private read(order: number, stored: CommsItem): StoredRow {
    const item = withoutSlackMarks(stored);
    const team = this.teamOf(item.workspace);
    const isSomeoneElse = teamOrMachine(teamBesides(team, [item.contact]));
    const open = isWaitingOnOperator(item) ? openMessages(item, this.config.operatorNames, team) : [];
    const dated = open.map(({ message }) => message).filter((message) => message.sentAt);
    // A question a teammate left for the operator is no word of the person. Alone it still waits.
    const theirs = dated.find((message) => message.external !== false && !isSomeoneElse(message.sender)) ?? dated[0];
    const row = readCommsRow(item, { waitingSince: theirs?.sentAt, isSomeoneElse });
    const said = row.kind === 'chat' ? (item.messages ?? []).filter((message) => message.sentAt && message.external !== false) : [];
    // In a group everyone but the operator is the other side.
    const isNotThem = row.group ? teamOrMachine([]) : isSomeoneElse;
    const sentDraft = row.kind === 'draft' && item.state === 'approved' ? item.updatedAt : null;
    const firstAt = said[0]?.sentAt ?? (row.kind === 'call' ? commsCallDay(item) : sentDraft);
    const theirsAt = said.findLast((message) => !message.isOperator && !isNotThem(message.sender))?.sentAt ?? null;
    const yoursAt = item.linkedReply?.answer?.at ?? said.findLast((message) => message.isOperator)?.sentAt ?? sentDraft;
    return {
      order,
      row,
      firstAt,
      theirsAt,
      yoursAt,
      // Also what your team wrote to them.
      lastContact: row.kind === 'call' ? latestCallTime(item) : Math.max(...[firstAt, said.at(-1)?.sentAt, yoursAt].map((at) => Date.parse(at ?? '') || 0)),
      threadId: row.kind === 'draft' ? item.threadId : null,
      open,
    };
  }

  /** The people of the workspaces that are shown, newest first. */
  list(hiddenWorkspaces: readonly string[] = [], limit = LISTED_PEOPLE): CommsPerson[] {
    const hidden = new Set(hiddenWorkspaces);
    let others = limit;
    return this.current().people
      .filter((person) => !hidden.has(person.workspace) && (person.conversations.some(isOpen) || others-- > 0))
      .map(listed);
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

  detailsOf(id: string): PersonDetails | null {
    const person = this.personOf(id);
    if (!person) return null;
    const { own, workspaces } = this.index ??= this.indexRows();
    return { person, own: own.get(person.id) ?? [], ...workspaces.get(person.workspace)! };
  }

  private indexRows(): NonNullable<typeof this.index> {
    const workspaces = new Map<string, WorkspaceRows>();
    for (const entry of this.rows.values()) {
      const { workspace, kind, group, fullName } = entry.row;
      const { calls, fullNames } = workspaces.get(workspace) ?? { calls: [], fullNames: new Set<string>() };
      workspaces.set(workspace, { calls, fullNames });
      if (kind === 'call') calls.push(entry);
      if (kind === 'chat' && !group && fullName) fullNames.add(fullName);
    }
    return { own: Map.groupBy(this.rows.values(), ({ row }) => this.groups.personOf.get(row.itemId)), workspaces };
  }
}
