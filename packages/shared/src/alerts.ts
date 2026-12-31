import { BRAND } from './brand.js';
import { isOffer, isTrackerAuthError, planMachine } from './sorting.js';
import type { HealthCheck, InboxCard } from './types.js';

/**
 * Which checks are alerts, and what an alert says and offers: a plan that is signed out, a tool that
 * stopped, a reader that does not work. Both are decided once, from the check behind the alert, so the
 * card, its notice on the phone and the pages say the same.
 */

const { name } = BRAND;

/** `auth_grant` asks for a new sign-in. `connector_alert` says that something does not work. */
export type AlertKind = 'auth_grant' | 'connector_alert';

const LIMIT = /\b(?:429|rate[- ]?limit(?:ed|ing)?|too many requests|quota (?:exhausted|exceeded)|read less often)\b/i;
const SIGN_IN_ASKED =
  /\b(?:sign[ -]?in|signed[ _-]?out|401|403|unauthori[sz]ed|invalid_grant|re-?auth(?:entication|enticate)?|log[ -]?in\s+(?:expired|required|failed|needed)|session\s+(?:expired|invalid|revoked)|auth(?:entication)?\s+(?:expired|failed|invalid|required)|(?:access|refresh|oauth|api|auth)\s+token\s+(?:expired|invalid|revoked|missing)|cookie\s+(?:expired|invalid|missing))\b/i;

/** Whether a text says that a sign-in ran out or was refused. */
export const asksForSignIn = (text: string) => SIGN_IN_ASKED.test(text);

/** Whether a text says that a limit was reached. Such a limit ends by itself. */
export const isLimit = (text: string) => LIMIT.test(text);

// Resource counts such as 401 GB and 429 GB are not HTTP errors. Only the memory advice concerns alerts.
export const alertSummary = (check: Pick<HealthCheck, 'id' | 'summary' | 'repairHint'>) =>
  check.id === 'host:local-resources' ? check.repairHint ?? '' : check.summary;

/** Whether a check is a limit that passes by itself, which is no alert. */
export const passesByItself = (check: Pick<HealthCheck, 'id' | 'state' | 'summary' | 'detail' | 'repairHint'>) =>
  check.state !== 'broken' && isLimit([alertSummary(check), check.detail].join(' '));

/** A tool the person connected. Its own reads decide when it is broken: at once when it refused, else only after a while. */
export const isOwnTool = (checkId: string) => /^(?:linked:(?!collection$)|connector:(?:linear|plane)$)/.test(checkId);

/** Whether a read brought a part. The tool answered, and one project that refuses says nothing about the key. */
export const cameInPart = (summary: string) => /\bpartial\b/i.test(summary);

/** How the row of an account ends that could not be read, and that did not refuse. */
export const CARDS_STAY = 'Its cards stay as they were.';
export const wasNotRead = (check: Pick<HealthCheck, 'summary'>) => check.summary.endsWith(CARDS_STAY);

/** What a check asks of the person, or null when it is no alert, or nobody can tell from its words. */
export function alertKind(check: HealthCheck): AlertKind | null {
  if (check.id === 'flow' || check.state === 'ok' || passesByItself(check)) return null;
  const broken = check.state === 'broken';
  if (check.id.startsWith('sub-auth:') || (broken && check.id === 'wattson:logins')) return 'auth_grant';
  if (isOwnTool(check.id)) {
    if (!broken || cameInPart(check.summary)) return null;
    // Its words can say "sign-in" while nothing was refused, as in "does not let this sign-in read".
    const refused = check.id.startsWith('linked:') ? !wasNotRead(check) : isTrackerAuthError(check.summary);
    return refused ? 'auth_grant' : 'connector_alert';
  }
  const evidence = [alertSummary(check), check.detail].join(' ');
  if (asksForSignIn(evidence) && !check.id.startsWith('t3:')) return 'auth_grant';
  if (broken || (check.category === 'connector' &&
      /\b(?:broken|disconnected|unreachable|connection (?:failed|refused)|unable to connect)\b/i.test(evidence))) {
    return 'connector_alert';
  }
  return null;
}

/** The part of Settings where something is put right. */
export type FixPlace = 'connections' | 'connectors' | 'tidying-plan';

/** The one button of an alert. */
export interface AlertFix {
  text: string;
  /** `t3-plans` is T3's own page for the plans of a machine, and `connect` connects one from the card itself. */
  to: FixPlace | 't3-plans' | 'connect';
  /** The tool whose row opens in Connectors, such as `github`. */
  tool?: string;
  /** The machine whose plans T3 shows, or that is connected, by its ID. */
  machine?: string;
}

export interface AlertWords {
  /** Whom it is about, as the list shows it. */
  who: string;
  title: string;
  /** What it means for the person. */
  line: string;
  /** Where to put it right when no button leads there. */
  steps: string | null;
  fix: (AlertFix & { to: FixPlace }) | null;
}

/** What the card of an alert carries beside its words, in `metadata.alert`. */
export interface AlertInfo {
  fix: AlertFix | null;
  /** When it last worked. Null when nobody knows, and the card's own time says since when it does not. */
  since: string | null;
}

/** The button of the card that asks for a plan for tidying. */
export const PICK_PLAN: AlertFix = { text: 'Pick a plan', to: 'tidying-plan' };

const AGAIN = `${name} tries again by itself.`;
const SIGN_IN = {
  line: 'Your agents cannot use this plan until then. Sign in to it in T3.',
  steps: 'In T3, open Settings, then Providers.',
};

/**
 * The words for one check. `refused` says that somebody has to sign in again, and not only that nothing
 * answers. No time and no count of minutes is in them, so they stay the same while the cause does.
 */
export function alertWords(check: Pick<HealthCheck, 'id' | 'name' | 'summary' | 'detail'>, refused: boolean): AlertWords {
  const tool = check.name.replace(/ (?:account|tracker|connector)$/i, '');
  const words = (title: string, line: string, more: Partial<AlertWords> = {}): AlertWords =>
    ({ who: tool, title, line, steps: null, fix: null, ...more });

  switch (check.id) {
    case 'wattson:logins':
      return words('A plan needs a new sign-in', SIGN_IN.line, {
        who: 'Your plans', steps: `${SIGN_IN.steps} If it is a plan you no longer use, press Close.`,
      });
    case 't3:history-reader':
      return words("T3's history could not be read", `Some cards may be missing. ${AGAIN}`, { who: 'T3' });
    case 't3:runtime-requests':
      return words("T3's open questions could not be read", `An agent that waits for you may be missing. ${AGAIN}`, { who: 'T3' });
    case 't3:profile':
      return words(
        `${name} was set up with another T3`,
        `It reads nothing from the T3 on this computer. Open the other T3 again, or start ${name} with an empty inbox to use this one.`,
        { who: 'T3' }
      );
    case 'linked:collection':
      // Its detail names the tools that wait. The reason and the way back are in Settings, above them.
      return words(
        `${name} cannot open your saved keys and sign-ins`,
        `${check.detail ?? 'The tools that need them are not read until that is put right.'} The cards you have stay.`,
        { who: 'Your tools', fix: { text: 'Open your tools', to: 'connectors' } }
      );
    case 'connector:whatsapp-bridge':
      return words('No new WhatsApp messages for a while', 'Check the program that brings them in.', { who: 'WhatsApp' });
    case 'host:local-resources':
      return words(`The computer ${name} runs on is short of memory`, 'Close programs you do not need there.', { who: 'Your computer' });
    case 'wattson:stale':
      // Its own words count the minutes.
      return words('The checks of your computer are out of date', `What Health says about it may be old. ${AGAIN}`, { who: 'Your computer' });
  }

  if (check.id.startsWith('sub-auth:')) {
    // What T3 told of closes as soon as T3 says otherwise. The other ones go by their own readings, by a name
    // that is a word when it has small letters alone, such as "gemini".
    const told = planMachine(check.id) !== null;
    const plan = told ? check.name : check.id.slice('sub-auth:'.length).replace(/^[a-z]+$/, (word) => word[0].toUpperCase() + word.slice(1));
    return words(`Sign in to ${plan} again`, SIGN_IN.line, {
      who: plan, steps: SIGN_IN.steps + (told ? ' If you no longer use this plan, turn it off there, and this card closes.' : ''),
    });
  }

  // A tool the person connected in Settings.
  const id = /^(?:linked|connector):(.+)$/.exec(check.id)?.[1];
  if (id) {
    const open = (text: string): Pick<AlertWords, 'fix'> => ({ fix: { text, to: 'connectors', tool: id } });
    // An account keeps its full name in the list, which rules for its priority were saved under.
    const who = check.id.startsWith('linked:') ? check.name : tool;
    if (refused && check.id.startsWith('linked:')) {
      return words(`Connect ${tool} again`, `It no longer lets ${name} in, so nothing new comes in from it.`, { who, ...open('Connect again') });
    }
    if (refused) {
      return words(`${tool} does not accept the key`, 'Nothing new comes in from it until you connect it again.', { who, ...open('Connect again') });
    }
    return words(`Nothing new from ${tool} for a while`, check.detail ?? `You see what it sent last. ${name} keeps trying.`, {
      who, ...(/\bwith a key\b/.test(check.detail ?? '') ? open(`Open ${tool} in Settings`) : {}),
    });
  }

  // What the agents of this computer read by themselves, such as a mailbox for their notes.
  const vault = check.id.startsWith('vault-connector:');
  if (refused) return words(`Sign in to ${tool} again`, vault ? 'Your agents cannot read it until then.' : check.summary || AGAIN);
  return words(`${tool} does not work`, vault ? 'Your agents read it on their own, and could not. Ask them what is wrong.' : check.summary || AGAIN);
}

type AlertCard = Pick<InboxCard, 'source' | 'kind' | 'metadata'>;

/** Whether the card is a machine that has to be connected again. It is made anew for each page and never stored. */
const pairsAgain = (card: Pick<InboxCard, 'metadata'>) => (card.metadata.environment as { signIn?: boolean } | undefined)?.signIn === true;

/** A card about what the inbox itself runs on, and not about the work of a thread or a person: no agent waits for an answer to it. */
export function isHostAlert(card: Pick<InboxCard, 'source' | 'metadata'>): boolean {
  return card.source === 'health' || pairsAgain(card);
}

/** Alerts that say only that nothing new came, or that some plan is signed out. Nobody can tell a fault there from something the person no longer uses. */
const UNSURE = new Set<unknown>(['connector:whatsapp-bridge', 'wattson:stale', 'wattson:logins']);

/** Whether the card closes once its cause is gone. */
export function closesByItself(card: Pick<InboxCard, 'source' | 'metadata'>): boolean {
  return isHostAlert(card) && !isOffer(card);
}

/**
 * Whether the card closes only then. Done or Hide would say that it is dealt with while the plan is
 * still signed out, so such a card can only be put off.
 */
export function onlyClosesByItself(card: Pick<InboxCard, 'source' | 'metadata'>): boolean {
  return closesByItself(card) && !UNSURE.has(card.metadata.checkId);
}

/** Whether looking again now can find it works. A tool that refused is not asked again until it is connected again. */
export function canCheckAgain(card: AlertCard): boolean {
  const refusedTool = card.kind === 'auth_grant' && String(card.metadata.checkId ?? '').startsWith('linked:');
  return closesByItself(card) && !pairsAgain(card) && !refusedTool;
}

/** What `metadata.alert` holds. A card from an earlier version has none, and the one that asks for a plan still leads there. */
export function alertInfo(card: Pick<InboxCard, 'metadata'>): AlertInfo {
  const { alert, checkId } = card.metadata as { alert?: AlertInfo; checkId?: unknown };
  return alert ?? { fix: checkId === 'pick-tidying-plan' ? PICK_PLAN : null, since: null };
}
