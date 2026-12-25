import { claimedGroups, isScoped, TRACKER_SCOPES } from '../../collectors/tracker-ownership.js';
import { fallbackWorkspaceId, matchWorkspace } from '../../config.js';
import { listContexts } from '../../contexts/service.js';
import type { WorkspaceDefinition } from '../../types.js';
import { repoOwner } from '../github.js';
import type { Place, WorkFacts } from './facts.js';
import { isFolder, keyWords, nameKey, numberIn, partsOf, says, saysWhen, shown, slugWords, tidy, withoutStart } from './names.js';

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
  /** The person made it, or several of their titles begin with it. What only a tool says has to hold more to be a group. */
  made: boolean;
  said: boolean;
}
type Signs = Partial<Pick<Group, 'firm' | 'made' | 'said'>>;

/** What companies put behind their name. */
export const SUFFIX = new Set('lab hq inc co ltd llc gmbh ag io app dev team org group studio tech software company'.split(' '));
/** Where people keep what is no work of a client's or a product's. */
const PRIVATE = new Set('personal private privat home life me family'.split(' '));

/** The key of a group that Dusk finds under this name. */
export const foundKey = (name: string) => `found:${nameKey(name).replaceAll(' ', '-')}`;

/** How well two names say one group: 2 for the same, 1 for "Northwind" and "northwind-labs", 0 for two groups. */
export function likeness(a: readonly string[], b: readonly string[]): number {
  const [short, long] = a.join('').length <= b.join('').length ? [a, b] : [b, a];
  const text = short.join('');
  if (!text) return 0;
  if (text === long.join('')) return 2;
  const starts = says(long.slice(0, short.length), short) && (text.length > 4 || long.slice(short.length).every((word) => SUFFIX.has(word)));
  return starts || (text.length > 4 && long.length === 1 && long[0].startsWith(text)) ? 1 : 0;
}

/** Company words that are no workstream name on their own. Without a mark, only "labs" (not "lab") is cut. */
const ENTITY = new Set('lab hq inc co ltd llc gmbh ag company'.split(' '));
const UNMARKED_ENTITY = new Set('labs hq inc co ltd llc gmbh ag company'.split(' '));
/**
 * A name in a group without that of the group in front of it, whatever divides the two: "Acme website" and "Acme: Website"
 * are the website under "Acme". Before a mark a part of the group's name is enough, as in "Launch: Website" under
 * "Acme: Launch" and "Northwind: Website" under "Northwind Labs". "Personal", "Work" and status groups are nobody's name.
 */
export function withoutGroup(name: string, group: string): string {
  const [its, { area, name: last }] = [keyWords(group), partsOf(group)];
  if (!its.length || isFolder(group) || saysWhen(group) || nameKey(name) === its.join(' ')) return name;
  const hasSuffix = (words: readonly string[], allowed: ReadonlySet<string>) =>
    words.length > its.length && says(words.slice(0, its.length), its) && words.slice(its.length).every((word) => allowed.has(word));
  const isPart = (words: readonly string[]) => [area, last].some((part) => part && nameKey(part) === words.join(' '))
    || (words.length > its.length ? hasSuffix(words, SUFFIX) : likeness(words, its) > 0 || says(its.slice(0, words.length), words));
  const isUnmarkedEntity = (start: string, words: readonly string[]) =>
    !/[:|/：｜／–—›»>·•]/u.test(start) && hasSuffix(words, ENTITY) && slugWords(start).slice(its.length - words.length).every((word) => UNMARKED_ENTITY.has(word));
  const cut = withoutStart(name, (start, isMarked) => {
    const words = keyWords(start);
    return numberIn(start) === numberIn(group) && (words.join('') === its.join('') || (isMarked ? isPart(words) : isUnmarkedEntity(start, words)));
  });
  const left = keyWords(cut);
  return left.length > 0 && left.every((word) => ENTITY.has(word)) ? name : cut;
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
  private readonly held = new Map<string, Map<Speaker, Set<string>>>();
  private top: string | null = null;

  /** `who` is the thread or the place that says it. */
  add(group: string | null | undefined, by: Speaker, who: string) {
    if (!group) return;
    const said = this.held.get(group) ?? new Map<Speaker, Set<string>>();
    said.set(by, (said.get(by) ?? new Set()).add(who));
    this.held.set(group, said);
    const sums = [...this.held].map(([key, all]) => ({
      key, sum: [...all.keys()].reduce((sum, one) => sum + SPEAKS[one], 0), times: [...all.values()].reduce((sum, { size }) => sum + size, 0),
    }));
    this.top = sums.sort((x, y) => y.sum - x.sum || y.times - x.times || x.key.localeCompare(y.key))[0].key;
  }

  /** The group with the best reasons. Of two with the same, the one that more threads and places speak for. */
  get best(): string | null {
    return this.top;
  }

  /** Whether somebody filed it there: the person, the settings file or whoever keeps the tracker. Else only names of places speak for it. */
  get isFiled(): boolean {
    return [...this.held.get(this.top ?? '')?.keys() ?? []].some((by) => by === 'over' || SPEAKS[by] >= SPEAKS.t3Group);
  }

  /** Files it with the other work of its owner. */
  move(group: string) {
    this.top = group;
  }
}

/** The groups of the settings file, and those that names speak of. */
export class Groups {
  readonly all = new Map<string, Group>();
  /** Those that the settings file keeps apart from all others. */
  readonly apart: ReadonlySet<string>;
  private readonly fallback: string;
  private readonly contexts: ReadonlyMap<string, string>;

  constructor(private readonly facts: WorkFacts) {
    const contexts = listContexts(facts.workspaces);
    // "Work" and "Personal" of a fresh copy are only words at the start of a name.
    for (const { id, label } of contexts) this.keep(id, label, { configured: id, firm: facts.ownWorkspaces, made: true, said: true });
    const isApart = new Set(facts.ownWorkspaces ? facts.workspaces.filter(({ isolated }) => isolated).map(({ id }) => id) : []);
    this.apart = new Set(contexts.filter(({ workspaceIds }) => workspaceIds.some((id) => isApart.has(id))).map(({ id }) => id));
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

  private keep(key: string, name: string, more: Pick<Group, 'configured' | 'firm' | 'made' | 'said'>) {
    const { area, name: end } = partsOf(name);
    this.all.set(key, { key, name, words: keyWords(name), first: area && nameKey(area), last: area && nameKey(end), short: area ? shown(end) : name, ...more });
  }

  /** The group whose name a longer one begins with. "Acme launch site" is of "Acme Launch", and not of "Acme". */
  before(words: readonly string[]): Group | undefined {
    return [...this.all.values()].filter((group) => group.firm && group.words.length < words.length && says(words.slice(0, group.words.length), group.words))
      .sort((a, b) => b.words.length - a.words.length)[0];
  }

  private like(text: string) {
    const [words, key] = [keyWords(text), nameKey(text)];
    return [...this.all.values()].map((group) => ({ group, sure: Math.max(likeness(group.words, words), nameKey(group.name) === key || group.last === key ? 2 : group.first === key ? 1 : 0) }))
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
  add(title: string, { firm = false, made = false, said = false }: Signs = {}): string | null {
    const text = tidy(title) || title;
    const known = this.named(text);
    if (!known && this.knows(text)) return null;
    const key = known?.key ?? foundKey(text);
    if (!known) this.keep(key, shown(text), { configured: null, firm, made, said });
    const group = this.all.get(key)!;
    // The person's word for a client is a better name than that of an account or a team. "Fabrikam mobile" says more than that.
    if (said && !group.said && !group.made && keyWords(text).join('').length <= group.words.join('').length) Object.assign(group, { name: shown(text), short: shown(text) });
    group.firm ||= firm;
    group.made ||= made;
    group.said ||= said;
    return key;
  }

  /**
   * Where work goes that nothing places. All of it is in the first group of a fresh copy, until there are others.
   * What is left beside those is the person's own. It is never a group that they hid: nobody would find it there.
   */
  rest(hasOthers: boolean): string {
    const isShown = (key: string | null) => key !== null && !this.facts.hidden.has(key);
    if (!this.facts.ownWorkspaces && !hasOthers && isShown(this.fallback)) return this.fallback;
    const configured = [...this.all.values()].filter((group) => group.configured);
    const own = configured.find(({ words }) => words.length > 0 && words.every((word) => PRIVATE.has(word)))?.key ?? this.add('Personal', { made: true });
    return [own, this.fallback, ...configured.map(({ key }) => key)].find(isShown) ?? this.fallback;
  }

  /** The group that the patterns of the settings file give a text. */
  byPattern(text: string): string | null {
    return this.contexts.get(matchWorkspace(this.facts, text) ?? '') ?? null;
  }

  /**
   * The group that the settings file, or a choice of the person's, gives a place. A pattern for titles that
   * happens to be in a repository's name is no such thing, and only hints at a group.
   */
  setting(place: Place): string | null {
    if (place.picked) return place.picked;
    if (!this.facts.ownWorkspaces || place.kind === 't3_project') return null;
    const { workspaces } = this.facts;
    if (place.kind === 'repository') return this.contexts.get(repoOwner(workspaces, place.name)?.id ?? '') ?? null;
    const { scope, name, kind } = place;
    const holding = workspaces.filter((ws) => place.workspaces.has(ws.id));
    const entity = { id: place.id.split(':').slice(2).join(':'), name };
    const claimed = scope && holding.find((ws) => claimedGroups(ws, [{ scope, entity }]).length > 0);
    // The Inbox goes by the most specific claim too, and by a workspace that takes the whole tracker last.
    const rank = (ws: WorkspaceDefinition) => (isScoped(ws, kind) ? place.workspaces.get(ws.id)! : TRACKER_SCOPES[kind].length);
    const [best] = holding.sort((a, b) => rank(a) - rank(b));
    return this.contexts.get((claimed || best)?.id ?? '') ?? null;
  }
}
