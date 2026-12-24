import type { StoredSignIn } from '../types.js';
import { JIRA_JQL } from '../../linked-accounts/readers.js';
import { gitlabPerson, gitlabTodos, type GitlabRead } from './gitlab.js';
import { jiraIssues, jiraPerson, type JiraRead } from './jira.js';
import { linearIssues, linearPerson } from './linear.js';
import { planeIssues, planePerson } from './plane.js';
import type { AskTool, SignedInIssues, SignedInPerson } from './reading.js';
import type { SignInService, SignInServiceId } from './services.js';

type Account = Pick<StoredSignIn, 'accountId' | 'facts'>;

/** What reading each service gives. */
export interface ServiceLists {
  linear: SignedInIssues;
  jira: JiraRead;
  plane: SignedInIssues;
  gitlab: GitlabRead;
}

/** How each service says who signed in, and how their items are listed. */
export const SERVICE_READS: {
  readonly [Id in SignInServiceId]: {
    person: (ask: AskTool, service: SignInService) => Promise<SignedInPerson>;
    list: (ask: AskTool, service: SignInService, account: Account) => Promise<ServiceLists[Id]>;
  };
} = {
  linear: {
    person: linearPerson,
    list: (ask, service, account) => linearIssues(ask, service, account.accountId ?? ''),
  },
  jira: {
    person: jiraPerson,
    list: (ask, service) => jiraIssues(ask, service, JIRA_JQL),
  },
  plane: {
    person: planePerson,
    list: (ask, _service, account) => planeIssues(ask, account.accountId ?? '', account.facts),
  },
  gitlab: {
    person: gitlabPerson,
    list: gitlabTodos,
  },
};
