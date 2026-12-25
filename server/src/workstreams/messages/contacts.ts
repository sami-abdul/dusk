import type { CommsPeople } from '../../comms/people.js';
import type { Store } from '../../db.js';
import type { CommsPerson, CommsPersonConversation } from '../../types.js';
import type { FoundList } from '../found/look.js';
import { People } from '../found/people.js';
import { namesIn } from '../found/standing.js';
import type { Matters } from './matters.js';
import { talkOf, type Talk } from './talks.js';

/** A stored conversation where a reminder to this person can go. */
export interface ContactChat {
  itemId: string;
  groupId: string | null;
  yoursAt: string | null;
  lastContact: number;
}

/** The people in Comms as somebody of one group may see them, by what they are called there. */
interface Side {
  callOf: (name: string) => string;
  people: ReadonlyMap<string, readonly CommsPerson[]>;
  groupChats: readonly CommsPersonConversation[];
}

const timeOf = (at: string | null | undefined) => (at ? Date.parse(at) || 0 : 0);

/**
 * Finds in Comms whom a tool means. It knows them by a login, a first name, a full name, or a match the person confirmed
 * once. One that two people could have means neither. Nobody is looked for beyond the border of a group that is kept apart.
 */
export class Contacts {
  private readonly all: readonly CommsPerson[];
  private readonly toolNames: readonly string[];
  /** One for each group that is kept apart, and one for all the others. */
  private readonly sides = new Map<string, Side>();
  /** Group conversations read lazily on demand, keyed by item ID. */
  private readonly groupTalks = new Map<string, Talk | null>();

  constructor(
    list: Pick<FoundList, 'work'>,
    private readonly matters: Matters,
    private readonly people: CommsPeople,
    private readonly hidden: ReadonlySet<string>,
    private readonly store?: Store,
    private readonly confirmed?: (scope: string, login: string) => string | null,
  ) {
    const { tasks, pulls } = list.work;
    this.toolNames = [...new Set(namesIn({ tasks: [...tasks.values()], pulls: [...pulls.values()] }))];
    this.all = people.list(hidden, Infinity);
  }

  /** The isolation scope of a group: the group ID when kept apart, else ''. */
  scopeOf(group: string | null): string {
    return this.matters.isApart(group) ? group : '';
  }

  /** The confirmed sender name for a login in this group's scope, or null. */
  confirmedName(on: string, group: string | null): string | null {
    return this.confirmed?.(this.scopeOf(group), on) ?? null;
  }

  /** Whether Comms already knows who this tool login or name is in this group's scope. */
  hasPerson(on: string, group: string | null): boolean {
    if (this.confirmedName(on, group) !== null) return true;
    const { callOf, people } = this.sideOf(group);
    if ((people.get(callOf(on)) ?? []).length > 0) return true;
    return this.groupChatsWith(on, null, group).length > 0;
  }

  /**
   * Where the person can write to whoever a tool calls so: chats of the two alone first, and when there is none, a group
   * conversation where that person wrote.
   */
  chatsWith(on: string, group: string | null): ContactChat[] {
    const alias = this.confirmedName(on, group);
    const { callOf, people } = this.sideOf(group);
    const direct = this.directChats(alias ? [alias, on] : [on], group, callOf, people);
    if (direct.length > 0) return direct;
    return this.groupChatsWith(on, alias, group);
  }

  private directChats(names: readonly string[], group: string | null, callOf: (name: string) => string, people: ReadonlyMap<string, readonly CommsPerson[]>): ContactChat[] {
    const seen = new Set<string>();
    const found: ContactChat[] = [];
    for (const name of names) {
      const exact = [...people.values()].flat().filter((one) => one.name.trim().toLowerCase() === name.trim().toLowerCase());
      const matches = exact.length > 0 ? exact : (people.get(callOf(name)) ?? []);
      for (const person of matches) {
        for (const { row, groupId, yoursAt, lastContact } of this.people.detailsOf(person.id, this.hidden)?.own ?? []) {
          if (row.kind !== 'chat' || !this.isOn(group, groupId) || seen.has(row.itemId)) continue;
          seen.add(row.itemId);
          found.push({ itemId: row.itemId, groupId, yoursAt, lastContact });
        }
      }
      if (found.length > 0) return found;
    }
    return found;
  }

  private groupChatsWith(on: string, alias: string | null, group: string | null): ContactChat[] {
    if (!this.store) return [];
    const { groupChats } = this.sideOf(group);
    if (!groupChats.length) return [];
    const talks = groupChats.flatMap((conv) => {
      const talk = this.readGroup(conv.itemId);
      return talk ? [{ conv, talk }] : [];
    });
    const senders = talks.flatMap(({ talk }) => talk.said.filter((m) => !m.out && m.who).map((m) => m.who));
    const names = new People([...this.toolNames, ...this.all.filter((p) => p.kind === 'person').map((p) => p.name), ...senders]);
    const call = (name: string) => names.call(name).toLowerCase();
    const wantLow = (alias ?? on).trim().toLowerCase();
    const wantCall = call(alias ?? on);
    const matches = (who: string) => {
      const low = who.trim().toLowerCase();
      if (!low) return false;
      if (alias && low === wantLow) return true;
      return Boolean(wantCall) && call(who) === wantCall;
    };
    const found: ContactChat[] = [];
    for (const { conv, talk } of talks) {
      const theirs = talk.said.filter((m) => !m.out && matches(m.who));
      if (!theirs.length) continue;
      const lastContact = Math.max(...theirs.map((m) => timeOf(m.at)));
      const yours = talk.said.filter((m) => m.out).sort((a, b) => timeOf(b.at) - timeOf(a.at))[0]?.at ?? null;
      found.push({ itemId: talk.id, groupId: talk.group ?? conv.groupId ?? null, yoursAt: yours, lastContact });
    }
    return found;
  }

  private readGroup(itemId: string): Talk | null {
    if (!this.groupTalks.has(itemId)) {
      const item = this.store?.getCommsById(itemId) ?? null;
      this.groupTalks.set(itemId, item ? talkOf(item) : null);
    }
    return this.groupTalks.get(itemId)!;
  }

  private isOn(group: string | null, chat: string | null): boolean {
    return chat === null || this.scopeOf(chat) === this.scopeOf(group);
  }

  private sideOf(group: string | null): Side {
    const key = this.scopeOf(group);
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
