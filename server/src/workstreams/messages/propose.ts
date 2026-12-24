import type { Matters, Waiting } from './matters.js';
import { namesNothing, type Signs } from './signs.js';

/*
 * What a message can be about that names nothing itself, among all that waits on whoever wrote it or gets it. That is a
 * question for the person and never an answer, and one that fits two things equally well is asked about neither.
 */

const words = (list: string) => list.split(/\s+/);
/** Words of every kind of work and of every chat. Two texts that share one of them speak of two things as often as of one. */
const COMMON = new Set(words(`the and for you are not but can has had was all new add fix get set use our his her its now one two out see let may any who
  how why yes too got did run own off via per add adds added old let lets with from this that have will need needs please should could would when what
  where which into onto then than them they there their here also some more most much many very just like look looks looking send sent work works working
  worked time today tomorrow yesterday week month monday tuesday wednesday thursday friday saturday sunday morning evening thank thanks good great nice
  hello done ready open close closed start started stop still again back before after about first last next only over under both each every other another
  because maybe sure okay know think want wants tell give given take make makes made come came goes going been being your yours mine were does doing
  feat feature chore docs refactor style perf build page pages task tasks issue issues ticket bug bugs update updates updated change changes changed remove
  move improve support version review reviews reviewed reviewer pull request requests merge merged branch code test tests thing things small
  und der die das den dem des ist sind war ein eine einen einem einer mit von für auf aus bei nach auch noch schon mal kann können könnte bitte danke hallo
  morgen heute gestern nicht kein keine oder aber wenn dann dass wir ihr sie ich mir mich dir dich euch uns seite neue neuer neues aufgabe fertig
  que los las por para con una uno del este esta pero como muy bien hoy gracias hola les des une est pas pour avec dans sur mais merci bonjour vous nous
  che non per sono come grazie ciao het een van niet voor maar`));
const WORD = /[\p{L}\p{N}][\p{L}\p{M}\p{N}]{2,}/gu;
const READ_CHARS = 4_000;

/** The words that tell what a text is about, in one spelling, each with how it is written there. */
export function tellingWords(text: string): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  for (const [word] of text.slice(0, READ_CHARS).matchAll(WORD)) {
    const written = word.toLowerCase();
    const plain = written.normalize('NFD').replace(/(?<=\p{Script=Latin})\p{M}+/gu, '').normalize('NFC');
    if (COMMON.has(written) || COMMON.has(plain) || /^\d+$/.test(plain)) continue;
    const key = plain.length > 3 && /[^su]s$/u.test(plain) ? plain.slice(0, -1) : plain;
    if (!found.has(key)) found.set(key, written);
  }
  return found;
}

const REVIEW = /(?<![\p{L}\p{N}])(?:review(?:s|ed|ing)?|PRs?|MRs?|(?:pull|merge)[ -]requests?|approved?)(?![\p{L}\p{N}])/iu;
/** One word alone has to be a name rather than a short word of every day. */
const ONE_WORD_CHARS = 5;
/** A number says more than any words do. */
const BY_NUMBER = 1_000;

interface Fit { waiting: Waiting; sure: number; why: string }

function fitOf(text: string, said: ReadonlyMap<string, string>, signs: Signs, waiting: Waiting, reviews: number): Fit | null {
  const { matter: { title, pull }, kind } = waiting;
  // "PR 214 in backend" is not #214 of the shop.
  if (pull && signs.numbers.some(({ number, beside }) => number === pull.number && beside.every((name) => name.length < 3 || COMMON.has(name)))) {
    return { waiting, sure: BY_NUMBER, why: `Says #${pull.number}` };
  }
  const titled = tellingWords(title);
  const shared = [...titled.keys()].filter((word) => said.has(word));
  if (shared.length > 1 || (titled.size === 1 && shared[0]?.length >= ONE_WORD_CHARS)) {
    const [last, ...others] = shared.slice(0, 3).map((word) => `“${said.get(word)}”`).reverse();
    return { waiting, sure: shared.length, why: `Both say ${others.length ? `${others.reverse().join(', ')} and ` : ''}${last}` };
  }
  // One that names something else speaks of the review of that.
  return kind === 'review' && reviews === 1 && namesNothing(signs) && REVIEW.test(text) ? { waiting, sure: 0, why: 'Speaks of a review' } : null;
}

/** The one thing that a message fits best of all that waits on one person, with the reason. */
export function proposedFor(text: string, signs: Signs, all: readonly Waiting[], matters: Pick<Matters, 'belongTogether'>): { about: string; why: string } | null {
  const said = tellingWords(text);
  const reviews = all.filter(({ kind }) => kind === 'review').length;
  const fits = all.flatMap((waiting) => fitOf(text, said, signs, waiting, reviews) ?? []).sort((a, b) => b.sure - a.sure);
  const best = fits.filter(({ sure }) => sure === fits[0].sure);
  // A task and its pull request often have one title. What is said of both stands under the pull request, and that shows its task too.
  const [first] = best.length > 1 ? best.filter(({ waiting: { matter } }) => matter.pull) : best;
  if (!first || !best.every(({ waiting: { matter } }) => matter === first.waiting.matter || matters.belongTogether(first.waiting.matter.about, matter.about))) return null;
  return { about: first.waiting.matter.about, why: first.why };
}
