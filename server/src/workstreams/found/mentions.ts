import type { Task, Work } from './facts.js';
import { keyWords, says } from './names.js';

/*
 * What the person wrote about a workstream or a group can name where its work is. Without a plan nobody guesses what a
 * text means, so only what it names word for word counts: a repository, a project of a tracker, or the key of a task.
 */

export interface Mentions {
  /** The IDs of the places. */
  places: string[];
  tasks: Task[];
}

/** Whether a place is in the group that the text is about. It decides between several of one name. */
type IsNear = (place: string) => boolean;

const flat = (text: string) => text.normalize('NFC').toLowerCase().replace(/[\u2010-\u2015\u2212]/gu, '-').replace(/[^\S\n]+/gu, ' ');
const word = (words: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${words})(?![\\p{L}\\p{N}])`, 'u');
const REPOSITORY = 'repos?|repository|repositories|repositorium|github|gitlab';
const PROJECT = 'projects?|projekte?|boards?|modules?|initiatives?|linear|plane|trackers?';
/** One word such as "Platform" says a project only where the line speaks of projects, or has nothing else in it. */
const SPEAKS_OF = { repository: word(REPOSITORY), project: word(PROJECT) } as const;
const NO = "not|no|never|without|except|excluding|besides|nothing|nicht|nichts|kein\\p{L}*|ohne|außer";
/** "All of the shop, but not contoso/blog" takes nothing from the blog. */
const NOT = word(`${NO}|\\p{L}+n['’]t`);
/** What can stand between a name and what the line says of it, as in "the board Platform in Linear is not". */
const BETWEEN = `[^\\p{L}\\p{N}.!?;:]|(?:the|and|or|nor|in|on|at|of|from|itself|also|und|oder|im|bei|von|aus|auch|${REPOSITORY}|${PROJECT})(?![\\p{L}\\p{N}])`;
const denied = (between: string, verbs: string) => `(?:${between})*(?:(?:${verbs})\\s+(?:\\p{L}+\\s+)?(?:${NO})|(?:${verbs})n['’]t)(?![\\p{L}\\p{N}])`;
const ONE = 'is|was|does|has(?=\\s+nothing)|ist|war|gehört|kommt|zählt|hat(?=\\s+nichts)';
const MANY = 'are|were|do|did|have(?=\\s+nothing)|should|shall|will|wo|would|can|ca|could|must|sind|waren|gehören|kommen|zählen|soll|sollen|haben(?=\\s+nichts)';
/**
 * "NW-33 does not belong here" says it after the name, and "contoso/web and contoso/blog are not part of it" says it of both.
 * In "contoso/web, contoso/blog is not" and in "contoso/web, but not the tests" nothing is said against the first one.
 */
const DENIED = new RegExp(`^(?:${denied(`(?!\\0)(?:${BETWEEN})`, ONE)}|${denied(BETWEEN, MANY)})`, 'u');
const ITEM = /^\s*(?:[-*+•]|\d+[.)])\s/u;
const JOINING = /[^\p{L}\p{N}\0]|(?<![\p{L}\p{N}])(?:and|or|und|oder|y|et)(?![\p{L}\p{N}])/gu;
const KEY = /(?<![a-z0-9])[a-z0-9]+-\d+(?![a-z0-9])/gu;

interface Name {
  text: string;
  kind: keyof typeof SPEAKS_OF;
  places: string[];
  /** It is more than one plain word, so nobody writes it by accident. */
  isSure: boolean;
}

/**
 * Where a name stands in a line as words of its own. `northwind/web` is none in `northwind/web-app`, nor in the link to a pull request,
 * and `web` is none in `contoso/web`, which is somebody else's.
 */
function* placesIn(line: string, { text, kind }: Name): Generator<number> {
  const begins = kind === 'repository' && !text.includes('/') ? /[\p{L}\p{N}_/-]/u : /[\p{L}\p{N}_-]/u;
  for (let at = line.indexOf(text); at >= 0; at = line.indexOf(text, at + 1)) {
    const [before, after] = [line[at - 1] ?? ' ', line.slice(at + text.length)];
    const ends = kind === 'repository' ? /^(?:\.git)?(?![\p{L}\p{N}_-]|[/.][\p{L}\p{N}])/u : /^(?![\p{L}\p{N}])/u;
    if (!begins.test(before) && ends.test(after)) yield at;
  }
}

/** Each line that holds something, and whether it is in a list of what is not there: "Not part of it:" is said of all points below it, also over a gap. */
function* linesOf(text: string): Generator<{ line: string; isListOut: boolean }> {
  const lines = text.split('\n');
  let [isListOut, hasBegun, isAfterGap] = [false, false, false];
  for (const [i, line] of lines.entries()) {
    if (!line.trim()) {
      isAfterGap = true;
      continue;
    }
    const isItem = ITEM.test(line);
    if (isAfterGap && hasBegun && !isItem) isListOut = false;
    yield { line, isListOut };
    const next = lines.slice(i + 1).find((other) => other.trim()) ?? '';
    const isTitle = /:[\s*_]*$|^\s*#+\s/u.test(line) || (!isItem && ITEM.test(next) && !/[.!?]\s*$/u.test(line));
    if (isTitle) isListOut = NOT.test(line) || (isItem && isListOut);
    [hasBegun, isAfterGap] = [!isTitle || isItem, false];
  }
}

/** Where a sentence turns, as in "for Contoso now, no longer for Northwind". */
const TURN = /[.!?;,]\s|(?<![\p{L}\p{N}])(?:but|instead|aber|sondern|jedoch)(?![\p{L}\p{N}])/u;
/** Whether a text says this name, in a part of it that does not say what is not so. What it means beyond that is for a plan to read. */
export function isNamedIn(text: string, name: string): boolean {
  const words = keyWords(name);
  return words.join('').length > 2 && [...linesOf(flat(text))].some(({ line, isListOut }) => !isListOut && line.split(TURN).some((part) => !NOT.test(part) && says(keyWords(part), words)));
}

/** Reads texts of the person's. `isGroup` says of a name that it is that of a group: naming it says nothing of the work. */
export function mentions(work: Work, isGroup: (name: string) => boolean): (text: string, isNear: IsNear) => Mentions {
  const names = new Map<string, Name>();
  const add = (kind: Name['kind'], text: string, place: string, isSure: boolean) => {
    if (text.length < 2 || isGroup(text)) return;
    const key = `${kind} ${text}`;
    const held = names.get(key) ?? { text, kind, places: [], isSure };
    names.set(key, held);
    held.places.push(place);
  };
  for (const { id, kind, name, scope } of work.places.values()) {
    if (kind === 'repository') {
      const [full, slug] = [flat(name), flat(name.split('/').at(-1)!)];
      add('repository', full, id, true);
      if (slug !== full) add('repository', slug, id, /[-_.]/u.test(slug));
    } else if (scope && scope !== 'linearTeams') add('project', flat(name).trim(), id, /[^\p{L}\p{N}]/u.test(flat(name).trim()));
  }
  // "Shop - Checkout" before "Shop", which it says too.
  const all = [...names.values()].sort((a, b) => b.text.length - a.text.length);
  const byKey = Map.groupBy(work.tasks.values(), ({ issue }) => issue.issueKey.toLowerCase());

  return (text, isNear) => {
    const whole = flat(text);
    const here = all.filter((name) => whole.includes(name.text));
    const found: Mentions = { places: [], tasks: [] };
    /** Of several with one name, those of this group. */
    const choose = <T>(several: readonly T[], placeOf: (one: T) => string) => (several.length === 1 ? several : several.filter((one) => isNear(placeOf(one))));
    for (const { line, isListOut } of linesOf(whole)) {
      let rest = line;
      const hits: { name: Name; at: number }[] = [];
      for (const name of here) {
        for (const at of [...placesIn(rest, name)]) {
          hits.push({ name, at });
          rest = `${rest.slice(0, at)}${'\0'.repeat(name.text.length)}${rest.slice(at + name.text.length)}`;
        }
      }
      const hasOnlyNames = !rest.replace(JOINING, '').replaceAll('\0', '');
      const around = rest.replace(KEY, (key) => '\0'.repeat(key.length));
      const isOut = (at: number, { length }: string) => isListOut || NOT.test(line.slice(0, at).split(/[.!?;]\s/u).at(-1)!) || DENIED.test(around.slice(at + length));
      for (const { name, at } of hits) {
        if (isOut(at, name.text) || !(name.isSure || hasOnlyNames || SPEAKS_OF[name.kind].test(line))) continue;
        found.places.push(...choose(name.places, (id) => id));
      }
      for (const { 0: key, index } of line.matchAll(KEY)) if (!isOut(index, key)) found.tasks.push(...choose(byKey.get(key) ?? [], ({ place }) => place));
    }
    return { places: [...new Set(found.places)], tasks: [...new Set(found.tasks)] };
  };
}
