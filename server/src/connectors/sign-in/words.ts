import { BRAND } from '@dusk/shared/brand';
import { getConnectorCatalogEntry } from '../catalog.js';
import type { ServiceError, ServiceProblem } from './http.js';
import { SIGN_IN_SERVICES, type SignInServiceId } from './services.js';
import type { SessionId } from './sessions.js';

/** What a person reads about a sign-in: what happened, and what to do next. */

export const toolName = (id: SessionId) => getConnectorCatalogEntry(id)?.name ?? id;
/** Whose page the person signs in on. Jira's is Atlassian's. */
export const companyName = (id: SignInServiceId) => (id === 'jira' ? 'Atlassian' : toolName(id));

/** Why a sign-in did not work. */
export type SignInProblem =
  | 'said_no' | 'too_late' | 'no_answer' | 'busy' | 'cannot_read' | 'no_site'
  | 'more_access' | 'not_recognised' | 'not_understood' | 'not_saved' | 'disconnected' | 'replaced' | 'signed_out';

export function problemWords(id: SignInServiceId, problem: SignInProblem): string {
  const tool = toolName(id);
  const company = companyName(id);
  switch (problem) {
    case 'said_no': return `You said no on ${company}'s page, so nothing was connected.`;
    case 'too_late': return 'That sign-in took too long or was already used. Press the button again.';
    case 'no_answer': return `${company} did not answer. Try again in a moment.`;
    case 'busy': return `${company} asks to wait a little. Try again in a few minutes.`;
    case 'cannot_read':
      if (id === 'gitlab') return `GitLab let you in, but it lets ${BRAND.name} read only when a group you are in allows it. Ask an owner of your group, or use a key.`;
      if (id === 'jira') return `Atlassian let you in, but your site does not let ${BRAND.name} read. Ask its admin, or use a key.`;
      return `${company} let you in, but it does not let ${BRAND.name} read your issues. Use a key instead.`;
    case 'no_site': return 'You picked no Jira site. Press the button again, and pick your site on the page of Atlassian.';
    case 'more_access': return `${company} gave more access than ${BRAND.name} asked for, so nothing was connected. Use a key instead.`;
    case 'not_recognised': return `${company} did not recognise ${BRAND.name}. Press the button again.`;
    case 'not_understood': return `${company} sent an answer ${BRAND.name} does not understand, so nothing was connected. Try again, or use a key.`;
    case 'not_saved': return `${BRAND.name} could not save the sign-in on the computer it runs on, so nothing was connected. Restart ${BRAND.name} and try again.`;
    case 'disconnected': return `${tool} was disconnected while you signed in, so nothing was connected.`;
    case 'replaced': return `${tool} was connected another way while you signed in, so this sign-in was not used.`;
    case 'signed_out': return `A browser was signed out of ${BRAND.name} while you signed in, so nothing was connected.`;
  }
}

/**
 * What is left of a sign-in that Dusk deleted and the service did not say it ended, and what to do
 * about it. `earlier`: the tool is connected another way by now.
 */
export function leftoverWords(id: SessionId, earlier = false): string {
  if (id === 'zoho-mail') {
    return `${BRAND.name} deleted its copy of ${earlier ? 'your earlier sign-in' : 'this sign-in'}, but Zoho did not say that it ended it. To be sure, delete the Self Client in Zoho's API console.`;
  }
  const { appsPlace } = SIGN_IN_SERVICES[id];
  const which = earlier ? 'your earlier sign-in' : 'this sign-in';
  if (appsPlace) {
    return `${BRAND.name} deleted its copy of ${which}, but ${companyName(id)} did not say that it ended it. To be sure, remove ${BRAND.name}${earlier ? ' from that account' : ''} ${appsPlace}.`;
  }
  // An update keeps a copy of all that Dusk stores, with the key that opens it.
  return `${BRAND.name} deleted ${which}. ${toolName(id)} offers no way to end it there too. If you updated ${BRAND.name} while you were signed in, its backups folder still holds a copy. Delete that copy to be sure.`;
}

/** The person has to sign in again. */
export const signedOutWords = (id: SignInServiceId) => `${toolName(id)} no longer accepts this sign-in. Sign in again in Settings, Tools.`;

/** A service that asks for a pause, as the rest of a sentence that starts with the tool's name, and with what Dusk does about it. */
export const LESS_OFTEN = 'asks to be read less often for a while';
export const lessOftenWords = (tool: string) => `${tool} ${LESS_OFTEN}. ${BRAND.name} tries again by itself.`;

/** A failed read, as the rest of a sentence that starts with the tool's name. */
export function readProblemWords(id: SignInServiceId, error: ServiceError): string {
  switch (error.problem) {
    case 'unreachable':
      if (!error.answered) return 'did not answer';
      break;
    case 'busy': return LESS_OFTEN;
    case 'forbidden':
      return id === 'gitlab' ? 'lets this sign-in read only when a group you are in allows it' : 'does not let this sign-in read';
    case 'no_site': return 'has no site this sign-in can reach';
    case 'too_many': return 'has more open issues of yours than can be read';
    case 'gone': return 'was disconnected or connected again during the read';
  }
  return 'sent an answer that could not be read';
}

/** What to do in the tool's own row when a key would do better. */
export const useKeyWords = (id: SignInServiceId) => `Disconnect ${toolName(id)}, then connect it with a key.`;

/** Problems that waiting may not solve, and that a key does not have: it is read another way. */
const KEY_HELPS: readonly ServiceProblem[] = ['unexpected', 'forbidden', 'tool_failed', 'no_such_tool'];

/** A failed read, as the tool's own row says it: what happened, and what to do. */
export function failedReadWords(id: SignInServiceId, error: ServiceError): string {
  const tool = toolName(id);
  const said = `${tool} ${readProblemWords(id, error)}. ${BRAND.name} tries again by itself.`;
  return KEY_HELPS.includes(error.problem) ? `${said} If this stays, disconnect ${tool}, then connect it with a key.` : said;
}

/** Items that came and could not be read, beside the count of those that were. */
export const missingWords = (count: number, one: string): string | null =>
  count > 0 ? `${count} ${one}${count === 1 ? '' : 's'} could not be read.` : null;

/** The same for a list whose rest did not come. */
export const CUT_SHORT_WORDS = `${BRAND.name} could not read the whole list, so more may wait.`;
