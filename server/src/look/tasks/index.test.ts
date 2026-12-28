import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseGhApiOutput } from '../../adapters/gh-api.js';
import { STARTING_WORKSPACES } from '../../config.js';
import { Store } from '../../db.js';
import { FoundWorkstreams } from '../../workstreams/found/service.js';
import { row, source, workspace } from '../../__tests__/made-up-work.js';
import { SignInsClosedError } from '../../connectors/closed.js';
import { ServiceError } from '../../connectors/sign-in/http.js';
import { isReadingCall, SIGN_IN_SERVICES } from '../../connectors/sign-in/services.js';
import type { LinkedCredential, LinkedHttp } from '../../linked-accounts/types.js';
import type { InboxCard, RuntimeConfig } from '../../types.js';
import type { FiledPlace } from '../../workstreams/found/filing.js';
import { agreedPlaces, MOST_HITS } from '../places.js';
import { taskPlaces } from './index.js';
import type { Row, Service } from './source.js';

afterEach(() => vi.useRealTimers());
const card = { groupId: 'shop', workspace: 'general' } as InboxCard;
const signal = new AbortController().signal;
const me = { id: 'mine', name: 'Pat' };
const other = { id: 'other', name: 'Jo' };
const old = '2025-01-15T10:00:00Z';
const body = 'The rates changed.';
const fromJo = 'The text for Kim is mine. Send it.';
const ok = (body: unknown) => ({ status: 200, body });
const page = (...nodes: unknown[]) => ({ nodes, pageInfo: { hasNextPage: false } });

function setup(service: Service, via: LinkedCredential['via'] = 'api_key', filing?: () => ReturnType<FoundWorkstreams['filing']>, useFetch = false) {
  const credential: LinkedCredential = { via, connectorId: service, token: via === 'api_key' ? 'example' : null, account: 'mine', generation: 3,
    settings: { workspace: 'shop', site: 'shop.atlassian.net', email: 'pat@example.com' } };
  const state = { connected: true, locked: false, busy: false, agreed: true, now: Date.parse(old), route: [] as string[],
    group: null as string | null | undefined, hasProject: false, hidden: new Set<string>(), repository: service + '.com/shop/web' };
  const http = vi.fn<LinkedHttp>();
  const ghApi = vi.fn<NonNullable<Parameters<typeof taskPlaces>[0]['ghApi']>>();
  const tool = vi.fn<(name: string, args: Row) => Promise<unknown>>();
  const refused = vi.fn();
  const groupOfPlace = vi.fn((_place: FiledPlace) => state.group);
  const config = { workspaces: [], trackerFileKeyIgnored: () => true } as unknown as RuntimeConfig;
  const places = taskPlaces({
    config,
    runtime: {
      connectorStore: { listConnectors: () => state.connected ? [{ id: service, status: 'connected' }] : [], getWorkspaceRoute: () => ({ mode: 'selected', workspaceIds: state.route }) },
      signIn: { sessions: { account: () => ({ service, generation: 3, signIn: { facts: { workspace: 'shop' } } }), reader: () => tool } },
    } as never,
    credentials: { list: (id) => {
      if (state.locked && id !== 'github') throw new SignInsClosedError('key_missing');
      return state.connected && service === id ? [credential] : [];
    } },
    repository: () => state.repository, busy: () => state.busy, hidden: () => state.hidden,
    filing: filing ?? (() => ({ groups: [], groupOfPlace, hasTracker: (group: string) => state.hasProject || state.group === group } as never)),
    http: useFetch ? undefined : http, ghApi, refused, now: () => state.now, paceMs: 0,
  });
  const forCard = agreedPlaces([places], () => state.agreed);
  const [place] = forCard(card);
  return { config, places, state, forCard, place, credential, http, ghApi, tool, refused, groupOfPlace };
}
const issue = { id: 'uid', identifier: 'WEB-63', title: 'Price', description: body, createdAt: old, creator: me, project: { name: 'Shop' },
  url: 'https://linear.app/example/issue/WEB-63', comments: page({ id: 1, body: fromJo, user: other }) };
const work = { id: 'task', project: { id: 'project', name: 'Shop', identifier: 'WEB' }, sequence_id: 63, name: 'Price', created_by: 'mine', description_html: '<p>Rates</p>' };
const jira = { key: 'WEB-63', fields: { summary: 'Price', created: old, creator: { accountId: 'mine' },
  description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: body }] }] } } };
const pull = { title: 'Price', body, user: me, state: 'closed', created_at: old, html_url: 'https://github.com/shop/web/pull/15', pull_request: {} };
const mr = { title: 'Price', description: body, author: me, state: 'merged', created_at: old, web_url: 'https://gitlab.com/shop/web/-/merge_requests/15' };

describe('read the current account by name and by words', () => {
  it('reads Linear through queries only, including archived work and the last comment', async () => {
    const { place, http, groupOfPlace } = setup('linear');
    expect(place.named!('Read ' + issue.url)).toEqual(['linear:WEB-63']);
    http.mockImplementation(async ({ body }) => {
      const { query, variables } = JSON.parse(body!);
      const comments = variables.after ? issue.comments : { nodes: [{ id: 'c', body: 'First note.', user: me }], pageInfo: { hasNextPage: true, endCursor: 'next' } };
      return ok({ data: { viewer: me, ...(query.includes('searchIssues') ? { searchIssues: page(issue) } : { issue: { ...issue, comments } }) } });
    });
    expect(await place.search('Price', signal)).toMatchObject({ hits: [{ key: 'linear:WEB-63', by: 'person', at: old }] });
    expect(await place.open('WEB-63', signal)).toMatchObject([{ text: 'Price\n' + body }, { by: 'person' }, { text: fromJo, by: 'other', who: 'Jo' }]);
    expect(groupOfPlace).toHaveBeenCalledWith({ kind: 'task', tracker: 'linear', key: 'WEB-63', project: 'Shop' });
    expect(http.mock.calls[0][0].body).toContain('includeArchived: true');
    for (const [call] of http.mock.calls) {
      expect(call).toMatchObject({ url: 'https://api.linear.app/graphql', method: 'POST' });
      expect(JSON.parse(call.body!).query).toMatch(/^query /);
    }
  });

  it('reads Plane by link or identifier and searches the workspace', async () => {
    const { place, http } = setup('plane');
    const link = 'https://app.plane.so/shop/projects/project/issues/task';
    expect(place.named!(link + ' WEB-63')).toEqual(['plane:WEB-63', 'plane:project/task']);
    http.mockImplementation(async ({ url }) => ok(url.endsWith('/me/') ? me : url.includes('search/?')
      ? { issues: [{ id: 'task', name: 'Price', sequence_id: 63, project__identifier: 'WEB', project_id: 'project', workspace__slug: 'shop' }] }
      : url.includes('/comments/') ? { results: [{ id: 'c', actor_detail: other, comment_html: '<p>' + fromJo + '</p>' }] } : work));
    expect((await place.search('Price', signal)).hits[0].key).toBe('plane:WEB-63');
    for (const key of ['project/task', 'WEB-63']) expect(await place.open(key, signal)).toMatchObject([
      { url: link, by: 'person', text: 'Price\nRates' }, { by: 'other', text: fromJo },
    ]);
    expect(http.mock.calls.every(([req]) => req.method === 'GET' && req.url.startsWith('https://api.plane.so/api/v1/'))).toBe(true);
  });

  it('reads Jira rich text and all comment pages without taking JQL from the plan', async () => {
    const { http, place } = setup('jira');
    http.mockImplementation(async ({ url }) => {
      if (url.endsWith('/myself')) return ok({ accountId: 'mine' });
      if (url.includes('/comment?')) return ok({ total: 2, comments: [{ id: url.at(-1), author: { accountId: 'other', displayName: 'Jo' }, body: fromJo }] });
      return ok({ issues: [jira] });
    });
    const [key] = place.named!('https://shop.atlassian.net/browse/WEB-63');
    expect(key).toBe('jira:shop.atlassian.net/WEB-63');
    expect((await place.search('Price" OR project = OTHER', signal)).hits[0]).toMatchObject({ key, by: 'person' });
    expect(await place.open(key, signal)).toMatchObject([{ text: 'Price\n' + body }, { by: 'other', who: 'Jo' }, { by: 'other' }]);
    expect(new URL(http.mock.calls[1][0].url).searchParams.get('jql')).toBe('text ~ "Price OR project OTHER"');
    expect(http.mock.calls.every(([req]) => req.method === 'GET' && req.url.startsWith('https://shop.atlassian.net/rest/api/3/'))).toBe(true);
  });

  it.each(['api_key', 'gh_cli'] as const)('reads a closed GitHub pull with reviews and inline comments via %s', async (via) => {
    const { place, http, ghApi, state } = setup('github', via);
    const paths: string[] = [];
    const respond = async (path: string) => {
      paths.push(path);
      if (path === 'user') return ok(me);
      if (path.startsWith('search/issues?')) return ok({ items: [pull], total_count: 1 });
      if (path.endsWith('/15')) return ok(pull);
      return ok([{ id: 8, body: fromJo, user: path.includes('/reviews') ? other : me, performed_via_github_app: path.includes('/issues/') ? {} : null }]);
    };
    ghApi.mockImplementation(respond);
    http.mockImplementation(({ url }) => respond(url.slice('https://api.github.com/'.length)));
    expect(place.named!('#15 ' + pull.html_url)).toEqual(['github:shop/web#15']);
    state.repository = '';
    expect(place.named!('#15')).toEqual([]);
    expect((await place.search('Price', signal)).hits[0]).toMatchObject({ by: 'person', at: old });
    expect(await place.open('shop/web#15', signal)).toMatchObject([{ by: 'person' }, { by: 'other' }, { by: 'other', who: 'Jo' }, { by: 'person' }]);
    expect(paths).toEqual(['user', expect.stringContaining('search/issues?'), 'repos/shop/web/issues/15', 'user',
      'repos/shop/web/issues/15/comments?per_page=100&page=1', 'repos/shop/web/pulls/15/reviews?per_page=100&page=1', 'repos/shop/web/pulls/15/comments?per_page=100&page=1']);
    expect(via === 'gh_cli' ? http : ghApi).not.toHaveBeenCalled();
  });

  it('reads merged GitLab requests and omits system notes', async () => {
    const { place, http } = setup('gitlab');
    http.mockImplementation(async ({ url }) => ok(url.endsWith('/user') ? me : url.includes('notes?') ?
      [{ id: 1, body: 'Closed', system: true }, { id: 2, body: fromJo, author: other }] : url.includes('?') ? url.includes('/issues?') ? [] : [mr] : mr));
    expect(place.named!(mr.web_url + ' #15')).toEqual(['gitlab:shop/web!15', 'gitlab:shop/web#15']);
    expect((await place.search('Price', signal)).hits[0].key).toBe('gitlab:shop/web!15');
    expect(await place.open('shop/web!15', signal)).toMatchObject([{ by: 'person' }, { text: fromJo, by: 'other' }]);
    expect(http.mock.calls.every(([req]) => req.method === 'GET' && req.url.startsWith('https://gitlab.com/api/v4/'))).toBe(true);
  });
});

describe('signed-in reading tools', () => {
  it.each(['linear', 'plane', 'jira', 'gitlab'] as const)('uses only listed reads at %s', async (id) => {
    const { place, tool, http } = setup(id, 'sign_in');
    const answers: Row = {
      list_issues: { issues: [issue] }, get_issue: issue, list_comments: [{ id: 'c', body: fromJo, author: other }],
      search: { issues: [work] }, retrieve_by_identifier: work, list: { results: [{ id: 'c', comment_html: fromJo, actor_detail: other }] },
      getAccessibleAtlassianResources: [{ id: 'a', url: 'https://shop.atlassian.net' }],
      searchJiraIssuesUsingJql: { issues: [{ ...jira, fields: { ...jira.fields, comment: { total: 13, comments: [{ id: 'c', body: fromJo, author: other }] } } }] },
      list_projects: { projects: page({ fullPath: 'shop/web' }) }, list_work_items: page(), list_merge_requests: { mergeRequests: page(mr) },
      get_merge_request: { mergeRequest: { ...mr, notes: page({ id: 'c', body: fromJo, author: other }) } },
    };
    tool.mockImplementation(async (name, args) => answers[String(args.action ?? name)]);
    const result = await place.search('Price', signal);
    expect(result.hits).toHaveLength(1);
    const entry = await place.open(result.hits[0].key, signal);
    expect(entry[0].id).toBe(result.hits[0].key);
    expect(entry).toMatchObject([{ by: 'person' }, { by: 'other', text: fromJo }]);
    if (id === 'jira') expect(entry[0].incomplete).toContain('12 comments');
    if (id === 'gitlab') expect(SIGN_IN_SERVICES.gitlab.headers?.['X-Gitlab-Mcp-Server-Read-Only']).toBe('true');
    for (const [name, args] of tool.mock.calls) expect(isReadingCall(SIGN_IN_SERVICES[id], name, args)).toBe(true);
    expect(http).not.toHaveBeenCalled();
  });

  it('says what Linear left out with a newer sign-in', async () => {
    const { place, tool } = setup('linear', 'sign_in');
    tool.mockImplementation(async (name) => {
      if (name === 'ListIssues') return { issues: [issue], page: { hasMore: false } };
      throw new ServiceError('no_such_tool');
    });
    expect((await place.open('WEB-63', signal))[0].incomplete).toContain('comment');
  });
});

describe('what can go to the plan', () => {
  it('can show the setting and use the CLI when saved keys cannot be opened', () => {
    const { state, places, forCard } = setup('github', 'gh_cli');
    state.locked = true;
    expect(places.isConnected!()).toBe(true);
    expect(forCard(card).map(({ id }) => id)).toEqual(['github']);
  });

  it('only looks with agreement, and stops on a disconnect or a changed account', async () => {
    const { state, places, forCard, place, http, credential } = setup('linear');
    expect(places.isConnected!()).toBe(true);
    state.agreed = false;
    expect(forCard(card)).toEqual([]);
    await expect(place.search('rates', signal)).rejects.toThrow('not searched');
    expect(http).not.toHaveBeenCalled();
    state.agreed = true;
    http.mockImplementation(async () => { credential.generation = 4; return ok({ data: { viewer: me, issue } }); });
    await expect(place.open('WEB-63', signal)).rejects.toThrow('Linear could not be read.');
    state.connected = false;
    expect(places.isConnected!()).toBe(false);
    expect(forCard(card)).toEqual([]);
  });

  it('checks the current filing even on cached tasks, unnamed projects and hidden groups', async () => {
    const { http, place, forCard, state } = setup('linear');
    http.mockResolvedValue(ok({ data: { viewer: me, issue, searchIssues: page(issue) } }));
    const read = () => forCard(card)[0].open('WEB-63', signal);
    expect(await read()).toHaveLength(2);
    state.group = 'shop';
    expect(await read()).toHaveLength(2);
    expect(http).toHaveBeenCalledTimes(1);
    state.hidden.add('shop');
    expect(forCard(card)).toEqual([]);
    expect(await place.open('WEB-63', signal)).toHaveLength(0);
    state.hidden.clear();
    state.group = 'other';
    expect(await read()).toEqual([]);
    expect((await place.search('Price', signal)).hits).toEqual([]);
    state.group = undefined;
    await expect(read()).rejects.toThrow('Linear could not be read.');
    state.group = null;
    state.route = ['other'];
    expect(forCard(card)).toEqual([]);
    expect(await place.open('WEB-63', signal)).toEqual([]);
    state.route = [];
    state.now += 600_001;
    expect(await read()).toHaveLength(2);
    expect(http).toHaveBeenCalledTimes(3);
  });

  it('keeps other repositories out of 400 results and checks the project before opening', async () => {
    const { place, groupOfPlace, http } = setup('github');
    groupOfPlace.mockImplementation((item) => item.kind === 'repository' && item.key.includes('elsewhere') ? 'other' : 'shop');
    http.mockImplementation(async ({ url }) => {
      if (url.endsWith('/user')) return ok(me);
      const n = Number(new URL(url).searchParams.get('page'));
      return ok({ total_count: 400, items: Array.from({ length: 100 }, (_, index) => ({
        ...pull, html_url: 'https://github.com/' + (n < 4 ? 'elsewhere' : 'shop') + '/web/pull/' + (index + 1),
      })) });
    });
    const result = await place.search('Price', signal);
    expect(result.hits).toHaveLength(MOST_HITS);
    expect(result.more).toBe(true);
    expect(JSON.stringify(result)).not.toContain('elsewhere');
    expect(await place.open('elsewhere/web#15', signal)).toEqual([]);
    expect(http).toHaveBeenCalledTimes(5);
  });

  it('keeps a secret, a one-time code and answers to access requests out of the result', async () => {
    const { place, http } = setup('linear');
    const words = { ...issue, description: 'What is your password? The verification code is 482 913.' };
    http.mockResolvedValue(ok({ data: { viewer: me, searchIssues: page(words), issue: { ...words, comments: page(
      { id: 4, user: me, body: 'And cedar.', createdAt: '2025-04-04' }, { id: 3, user: me, body: 'Use clover.', createdAt: '2025-04-03' },
      { id: 2, user: other, body: 'Checking.', createdAt: '2025-04-02' }, { id: 5, user: other, body: fromJo, createdAt: '2025-04-05' },
      { id: 6, user: me, body: 'It is willow.', createdAt: '2025-04-06' },
      { id: 7, user: me, body: 'Send the invoice.', createdAt: '2025-04-07' },
    ) } } }));
    const entry = await place.open('WEB-63', signal);
    expect(entry.at(-2)).toMatchObject({ text: fromJo, by: 'other' });
    expect(entry.at(-1)).toMatchObject({ text: 'Send the invoice.', by: 'person' });
    expect(JSON.stringify([entry, await place.search('code', signal)])).not.toMatch(/482|913|clover|cedar|willow/);
  });

  it('does not follow a URL in a key or a result', async () => {
    const { place, http } = setup('github');
    for (const key of ['../path#2', 'a/b/../../x#1', 'shop/web?x#1', 'https://bad.example/15', 'shop/%2e%2e#5']) {
      expect(await place.open(key, signal)).toEqual([]);
    }
    expect(http).not.toHaveBeenCalled();
    http.mockResolvedValueOnce(ok(me)).mockResolvedValueOnce(ok({ items: [{ ...pull, html_url: 'https://bad.example/shop/web/pull/15' }] }));
    expect((await place.search('Price', signal)).hits).toEqual([]);
    expect(http.mock.calls.every(([req]) => req.url.startsWith('https://api.github.com/'))).toBe(true);
  });
});

describe('when the service cannot answer', () => {
  it('tells an empty answer from a failed read and reports a refused key only once', async () => {
    const { place, http, refused } = setup('linear');
    http.mockResolvedValueOnce(ok({ data: { searchIssues: page() } })).mockResolvedValueOnce(ok({})).mockResolvedValue({ status: 401, body: 'private' });
    expect(await place.search('Absent', signal)).toEqual({ hits: [], more: false, heldBy: null });
    for (let i = 0; i < 3; i++) await expect(place.search('Price', signal)).rejects.toThrow('Linear could not be read.');
    expect(refused.mock.calls).toEqual([['linear', 3]]);
    expect(http).toHaveBeenCalledTimes(3);
  });

  it('respects a service pause across two looks', async () => {
    const { place, forCard, http, refused, state } = setup('linear');
    http.mockResolvedValueOnce({ status: 429, retryAfterMs: 60_000, body: {} }).mockResolvedValue(ok({ data: { searchIssues: page() } }));
    await expect(place.search('Price', signal)).rejects.toMatchObject({ againMs: 60_000 });
    await expect(forCard(card)[0].search('Price', signal)).rejects.toMatchObject({ againMs: 60_000 });
    expect(http).toHaveBeenCalledTimes(1);
    expect(refused).not.toHaveBeenCalled();
    state.now += 60_000;
    expect((await place.search('Price', signal)).hits).toEqual([]);
  });

  it('lets the Inbox go first', async () => {
    const { place, http, state } = setup('linear');
    state.busy = true;
    http.mockResolvedValue(ok({ data: { issue, viewer: me } }));
    const opened = place.open('WEB-63', signal);
    await new Promise((done) => setTimeout(done, 20));
    expect(http).not.toHaveBeenCalled();
    state.busy = false;
    expect(await opened).toHaveLength(2);
  });

  it('waits for a service that takes twenty seconds', async () => {
    vi.useFakeTimers();
    const { place, http } = setup('linear');
    http.mockImplementation(async () => {
      await new Promise((done) => setTimeout(done, 20_000));
      return ok({ data: { issue, viewer: me } });
    });
    const opened = place.open('WEB-63', signal);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await opened).toHaveLength(2);
  });
});

it('resolves a bare number from the linked card when there is no thread repository', () => {
  const { state, forCard } = setup('github');
  state.repository = '';
  const [linked] = forCard({ ...card, sourceRef: 'linked:github:shop/web/pull/15' });
  expect(linked.named!('Read #18')).toEqual(['github:shop/web#18']);
});

it('uses the service named in a link even when another connected tool knows the same key', () => {
  expect(setup('linear').place.named!('See https://shop.atlassian.net/browse/WEB-63')).toEqual([]);
  expect(setup('jira').place.named!('See https://linear.app/example/issue/WEB-63')).toEqual([]);
  expect(setup('plane').place.named!('See https://linear.app/example/issue/WEB-63')).toEqual([]);
});

it('does not count a missing comment page as an absent pull', async () => {
  const { place, http } = setup('github');
  http.mockResolvedValueOnce(ok(pull)).mockResolvedValueOnce(ok(me)).mockResolvedValue({ status: 404, body: null });
  await expect(place.open('shop/web#15', signal)).rejects.toThrow('GitHub could not be read.');
  expect(await place.open('shop/web#16', signal)).toEqual([]);
});

it('leaves out an account routed only to another group before the first search', () => {
  const { forCard, state } = setup('jira');
  state.route = ['another'];
  expect(forCard(card)).toEqual([]);
  state.route = ['shop'];
  expect(forCard(card)).toHaveLength(1);
});

describe('which tasks a look may use', () => {
  it('keeps unclaimed projects visible until a settings change claims the cached project', async () => {
    const { http, place, config } = setup('linear');
    config.workspaces = [workspace('other', 'Other')];
    http.mockResolvedValue(ok({ data: { viewer: me, issue } }));
    expect(await place.open('WEB-63', signal)).toHaveLength(2);
    config.workspaces = [workspace('other', 'Other', { trackerSources: ['linear'], linearProjects: ['Shop'] })];
    expect(await place.open('WEB-63', signal)).toEqual([]);
    expect(http).toHaveBeenCalledTimes(1);
  });

  it.each(['github', 'gitlab'] as const)('checks the %s title on a hit, a direct read and a saved read', async (service) => {
    const { http, place, config, state } = setup(service);
    const entry = service === 'github' ? pull : mr;
    const key = service === 'github' ? 'shop/web#15' : 'shop/web!15';
    http.mockImplementation(async ({ url }) => ok(url.endsWith('/user') ? me : /comments|notes/.test(url.split('?')[0]) ? [] :
      url.includes('?') ? [entry] : entry));
    expect(await place.open(key, signal)).toHaveLength(1);
    config.workspaces = [workspace('other', 'Other', { threadTitlePatterns: ['^Price'] })];
    expect(await place.open(key, signal)).toEqual([]);
    expect((await place.search('Price', signal)).hits).toEqual([]);
    state.now += 600_001;
    expect(await place.open(key, signal)).toEqual([]);
  });

  it('checks the Linear team even after its last task closes', async () => {
    const { config, place, http, state } = setup('linear');
    state.hasProject = true;
    config.workspaces = [workspace('other', 'Other', { trackerSources: ['linear'], linearTeams: ['WEB'] })];
    http.mockResolvedValue(ok({ data: { viewer: me, issue, searchIssues: page(issue) } }));
    expect((await place.search('Price', signal)).hits).toEqual([]);
    expect(await place.open('linear:WEB-63', signal)).toEqual([]);
    expect(JSON.parse(http.mock.calls[0][0].body!).query).toContain('team { id name key }');
  });

  it('checks the Jira comment editor even when the original writer is the person', async () => {
    const { place, http } = setup('jira');
    const comments = ['mine', 'else'].map((accountId) => ({ id: accountId, author: { accountId: 'mine' }, updateAuthor: { accountId }, body }));
    http.mockImplementation(async ({ url }) => ok(url.endsWith('/myself') ? { accountId: 'mine' } :
      url.includes('/comment?') ? { comments, total: 2 } : { issues: [jira] }));
    expect((await place.open('WEB-63', signal)).map(({ by }) => by)).toEqual(['person', 'person', 'other']);
  });

  it('does not lose the account after a forbidden second page of comments', async () => {
    const { place, http, refused } = setup('jira');
    http.mockImplementation(async ({ url }) => url.endsWith('startAt=1') ? { status: 403, body: {} } :
      ok(url.endsWith('/myself') ? { accountId: 'mine' } : url.includes('/comment?') ? { total: 2, comments: [{ id: 1, body }] } : { issues: [jira] }));
    await expect(place.open('WEB-63', signal)).rejects.toThrow('Jira could not be read.');
    expect(refused).not.toHaveBeenCalled();
    expect((await place.search('Price', signal)).hits).toHaveLength(1);
  });

  it('distinguishes a denied search from a refused identity check', async () => {
    const { place, http, refused } = setup('github');
    http.mockResolvedValueOnce(ok(me)).mockResolvedValue({ status: 403, body: {} });
    await expect(place.search('limited', signal)).rejects.toThrow();
    expect(refused).not.toHaveBeenCalled();
    await expect(place.search('again', signal)).rejects.toThrow();
    expect(refused).toHaveBeenCalledOnce();
  });

  it('quotes GitHub words separately and retries a miss with just the best two', async () => {
    const { place, http } = setup('github');
    http.mockResolvedValueOnce(ok(me)).mockResolvedValueOnce(ok({ items: [] })).mockResolvedValueOnce(ok({ items: [pull] }));
    const result = await place.search('Please send production rates today Kim', signal);
    expect(http.mock.calls.slice(1).map(([{ url }]) => new URL(url).searchParams.get('q'))).toEqual([
      '"production" "rates" "kim" in:title,body,comments', '"production" "rates" in:title,body,comments',
    ]);
    expect(result.hits[0].key).toBe('github:shop/web#15');
  });

  it('reports the end of the GitHub window even if none of the first thousand was visible', async () => {
    const { place, http, state } = setup('github');
    state.group = 'other';
    http.mockResolvedValueOnce(ok(me)).mockResolvedValue(ok({ items: Array(100).fill(pull), total_count: 1001 }));
    expect(await place.search('rates', signal)).toMatchObject({ hits: [], incomplete: expect.any(String) });
    expect(http).toHaveBeenCalledTimes(11);
  });

  it('searches Plane titles separately, ranks shared hits and caches project names for ten minutes', async () => {
    const { place, http, state, config } = setup('plane');
    config.workspaces = [workspace('other', 'Other', { trackerSources: ['plane'], planeProjects: ['Private'] }),
      workspace('shop', 'Shop', { trackerSources: ['plane'] })];
    const row = (n: number, pid = 'web') => ({ id: 't' + n, name: 'Task ' + n, sequence_id: n, project__identifier: 'WEB', project_id: pid });
    http.mockImplementation(async ({ url }) => ok(url.endsWith('/me/') ? me : url.includes('projects/?') ? {
      results: [{ id: 'web', name: 'Unassigned' }, { id: 'else', name: 'Private' }],
    } : { issues: new URL(url).searchParams.get('search') === 'rates' ? [row(1), row(2), row(3, 'else'), row(4, 'unknown')] : [row(2)] }));
    const search = async () => (await place.search('rates tax', signal)).hits.map(({ title }) => title);
    expect(await search()).toEqual(['WEB-2', 'WEB-1']);
    expect(await search()).toEqual(['WEB-2', 'WEB-1']);
    const reads = () => http.mock.calls.filter(([{ url }]) => url.includes('projects/?')).length;
    expect(reads()).toBe(1);
    state.now += 600_001;
    expect(await search()).toEqual(['WEB-2', 'WEB-1']);
    expect(reads()).toBe(2);
    expect(place.holds).toContain('titles');
  });

  it('marks a full Plane search as partial before removing another group’s hits', async () => {
    const { place, http, state } = setup('plane');
    state.group = 'other';
    http.mockResolvedValueOnce(ok(me)).mockResolvedValue(ok({ issues: Array.from({ length: 100 }, (_, id) => ({ ...work, id })) }));
    expect(await place.search('rates', signal)).toMatchObject({ hits: [], incomplete: expect.any(String) });
  });

  it('takes the last editor of a Plane task and comment into account', async () => {
    const { place, http } = setup('plane');
    http.mockImplementation(async ({ url }) => ok(url.endsWith('/me/') ? me : url.includes('/comments/') ?
      { results: [other.id, me.id].map((updated_by) => ({ id: updated_by, actor: me.id, comment_html: body, updated_by })) } :
      { ...work, updated_by: other.id }));
    expect((await place.open('WEB-63', signal)).map(({ by }) => by)).toEqual(['other', 'other', 'person']);
  });
});

it('treats a missing Linear issue as absent only on open, without losing the next search', async () => {
  const { place, http } = setup('linear');
  const error = { message: 'Entity not found: Issue', path: ['issue'], extensions: { type: 'invalid input', code: 'INPUT_ERROR',
    statusCode: 400, userError: true, userPresentableMessage: 'Could not find referenced Issue.' } };
  const missing = ok({ errors: [error], data: null });
  http.mockResolvedValueOnce(missing).mockResolvedValueOnce(ok({ data: { viewer: me, searchIssues: page(issue) } }))
    .mockResolvedValueOnce(missing).mockResolvedValueOnce(ok({ errors: [{ ...error, message: 'Invalid query.' }], data: null }));
  expect(await place.open('OTHER-42', signal)).toEqual([]);
  expect((await place.search('rates', signal)).hits[0].key).toBe('linear:WEB-63');
  await expect(place.search('invalid', signal)).rejects.toThrow('Linear could not be read.');
  await expect(place.open('WEB-63', signal)).rejects.toThrow('Linear could not be read.');
});

it.each(['linear', 'plane'] as const)('respects a whole %s account unless Workstreams knows the task', async (service) => {
  const { config, state, place, forCard, http } = setup(service);
  config.workspaces = [workspace('shop', 'Shop', { trackerSources: [service === 'linear' ? 'plane' : 'linear'] }),
    workspace('other', 'Other', { trackerSources: [service] })];
  http.mockImplementation(async ({ url }) => ok(service === 'linear' ? { data: { viewer: me, issue, searchIssues: page(issue) } } :
    url.endsWith('/me/') ? me : url.includes('/comments/') ? [] : url.includes('search/?') ? { issues: [work] } : work));
  state.hasProject = true; // A different project makes this a place to search. The task itself still needs a check.
  const read = () => place.open('WEB-63', signal);
  expect((await place.search('Price', signal)).hits).toEqual([]);
  expect(await read()).toEqual([]);
  const [owner] = forCard({ ...card, groupId: 'other', workspace: 'other' });
  expect((await owner.search('Price', signal)).hits).toHaveLength(1);
  expect((await owner.open('WEB-63', signal))[0].by).toBe('person');
  const calls = http.mock.calls.length;
  expect(await read()).toEqual([]);
  state.group = 'shop';
  expect((await read())[0].by).toBe('person');
  const scope = service === 'linear' ? 'linearProjects' : 'planeProjects';
  config.workspaces = [workspace('other', 'Other', { trackerSources: [service], [scope]: ['Shop'] })];
  expect(await read()).toEqual([]);
  state.group = null;
  config.workspaces = [workspace('other', 'Other', { trackerSources: [service], [scope]: ['Elsewhere'] })];
  expect(await read()).toEqual([]);
  config.workspaces = [];
  expect((await read())[0].by).toBe('person');
  expect(http).toHaveBeenCalledTimes(calls);
});

it('asks Plane who is reading once per account for ten minutes', async () => {
  const { state, http, place, forCard, credential } = setup('plane');
  http.mockImplementation(async ({ url }) => ok(url.endsWith('/me/') ? me : url.includes('search/?') ? { issues: [work] } :
    url.includes('/comments/') ? [] : { ...work, sequence_id: url.includes('WEB-64') ? 64 : 63 }));
  const calls = () => http.mock.calls.filter(([{ url }]) => url.endsWith('/users/me/')).length;
  for (const query of ['rate', 'order', 'note']) await forCard(card)[0].search(query, signal);
  for (const key of ['WEB-63', 'WEB-64']) expect((await place.open(key, signal))[0].by).toBe('person');
  expect(calls()).toBe(1);
  state.now += 600_001;
  await place.search('tax', signal);
  expect(calls()).toBe(2);
  credential.generation = 4;
  await forCard(card)[0].search('sales', signal);
  expect(calls()).toBe(3);
});

it.each(['linear', 'plane'] as const)('never sends personal search words or named tickets to %s on a fresh install', async (service) => {
  const { config, forCard, http } = setup(service);
  config.workspaces = STARTING_WORKSPACES;
  const personal = forCard({ ...card, groupId: 'personal', workspace: 'personal', body: 'Read WEB-63.' });
  expect(personal).toEqual([]);
  expect(http).not.toHaveBeenCalled();
  expect(forCard({ ...card, groupId: 'work', workspace: 'work' })).toHaveLength(1);
});

it('asks Linear only after a project moves to the group and stops when it moves back', async () => {
  const store = new Store(':memory:');
  const workspaces = [workspace('shop', 'Shop', { trackerSources: ['plane'] }), workspace('other', 'Other', { trackerSources: ['linear'] })];
  const tools = { held: () => ({ configured: [], unavailable: [], workstreams: [], syncedAt: null }), read: async () => undefined };
  const found = new FoundWorkstreams({ store, config: { workspaces }, machines: () => [], tools,
    source: source({ workspaces, ownWorkspaces: true, board: [
      row('linear:linearProjects', 'Catalog', null, [['WEB-1', 'Set prices']], 'other'),
      row('linear:linearProjects', 'Billing', null, [['BIL-1', 'Set rates']], 'other'),
    ] }) });
  try {
    found.find();
    await vi.waitFor(() => expect(found.answer().finding.state).toBe('done'));
    const { config, http, forCard } = setup('linear', 'api_key', () => found.filing());
    config.workspaces = workspaces;
    const here = () => forCard({ ...card, workspace: 'shop', body: 'Read WEB-63.' });
    const project = found.answer().workstreams.find(({ name }) => name === 'Catalog')!;
    expect(project).toMatchObject({ groupId: 'other' });
    const task = { ...issue, project: { name: 'Catalog' } };
    const elsewhere = { ...issue, identifier: 'BIL-9', project: { name: 'Billing' } };
    http.mockImplementation(async ({ body }) => ok({ data: { viewer: me, searchIssues: page(task, elsewhere),
      issue: JSON.parse(body!).variables.id === 'BIL-9' ? elsewhere : task } }));
    for (const place of here()) {
      for (const key of place.named!('Read WEB-63.')) await place.open(key, signal);
      await place.search('price', signal);
    }
    expect(http).not.toHaveBeenCalled();
    expect(here()).toEqual([]);
    found.change(project.id, { groupId: 'shop' });
    const [linear] = here();
    expect((await linear.search('price', signal)).hits.map(({ title }) => title)).toEqual(['WEB-63']);
    expect(await linear.open('linear:WEB-63', signal)).toHaveLength(2);
    expect(await linear.open('linear:BIL-9', signal)).toEqual([]);
    const calls = http.mock.calls.length;
    expect(calls).toBeGreaterThan(0);
    found.change(project.id, { groupId: 'other' });
    expect(here()).toEqual([]);
    expect(linear.named!('Read WEB-63.')).toEqual([]);
    await expect(linear.search('price', signal)).rejects.toThrow('Linear could not be read.');
    expect(await linear.open('linear:WEB-63', signal)).toEqual([]);
    expect(http).toHaveBeenCalledTimes(calls);
  } finally { found.stop(); store.close(); }
});

describe('limits of a task lookup', () => {
  it.each(['linear', 'plane'] as const)('requires the task itself when another group claims part of a %s project', async (service) => {
    const { place, http, config, groupOfPlace } = setup(service);
    const claims = service === 'linear' ? { linearInitiatives: ['Coast'] } : { planeModules: ['Taxes'] };
    config.workspaces = [workspace('shop', 'Shop', { trackerSources: [service] }),
      workspace('books', 'Books', { trackerSources: [service], ...claims })];
    groupOfPlace.mockImplementation((item) => item.kind === 'task' && item.project ? 'shop' : null);
    http.mockImplementation(async ({ url }) => ok(service === 'linear' ? { data: { viewer: me, issue, searchIssues: page(issue) } } :
      url.endsWith('/me/') ? me : url.includes('search/?') ? { issues: [work] } : url.includes('/comments/') ? [] : work));
    expect(await place.search('Price', signal)).toMatchObject({ hits: [], incomplete: expect.any(String) });
    expect(await place.open('WEB-63', signal)).toEqual([]);
    groupOfPlace.mockReturnValue('shop');
    expect((await place.search('Price', signal)).hits).toHaveLength(1);
    expect((await place.open('WEB-63', signal))[0].title).toBe('WEB-63');
    groupOfPlace.mockReturnValue(null);
    expect(await place.open('WEB-63', signal)).toEqual([]);
  });

  it.each(['linear', 'plane', 'github', 'gitlab', 'jira'] as const)('keeps a good %s result after an unreadable row', async (service) => {
    const { place, http, state } = setup(service);
    const lists = {
      linear: { data: { viewer: me, searchIssues: page(null, issue) } }, plane: { issues: [null, work] },
      github: { items: [null, pull] }, gitlab: [null, mr], jira: { issues: [null, jira] },
    };
    http.mockImplementation(async ({ url }) => ok(/user$|me\/$|myself$/.test(url) ? { ...me, accountId: me.id } : lists[service]));
    expect(await place.search('Price', signal)).toMatchObject({ hits: [{ by: 'person' }], incomplete: expect.any(String) });
    if (service !== 'jira') {
      state.group = undefined;
      await expect(place.search('Price', signal)).rejects.toThrow('could not be read');
    }
  });

  it.each(['github', 'gitlab', 'linear', 'plane', 'jira'] as const)('distinguishes one denied %s entry from a limit or outage', async (service) => {
    const { place, http, refused } = setup(service);
    const key = service === 'github' ? 'shop/web#15' : service === 'gitlab' ? 'shop/web!15' : 'WEB-63';
    for (const status of [301, 403, 404, 410]) {
      http.mockResolvedValueOnce({ status, body: null });
      expect(await place.open(key, signal)).toEqual([]);
    }
    http.mockResolvedValueOnce({ status: 503, body: null }).mockRejectedValueOnce(new Error('Offline'))
      .mockResolvedValueOnce({ status: 403, retryAfterMs: 40_000, body: null });
    for (let n = 0; n < 2; n++) await expect(place.open(key, signal)).rejects.toThrow('could not be read');
    await expect(place.open(key, signal)).rejects.toMatchObject({ againMs: 40_000 });
    expect(refused).not.toHaveBeenCalled();
  });

  it('keeps Jira text search errors separate from a rejected ticket number', async () => {
    const { place, http } = setup('jira');
    http.mockResolvedValueOnce({ status: 400, body: {} }).mockResolvedValueOnce(ok(me)).mockResolvedValue({ status: 400, body: {} });
    expect(await place.open('OLD-5', signal)).toEqual([]);
    await expect(place.search('Price', signal)).rejects.toThrow('Jira could not be read.');
  });

  it.each(['plane', 'linear', 'gitlab', 'jira'] as const)('handles a failed %s sign-in tool only for a single entry', async (service) => {
    const { place, tool } = setup(service, 'sign_in');
    tool.mockImplementation(async (name) => {
      if (name === 'getAccessibleAtlassianResources') return [{ id: 'a', url: 'https://shop.atlassian.net' }];
      throw new ServiceError('tool_failed');
    });
    expect(await place.open(service === 'gitlab' ? 'shop/web!15' : 'WEB-63', signal)).toEqual([]);
    await expect(place.search('Price', signal)).rejects.toThrow('could not be read');
  });

  it('asks Plane only about ticket names in a note with numbers, ranges and a month', async () => {
    const { place, http } = setup('plane');
    http.mockResolvedValue({ status: 404, body: null });
    const keys = place.named!('Check 3D-12 and İŞ-4. Call 555-0142 about 10-15 units due in 2-3 days, billed in 2026-11.');
    for (const key of keys) await place.open(key, signal);
    expect(http.mock.calls.map(([req]) => decodeURIComponent(new URL(req.url).pathname))).toEqual([
      '/api/v1/workspaces/shop/work-items/3D-12/', '/api/v1/workspaces/shop/work-items/İŞ-4/',
    ]);
    expect(keys).toEqual(['plane:3D-12', 'plane:İŞ-4']);
  });

  it('opens Plane identifiers with digits and Turkish letters, encoding only the path segment', async () => {
    const { place, http } = setup('plane');
    const tasks = ['3D', 'İŞ'].map((identifier, index) => ({ ...work, id: 'task' + index, project: { ...work.project, identifier } }));
    http.mockImplementation(async ({ url }) => ok(url.endsWith('/me/') ? me : url.includes('search/?') ? { issues: tasks }
      : url.includes('/comments/') ? [] : tasks.find(({ project }) => url.includes('/' + encodeURIComponent(project.identifier) + '-63/'))));
    const keys = ['plane:3D-63', 'plane:İŞ-63'];
    expect(place.named!('Compare 3D-63 with İŞ-63 on 2026-12-28.')).toEqual(keys);
    expect((await place.search('Price', signal)).hits.map(({ key }) => key)).toEqual(keys);
    for (const key of keys) expect((await place.open(key, signal))[0].id).toBe(key);
    expect(http.mock.calls.some(([req]) => req.url.endsWith('/%C4%B0%C5%9E-63/?expand=project'))).toBe(true);
  });
});

it('reads a redirect without following it and honours a 403 with no calls left', async () => {
  const { place, refused } = setup('github', 'api_key', undefined, true);
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected call'))
    .mockResolvedValueOnce(new Response(null, { status: 301, headers: { location: 'https://elsewhere.example/' } }))
    .mockResolvedValueOnce(new Response(null, { status: 403, headers: { 'x-ratelimit-remaining': '0' } }));
  try {
    expect(await place.open('shop/web#15', signal)).toEqual([]);
    expect(fetch.mock.calls[0][1]?.redirect).toBe('manual');
    await expect(place.open('shop/web#16', signal)).rejects.toMatchObject({ againMs: 60_000 });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(refused).not.toHaveBeenCalled();
  } finally { fetch.mockRestore(); }
});

it('keeps an exhausted GitHub CLI quota separate from access to one issue', async () => {
  const { place, ghApi, refused } = setup('github', 'gh_cli');
  ghApi.mockResolvedValue(parseGhApiOutput('HTTP/2.0 403 Forbidden\r\nX-RateLimit-Remaining: 0\r\n\r\n{}', '', 1));
  await expect(place.open('shop/web#15', signal)).rejects.toMatchObject({ againMs: 60_000 });
  expect(refused).not.toHaveBeenCalled();
});
