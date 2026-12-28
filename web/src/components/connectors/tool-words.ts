import {
  BRAND, readyMethod, toolState,
  type ClosedSignIns, type ConnectMethod, type ConnectorSetupService, type DuskComputer, type ReadyConnectMethod, type ToolState,
} from '@dusk/shared';

export { onDuskComputer } from '@/lib/dusk-computer';

/** What a row of the tools list says, and what its buttons do. Setup and Settings share it. */
export interface ToolWords {
  state: ToolState;
  pill: { tone: 'ok' | 'brand' | 'high'; text: string } | null;
  /** As whom it is connected, where it was found, or what it brings. */
  line: string | null;
  /** What is still needed, or what to do about a sign-in that stopped working. */
  note: string | null;
  /** The one main button. Null for a connected tool, and for one this install cannot connect again. */
  main: { text: string; press: ToolPress } | null;
  /** A quiet second way next to the main button, which opens the panel. */
  other: string | null;
}

/** `open` shows the panel under the row. The others connect with one press. */
export type ToolPress = { kind: 'connect'; method: ReadyConnectMethod } | { kind: 'sign_in' } | { kind: 'open' };

/** `this Mac` is true only on that Mac, so a page open on another device names the computer. */
export function computerWords(computer: DuskComputer, here: boolean): string {
  if (!here) return computer.name || `the computer ${BRAND.name} runs on`;
  return computer.mac ? 'this Mac' : 'this computer';
}

/** What the scan looks at, and who gets to know. On another device what it finds does leave the computer, for this page. */
export function scanWords(place: string, here: boolean): string {
  return (
    `${BRAND.name} looks at your GitHub CLI sign-in and at the tools set up in Claude Code, Codex, Cursor and Claude Desktop. ` +
    `It keeps names, never keys, and ${here ? `nothing leaves ${place}` : 'shows them only to you'}.`
  );
}

/** `Codex`, `Claude Code and Codex`, `Claude Code, Codex and Cursor`. */
export function listWords(names: readonly string[]): string {
  if (names.length < 2) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * What the panel under a row offers: the tool's own sign-in page, or a key to paste. A sign-in on
 * the computer is there too when no button of the row uses it, as after a pasted key stopped working.
 */
export function panelMethods(service: Pick<ConnectorSetupService, 'status' | 'authMode' | 'methods' | 'usedBy'>): ConnectMethod[] {
  const { authMode, methods } = service;
  if (toolState(service) === 'sign_in_again' && authMode !== 'gh_cli' && authMode !== 'settings_file') return methods;
  return methods.filter((method) => method === 'sign_in' || method === 'api_key' || method === 'oauth');
}

/** Whether it is connected with a client that the person makes and a code, and not with a key. */
export const asksForCode = ({ apiKey }: Pick<ConnectorSetupService, 'apiKey'>): boolean => apiKey?.fields.some(({ id }) => id === 'code') ?? false;

/** The second way next to a key that was found. */
const besideKey = (panel: readonly ConnectMethod[]) => (panel.includes('sign_in') ? 'Sign in instead' : 'Use another key');

/**
 * Whether the sign-in shows under the row without a press: a sign-in on the company's page ran out,
 * so the way back is one press.
 */
export const signsInAtOnce = (service: Pick<ConnectorSetupService, 'status' | 'authMode' | 'methods' | 'usedBy'>): boolean =>
  service.authMode === 'remote_oauth' && toolState(service) === 'sign_in_again' && service.methods.includes('sign_in');

/** Whether the scan saw this tool on the computer, connected or not. */
export function foundOnComputer(service: Pick<ConnectorSetupService, 'methods' | 'usedBy'>): boolean {
  return readyMethod(service) !== null || service.usedBy.length > 0;
}

function connectedLine({ id, authMode, accountLabel }: ConnectorSetupService): string | null {
  if (authMode === 'settings_file') return `With the key in ${id}.env`;
  if (!accountLabel) return null;
  return authMode === 'gh_cli' ? `As ${accountLabel}, through the GitHub CLI` : `As ${accountLabel}`;
}

/** A sign-in that stopped working: what happened, what to do, and the shortest way back. */
function signInAgain(service: ConnectorSetupService): Pick<ToolWords, 'line' | 'note' | 'main' | 'other'> {
  const { id, name, authMode, methods, ghLogin } = service;
  const panel = panelMethods(service);
  const again = (press: ToolPress) => ({ text: 'Connect again', press });
  if (authMode === 'gh_cli') {
    return {
      line: 'The GitHub CLI sign-in stopped working',
      // The scan reads the CLI's own settings, which still name an account GitHub no longer takes.
      note: ghLogin && ghLogin !== service.accountLabel ? `It is signed in as ${ghLogin} now.` : 'Run gh auth login in a terminal, then connect again.',
      main: again({ kind: 'connect', method: 'gh_cli' }),
      other: panel.length > 0 ? 'Use another account' : null,
    };
  }
  if (authMode === 'settings_file') {
    const hasKey = methods.includes('settings_file');
    return {
      // Turned down by the tool, or gone from the file for a while and back in it.
      line: hasKey ? `${BRAND.name} could not read ${name} with the key in ${id}.env` : `There is no key in ${id}.env any more`,
      note: hasKey ? 'Connect again. If that fails, put a new key in that file first.' : null,
      main: hasKey ? again({ kind: 'connect', method: 'settings_file' }) : panel.length > 0 ? again({ kind: 'open' }) : null,
      other: hasKey && panel.length > 0 ? besideKey(panel) : null,
    };
  }
  const line = service.gone ? `${BRAND.name} no longer has this ${authMode === 'api_key' ? 'key' : 'sign-in'}`
    : authMode === 'api_key' ? `${name} no longer accepts this key` : `Your ${name} sign-in ran out`;
  if (authMode !== 'api_key' && methods.includes('oauth')) {
    return { line, note: null, main: again({ kind: 'sign_in' }), other: panel.includes('api_key') ? 'Use a key' : null };
  }
  return {
    line,
    note: service.needsOnlyCode ? 'It needs only a new code.' : panel.length > 0 ? null : `${BRAND.name} cannot sign in to ${name} on this computer.`,
    main: panel.length > 0 ? again({ kind: 'open' }) : null,
    other: null,
  };
}

/** `place` is where Dusk runs, from `computerWords`. */
export function toolWords(service: ConnectorSetupService, place: string): ToolWords {
  const state = toolState(service);
  const panel = panelMethods(service);
  const connect = panel.length > 0 ? ({ text: 'Connect', press: { kind: 'open' } } as const) : null;
  switch (state) {
    case 'connected':
      return {
        state, pill: { tone: 'ok', text: 'Connected' }, line: connectedLine(service),
        // What came in says what it brings, or that it could not be read. A tool Dusk counts nothing in says what it is for.
        note: service.status === 'error' && service.intake?.state !== 'failed'
          ? 'The last check of this account did not work.' : service.intake ? null : service.blurb,
        main: null, other: null,
      };
    case 'locked':
      return { state, pill: { tone: 'high', text: 'Not read now' }, line: connectedLine(service), note: null, main: null, other: null };
    case 'sign_in_again':
      return { state, pill: { tone: 'high', text: 'Sign in again' }, ...signInAgain(service) };
    case 'found': {
      const found = { state, pill: { tone: 'brand', text: `Found on ${place}` } } as const;
      const method = readyMethod(service);
      if (method === 'gh_cli') {
        return {
          ...found, line: service.ghLogin ? `Signed in to GitHub as ${service.ghLogin}` : 'The GitHub CLI is signed in to GitHub', note: null,
          main: { text: 'Use this sign-in', press: { kind: 'connect', method } }, other: panel.length > 0 ? 'Use another account' : null,
        };
      }
      if (method === 'settings_file') {
        return {
          ...found, line: `Its key is in ${service.id}.env`, note: null,
          main: { text: 'Use this key', press: { kind: 'connect', method } }, other: panel.length > 0 ? besideKey(panel) : null,
        };
      }
      return {
        ...found, line: `Your agents in ${listWords(service.usedBy)} use it`,
        note: `${BRAND.name} needs ${panel.includes('sign_in') || panel.includes('oauth') || asksForCode(service) ? 'a sign-in' : 'a key'} of its own.`, main: connect, other: null,
      };
    }
    default:
      return { state, pill: null, line: service.blurb, note: null, main: connect, other: null };
  }
}

/** Above the list while the saved keys and sign-ins cannot be opened: why, what stands still, and the two ways back. */
export function closedWords({ reason, why, folder }: ClosedSignIns, services: readonly ConnectorSetupService[], place: string) {
  const names = services.filter((service) => toolState(service) === 'locked').map((service) => service.name);
  const unread = names.length > 0 ? `${listWords(names)} ${names.length > 1 ? 'are' : 'is'} not read, and ` : '';
  return {
    title: `${BRAND.name} cannot open your saved keys and sign-ins`,
    what: `${why} Until that is put right, ${unread}no new key or sign-in can be saved.`,
    back: reason === 'no_access'
      ? { before: `Let ${BRAND.name} read the folder `, folder, after: ` on ${place} again. This page then goes on by itself.` }
      : { before: 'If you have a copy of the folder ', folder, after: `, put it back on ${place}. This page then goes on by itself.` },
    anew: 'Or start a new file and connect your tools again. The old one stays in that folder.',
  };
}

/** Asked in the row before anything is disconnected: what stops, and what is left as it is. */
export function disconnectWords(service: Pick<ConnectorSetupService, 'id' | 'name' | 'authMode' | 'status' | 'methods' | 'gone'>): string {
  const { id, name, authMode, methods } = service;
  // Nothing is read any more with a sign-in that stopped working, so only the account goes.
  const over = service.status === 'expired';
  const stops = over ? `${BRAND.name} forgets this ${name} account` : `${BRAND.name} stops reading ${name}`;
  switch (authMode) {
    case 'gh_cli':
      return over ? `${stops}. Nothing changes in the GitHub CLI.` : `${stops}. The GitHub CLI stays signed in.`;
    case 'settings_file':
      return over && !methods.includes('settings_file') ? `${stops}.` : `${stops}. The key stays in ${id}.env.`;
    case 'api_key':
      return service.gone ? `${stops}.` : `${stops} and deletes its key.`;
    default:
      return over ? `${stops}.` : `${stops} and signs out.`;
  }
}
