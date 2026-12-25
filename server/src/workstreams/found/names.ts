/*
 * What people call their work. Titles of threads, projects and repositories come in every shape, and a
 * workstream has the name a person would say to a colleague: "Patient app", never `acme-patient-app`.
 */

const list = (words: string) => new Set(words.split(/\s+/).filter(Boolean));

/** Titles are read again at every look, and hardly one of them is new. */
function remembered<T>(read: (text: string) => T): (text: string) => T {
  const held = new Map<string, T>();
  return (text) => {
    if (held.has(text)) return held.get(text)!;
    if (held.size > 20_000) held.clear();
    const known = read(text);
    held.set(text, known);
    return known;
  };
}

/** Emoji with everything that only changes how one looks. */
const PICTURES = /[\p{Extended_Pictographic}\p{Regional_Indicator}\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}\u200D\uFE0E\uFE0F\u20E3]/gu;
/** What people put beside a name to say what kind of thread it is. It is no part of the name. */
const MARKS = 'hq|headquarters|command (?:cent(?:er|re)|post)|control (?:cent(?:er|re)|room)|wip|todo|draft|misc|miscellaneous|main thread|thread|new|old|alt|neu|tmp|temp';
/** These are a mark wherever they stand first. The others start names too, as in "New York trip" and "Todo app", unless a divider follows. */
const ALWAYS = 'hq|headquarters|command (?:cent(?:er|re)|post)|control (?:cent(?:er|re)|room)|wip|misc|miscellaneous|main thread|tmp';
const MARK_FIRST = new RegExp(`^(?:(?:${ALWAYS})(?=[\\s:|/–—-])|(?:${MARKS})(?=\\s*[:|–—]|\\s+[/-]\\s))[\\s:|/–—-]*`, 'iu');
const MARK_LAST = new RegExp(`[\\s:|/–—-]+(?:${MARKS})$`, 'iu');
const ONLY_MARK = new RegExp(`^(?:${MARKS})$`, 'iu');
const HEAD = /(?<![\p{L}\p{N}])(?:hq|headquarters|command (?:cent(?:er|re)|post)|control (?:cent(?:er|re)|room))(?![\p{L}\p{N}])/iu;
/** Whether the person steers a piece of work from a thread, as from "Orbit HQ" and "Shop command centre". */
export const isHead = (title: string) => HEAD.test(title);
/** That mark as a name, for a project whose name is only its group's beside it. "HQ" alone is none. */
export const headOf = (title: string) => HEAD.exec(title)?.[0].replace(/^hq$/iu, '') || null;
/** "W13: ", "2. " and "#4 - " number a thread, and "S3 bucket" does not. So does the end of "Shop W13". */
const NUMBER_FIRST = /^(?:#?\d{1,3}[.)]\s+|#\d{1,4}[\s:–—-]+|\p{Lu}{1,2}\d{1,3}[a-z]?\s*[:.)–—-]\s+)(?=\S)/u;
const NUMBER_LAST = /\s+(?:\p{Lu}{1,2}\d{1,3}[a-z]?|#\d+)$/u;

const flat = (text: string) => text.replace(/\s+/gu, ' ').trim();
const trimmed = (text: string) => flat(text.replace(/^[\s"'“”„«»‹›`*_~.,;:!|/\\–—-]+|(?<![\s"'“”„«»‹›`*_~.,;:!|/\\–—-])[\s"'“”„«»‹›`*_~.,;:!|/\\–—-]+$/gu, ''));

/** A title without pictures, marks and numbers around it. */
export function tidy(title: string): string {
  let text = trimmed(title.normalize('NFC').replace(PICTURES, ' '));
  for (let before = ''; before !== text;) {
    before = text;
    const less = trimmed(text.replace(NUMBER_FIRST, '').replace(MARK_FIRST, '').replace(MARK_LAST, '')
      .replace(/^\[([^\]]{1,20})\]\s*/u, (all, mark: string) => (ONLY_MARK.test(mark.trim()) ? '' : all)).replace(/\s*[([{][^)\]}]*[)\]}]$/u, ''));
    if (less) text = less;
  }
  return text;
}

export interface TitleParts {
  /** What stands before the name, as in "Acme: Patient app" and "[Acme] Patient app". */
  area: string | null;
  name: string;
  /** What follows the name, as in "Acme / Patient app / Sign-in". */
  detail: string | null;
}

/** The marks that divide a title. A colon in a time, a slash in "CI/CD" and a hyphen in a word do not. */
const DIVIDER = /\s*:\s+|\s+[/|–—›»>·•-]+\s+|(?<=\p{Lu}[\p{L}\p{N}]{2,})\/(?=\p{Lu}\p{Ll}+\s)/u;

/** Divides a title into the area it names, the name itself and what follows it. */
export const partsOf = remembered((title: string): TitleParts => {
  const text = tidy(title);
  const boxed = /^\[([^\]]{1,30})\]\s*(\S.*)$/u.exec(text);
  const parts = (boxed ? [boxed[1], ...boxed[2].split(DIVIDER)] : text.split(DIVIDER))
    .map((part, i, all) => tidy(all.length > 1 && i === 0 ? part.replace(NUMBER_LAST, '') : part)).filter((part) => part && !ONLY_MARK.test(part));
  if (parts.length < 2) return { area: null, name: parts[0] ?? '', detail: null };
  return { area: parts[0], name: parts[1], detail: parts.slice(2).join(' ') || null };
});

/** Words that say what to do. A title that starts with one is a task. */
const DO = list(`add adjust allow analyse analyze answer apply ask assess bring bump calculate change clean close collect compare configure
  connect continue convert copy correct create cut debug decide define delete deploy describe determine diagnose disable discuss document
  download drop enable ensure evaluate examine expand explain explore extend extract figure fill find finish fix follow generate get give go
  handle help hide identify implement improve increase inspect install integrate investigate keep learn let link look make merge
  migrate modify move open optimise optimize prepare prevent provide publish pull push put read rebase recover reduce refactor remove
  rename reorganise reorganize repair replace reply reproduce rerun reset resolve respond restart restore resume retry revert rewrite run save see
  send set setup ship show simplify skip solve sort speed split start stop summarise summarize switch take tell tidy try tune turn
  understand undo unify uninstall update upgrade upload use validate verify wire work write
  prüfe prüf mach mache baue bau erstelle schreib schreibe behebe ändere aktualisiere finde such suche hilf lösche teste übersetze füge zeig zeige
  kontrolliere lies ergänze entferne verschiebe crea añade arregla corrige actualiza cambia revisa busca escribe borra ajoute corrige crée
  supprime vérifie trouve écris`);
/** In German the task stands last, as in "Rechnungen prüfen". */
const DO_LAST = list(`prüfen machen bauen erstellen schreiben beheben ändern aktualisieren finden suchen löschen testen übersetzen hinzufügen
  zeigen kontrollieren lesen ergänzen entfernen verschieben einrichten einbauen umbauen klären anpassen verbessern umstellen installieren
  vorbereiten beantworten schicken senden planen buchen`);
/** These are things as often as tasks, as in "Design system". They say what to do in "Design the login page". */
const DO_OR_THING = list(`audit backup build call check design export import launch monitor order plan process record release report request
  research review scan schedule search ship support sync test track train watch`);
const ASKING = list(`how why what when where which who can could should would is are does do did has have wie warum was wann wo wer welche kann können
  soll sollte ist sind gibt cómo por qué cuándo dónde puede comment pourquoi quand où est-ce peut`);
/** Words that only a sentence has. */
const TELLING = list(`is are was were does doesn't doesnt don't dont isn't isnt can't cant won't wont not fails failing failed broken missing
  shows showing stops stopped keeps please ist sind geht nicht fehlt funktioniert kaputt bitte no está falta ne pas`);
const POINTING = list('the a an this that these those our my your its all every der die das den dem ein eine einen unser unsere mein meine el la los las un una le les');
/** What people put before a colon to say what kind of work it is, as in "Launch: Orbit". It is no part of the name. */
const KINDS = list(`launch release design research bug bugs fix feature feat idea ideas plan planning review question note notes todo project task
  tasks test build docs meeting call draft experiment spike chore refactor support admin ops help setup start epic story issue ticket job work
  projekt aufgabe frage idee notiz recherche proyecto tarea projet tâche`);
export const isKind = (text: string) => wordsIn(text).every((word) => KINDS.has(word));
/** Titles that say nothing. */
const EMPTY = list(`test tests testing hello hi hey hallo untitled asdf foo bar baz qwerty scratch sandbox playground stuff things general notes
  chat question questions idea ideas random temp tmp example demo`);
const EMPTY_TITLE = /^(?:new|untitled|neue[rs]?|unbenannte[rs]?)?\s*(?:thread|chat|project|projekt|session|conversation|task)?\s*\d*$/iu;
/** Folders that hold everything, so their name says nothing of the work in them. */
const FOLDERS = list(`projects project projekte code dev developer development src source home work arbeit personal privat private stuff misc scratch
  temp tmp sandbox playground notes documents dokumente desktop downloads untitled general inbox default workspace workspaces repos repositories
  git github root user users agent agents t3 none no other others all things main worktree worktrees`);
/** Short words that name a thing. "DE" and "v2" only tell two of the same name apart. */
const SHORT = list('ai hr it pr qa ui ux');

/** A letter, a digit, or a mark that is part of a letter, as the vowels of Hindi are. What only changes how an emoji looks is none. */
const LETTER = String.raw`(?:[\p{L}\p{N}]|(?![\uFE00-\uFE0F\u20E3])\p{M})`;
const WORDS = new RegExp(String.raw`[\p{L}\p{N}](?:${LETTER}|['’+&])*(?:[-.]${LETTER}+)*`, 'gu');
const SLUG_WORDS = new RegExp(String.raw`[\p{L}\p{N}]${LETTER}*`, 'gu');
function wordsIn(text: string): string[] {
  return text.toLowerCase().normalize('NFC').match(WORDS) ?? [];
}
/** "fixing" and "updated" as "fix" and "update". */
function plainVerb(word: string): string[] {
  const stem = /^(\p{L}{3,}?)(?:ing|ed)$/u.exec(word)?.[1];
  return stem ? [word, stem, `${stem}e`, stem.replace(/(\p{L})\1$/u, '$1')] : [word];
}

/** Whether a title says a thing that somebody works on for a while, as "Patient app" does and "Fix the login" does not. */
export const isName = remembered((text: string): boolean => {
  const words = wordsIn(text);
  const [first] = words;
  if (!first || words.length > 5 || text.length > 48 || /[?#@\\{}<>=]|https?:|\.\w{2,4}$|\d{5,}/u.test(text)) return false;
  if (words.length === 1 && first.length < 3 && !SHORT.has(first)) return false;
  // A language without spaces says a whole sentence in one word.
  if (text.length > 14 && /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text)) return false;
  if (words.every((word) => EMPTY.has(word) || ONLY_MARK.test(word) || /^\d+$/.test(word)) || EMPTY_TITLE.test(text) || isPeriod(text)) return false;
  if (ASKING.has(first) || words.some((word) => TELLING.has(word))) return false;
  if (plainVerb(first).some((verb) => DO.has(verb)) || (words.length > 1 && DO_LAST.has(words.at(-1)!))) return false;
  return !(plainVerb(first).some((verb) => DO_OR_THING.has(verb)) && (words.length > 3 || POINTING.has(words[1] ?? '')));
});

/** What a task is about: "Compare health insurance offers" is about "Health insurance offers". */
export function withoutVerb(text: string): string {
  const words = text.split(' ');
  if (!plainVerb(words[0].toLowerCase()).some((verb) => DO.has(verb) || DO_OR_THING.has(verb))) return text;
  while (words.length > 1 && (words.length === text.split(' ').length || POINTING.has(words[0].toLowerCase()))) words.shift();
  return words.join(' ');
}

/** Whether a folder's name says nothing of the work in it. */
export const isFolder = (text: string) => {
  const words = wordsIn(text).filter((word) => !POINTING.has(word));
  return !words.length || words.every((word) => FOLDERS.has(word) || EMPTY.has(word) || /^\d+$/.test(word)) || EMPTY_TITLE.test(text.trim());
};

/** Words as people write them. The rest of a slug is in small letters. */
const SPELLED = new Map(`AI API APIs AWS B2B B2C CI CLI CMS CRM CSS CSV DNS ERP ETL EU FAQ GDPR GitHub GitLab GPS GPT HR HTML iOS iPad iPhone IoT IT
  JSON LinkedIn LLM macOS MCP MVP NFC OCR OS PDF PHP POS PR QA QR RAG SaaS SDK SEO SMS SQL SSO SVG UI UK URL US USA UX VAT VIP VoIP VPN WhatsApp
  WordPress XML YouTube`.split(/\s+/).map((word) => [word.toLowerCase(), word]));

/** Of those, the ones with a capital letter inside, as "GitHub" and "B2B", which begins no new word there. */
const ONE_WORD = new RegExp([...SPELLED.values()].filter((word) => /[\p{Ll}\p{N}]\p{Lu}/u.test(word)).join('|'), 'gu');

/** The words of a slug: `acme-webApp_v2` is acme, web, app and v2. */
export function slugWords(slug: string): string[] {
  const parted = slug.replace(/\.git$/iu, '').replace(ONE_WORD, (word) => word.toLowerCase()).replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2');
  return (parted.match(SLUG_WORDS) ?? []).map((word) => word.toLowerCase());
}

/** Words as a name: the first with a capital letter, and none with a hyphen between them. */
export function spell(words: readonly string[]): string {
  const said = words.map((word) => SPELLED.get(word) ?? word).join(' ');
  // "iOS app" stays as it is, since "IOS" is another word.
  return SPELLED.has(words[0] ?? '') ? said : said.charAt(0).toUpperCase() + said.slice(1);
}

/** Whether a text is written like the name of a folder or a repository. "E-mail", "Sign-in", "iPhone" and "CI/CD" are words. */
const isSlug = (text: string) => !/\s|:\/\//u.test(text) && (/_|(?<!\p{Lu})\/|\/(?!\p{Lu})|-.*-|^\p{Ll}{2,}\p{N}*\p{Lu}/u.test(text) || text === text.toLowerCase());

/** The first letter small, for a word that is no longer the first. A name such as "iOS" or "CRM" stays. */
export const inside = (text: string) => text.replace(/^\p{Lu}(?=\p{Ll}+(?:\s|$))/u, (first) => first.toLowerCase());

/** A title as a name on the screen: spelled out when it is a slug, and with a capital letter first. */
export function shown(text: string): string {
  const name = trimmed(text);
  if (isSlug(name)) return spell(slugWords(name));
  const [first = ''] = name.split(' ');
  const spelled = name.replace(/_/gu, ' ').split(' ').map((word) => (word === word.toLowerCase() ? SPELLED.get(word) ?? word : word)).join(' ');
  return /^\p{Ll}+$/u.test(first) && !SPELLED.has(first) ? spelled.charAt(0).toUpperCase() + spelled.slice(1) : spelled;
}

const COUNTED = list('phase version part stage step sprint round week quarter level teil stufe woche quartal');
const FILLING = list('the a an and of for in on to der die das und für von mit el la los las de del y le les du des et');
const isJoining = (word = '') => word === '&' || word === '+' || FILLING.has(word.toLowerCase());
/** What is left of a name without its first words, such as its group. "Bakery and shop check" stays whole, since "and shop check" is no name. */
export function after(words: readonly string[], count: number): readonly string[] {
  const left = words.slice(count);
  return isJoining(left[0]) ? words : left;
}
/** What can stand between a name and the one in front of it, and the marks among that. */
const BETWEEN = /^(?:[\s:|/：｜／–—›»>·•_]|['’]s\s|[.,]\s|-(?=[\s\p{Lu}]))/u;
const MARKED = /^(?:\s*[:|/：｜／–—›»>·•]|\s+-\s)/u;
/** What is left of a name without the longest one in front of it that `isStart` knows. It stays whole when that is no name, as in "Acme and Globex" and "Acme 2". */
export function withoutStart(name: string, isStart: (start: string, isMarked: boolean) => boolean): string {
  const [, end = ''] = [...name.matchAll(SLUG_WORDS)].map(({ index, 0: word }) => [name.slice(0, index + word.length), name.slice(index + word.length), word])
    .findLast(([start, rest, word]) => BETWEEN.test(rest) && !isJoining(word) && isStart(start, MARKED.test(rest))) ?? [];
  const left = trimmed(end.replace(/^['’]s\s/u, '').replace(/^[^\p{L}\p{N}([{&+]+/u, ''));
  const isCut = /\p{L}/u.test(left) && !/^(?:[&+]|\d+(?![\p{L}\p{N}]))/u.test(left) && !isPeriod(left) && (MARKED.test(end) || !isJoining(left.split(' ')[0]));
  return isCut ? shown(left) : name;
}
/** Words without the small ones, unless there are no others. */
export function telling(words: readonly string[]): readonly string[] {
  const kept = words.filter((word) => !FILLING.has(word));
  return kept.length ? kept : words;
}
/** The words that tell one name from another: without the small ones, and "invoices" as "invoice". */
export const keyWords = remembered((text: string): readonly string[] => {
  const words = (isSlug(text.trim()) ? slugWords(text) : wordsIn(text).flatMap((word) => word.split(/[-.'’]/u)))
    .map((word) => word.normalize('NFD').replace(/(?<=\p{Script=Latin})\p{M}+/gu, '').normalize('NFC')).filter(Boolean);
  const all = telling(words).map((word) => (word.length > 3 && /[^su]s$/u.test(word) ? word.slice(0, -1) : word));
  // "Patient app 2" goes on where "Patient app" stopped. "Phase 2" is another thing than "Phase 1".
  return all.length > 1 && /^\d$/.test(all.at(-1)!) && !COUNTED.has(all.at(-2)!) ? all.slice(0, -1) : all;
});
/** The same for two names that a person would take for one. */
export const nameKey = remembered((text: string) => keyWords(text).join(' '));
/** The same only for two names that differ in nothing but capital letters. The person can have a "Website" and a "Website 2". */
export const plainKey = (text: string) => text.normalize('NFC').trim().toLowerCase();
/** Whether what Dusk finds under one name can go to what the person calls by the other, as "Shops" to "Shop". A number makes two things of it. */
export const areAlike = (one: string, other: string) => nameKey(one) === nameKey(other) && numberIn(one) === numberIn(other);
/** A key that tells "Website" and "Website 2" apart while folding "Shops" and "Shop" together. */
export const alikeKey = (text: string) => `${nameKey(text)}\0${numberIn(text) ?? ''}`;
/** A name without a trailing counter, so numbering a second "Website 2" makes "Website 3" and never "Website 2 2". */
export function unnumbered(name: string): string {
  const words = name.trim().split(/\s+/u);
  return words.length > 1 && /^\d{1,2}$/u.test(words.at(-1)!) && !COUNTED.has(words.at(-2)!.toLowerCase()) ? words.slice(0, -1).join(' ') : name;
}
/** The number at the end, also with a mark after it, as in "Acme (2)". `nameKey` leaves that out too. */
export const numberIn = (text: string) => /\d+(?=[^\p{L}\p{N}]*$)/u.exec(text)?.[0];

/** Whether the longer text says the name, as "Patient app for tablets" says "Patient app". */
export function says(text: readonly string[], name: readonly string[]): boolean {
  if (!name.length || name.length > text.length) return false;
  for (let at = 0; at + name.length <= text.length; at++) if (name.every((word, i) => text[at + i] === word)) return true;
  return false;
}

const DAYS = '(?:mon|tues|wednes|thurs|fri|satur|sun)day|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag|mon|tue|wed|thu|fri|sat|sun';
const MONTHS = 'jan(?:uary|uar)?|feb(?:ruary|ruar)?|mar(?:ch)?|märz|apr(?:il)?|may|mai|june?|juni|july?|juli|aug(?:ust)?|sep(?:tember|t)?|o[ck]t(?:ober)?|nov(?:ember)?|de[cz](?:ember)?';
const TIME = String.raw`\d{1,2}[:.]\d{2}(?:[:.]\d{2})?(?:\s*[ap]m)?|\d{4}-\d{2}-\d{2}|\d{1,2}[./]\d{1,2}(?:[./]\d{2,4})?|\d{1,2}\s*(?:[ap]m|uhr)(?!\p{L})|(?<!\p{L})(?:${DAYS}|${MONTHS})(?!\p{L})|(?<!\p{L})(?:week|kw|woche|run|lauf|day|tag)\s*\d+`;
const TIMES = new RegExp(TIME, 'iu');
const MOMENTS = new RegExp(`${TIME}|\\d+`, 'giu');
/** A title without the time, the date and the number in it. Runs by the clock differ in nothing else. */
export const withoutMoment = remembered((title: string) =>
  flat(title.normalize('NFC').replace(PICTURES, ' ').replace(MOMENTS, ' ').replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')).toLowerCase());
/** "3.12" is a version as often as a time. "24.12." and "9.30 am" are none. */
const VERSION = /(?<![\d.])\d{1,2}\.\d{1,2}(?![\d.]|\s*(?:[ap]m|uhr))/giu;
/** Whether a title names a time or a date. A bare number is none, and neither is a version. */
export const saysTime = (title: string) => TIMES.test(title.replace(VERSION, ' '));

const PERIODS = list('sprint iteration cycle month monat quarter quartal q year jahr phase milestone version v release');
/** A name that only says when, such as "18 Nov 2026" and "Sprint 12". */
export const isPeriod = remembered((text: string) => withoutMoment(text).split(' ').every((word) => !word || PERIODS.has(word)));
/** Groups of T3 that say when or a state, and not whose. */
const WHEN = new Set(`urgent important priority high medium low now next soon later someday this today tomorrow week weekly month daily to do todo doing done progress wip hold ready not start started
  finished open old new active waiting wait blocked paused parked parking follow up review backlog icebox inbox archive archived misc other`.split(/\s+/).flatMap((word) => keyWords(word)));
/** Whether a group only says when or a state, and not whose. */
export const saysWhen = (group: string) => isPeriod(group) || keyWords(group).every((word) => WHEN.has(word));

/** What stands first in a branch for every kind of work, and says nothing of it. */
const BRANCHES = list(`feat feature features fix bug bugfix hotfix docs doc chore refactor test tests plan t3code t3 release releases ci build perf style
  revert dependabot renovate codex claude cursor copilot gemini agent agents bot wip dev develop main master staging production draft experiment spike
  user users task tasks issue issues ticket story epic design research support ops archive backup tmp temp pr worktree`);
/** The name before the slash of a branch, as in `boiler-shop/fix-the-cart`. */
export function branchStart(branch: string | null): string | null {
  const [first, ...rest] = branch?.split('/') ?? [];
  return first && rest.length && !BRANCHES.has(first.toLowerCase()) && slugWords(first).every((word) => !/^\d+$/.test(word)) ? first : null;
}
