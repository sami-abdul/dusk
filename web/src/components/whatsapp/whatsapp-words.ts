import { BRAND } from '@dusk/shared/brand';
import type { FullDiskAccessHelp, WhatsAppSelection, WhatsAppStatusResponse } from '@dusk/shared/whatsapp';
import { onDuskComputer, type ToolWords } from '../connectors/tool-words';
import { isInsideT3 } from '@/lib/inside-t3';

/*
 * What the WhatsApp panel says in each state. The server reports only facts: whether the page is open
 * on that Mac, and so what its buttons can reach, is known here.
 *
 * Two stars around a word mark what to press or look for on the Mac.
 */

const dusk = BRAND.name;

/** Whether this page is open on the Mac Dusk runs on. Only there can it open System Settings and WhatsApp. */
export function onDuskMac(hostname?: string, agent: string | undefined = globalThis.navigator?.userAgent): boolean {
  return onDuskComputer(hostname) && /Macintosh/.test(agent ?? '');
}

/** Keys to press together, each with its sign. A line ends between them only after "Command ⌘". */
const keys = (text: string) => text.replaceAll(' ', '\u00a0').replace('⌘\u00a0Shift', '⌘ Shift');
export const COPY_KEYS = keys('Command ⌘ C');

const macWords = (here: boolean) => (here ? 'this Mac' : `the Mac that runs ${dusk}`);

export const hasPicks = ({ allChats, chatIds }: WhatsAppSelection) => allChats || chatIds.length > 0;

export type NextStep =
  | { text: string; href: string }
  | { text: string; press: 'connect' | 'check' };

export interface StateWords {
  title: string;
  /** One idea in each. */
  lines: string[];
  /** The last line says to run the command that updates Dusk. */
  update?: true;
  /** The one thing to press. Null when the step is on the Mac's own screen, or is to wait. */
  next: NextStep | null;
}

const CHECK: NextStep = { text: 'Check now', press: 'check' };
const GOES_ON = `${dusk} goes on by itself.`;

/** `noChats`: Dusk can read WhatsApp, and found no chat in it. */
export function stateWords(status: Pick<WhatsAppStatusResponse, 'state' | 'selection'>, here: boolean, noChats = false): StateWords {
  const mac = macWords(here);
  const chosen = hasPicks(status.selection);
  const kept = chosen ? ['The chats you chose are kept.'] : [];
  // T3's window opens no other app.
  const openWhatsApp: NextStep = here && !isInsideT3() ? { text: 'Open WhatsApp', href: 'whatsapp://' } : CHECK;
  switch (status.state) {
    case 'not_mac':
      return {
        title: `WhatsApp needs ${dusk} on a Mac`,
        lines: [`${dusk} reads the chats that the WhatsApp app keeps on a Mac.`, `Run ${dusk} on the Mac where you use WhatsApp, and connect it there.`],
        next: null,
      };
    case 'not_installed':
      return {
        title: chosen ? `WhatsApp is no longer on ${mac}` : `WhatsApp is not on ${mac}`,
        lines: [`Install it${here ? '' : ' there'} and sign in with your phone. ${GOES_ON}`, ...kept],
        next: here ? { text: 'Get WhatsApp', href: 'https://www.whatsapp.com/download' } : CHECK,
      };
    case 'not_opened':
      return {
        // Also true next to an open WhatsApp that waits at its log-in screen.
        title: `Sign in to WhatsApp on ${mac}`,
        lines: [`${dusk} found WhatsApp, but no chats in it.`, `Open it and sign in with your phone. ${GOES_ON}`, ...kept],
        next: openWhatsApp,
      };
    case 'not_connected':
      return {
        title: `Read WhatsApp in ${dusk}`,
        lines: [
          `${dusk} reads only the chats you choose next. Replies open in WhatsApp for you to send.`,
          `To name the people in them, it looks them up in WhatsApp's contacts, and reads your own number in its settings.`,
          here ? 'macOS may ask whether you allow it. Press **Allow** then.' : `macOS may ask on ${mac} whether you allow it. Press **Allow** there.`,
        ],
        next: { text: 'Connect WhatsApp', press: 'connect' },
      };
    case 'asking':
      return {
        title: `Look for a question from macOS`,
        lines: [
          here ? 'It is on your screen, maybe behind this window.' : `It is on the screen of ${mac}.`,
          `Press **Allow** there. ${GOES_ON}`,
        ],
        next: null,
      };
    case 'needs_full_disk_access':
      return {
        title: chosen ? `macOS no longer lets ${dusk} read WhatsApp` : `Let ${dusk} read WhatsApp`,
        lines: [
          `${dusk} reads the chats that WhatsApp keeps on ${mac}, and macOS wants your permission for that.`,
          `The permission covers all files ${here ? 'on this Mac' : 'there'}. ${dusk} uses it for WhatsApp only.`,
          ...kept,
        ],
        next: null,
      };
    case 'busy':
      return { title: 'WhatsApp is using its chats right now', lines: [`${dusk} tries again by itself.`, ...kept], next: CHECK };
    case 'schema_mismatch':
      return {
        title: `${dusk} does not know this version of WhatsApp yet`,
        lines: [
          `WhatsApp keeps its chats in a new way, so ${dusk} read nothing.`,
          ...kept,
          `To update ${dusk}, open a terminal${here ? '' : ' on the Mac that runs it'} and run this:`,
        ],
        update: true,
        next: CHECK,
      };
    case 'unreadable':
      return {
        title: `${dusk} could not read WhatsApp's chats`,
        lines: [`Open WhatsApp and check that your chats show there. ${dusk} tries again by itself.`, ...kept],
        next: openWhatsApp,
      };
    case 'ready':
      if (!noChats) {
        return {
          title: `Choose the chats ${dusk} reads`,
          lines: chosen ? [] : [`${dusk} can read WhatsApp now. It reads only what you choose here, the contacts of the people in it, and your own number.`],
          next: null,
        };
      }
      return {
        title: `There are no chats in WhatsApp on ${mac} yet`,
        lines: [`Open WhatsApp and wait until your chats show there. ${GOES_ON}`, ...kept],
        next: openWhatsApp,
      };
  }
}

export const STEP_IDS = ['copy', 'open', 'add', 'confirm', 'switch', 'back'] as const;
export type StepId = (typeof STEP_IDS)[number];

export interface StepWords {
  id: StepId;
  title: string;
  lines: string[];
  /** The button of the step, which also moves on to the next one. */
  button: string;
  /** The same once the step is done. */
  again: string;
}

/**
 * How to give the program that reads for Dusk access to WhatsApp's chats, for this version of macOS.
 * The path is copied before System Settings opens, so the person changes windows once.
 */
export function permissionSteps(help: FullDiskAccessHelp, here: boolean): StepWords[] {
  const { name, kind, confirms, unlisted } = help;
  const goTo = `press **${keys('Command ⌘ Shift ⇧ G')}** together`;
  const later = kind === 'app' ? [`If macOS wants to quit ${name}, press **Later**. ${dusk} runs inside it.`] : [];
  const steps: (StepWords | null)[] = [
    here ? {
      id: 'copy',
      title: `Copy where ${name} is`,
      lines: [
        kind === 'app'
          ? `macOS knows ${dusk} as **${name}**, because ${dusk} runs inside it.`
          : `macOS knows ${dusk} as **${name}**, the program that runs it.`,
      ],
      button: 'Copy path',
      again: 'Copy again',
    } : null,
    here && !isInsideT3() ? {
      id: 'open',
      title: 'Open Full Disk Access',
      lines: [
        'It is in System Settings, under **Privacy & Security**. If that page opens, press **Full Disk Access** on it.',
        'Your browser may ask first. Let it open System Settings.',
      ],
      button: 'Open System Settings',
      again: 'Open again',
    } : {
      id: 'open',
      title: 'Open Full Disk Access',
      lines: [`Open **System Settings**${here ? '' : ' there'}. Press **Privacy & Security**, then **Full Disk Access**.`],
      button: 'It is open',
      again: 'Show again',
    },
    {
      id: 'add',
      title: `Add ${name} to the list`,
      lines: [
        here
          ? `Press **+** under the list. In the window that opens, ${goTo}, paste, and press **Return**.`
          : `Press **+** under the list. In the window that opens, ${goTo}, type the path below, and press **Return**.`,
        confirms ? 'Then press **Add**. macOS asks you to confirm, and the next step shows how.' : 'Then press **Open**.',
        confirms ? `Is ${name} in the list already? Press its switch instead.` : `Is ${name} in the list already? Go on.`,
      ],
      button: 'I added it',
      again: 'Show again',
    },
    confirms ? {
      id: 'confirm',
      title: 'Confirm it',
      lines: [
        'Press **Bypass System Protections**, the gray button. Then press **OK** on each line.',
        'Press **Turn On Full Disk Access**, enter your password and press **Modify Settings**.',
        ...later,
        'No question from macOS? Go on.',
      ],
      button: 'I confirmed it',
      again: 'Show again',
    } : null,
    unlisted ? {
      id: 'switch',
      title: `Do not wait for ${name} to show`,
      lines: [`This version of macOS leaves ${name} out of the list after you add it. It counts all the same.`],
      button: 'Go on',
      again: 'Show again',
    } : {
      id: 'switch',
      title: confirms ? `Check that ${name} is on` : `Switch ${name} on`,
      lines: ['This is how it looks in the list.', ...(confirms ? [] : later)],
      button: 'It is on',
      again: 'Show again',
    },
    {
      id: 'back',
      title: here ? 'Come back here' : `${dusk} goes on by itself`,
      lines: [here ? `${dusk} looks every few seconds and goes on by itself when it can read.` : 'It looks every few seconds, and this page changes when it can read.'],
      button: 'Check now',
      again: 'Check now',
    },
  ];
  return steps.filter((step) => step !== null);
}

/** For a look that macOS refused on the last step. A program that the list leaves out has no switch to check. */
export const stillNoWords = ({ name, unlisted }: FullDiskAccessHelp): string =>
  `macOS still says no. ${unlisted ? `Check that you added ${name}.` : `Check that the switch of ${name} is on.`}`;

/** Offers the restart, once macOS refused for a while. */
export const restartWords = ({ name, unlisted }: FullDiskAccessHelp): string =>
  `${unlisted ? `Did you add ${name}?` : 'Is the switch on?'} Then ${dusk} has to start again before macOS lets it read. This page stays open and goes on here.`;

/** For a permission that is on and does not count, also after Dusk started again. */
export function afterRestartWords({ name, kind, unlisted }: FullDiskAccessHelp): string {
  if (unlisted) return `macOS may still count an older ${name}, which this version does not show in the list. Add it again.`;
  return kind === 'app'
    ? `macOS counts the switch only after ${name} was closed. Quit ${name} with **${keys('Command ⌘ Q')}**, open it again and run this in it:`
    : `macOS may keep an older ${name} in the list. Select it there and press **−**. Then add it again.`;
}

export interface RowWords {
  state: ToolWords['state'];
  pill: ToolWords['pill'];
  line: string;
  button: string;
}

export const chatsWord = (count: number) => (count === 1 ? '1 chat' : `${count.toLocaleString()} chats`);

/** The row in setup's list of tools. `unsaved` is how many chats are picked and not saved yet, or null. */
export function rowWords(
  status: Pick<WhatsAppStatusResponse, 'state' | 'selection' | 'connected'> | null, here: boolean, unsaved: number | 'all' | null
): RowWords {
  const mac = macWords(here);
  if (!status?.connected) {
    return {
      state: 'not_connected', pill: null, button: 'Connect',
      line: `Chats you choose on ${mac}. Replies open in WhatsApp for you to send.`,
    };
  }
  const { state, selection } = status;
  const picked = unsaved === null ? null : `${unsaved === 'all' ? 'All chats' : unsaved === 0 ? 'No chats' : chatsWord(unsaved)} picked, not saved yet`;
  if (!hasPicks(selection)) {
    return {
      state: 'not_connected', pill: { tone: 'high', text: 'Not finished' }, button: 'Finish',
      line: picked ?? (state === 'needs_full_disk_access' ? 'macOS wants your permission first' : stateWords(status, here).title),
    };
  }
  // WhatsApp is busy for moments only, and Dusk reads it at the next sync.
  if (state !== 'ready' && state !== 'busy') {
    return { state: 'sign_in_again', pill: { tone: 'high', text: 'Cannot read' }, button: 'See what to do', line: stateWords(status, here).title };
  }
  return {
    state: 'connected', pill: { tone: 'ok', text: 'Connected' }, button: 'Change',
    line: picked ?? (selection.allChats ? `All chats on ${mac}` : `${chatsWord(selection.chatIds.length)} on ${mac}`),
  };
}

/** What Disconnect takes away, asked before it does. */
export const DISCONNECT_WORDS = `${dusk} stops reading WhatsApp, forgets the chats you chose and takes them out of Comms.`;
