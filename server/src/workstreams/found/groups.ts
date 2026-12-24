import { claimedGroups } from '../../collectors/tracker-ownership.js';
import { fallbackWorkspaceId, matchWorkspace } from '../../config.js';
import { listContexts } from '../../contexts/service.js';
import { repoOwner } from '../github.js';
import type { Place, WorkFacts } from './facts.js';
import { keyWords, nameKey, says, shown } from './names.js';

export interface SortedGroup {
  key: string;
  name: string;
  /** Its ID when the settings file names it. */
  configured: string | null;
}

interface Group extends SortedGroup {
  words: readonly string[];
  /** More than one title or one tool says so. Only then is it taken off the front of a name. */
  firm: boolean;
}

/** What companies put behind their name. */
const SUFFIX = new Set('lab hq inc co ltd llc gmbh ag io app dev team org group studio tech software company'.split(' '));

/** How well two names say one group: 2 for the same, 1 for "Northwind" and "northwind-labs", 0 for two groups. */
function likeness(a: readonly string[], b: readonly string[]): number {
  const [short, long] = a.join('').length <= b.join('').length ? [a, b] : [b, a];
  const text = short.join('');
  if (!text) return 0;
  if (text === long.join('')) return 2;
  const starts = says(long.slice(0, short.length), short) && (text.length > 4 || long.slice(short.length).every((word) => SUFFIX.has(word)));
  return starts || (text.length > 4 && long.length === 1 && long[0].startsWith(text)) ? 1 : 0;
}

/** What speaks for a group, and how much. The same thing said twice counts once. */
const SPEAKS = { picked: 1_000, settings: 100, thread: 20, t3Group: 16, start: 7, owner: 6, pattern: 5, folder: 5, named: 4, over: 3 } as const;

export class Votes {
  private readonly held = new Map<string, Set<keyof typeof SPEAKS>>();

  add(group: string | null | undefined, by: keyof typeof SPEAKS) {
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
  /** Where work goes that nothing else places. */
  readonly fallback: string;
  private readonly contexts: ReadonlyMap<string, string>;
  private readonly settings = new Map<string, string | null>();

  constructor(private readonly facts: WorkFacts) {
    const contexts = listContexts(facts.workspaces);
    // "Work" and "Personal" of a fresh copy are only words at the start of a name.
    for (const { id, label } of contexts) this.all.set(id, { key: id, name: label, configured: id, words: keyWords(label), firm: facts.ownWorkspaces });
    this.contexts = new Map(contexts.flatMap(({ id, workspaceIds }) => workspaceIds.map((ws) => [ws, id] as const)));
    this.fallback = this.contexts.get(fallbackWorkspaceId(facts)) ?? fallbackWorkspaceId(facts);
  }

  /** The group whose name a longer one begins with. */
  before(words: readonly string[]): Group | undefined {
    return [...this.all.values()].find((group) => group.firm && group.words.length < words.length && says(words.slice(0, group.words.length), group.words));
  }

  /** The group that a text names, if there is one. */
  named(text: string): Group | undefined {
    const words = keyWords(text);
    const like = [...this.all.values()].map((group) => ({ group, sure: likeness(group.words, words) })).filter(({ sure }) => sure);
    return like.sort((a, b) => b.sure - a.sure)[0]?.group;
  }

  add(text: string, firm = false): string {
    const known = this.named(text);
    if (known) {
      known.firm ||= firm;
      return known.key;
    }
    const key = `found:${nameKey(text).replaceAll(' ', '-')}`;
    this.all.set(key, { key, name: shown(text), configured: null, words: keyWords(text), firm });
    return key;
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
