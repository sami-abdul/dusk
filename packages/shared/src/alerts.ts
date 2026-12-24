import { BRAND } from './brand.js';
import type { HealthCheck, InboxCard } from './types.js';

/**
 * What an alert says and offers: a plan that is signed out, a tool that stopped, a reader that does not
 * work. The words are made once, from the check behind the alert, so the card, its notice on the phone
 * and the pages say the same.
 */

const { name } = BRAND;

/** Where something is put right: a part of Settings, or T3's own page for the plans of a machine. */
export type FixPlace = 'connections' | 'connectors' | 'tidying-plan' | 't3-plans';

/** The one button of an alert. */
export interface AlertFix {
  text: string;
  to: FixPlace;
  /** The tool whose row opens in Connectors, such as `github`. */
  tool?: string;
  /** The machine whose plans T3 shows, by its ID. */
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
  fix: AlertFix | null;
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
/** A signed-out plan that T3 itself told of, as `sub-auth:@machine/plan`. The other ones go by their name. */
const FROM_T3 = 'sub-auth:@';

/** The machine a signed-out plan is on, by its ID, when T3 told of it. */
export const planMachine = (checkId: string): string | null =>
  checkId.startsWith(FROM_T3) ? checkId.slice(FROM_T3.length).split('/')[0] : null;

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
      return words('A plan needs a new sign-in', SIGN_IN.line, { who: 'Your plans', steps: SIGN_IN.steps });
    case 't3:history-reader':
      return words("T3's history could not be read", `Some cards may be missing. ${AGAIN}`, { who: 'T3' });
    case 't3:runtime-requests':
      return words("T3's questions could not be read", `A question or an approval may be missing here. ${AGAIN}`, { who: 'T3' });
    case 't3:profile':
      return words(
        `${name} was set up with another T3`,
        `It reads nothing from the T3 on this computer. Open the other T3 again, or start ${name} with an empty inbox to use this one.`,
        { who: 'T3' }
      );
    case 'linked:collection':
      return words('Your tools could not be read', `${name} could not open their saved sign-ins. The cards you have stay.`, {
        who: 'Your tools', fix: { text: 'Open your tools', to: 'connectors' },
      });
    case 'connector:whatsapp-bridge':
      return words('No new WhatsApp messages for a while', 'Check the program that brings them in.', { who: 'WhatsApp' });
    case 'host:local-resources':
      return words(`The computer ${name} runs on is short of memory`, 'Close programs you do not need there.', { who: 'Your computer' });
  }

  if (check.id.startsWith('sub-auth:')) {
    // A name in small letters alone, such as "gemini", is a word here.
    const plan = check.id.startsWith(FROM_T3) ? check.name
      : check.id.slice('sub-auth:'.length).replace(/^[a-z]+$/, (word) => word[0].toUpperCase() + word.slice(1));
    return words(`Sign in to ${plan} again`, SIGN_IN.line, {
      who: plan, steps: `${SIGN_IN.steps} If you no longer use this plan, turn it off there, and this card closes.`,
    });
  }

  // A tool the person connected in Settings.
  const id = /^(?:linked|connector):(.+)$/.exec(check.id)?.[1];
  if (id) {
    const open = (text: string): { fix: AlertFix } => ({ fix: { text, to: 'connectors', tool: id } });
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
  return words(`${tool} does not work`, vault ? 'Your agents cannot read it. They try again by themselves.' : check.summary || AGAIN);
}

type AlertCard = Pick<InboxCard, 'source' | 'kind' | 'metadata'>;

/** Whether the card is a machine that has to be connected again. It is made anew for each page and never stored. */
const pairsAgain = (card: Pick<InboxCard, 'metadata'>) => (card.metadata.environment as { signIn?: boolean } | undefined)?.signIn === true;

/** A card about what the inbox itself runs on, and not about the work of a thread or a person: no agent waits for an answer to it. */
export function isHostAlert(card: Pick<InboxCard, 'source' | 'metadata'>): boolean {
  return card.source === 'health' || pairsAgain(card);
}

/** Cards about the plan for tidying. Whoever wants no tidying may be done with them. */
const TIDYING = new Set<unknown>(['pick-tidying-plan', 'maintenance-plan']);

/**
 * Whether the card closes when its cause is gone, and only then. Done or Hide would say that it is
 * dealt with while the plan is still signed out, so such a card can only be put off.
 */
export function closesByItself(card: Pick<InboxCard, 'source' | 'metadata'>): boolean {
  return isHostAlert(card) && !TIDYING.has(card.metadata.checkId);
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
