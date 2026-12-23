import { BRAND } from '@dusk/shared/brand';
import { getTodayPkt } from '../collectors/trackers.js';
import { readProblemWords, ServiceError, type SignIn, untilStopped } from '../connectors/sign-in/index.js';
import { endOfPersonDay } from '../person-time.js';
import { GITLAB_ACTIONS, siteOf } from './readers.js';
import type { LinkedItem, LinkedReader, LinkedReadResult } from './types.js';

/**
 * Jira and GitLab read with a browser sign-in. An item gets the ID, reason and words that
 * `readers.ts` gives it when it is read with a key, so its card stays one card when the way in changes.
 */

function reader(id: 'jira' | 'gitlab', read: (generation: number) => Promise<LinkedReadResult>): LinkedReader {
  return async ({ generation }, { signal }) => {
    try {
      return await untilStopped(read(generation ?? -1), signal);
    } catch (error) {
      if (!(error instanceof ServiceError)) throw error;
      return error.problem === 'signed_out' ? { items: [], authFailed: true } : { items: [], error: readProblemWords(id, error) };
    }
  };
}

const readJira = (signIn: SignIn) => reader('jira', async (generation) => {
  const { sites, unread } = await signIn.list('jira', generation);
  const today = getTodayPkt();
  const prefix = (address: string) => `${siteOf(address)}/`;
  const items = sites.flatMap(({ site, issues }) => issues.map(({ key, title, due, where, from, updatedAt }): LinkedItem => {
    const overdue = due !== null && due < today;
    return {
      connectorId: 'jira',
      externalId: `${prefix(site.url)}${key}`,
      legacyExternalId: key,
      reason: overdue ? 'Overdue' : due ? 'Due' : 'High priority',
      title: `${key} ${title}`,
      where, from, updatedAt,
      url: `${site.url}/browse/${key}`,
      dueAt: endOfPersonDay(due),
      urgent: overdue,
    };
  }));
  const names = unread.map((site) => site.name);
  return {
    items,
    scope: {
      whole: sites.filter(({ whole }) => whole).map(({ site }) => prefix(site.url)),
      unread: [...sites.filter(({ whole }) => !whole).map(({ site }) => site), ...unread].map((site) => prefix(site.url)),
    },
    ...(names.length ? { note: `${BRAND.name} could not read ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}.` } : {}),
  };
});

const readGitLab = (signIn: SignIn) => reader('gitlab', async (generation) => {
  const { todos, truncated } = await signIn.list('gitlab', generation);
  return {
    items: todos.map(({ id, action, title, where, url, from, updatedAt }): LinkedItem => ({
      connectorId: 'gitlab',
      externalId: `gitlab.com/todo-${id}`,
      legacyExternalId: `todo-${id}`,
      reason: GITLAB_ACTIONS[action] ?? 'To do',
      title, where, url, from, updatedAt,
      urgent: action === 'build_failed' || action === 'unmergeable',
    })),
    truncated,
    scope: 'gitlab.com/',
  };
});

/** The readers by key, with Jira and GitLab read the other way when the person signed in to them. */
export function withSignIns(readers: Readonly<Record<string, LinkedReader>>, signIn: SignIn): Record<string, LinkedReader> {
  const signedIn = { jira: readJira(signIn), gitlab: readGitLab(signIn) };
  const both = Object.entries(signedIn).map(([id, read]) => {
    const keyed = readers[id];
    return [id, (cred, ctx) => (cred.via === 'sign_in' ? read : keyed)(cred, ctx)] satisfies [string, LinkedReader];
  });
  return { ...readers, ...Object.fromEntries(both) };
}
