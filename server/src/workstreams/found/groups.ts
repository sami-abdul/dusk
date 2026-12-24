import { claimedGroups } from '../../collectors/tracker-ownership.js';
import { fallbackWorkspaceId, matchWorkspace } from '../../config.js';
import { listContexts } from '../../contexts/service.js';
import { repoOwner } from '../github.js';
import type { Place, WorkFacts } from './facts.js';
import { keyWords, nameKey, partsOf, says, shown } from './names.js';

export interface SortedGroup {
  key: string;
  name: string;
  /** Its ID when the settings file names it. */
  configured: string | null;
}

interface Group extends SortedGroup {
  words: readonly string[];
  /** The parts of a label such as "Acme: Launch". A title that starts with "Launch:" means that group. */
  first: string | null;
  last: string | null;
  /** The name to put before another one: "Launch". */
  short: string;
  /** More than one title or one tool says so. Only then is it taken off the front of a name. */
  firm: boolean;
  /** The person made it. Every other one that Dusk found has to hold more than one piece of work. */
  made: boolean;
}

/** What companies put behind their name. */
const SUFFIX = new Set('lab hq inc co ltd llc gmbh ag io app dev team org group studio tech software company'.split(' '));
/** Where people keep what is no work of a client's or a product's. */
const PRIVATE = new Set('personal private privat home life me family'.split(' '));

/** How well two names say one group: 2 for the same, 1 for "Northwind" and "northwind-labs", 0 for two groups. */
function likeness(a: readonly string[], b: readonly string[]): number {
  const [short, long] = a.join('').length <= b.join('').length ? [a, b] : [b, a];
  const text = short.join('');
  if (!text) return 0;
  if (text === long.join('')) return 2;
  const starts = says(long.slice(0, short.length), short) && (text.length > 4 || long.slice(short.length).every((word) => SUFFIX.has(word)));
  return starts || (text.length > 4 && long.length === 1 && long[0].startsWith(text)) ? 1 : 0;
}

/**
 * What speaks for a group, and how much. The same thing said twice counts once. A choice of the person's comes
 * first, then what they put before the name of a thread, then the settings file, and then what names only hint at.
 */
const SPEAKS = {
  picked: 1_000, area: 400, filed: 300, title: 200, settings: 100, thread: 20, t3Group: 16, start: 7, owner: 6, pattern: 5, folder: 5, named: 4, over: 3,
} as const;
export type Speaker = keyof typeof SPEAKS;

export class Votes {
  private readonly held = new Map<string, Set<Speaker>>();

  add(group: string | null | undefined, by: Speaker) {
    if (group) this.held.set(group, (this.held.get(group) ?? new Set()).add(by));
  }

  get best(): string | null {
    const sums = [...this.held].map(([group, by]) => ({ group, sum: [...by].reduce((sum, one) => sum + SPEAKS[one], 0) }));
    return sums.sort((a, b) => b.sum - a.sum || a.group.localeCompare(b.group))[0]?.group ?? null;
  }
}

/** The groups of the settings file, and those that names speak of. */
export class Groups {
  readonly all = new Map<string, Group>();
  private readonly fallback: string;
  private readonly contexts: ReadonlyMap<string, string>;
  private readonly settings = new Map<string, string | null>();

  constructor(private readonly facts: WorkFacts) {
    const contexts = listContexts(facts.workspaces);
    // "Work" and "Personal" of a fresh copy are only words at the start of a name.
    for (const { id, label } of contexts) this.keep(id, label, { configured: id, firm: facts.ownWorkspaces, made: true });
    // "Acme Launch" beside "Acme Services" has the same two parts as "Acme: Launch".
    const named = [...this.all.values()];
    for (const group of named) {
      const [first, ...last] = group.words;
      if (group.last || !last.length || !named.some((one) => one !== group && one.words[0] === first)) continue;
      Object.assign(group, { first, last: last.join(' '), short: group.name.split(' ').slice(1).join(' ') || group.name });
    }
    this.contexts = new Map(contexts.flatMap(({ id, workspaceIds }) => workspaceIds.map((ws) => [ws, id] as const)));
    this.fallback = this.contexts.get(fallbackWorkspaceId(facts)) ?? fallbackWorkspaceId(facts);
  }

  private keep(key: string, name: string, more: Pick<Group, 'configured' | 'firm' | 'made'>) {
    const { area, name: end } = partsOf(name);
    this.all.set(key, { key, name, words: keyWords(name), first: area && nameKey(area), last: area && nameKey(end), short: area ? shown(end) : name, ...more });
  }

  /** The group whose name a longer one begins with. */
  before(words: readonly string[]): Group | undefined {
    return [...this.all.values()].find((group) => group.firm && group.words.length < words.length && says(words.slice(0, group.words.length), group.words));
  }

  private like(text: string) {
    const [words, key] = [keyWords(text), nameKey(text)];
    return [...this.all.values()].map((group) => ({ group, sure: Math.max(likeness(group.words, words), group.last === key ? 2 : group.first === key ? 1 : 0) }))
      .filter(({ sure }) => sure).sort((a, b) => b.sure - a.sure);
  }

  /** The one group that a text names. "Acme" names none when there is an "Acme: Launch" and an "Acme: Services". */
  named(text: string): Group | undefined {
    const [best, next] = this.like(text);
    return best && best.sure !== next?.sure ? best.group : undefined;
  }

  /** Whether a text names a group, or several at once. */
  knows(text: string): boolean {
    return this.like(text).length > 0;
  }

  /** Whether a name is that of the group itself. A thread or a project of that name is about all of the group. */
  isName(words: readonly string[], key: string | null): boolean {
    const group = this.all.get(key ?? '');
    const text = words.join(' ');
    if (!group || !text) return false;
    const [short, long] = group.words.length <= words.length ? [group.words, words] : [words, group.words];
    return [group.first, group.last].includes(text) || group.words.join('') === words.join('')
      || (says(long.slice(0, short.length), short) && long.slice(short.length).every((word) => SUFFIX.has(word)));
  }

  /** Null when the text names several of the groups that are there. */
  add(text: string, firm = false, made = false): string | null {
    const known = this.named(text);
    if (!known && this.knows(text)) return null;
    const key = known?.key ?? `found:${nameKey(text).replaceAll(' ', '-')}`;
    if (!known) this.keep(key, shown(text), { configured: null, firm, made });
    const group = this.all.get(key)!;
    group.firm ||= firm;
    group.made ||= made;
    return key;
  }

  /**
   * Where work goes that nothing places. All of it is in the first group of a fresh copy, until there are others.
   * What is left beside those is the person's own.
   */
  rest(hasOthers: boolean): string {
    if (!this.facts.ownWorkspaces && !hasOthers) return this.fallback;
    const own = [...this.all.values()].find(({ words, configured }) => configured && words.length > 0 && words.every((word) => PRIVATE.has(word)));
    return own?.key ?? this.add('Personal', false, true) ?? this.fallback;
  }

  /** The group that the patterns of the settings file give a text. */
  byPattern(text: string): string | null {
    return this.contexts.get(matchWorkspace(this.facts, text) ?? '') ?? null;
  }

  /** The group that the settings file, or a choice of the person's, gives a place. */
  setting(place: Place): string | null {
    if (!this.settings.has(place.id)) this.settings.set(place.id, this.readSetting(place));
    return this.settings.get(place.id)!;
  }

  private readSetting(place: Place): string | null {
    if (place.picked) return place.picked;
    if (!this.facts.ownWorkspaces) return null;
    const { workspaces } = this.facts;
    if (place.kind === 'repository') return this.contexts.get(repoOwner(workspaces, place.name)?.id ?? '') ?? this.byPattern(place.name);
    if (place.kind === 't3_project') return this.byPattern(place.name);
    const { scope, name } = place;
    const holding = workspaces.filter((ws) => place.workspaces.has(ws.id));
    const entity = { id: place.id.split(':').slice(2).join(':'), name };
    const claimed = scope && holding.find((ws) => claimedGroups(ws, [{ scope, entity }]).length > 0);
    return this.contexts.get((claimed || holding[0])?.id ?? '') ?? null;
  }
}
