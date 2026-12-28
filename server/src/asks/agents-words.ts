import type { NeedsOperatorItem } from '@dusk/shared/types';
import { inferCardKindAndPriority } from '../collectors/t3.js';
import { keeping } from '../long-texts.js';
import { isDecisionItemSensitive, wordsAskOnceMore } from '../services/decisions.js';
import { holdsMost, loose, placeOf, sentencesOf, touches, without } from './words.js';

/**
 * A plan puts an ask in its own words and can leave out what matters: a limit, an amount, or what the agent does after a yes. So the
 * agent's words for it stand below them on the card, and the rules for one more press see all that the agent wrote there.
 */

export const FIGURE = /\d+(?:[.,:/-]\d+)*/g;
/** "1,250.00" can be written as "1,250", but "12,500" is another amount. */
export const figureNames = (figure: string): string[] => [...new Set([figure, figure.replace(/[.,]00$/, '')])];

/** Words that stand in any ask, whatever it is about. */
const FILLER = new Set(('shall should would could will must might does have been this that these those with your yours from into when what which where while then than they '
  + 'them their there here please want need only also just some more once still about after before like sure okay').split(' '));
/** The longer words and the figures of a text that say what it is about. */
const matterOf = (text: string) => new Set(loose(text).text.match(/[\p{L}\p{N}]{4,}|\d+/gu)?.filter((word) => !FILLER.has(word)));
/** Whether two texts share one of these, so that they can be about the same. */
export function sharesWord(one: string, other: string, least = 1): boolean {
  const others = matterOf(other);
  const shared = [...matterOf(one)].filter((word) => others.has(word)).length;
  if (shared >= least) return true;
  // Short names, such as Lee, can tie one shared subject to a person.
  if (!shared || least !== 2) return false;
  const names = new Set(other.match(/\b\p{Lu}\p{Ll}{1,2}\b/gu));
  return (one.match(/\b\p{Lu}\p{Ll}{1,2}\b/gu) ?? []).some((name) => names.has(name) && !/^(?:The|An|It|We|You|Is|Are|To|Do|Did|Has|Was|Can|For|And|On|At|By|In|Pay|Top|Up)$/.test(name));
}
const hasAll = (all: ReadonlySet<string>, some: ReadonlySet<string>) => [...some].every((one) => all.has(one));

/** Words that narrow an ask down, tie it to something or to a day, or count, in the languages that share their letters with English. */
const LIMITS = new RegExp(`(?<![\\p{L}\\p{N}])(?:${[
  'only|solely|merely|just|but|except\\p{L}*|exclud\\p{L}+|without|unless|until|till|if|once|when|whenever|while|before|after|afterwards|provid(?:ed|ing)|(?:as|so) long as|as soon as',
  'instead|although|though|however|otherwise|apart from|beyond|within|during|not|never|no|none|nothing|nobody|neither|nor|at (?:most|least|the latest)|up to|max(?:imum)?|min(?:imum)?|limit\\p{L}*',
  '(?:more|less|fewer|later|earlier|other|rather) than|all|every|each|both|first|second|third|last|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|hundreds?|thousands?|millions?|dozens?|half|double|twice',
  'today|tonight|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)days?|noon|midnight|daily|weekly|monthly|yearly|heute|morgen|(?:mon|diens|donners|frei|sams|sonn)tags?|mittwochs?|mittag|mitternacht|täglich|wöchentlich|monatlich',
  'nur|lediglich|bloß|ausschließlich|nicht|nie|niemals|kein\\p{L}*|nichts|niemand|weder|ohne|außer\\p{L}*|ausser|sofern|solange|sobald|wenn|falls|bevor|nachdem|bis|aber|jedoch|sondern|statt|stattdessen',
  'höchstens|mindestens|maximal|minimal|erst|sonst|alle[nrs]?|beide\\p{L}*|jede\\p{L}*|zwei|drei|vier|fünf|sechs|sieben|acht|neun|zehn|elf|zwölf|hundert|tausend|halb\\p{L}*|doppelt',
  'seulement|uniquement|sauf|sans|mais|jusqu|pas|jamais|aucune?|rien|sinon|avant|après|tous|toutes',
  'solo|sólo|solamente|únicamente|salvo|excepto|sin|pero|hasta|nunca|ningún|ninguna|nada|sino|mientras|antes|después|todos|todas',
  'soltanto|tranne|eccetto|senza|fino|non|mai|nessun\\p{L}*|niente|finché|prima|dopo|tutti|tutte|somente|apenas|exceto|sem|até|não|nenhum\\p{L}*|enquanto|depois',
  'alleen|slechts|behalve|zonder|maar|niet|nooit|geen|niets|tenzij|zolang|zodra|hoogstens|minstens',
].join('|')})(?![\\p{L}\\p{N}])`, 'gu');
/** The same words where they limit nothing: "Yes or no?", "Just say go", "if you like". */
const NO_LIMIT = /\b(?:(?:yes|go)(?: or |\s?\/\s?)no(?:-go)?|or not(?=\W*$)|no (?:rush|hurry)|(?:if|when|once) you (?:like|want|wish|prefer|agree)|just(?= (?:say|tell|reply|answer|let)\b))(?!\w)/g;
/** A letter of another script. Nobody has a list of such words for these here. */
const OTHER_SCRIPT = /[^\P{L}\p{Script=Latin}]/u;

/** Whether these words have a figure or a limit that is not in what a card shows of them. */
export function leavesOut(words: string, shown: string): boolean {
  const [said, known] = [words, shown].map((text) => loose(text).text.replace(/n't\b/g, ' not').replace(/\bcannot\b/g, 'can not').replace(NO_LIMIT, ' '));
  if (OTHER_SCRIPT.test(said)) return true;
  const figures = new Set(known.match(FIGURE)?.flatMap(figureNames));
  const limits = new Set(known.match(LIMITS));
  return Boolean(said.match(FIGURE)?.some((one) => !figureNames(one).some((name) => figures.has(name))) || said.match(LIMITS)?.some((one) => !limits.has(one)));
}

/** An ask as the rules filed it: its line, and the lines around it. */
export type FiledAsk = Pick<NeedsOperatorItem, 'ask' | 'context'>;
/** A row of a card in the words of a plan. */
export interface PlanRow {
  ask: string;
  about: string;
  /** What it was read from. */
  quote: string;
  /** The words of its answers that a button shows whole. */
  buttons: string[];
  /** The ask of the rules that it stands for, by its place. Null for a row that only the plan found. */
  of: number | null;
}
/** `context`: all that the agent wrote with it, for the rules. `wrote`: what of it the card shows below the words of the plan, as the agent wrote it. */
export interface AgentsWords { context: string; wrote: string }

export const hasWords = (text: string) => /[\p{L}\p{N}]/u.test(text);
/** The number of a point, such as "2." or "Question 4:", is no figure of its words. The one of "29. December" is. */
const POINT = /^[\s>*_#-]*(?:(?:question|point|item|step|frage|punkt)\s+)?\(?\d{1,2}[.):]+[*_]*(?=\s|$)(?!\s+(?:jan|feb|m[a\u00e4]r|apr|ma[iy]|ju[nl]|aug|sep|o[ck]t|nov|de[cz]))/i;
/** A question that no yes answers, also where it says nothing of its matter: "Which one?" */
const WANTS_WORDS = /(?<!\p{L})(?:who|whom|whose|what|which|where|when|why|how|wer|wen|wem|wo|wann|warum|wie|welche\p{L}?)(?!\p{L})/iu;
/** What is left of a line or a sentence without what other rows and the buttons say. */
const restOf = (text: string, said: readonly string[]) => without(text, said).replace(POINT, '');
/** Whether a quote is all of an ask, and none of the others is a piece of it. */
export const isAllOf = (ask: string, quote: string, others: readonly string[]): boolean => !hasWords(without(ask, [quote])) && !others.some((one) => placeOf(ask, one));
const setsOff = (ask: string) => wordsAskOnceMore({ ask, defaultAction: '', hasDefault: false });
/** A text without what goes to the agent itself: "tell me" sets nothing off, while "charge us" does. */
const toOthers = (text: string) => text.replace(/(?<!\p{L})(?:ask|e-?mail|inform|message|notify|ping|send|tell|text) (?:me|us|the agent)(?![\p{L}'’])/giu, ' ');
/** Whether these words alone call for one more press. */
function callsForMore(text: string): boolean {
  const ask = toOthers(text);
  return isDecisionItemSensitive({ ask, defaultAction: '' }) || setsOff(ask);
}

const IRREGULAR: Record<string, string> = { sent: 'send', paid: 'pay', bought: 'buy', told: 'tell', overwrote: 'overwrite', overwritten: 'overwrite' };
/** The words that a word can be a form of: "dropped" of "drop", and "deletes" of "delete". */
function basesOf(word: string): string[] {
  const stem = word.replace(/(?:ies|ied)$/, 'y').replace(/(?:e?s|e?d|ing|ion)$/, '');
  return [IRREGULAR[word] ?? word, stem, `${stem}e`, stem.replace(/(\p{L})\1$/u, '$1')];
}
/** Whether the rules know a word for something that reaches somebody, costs money or cannot be taken back. */
const isDeed = keeping((word: string) => word === 'live' || setsOff(`Shall I ${word} it?`));
const deedsIn = (text: string) => new Set(loose(toOthers(text)).text.match(/\p{L}{3,}/gu)?.flatMap((word) => basesOf(word).find(isDeed) ?? []));
/** The sentences that name no sign-in, or also what a yes sets off. Beside several rows, a sign-in says nothing of a single one. */
const withoutSignIns = (line: string) => sentencesOf(line).map(({ start, end }) => line.slice(start, end))
  .filter((one) => setsOff(one) || inferCardKindAndPriority('NEEDS YOU', one, false).kind !== 'auth_grant').join(' ');

/**
 * The agent's words for each row, those first that wait. `asks` are all that the rules filed, or the one ask of a card without a list,
 * which has no row of its own.
 */
export function agentsWords(asks: readonly FiledAsk[], rows: readonly PlanRow[], hasList: boolean): AgentsWords[] {
  // What stands above a list goes with each of its asks, and is shown once.
  const seen = new Set<string>();
  const filedOf = rows.map(({ of, quote }): FiledAsk | undefined =>
    asks[of ?? (hasList ? asks.findIndex(({ ask, context }) => placeOf(ask, quote) ?? placeOf(context ?? '', quote)) : 0)]);
  return rows.map((row, index) => {
    const { quote, about, buttons } = row;
    const others = rows.flatMap((one) => (one === row ? [] : [one.quote]));
    const { [index]: filed } = filedOf;
    const isShared = (line: string) => filedOf.filter((one) => one === filed || one?.context?.split('\n').includes(line)).length > 1;
    const beyond = filed ? [filed.ask, filed.context ?? ''].map((text) =>
      without(text, [quote, ...others]).split('\n').map((line) => (isShared(line) ? withoutSignIns(line) : line)).join('\n')) : [];
    // The first row of an ask shows what none of its rows says. One that no plan has read stands on the card in the words of the rules.
    const isRead = !hasList || rows.some(({ of }) => of !== null && asks[of] === filed);
    const shown = filed && isRead && filedOf.indexOf(filed) === index ? filed : { ask: quote };
    const lines = (shown.context ?? '').split('\n').filter((line) => {
      const words = loose(line).text;
      const isNew = hasWords(restOf(line, [quote, ...others, ...buttons])) && !loose(about).text.includes(words) && !seen.has(words);
      seen.add(words);
      return isNew;
    });
    return { context: [about, ...beyond].filter(hasWords).join('\n'), wrote: [leftOut(shown.ask, row, others.filter((one) => !placeOf(one, quote))), ...lines].filter(Boolean).join('\n') };
  });
}

/**
 * The sentences of an ask of which the words of the plan leave something out, or of which they share no word: a plan can speak of another
 * matter than its place. What another row quotes is for that row to show, so `others` holds none that quotes the same words as this one.
 */
function leftOut(ask: string, { ask: says, about, quote, buttons }: PlanRow, others: readonly string[]): string {
  const known = `${says}\n${about}`;
  const [isOther, deeds, matter] = [!sharesWord(says, quote), deedsIn(known), matterOf(known)];
  const isMore = (words: string) => leavesOut(words, known) || !hasAll(deeds, deedsIn(words));
  const isMoreThanAsked = (words: string) => isOther || isMore(words) || (!deedsIn(words).size && callsForMore(words) && !callsForMore(known));
  const place = placeOf(ask, quote);
  const sentences = sentencesOf(ask).map(({ start, end }) => ({ start, end, text: ask.slice(start, end) })).filter((one) => {
    const words = restOf(one.text, [...others, ...buttons]);
    if (place && touches(one, place)) return isMoreThanAsked(words);
    // The rules can have written the ask anew, such as where it points at something above it. Then the quote stands for it.
    if (!place && holdsMost(quote, one.text)) return false;
    // What stands beside the quote is in none of the words that ask for one more press, and a question there can have no row.
    const isQuestion = /\?\W*$/.test(words) && !others.some((other) => placeOf(one.text, other));
    const asks = matterOf(words);
    return isMore(words) || callsForMore(words) || (isQuestion && (asks.size ? !hasAll(matter, asks) : WANTS_WORDS.test(words)));
  }).map(({ text }) => text);
  return [...(!place && isMoreThanAsked(restOf(quote, buttons)) ? [quote] : []), ...sentences].join(' ');
}
