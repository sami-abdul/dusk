import { BRAND } from '@dusk/shared/brand';
import type { ClosedReason, ConnectorAuthMode } from '@dusk/shared/types';
import type { ConnectorStateRow } from './types.js';

/**
 * The file of saved keys and sign-ins cannot be opened: its key is gone, one of the two is damaged,
 * or the computer does not let Dusk read them. Everything that needs none of them goes on.
 */

export const CLOSED_WHY: Readonly<Record<ClosedReason, string>> = {
  key_missing: 'The file connectors.key, which opens them, is missing.',
  damaged: 'The files connectors.vault.enc and connectors.key are damaged or do not belong together.',
  no_access: `This computer does not let ${BRAND.name} read them.`,
};

/** Its message is for the person, as the answer to a press that needed one of them. */
export class SignInsClosedError extends Error {
  readonly statusCode = 409;

  constructor(readonly reason: ClosedReason, cause?: unknown) {
    super(`${BRAND.name} cannot open your saved keys and sign-ins, so nothing was done. Open Settings, Connectors to put it right.`, { cause });
    this.name = 'SignInsClosedError';
  }
}

/** `err` as the reason why the file could not be opened. The system's own errors have a number. */
export function asClosed(err: unknown): SignInsClosedError {
  if (err instanceof SignInsClosedError) return err;
  return new SignInsClosedError(typeof (err as NodeJS.ErrnoException | null)?.errno === 'number' ? 'no_access' : 'damaged', err);
}

/** Connections that keep no token in Dusk's store. */
export const TOKENLESS_AUTH_MODES: ReadonlySet<ConnectorAuthMode> = new Set(['gh_cli', 'settings_file']);

/** Whether a tool is connected with a key or sign-in that is in the file, also when it waits for a new one. */
export function keptInFile(state: Pick<ConnectorStateRow, 'status' | 'authMode'> | null): boolean {
  if (!state || state.status === 'disconnected' || state.status === 'disabled') return false;
  return state.authMode === null || !TOKENLESS_AUTH_MODES.has(state.authMode);
}

/**
 * Whether a key or sign-in saved for a tool counts. The old folder put back can bring one for a tool
 * that was disconnected, or connected without a saved key, since.
 */
export const savedCounts = (state: Parameters<typeof keptInFile>[0]): boolean => !state || keptInFile(state);
