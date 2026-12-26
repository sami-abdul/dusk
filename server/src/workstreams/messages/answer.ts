import type { WorkMatter, WorkMessage, WorkMessagesAnswer } from '@dusk/shared/types';
import type { Entry } from './log.js';
import { WHOLE, type Matter, type Matters, type Waiting } from './matters.js';

/** One mail can come over two accounts, a moment apart. */
const SAME_MOMENT_MS = 120_000;

/** Where a message is now, and in which group. Null when it is in no stored conversation any more. */
export type Whereabouts = (entry: Entry) => { id: string; group: string | null } | null;

export const timeOf = (at: string | null) => Date.parse(at ?? '') || 0;
const newestFirst = (a: Entry, b: Entry) => timeOf(b.at) - timeOf(a.at) || a.id.localeCompare(b.id);
const pageUrl = (url: string | null) => (url && /^https?:\/\/[^\s/]/i.test(url) ? url : null);

export function visible(entry: Entry, matters: Matters, where: Whereabouts, hidden: ReadonlySet<string>): boolean {
  const group = where(entry)?.group ?? entry.group;
  const destination = matters.get(entry.about);
  return !!destination && !(group && hidden.has(group)) && matters.mayCross(group, destination.group)
    && destination.places.some((id) => matters.visibleIn(destination, id, hidden));
}

/** What the page shows of one workstream: all that was said about what is in it, and what stands over that. */
export function answerOf(workstream: string, entries: Iterable<Entry>, matters: Matters, where: Whereabouts, hidden: ReadonlySet<string>): WorkMessagesAnswer {
  const over = (matter: Matter) => matters.over(matter, workstream);
  const its = [...entries].filter((entry) => {
    const matter = matters.get(entry.about);
    return matter && matters.visibleIn(matter, workstream, hidden) && visible(entry, matters, where, hidden);
  });
  // The channel brings most messages that were sent as a draft by itself.
  const brought = new Set(its.flatMap(({ draft, message }) => (draft && message !== `draft:${draft}` ? [`draft:${draft}`] : [])));
  const messages = withoutCopies(its.filter((entry) => !brought.has(entry.message)), (entry) => over(matters.get(entry.about)!).about).filter(({ said }) => said !== 'not_about_it');

  const heads = new Map<string, { matter: Matter; abouts: Set<string>; waits: Map<string, Waiting> }>();
  const headOf = (part: Matter) => {
    const matter = over(part);
    const head = heads.get(matter.about) ?? { matter, abouts: new Set(), waits: new Map() };
    head.abouts.add(aboutOf(part.about));
    return heads.set(matter.about, head).get(matter.about)!;
  };
  for (const { about } of messages) headOf(matters.get(about)!);
  const waits = matters.waits.filter(({ matter }) => matters.visibleIn(matter, workstream, hidden)).sort((a, b) => timeOf(a.since) - timeOf(b.since));
  for (const waiting of waits) {
    const its = headOf(waiting.matter).waits;
    if (!its.has(waiting.called)) its.set(waiting.called, waiting);
  }
  return {
    messages: messages.map((entry): WorkMessage => ({
      id: entry.id, about: aboutOf(entry.about), channel: entry.channel, direction: entry.out ? 'out' : 'in', person: entry.who || null, text: entry.text, at: entry.at,
      conversation: where(entry)?.id ?? null, url: null, link: entry.said === 'confirmed' ? 'confirmed' : entry.link ?? 'confirmed', why: entry.why,
    })),
    matters: [...heads.values()].map(({ matter: { title, ref, url }, abouts, waits }): WorkMatter => ({
      abouts: [...abouts], title: title || ref || '', ref, url: pageUrl(url),
      waits: [...waits.values()].map(({ matter, called, kind, since }) => ({ on: called, kind, text: matter.title, ref: matter.ref, since, url: pageUrl(matter.url), about: matter.about })),
    })),
  };
}

const aboutOf = (about: string) => (about.startsWith(WHOLE) ? 'workstream' : about);

/** Each message once, the newest first. What the person said of one copy holds for both. */
function withoutCopies(entries: readonly Entry[], headOf: (entry: Entry) => string): Entry[] {
  const once: Entry[] = [];
  const last = new Map<string, number>();
  for (const entry of entries.toSorted(newestFirst)) {
    const key = JSON.stringify([headOf(entry), entry.out, entry.who, entry.text]);
    const at = last.get(key);
    if (at === undefined || timeOf(once[at].at) - timeOf(entry.at) >= SAME_MOMENT_MS) last.set(key, once.push(entry) - 1);
    else if (entry.said && !once[at].said) once[at] = entry;
  }
  return once;
}
