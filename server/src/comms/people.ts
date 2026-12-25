import { commsCallDay, commsItemIdOf, groupCommsRows, normalizeChannelGroup, readCommsRow, type CommsRow } from '@dusk/shared/comms-people';
import { isWaitingOnOperator } from '@dusk/shared/sorting';
import { openMessages, ownWords, teamBesides, teamOrMachine } from '../collectors/comms.js';
import type { Store, StoredTurnReading } from '../db.js';
import { momentOf } from '../person-time.js';
import type { CommsItem, CommsMessage, CommsPerson, CommsPersonConversation, RuntimeConfig } from '../types.js';
import type { FirstLookMessage } from './first-look.js';
import { namesOf } from './own-messages.js';
import { chatIdentityForRow, chatTurnStateForChat, isTurnEligibleRow, mergeChatMessages } from './turn-question.js';

/** Everyone who waits or has a draft is always listed. The rest is cut here, newest first. */
const LISTED_PEOPLE = 500;
/** The same for one person's conversations on each channel. Slack files one per message. */
const LISTED_ON_CHANNEL = 10;

/** A stored conversation, draft or call, with what the panel needs from all of a person's at once. */
export interface StoredRow {
  order: number;
  row: CommsRow;
  /** The group it stands in, null when it stands in none. */
  groupId: string | null;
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
  /** Matching plan turn reading for this chat's current messages, or null. */
  turnReading: StoredTurnReading | null;
}

/** What the panel needs of a workspace besides the person's own rows. */
interface WorkspaceRows {
  calls: StoredRow[];
  /** The full names of everyone in it, as `commsFullName` spells them. */
  fullNames: Set<string>;
}

/** A person with all their rows, also drafts that were replaced, and what their workspace holds. */
export type PersonDetails = { person: CommsPerson; own: StoredRow[] } & WorkspaceRows;

/** The people as they are while some groups are hidden: nothing that stands in one of those is known of them. */
interface Seen {
  rows: StoredRow[];
  people: CommsPerson[];
  personOf: Map<string, string>;
  /** The rows by person and by workspace. Made when a panel first asks. */
  index?: { own: Map<string | undefined, StoredRow[]>; workspaces: Map<string, WorkspaceRows> };
}
/** One with the hidden groups left out and one with everything is all that is asked for between two changes. */
const SEEN_KEPT = 3;
const NOTHING_HIDDEN: ReadonlySet<string> = new Set();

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
  /** By the groups that are hidden, until a row changes. */
  private readonly seen = new Map<string, Seen>();
  /** False until a read went through to the end, so a failed one is made again in full. */
  private complete = false;
  /** The person's names that the rows were read with. What waits on them rests on these. */
  private readWith = '';

  constructor(
    private readonly store: Store,
    private readonly config: Pick<RuntimeConfig, 'operatorNames' | 'me' | 'workspaces'>
  ) {}

  private current(hiddenGroups: ReadonlySet<string>): Seen {
    const noted = this.store.takeChangedComms();
    const names = JSON.stringify(namesOf(this.config));
    const changed = this.complete && names === this.readWith ? noted : 'all';
    this.readWith = names;
    if (changed === 'all' || changed.size > 0) {
      this.complete = false;
      this.seen.clear();
      if (changed === 'all') this.rows.clear();
      else for (const id of changed) this.rows.delete(id);
      for (const { order, item } of this.store.readCommsInOrder(changed)) {
        this.rows.set(item.id, this.read(order, item));
      }
      this.complete = true;
    }
    const key = [...hiddenGroups].sort().join('\n');
    const known = this.seen.get(key);
    if (known) return known;
    const rows = [...this.rows.values()].filter(({ groupId }) => !groupId || !hiddenGroups.has(groupId))
      .sort((a, b) => a.order - b.order);
    const seen: Seen = { rows, ...groupCommsRows(rows.map(({ row }) => row)) };
    if (this.seen.size >= SEEN_KEPT) this.seen.clear();
    this.seen.set(key, seen);
    return seen;
  }

  teamOf(workspaceId: string): string[] {
    return this.config.workspaces.find((workspace) => workspace.id === workspaceId)?.teamMemberNames ?? [];
  }

  private read(order: number, stored: CommsItem): StoredRow {
    const item = withoutSlackMarks(stored);
    const team = this.teamOf(item.workspace);
    const isSomeoneElse = teamOrMachine(teamBesides(team, [item.contact]));
    const { chatKey, isGroup, subject } = chatIdentityForRow(stored);
    const storedTurn = this.store.getCommsTurn(stored.workspace, chatKey);
    // Hash the original stored row BEFORE stripping Slack marks (`external: false`), matching CommsTurns.
    let turnReading: StoredTurnReading | null = null;
    if (storedTurn && !storedTurn.undone) {
      const singleHash = chatTurnStateForChat((stored.messages ?? []) as FirstLookMessage[], stored.channel, subject, isGroup);
      if (storedTurn.state === singleHash) {
        turnReading = storedTurn;
      } else if (stored.linkedReply && isTurnEligibleRow(stored)) {
        const siblings = this.store
          .listCommsInWorkspace(stored.workspace)
          .filter((row) => {
            if (row.id === stored.id || !isTurnEligibleRow(row)) return false;
            const identity = chatIdentityForRow(row);
            return identity.kind === 'chat' && identity.chatKey === chatKey;
          });
        const merged = mergeChatMessages([...siblings, stored]);
        if (storedTurn.state === chatTurnStateForChat(merged, stored.channel, subject, isGroup)) {
          turnReading = storedTurn;
        }
      }
    }
    const sinceMsg = turnReading?.waits && turnReading.sinceId
      ? (item.messages ?? []).find((m) => m.id === turnReading.sinceId)
      : undefined;
    let open = isWaitingOnOperator(item) ? openMessages(item, namesOf(this.config), team) : [];
    if (isWaitingOnOperator(item) && open.length === 0 && sinceMsg) {
      open = [{ message: { ...sinceMsg, text: ownWords(sinceMsg.text) }, asks: [] }];
    }
    const dated = open.map(({ message }) => message).filter((message) => message.sentAt);
    // A question a teammate left for the operator is no word of the person. Alone it still waits.
    const theirs = dated.find((message) => message.external !== false && !isSomeoneElse(message.sender)) ?? dated[0];
    const row = readCommsRow(item, { waitingSince: sinceMsg?.sentAt ?? theirs?.sentAt, isSomeoneElse });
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
      groupId: item.groupId ?? null,
      firstAt,
      theirsAt,
      yoursAt,
      // Also what your team wrote to them.
      lastContact: row.kind === 'call' ? latestCallTime(item) : Math.max(...[firstAt, said.at(-1)?.sentAt, yoursAt].map((at) => Date.parse(at ?? '') || 0)),
      threadId: row.kind === 'draft' ? item.threadId : null,
      open,
      turnReading,
    };
  }

  /** The people with something in a group that is shown, newest first. */
  list(hiddenGroups = NOTHING_HIDDEN, limit = LISTED_PEOPLE): CommsPerson[] {
    let others = limit;
    return this.current(hiddenGroups).people
      .filter((person) => person.conversations.some(isOpen) || others-- > 0)
      .map(listed);
  }

  /** Every person in the groups that are shown, without the snapshot's cap. */
  all(hiddenGroups = NOTHING_HIDDEN): readonly CommsPerson[] {
    return this.current(hiddenGroups).people;
  }

  /**
   * The person of a stored conversation, also when the list leaves them out. Takes a person's ID too,
   * also one from before two rows became one.
   */
  personOf(id: string, hiddenGroups = NOTHING_HIDDEN): CommsPerson | null {
    const { people, personOf } = this.current(hiddenGroups);
    const personId = personOf.get(commsItemIdOf(id));
    return people.find((person) => person.id === personId) ?? null;
  }

  detailsOf(id: string, hiddenGroups = NOTHING_HIDDEN): PersonDetails | null {
    const person = this.personOf(id, hiddenGroups);
    if (!person) return null;
    const seen = this.current(hiddenGroups);
    const { own, workspaces } = seen.index ??= indexRows(seen);
    return { person, own: own.get(person.id) ?? [], ...workspaces.get(person.workspace)! };
  }
}

function indexRows({ rows, people, personOf }: Seen): NonNullable<Seen['index']> {
  const workspaces = new Map<string, WorkspaceRows>();
  // A draft does not say that it is for a group. It stands with the group of that name.
  const groups = new Set(people.filter((person) => person.kind === 'group').map(({ id }) => id));
  for (const entry of rows) {
    const { workspace, kind, group, fullName, conversation } = entry.row;
    const { calls, fullNames } = workspaces.get(workspace) ?? { calls: [], fullNames: new Set<string>() };
    workspaces.set(workspace, { calls, fullNames });
    if (kind === 'call') calls.push(entry);
    // Nor is somebody known by a draft that was dropped: they are in no list.
    if (kind !== 'call' && conversation && !group && fullName && !groups.has(personOf.get(entry.row.itemId) ?? '')) fullNames.add(fullName);
  }
  return { own: Map.groupBy(rows, ({ row }) => personOf.get(row.itemId)), workspaces };
}
