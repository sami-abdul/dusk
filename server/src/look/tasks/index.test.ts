import { afterEach, describe, expect, it, vi } from 'vitest';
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

function setup(service: Service, via: LinkedCredential['via'] = 'api_key') {
  const credential: LinkedCredential = { via, connectorId: service, token: via === 'api_key' ? 'example' : null, account: 'mine', generation: 3,
    settings: { workspace: 'shop', site: 'shop.atlassian.net', email: 'pat@example.com' } };
  const state = { connected: true, locked: false, busy: false, agreed: true, now: Date.parse(old), route: [] as string[],
    group: null as string | null | undefined, hidden: new Set<string>(), repository: service + '.com/shop/web' };
  const http = vi.fn<LinkedHttp>();
  const ghApi = vi.fn<NonNullable<Parameters<typeof taskPlaces>[0]['ghApi']>>();
  const tool = vi.fn<(name: string, args: Row) => Promise<unknown>>();
  const refused = vi.fn();
  const groupOfPlace = vi.fn((_place: FiledPlace) => state.group);
  const places = taskPlaces({
    config: { workspaces: [], trackerFileKeyIgnored: () => true } as unknown as RuntimeConfig,
    runtime: {
      connectorStore: { listConnectors: () => state.connected ? [{ id: service, status: 'connected' }] : [], getWorkspaceRoute: () => ({ mode: 'selected', workspaceIds: state.route }) },
      signIn: { sessions: { account: () => ({ service, generation: 3, signIn: { facts: { workspace: 'shop' } } }), reader: () => tool } },
    } as never,
    credentials: { list: (id) => {
      if (state.locked && id !== 'github') throw new SignInsClosedError('key_missing');
      return state.connected && service === id ? [credential] : [];
    } },
    repository: () => state.repository, busy: () => state.busy, hidden: () => state.hidden,
    filing: () => ({ groups: [], groupOfPlace } as never),
    http, ghApi, refused, now: () => state.now, paceMs: 0,
  });
  const forCard = agreedPlaces([places], () => state.agreed);
  const [place] = forCard(card);
  return { places, state, forCard, place, credential, http, ghApi, tool, refused, groupOfPlace };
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
    expect(place.named!('Read ' + issue.url)).toEqual(['WEB-63']);
    http.mockImplementation(async ({ body }) => {
      const { query, variables } = JSON.parse(body!);
      const comments = variables.after ? issue.comments : { nodes: [{ id: 'c', body: 'First note.', user: me }], pageInfo: { hasNextPage: true, endCursor: 'next' } };
      return ok({ data: { viewer: me, ...(query.includes('searchIssues') ? { searchIssues: page(issue) } : { issue: { ...issue, comments } }) } });
    });
    expect(await place.search('Price', signal)).toMatchObject({ hits: [{ key: 'WEB-63', by: 'person', at: old }] });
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
    expect(place.named!(link + ' WEB-63')).toEqual(['WEB-63', 'project/task']);
    http.mockImplementation(async ({ url }) => ok(url.endsWith('/me/') ? me : url.includes('search/?')
      ? { issues: [{ id: 'task', name: 'Price', sequence_id: 63, project__identifier: 'WEB', project_id: 'project', workspace__slug: 'shop' }] }
      : url.includes('/comments/') ? { results: [{ id: 'c', actor_detail: other, comment_html: '<p>' + fromJo + '</p>' }] } : work));
    expect((await place.search('Price', signal)).hits[0].key).toBe('WEB-63');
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
    expect(key).toBe('shop.atlassian.net/WEB-63');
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
    expect(place.named!('#15 ' + pull.html_url)).toEqual(['shop/web#15']);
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
    expect(place.named!(mr.web_url + ' #15')).toEqual(['shop/web!15', 'shop/web#15']);
    expect((await place.search('Price', signal)).hits[0].key).toBe('shop/web!15');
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
    expect(await read()).toEqual([]);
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
  expect(linked.named!('Read #18')).toEqual(['shop/web#18']);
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
