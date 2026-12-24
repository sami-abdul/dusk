/*
 * One tool names a colleague by their full name, the next by a login or a mail address. On the screen each of them
 * goes by their first name, as people speak of one another.
 */

const letters = (text: string) => text.toLowerCase().normalize('NFD').replace(/[^\p{L}\p{N}]/gu, '');
/** A name without the @ before it, the domain of its mail address and what stands in brackets behind it. */
const plain = (name: string) => name.trim().replace(/^@/, '').replace(/@.*$/, '').replace(/\s*[([].*$/u, '').trim();
const TITLE = /^(?:dr|mr|mrs|ms|prof)\.?$/iu;
/** Nobody's name, but that of several people or of a program. */
const NOBODY = /(?<!\p{L})(?:team|group|reviewers?|owners|maintainers|developers|engineering|bots?)(?!\p{L})/iu;

/** The names in one, without a title. "omar.haddad" has two, and so has "Anna-Lena Vogt". */
function namesIn(name: string): string[] {
  const words = name.split(/\s/u.test(name) ? /\s+/u : /[._-]+/u).filter((word) => word && !TITLE.test(word));
  return words.length ? words : [name];
}

export class People {
  /** Whom each way to write a name means. Null where it could be two people. */
  private readonly known = new Map<string, string | null>();
  private readonly called = new Map<string, Set<string>>();

  /** `names` holds all that the tools call people. The full names among them say whom the others mean. */
  constructor(names: Iterable<string>) {
    for (const name of new Set(names)) {
      const words = namesIn(plain(name));
      if (words.length < 2 || !/\s/u.test(plain(name)) || NOBODY.test(name)) continue;
      const [full, first, last] = [words.join(' '), letters(words[0]), letters(words.at(-1)!)];
      for (const form of new Set([letters(full), first, first + last, first.slice(0, 1) + last, first + last.slice(0, 1), last + first])) {
        const other = this.known.get(form);
        this.known.set(form, other === undefined || (other && letters(other) === letters(full)) ? other ?? full : null);
      }
      this.called.set(first, (this.called.get(first) ?? new Set()).add(letters(full)));
    }
  }

  /** The first name, or all of it when two people share the first. Of somebody whose name nobody says, what is known. */
  call(name: string): string {
    const text = plain(name);
    if (NOBODY.test(text)) return text;
    const words = namesIn(text);
    const full = this.known.get(letters(text)) ?? this.known.get(letters(words.join('')));
    if (!full) {
      const spelled = words.map((word) => word.charAt(0).toUpperCase() + word.slice(1));
      if (words.length < 2) return text ? spelled[0] : name;
      return this.called.has(letters(words[0])) ? spelled.join(' ') : spelled[0];
    }
    const [first] = full.split(' ');
    return this.called.get(letters(first))!.size > 1 ? full : first;
  }
}
