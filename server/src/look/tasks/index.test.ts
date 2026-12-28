import { afterEach, describe, expect, it, vi } from 'vitest';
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
  const state = { connected: true, busy: false, agreed: true, now: Date.parse(old), route: [] as string[],
    group: null as string | null | undefined, hidden: new Set<string>(), repository: service + '.com/shop/web' };
  const http = vi.fn<LinkedHttp>();
  const ghApi = vi.fn<NonNullable<Parameters<typeof taskPlaces>[0]['ghApi']>>();
  const tool = vi.fn<(name: string, args: Row) => Promise<unknown>>();
  const refused = vi.fn();
  const groupOfPlace = vi.fn((_place: FiledPlace) => state.group);
  const places = taskPlaces({
    config: { workspaces: [], trackerFileKeyIgnored: () => true } as unknown as RuntimeConfig,
    runtime: {
      connectorStore: { getWorkspaceRoute: () => ({ mode: 'selected', workspaceIds: state.route }) },
      signIn: { sessions: { account: () => ({ service, generation: 3, signIn: { facts: { workspace: 'shop' } } }), reader: () => tool } },
    } as never,
    credentials: { list: (id) => state.connected && service === id ? [credential] : [] },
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
