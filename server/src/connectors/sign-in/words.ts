import { BRAND } from '@dusk/shared/brand';
import { getConnectorCatalogEntry } from '../catalog.js';
import type { ServiceError } from './http.js';
import type { SignInServiceId } from './services.js';

/** What a person reads about a sign-in: what happened, and what to do next. */

export const toolName = (id: SignInServiceId) => getConnectorCatalogEntry(id)?.name ?? id;
/** Whose page the person signs in on. Jira's is Atlassian's. */
export const companyName = (id: SignInServiceId) => (id === 'jira' ? 'Atlassian' : toolName(id));

/** Why a sign-in did not work. */
export type SignInProblem =
  | 'said_no' | 'too_late' | 'no_answer' | 'busy' | 'cannot_read' | 'no_site'
  | 'more_access' | 'not_recognised' | 'not_understood' | 'disconnected' | 'replaced';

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
    case 'no_site': return 'You picked no Jira site. Press the button again, and pick your site on Atlassian’s page.';
    case 'more_access': return `${company} gave more access than ${BRAND.name} asked for, so nothing was connected. Use a key instead.`;
    case 'not_recognised': return `${company} did not recognise ${BRAND.name}. Press the button again.`;
    case 'not_understood': return `${company} sent an answer ${BRAND.name} does not understand, so nothing was connected. Try again, or use a key.`;
    case 'disconnected': return `${tool} was disconnected while you signed in, so nothing was connected.`;
    case 'replaced': return `${tool} was connected another way while you signed in, so this sign-in was not used.`;
  }
}

/** A failed read, as the rest of a sentence that starts with the tool's name. */
export function readProblemWords(id: SignInServiceId, error: ServiceError): string {
  switch (error.problem) {
    case 'unreachable': return 'did not answer';
    case 'busy': return 'asks to be read less often for a while';
    case 'forbidden':
      return id === 'gitlab' ? 'lets this sign-in read only when a group you are in allows it' : 'does not let this sign-in read';
    case 'no_site': return 'has no site this sign-in can reach';
    case 'too_many': return 'has more open issues of yours than can be read';
    case 'gone': return 'was disconnected or connected again during the read';
    default: return 'sent an answer that could not be read';
  }
}
