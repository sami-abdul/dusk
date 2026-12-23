import type { StoredSignIn } from '../types.js';
import { JIRA_JQL } from '../../linked-accounts/readers.js';
import { gitlabPerson, gitlabTodos } from './gitlab.js';
import { jiraIssues, jiraPerson } from './jira.js';
import { linearIssues, linearPerson } from './linear.js';
import { planeIssues, planePerson } from './plane.js';
import type { AskTool, SignedInPerson } from './reading.js';
import type { SignInService, SignInServiceId } from './services.js';

type Account = Pick<StoredSignIn, 'accountId' | 'facts'>;

/** How each service says who signed in, and how their items are listed. */
export const SERVICE_READS = {
  linear: {
    person: linearPerson,
    list: (ask: AskTool, service: SignInService, account: Account) => linearIssues(ask, service, account.accountId ?? ''),
  },
  jira: {
    person: jiraPerson,
    list: (ask: AskTool, service: SignInService) => jiraIssues(ask, service, JIRA_JQL),
  },
  plane: {
    person: planePerson,
    list: (ask: AskTool, _service: SignInService, account: Account) => planeIssues(ask, account.accountId ?? '', account.facts),
  },
  gitlab: {
    person: gitlabPerson,
    list: gitlabTodos,
  },
} satisfies Record<SignInServiceId, {
  person: (ask: AskTool, service: SignInService) => Promise<SignedInPerson>;
  list: (ask: AskTool, service: SignInService, account: Account) => Promise<unknown>;
}>;

export type ServiceList<Id extends SignInServiceId> = Awaited<ReturnType<(typeof SERVICE_READS)[Id]['list']>>;
