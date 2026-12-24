import type { CommsPeople, StoredRow } from '../../comms/people.js';
import type { CommsPerson, CommsPersonConversation } from '../../types.js';
import type { FoundList } from '../found/look.js';
import { People } from '../found/people.js';
import { namesIn } from '../found/standing.js';
import type { Matters, Waiting } from './matters.js';
import type { Said } from './talks.js';

/** The people in Comms as somebody of one group may see them, by what they are called there. */
interface Side {
  callOf: (name: string) => string;
  people: ReadonlyMap<string, readonly CommsPerson[]>;
  groupChats: readonly CommsPersonConversation[];
}

/** A conversation in which something can be said of what waits. */
export interface Chat {
  id: string;
  lastAt: number;
  /** All that a message in it can be about. */
  waitsFor: (said: Said) => readonly Waiting[];
}

/**
 * Finds in Comms whom a tool means. It knows them by a login, a first name or a full name, and one that two people could
 * have means neither. Nobody is looked for beyond the border of a group that is kept apart.
 */
export class Contacts {
  private readonly all: readonly CommsPerson[];
  private readonly toolNames: readonly string[];
  /** One for each group that is kept apart, and one for all the others. */
  private readonly sides = new Map<string, Side>();

  constructor(list: Pick<FoundList, 'work'>, private readonly matters: Matters, private readonly people: CommsPeople, private readonly hidden: ReadonlySet<string>) {
    const { tasks, pulls } = list.work;
    this.toolNames = [...new Set(namesIn({ tasks: [...tasks.values()], pulls: [...pulls.values()] }))];
    this.all = people.list(hidden, Infinity);
  }

  /** What the person wrote with whoever a tool calls so, in chats of the two alone. */
  chatsWith(on: string, group: string | null): StoredRow[] {
    const { callOf, people } = this.sideOf(group);
    return (people.get(callOf(on)) ?? []).flatMap(({ id }) => this.people.detailsOf(id, this.hidden)?.own ?? [])
      .filter(({ row, groupId }) => row.kind === 'chat' && this.isOn(group, groupId));
  }

  /** In a chat of the two alone both sides can speak of what waits on them. In a group only they themselves do. */
  chatsAbout(waits: readonly Waiting[]): Chat[] {
    const chats = new Map<string, { lastAt: number; from: Chat['waitsFor'][] }>();
    const add = (id: string, lastAt: number, waitsFor: Chat['waitsFor']) => void (chats.get(id)?.from.push(waitsFor) ?? chats.set(id, { lastAt, from: [waitsFor] }));
    for (const its of Map.groupBy(waits, ({ matter }) => this.keyOf(matter.group)).values()) {
      const [{ matter: { group } }] = its;
      const { callOf, groupChats } = this.sideOf(group);
      const byName = Map.groupBy(its, ({ on }) => callOf(on));
      for (const [{ on }] of byName.values()) for (const { row, lastContact } of this.chatsWith(on, group)) add(row.itemId, lastContact, () => byName.get(callOf(on))!);
      for (const { itemId, lastActivityAt } of groupChats) add(itemId, Date.parse(lastActivityAt ?? '') || 0, ({ out, who }) => (out ? [] : byName.get(callOf(who)) ?? []));
    }
    return [...chats].map(([id, { lastAt, from }]) => ({ id, lastAt, waitsFor: (said) => from.flatMap((waitsFor) => waitsFor(said)) }));
  }

  private keyOf(group: string | null): string {
    return this.matters.isApart(group) ? group : '';
  }

  private isOn(group: string | null, chat: string | null): boolean {
    return chat === null || this.keyOf(chat) === this.keyOf(group);
  }

  private sideOf(group: string | null): Side {
    const key = this.keyOf(group);
    const known = this.sides.get(key);
    if (known) return known;
    const there = this.all.flatMap((one) => {
      const conversations = one.conversations.filter(({ kind, groupId = null }) => kind === 'chat' && this.isOn(group, groupId));
      return conversations.length ? [{ ...one, conversations }] : [];
    });
    const [persons, groups] = [there.filter(({ kind }) => kind === 'person'), there.filter(({ kind }) => kind === 'group')];
    const [names, called] = [new People([...this.toolNames, ...persons.map(({ name }) => name)]), new Map<string, string>()];
    const callOf = (name: string) => {
      const call = called.get(name) ?? names.call(name).toLowerCase();
      called.set(name, call);
      return call;
    };
    const side: Side = { callOf, people: Map.groupBy(persons, ({ name }) => callOf(name)), groupChats: groups.flatMap(({ conversations }) => conversations) };
    this.sides.set(key, side);
    return side;
  }
}
