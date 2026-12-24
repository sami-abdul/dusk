import { afterEach, describe, expect, it, vi } from 'vitest';
import { linkedItemCard } from '../linked-accounts/index.js';
import { accountsBench, type AccountsBench } from './fakes/bench.js';
import { make, slackTs, type FakeRequest, type ServiceId } from './fakes/services.js';

/** Cards the person closed, and changes to tracker items, over a disconnect and other accounts. Every service is made up. */

let bench: AccountsBench;
afterEach(async () => {
  await bench?.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const cardsWith = (text: string) => bench.store.listCards().filter((card) => card.title.includes(text));
const statusOf = (text: string) => cardsWith(text).map((card) => card.status);

/** Closes, hides or snoozes a card the way the screen does. */
async function change(text: string, payload: { status: string; snoozedUntil?: string }) {
  const [card] = cardsWith(text);
  const res = await bench.app.inject({ method: 'POST', url: `/api/cards/${card.id}/status`, payload });
  expect(res.statusCode).toBe(200);
}
const close = (text: string) => change(text, { status: 'done' });

/** Lee has a GitHub account of their own. `asked` is whether GitHub asks Lee for the same reviews. */
function meetLee(asked: () => boolean) {
  bench.services.services.github.instead = (req) => {
    if (!req.headers.get('authorization')!.endsWith('key-of-lee')) return undefined;
    if (req.url.pathname === '/user') return { body: { login: 'lee-park' } };
    return asked() ? undefined : { body: { total_count: 0, items: [] } };
  };
}
const LEE = { apiKey: 'key-of-lee' };

/** Lets days go by. */
const later = (days: number) => vi.setSystemTime(Date.now() + days * 86_400_000);
const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString();

/** The item leaves its service for one read, and comes back. */
async function goneAndBack(id: 'github' | 'outlook-zoho') {
  const list = id === 'github' ? bench.services.github.review : bench.services.outlook.messages;
  const items = list.splice(0);
  await bench.sync.syncNow(true);
  list.push(...items);
  await bench.sync.syncNow(true);
}

/** Connects an account and waits until it was read. */
async function read(id: ServiceId, values?: Record<string, string>) {
  const { requests } = bench.services.services[id];
  await bench.connect(id, values);
  const before = requests.length;
  await bench.sync.syncNow(true);
  expect(requests.length).toBeGreaterThan(before);
}

describe('a card the person closed stays closed while its item is still open at the service', () => {
  it.each([
    ['github', 'Pull request 1'], ['gitlab', 'To-do 1'], ['jira', 'Ticket 1'],
    ['slack', 'Direct message'], ['missive', 'Question 1'], ['outlook-zoho', 'Mail 1'],
  ] as const)('over a disconnect of %s', async (id, title) => {
    bench = await accountsBench();
    bench.services.fill();
    await read(id);
    await close(title);
    await bench.disconnect(id);
    await bench.tick();
    expect(statusOf(title)).toEqual(['done']);
    await read(id);
    expect(statusOf(title)).toEqual(['done']);
  });

  it.each([['github', 'Pull request 1'], ['missive', 'Question 1']] as const)('and one that was open comes back open after a disconnect of %s', async (id, title) => {
    bench = await accountsBench();
    bench.services.fill();
    await read(id);
    await bench.disconnect(id);
    await bench.tick();
    expect(statusOf(title)).toEqual(['done']);
    await read(id);
    expect(statusOf(title)).toEqual(['open']);
  });

  it.each([['github', 'Pull request 1'], ['missive', 'Question 1']] as const)('over a disconnect of %s, also when it was closed over a month ago', async (id, title) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    bench = await accountsBench();
    bench.services.fill();
    await read(id);
    await close(title);
    later(31);
    await bench.sync.syncNow(true);
    await bench.disconnect(id);
    for (let round = 0; round < 2; round++) await bench.sync.syncNow(true);
    await read(id);
    expect(statusOf(title)).toEqual(['done']);
  });

  it.each([['github', 'Pull request 1', LEE], ['slack', 'Direct message', {}]] as const)('and keeps its place among the closed ones over a disconnect of %s', async (id, title, next) => {
    bench = await accountsBench();
    bench.services.fill();
    meetLee(() => true);
    await read(id);
    await close(title);
    const [{ updatedAt }] = cardsWith(title);
    await bench.disconnect(id);
    await bench.tick();
    await read(id, next);
    expect(cardsWith(title)).toEqual([expect.objectContaining({ status: 'done', updatedAt })]);
  });

  it.each([['done', 31], ['snoozed', 0]] as const)('after another connect of Slack, whose first read does not reach a card that is %s for %s days', async (status, days) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    bench = await accountsBench();
    bench.services.slack.channels.push(...Array.from({ length: 11 }, (_, n) => ({ id: `D9${n}`, is_im: true, messages: [] })));
    bench.services.fill();
    const rounds = async () => { for (let round = 0; round < 4; round++) await bench.sync.syncNow(true); };
    await read('slack');
    await rounds();
    await change('Direct message', { status, ...(status === 'snoozed' && { snoozedUntil: inAnHour() }) });
    later(days);
    await rounds();
    await read('slack');
    await rounds();
    expect(statusOf('Direct message')).toEqual([status]);
  });

  it.each([['github', 'Pull request 1'], ['missive', 'Question 1']] as const)('and one that was snoozed comes back snoozed after a disconnect of %s', async (id, title) => {
    bench = await accountsBench();
    bench.services.fill();
    await read(id);
    const until = inAnHour();
    await change(title, { status: 'snoozed', snoozedUntil: until });
    await bench.disconnect(id);
    await bench.tick();
    expect(cardsWith(title)).toEqual([expect.objectContaining({ status: 'done', snoozedUntil: null })]);
    await read(id);
    expect(cardsWith(title)).toEqual([expect.objectContaining({ status: 'snoozed', snoozedUntil: until })]);
  });

  it('and one that was snoozed comes back snoozed after a visit to another account', async () => {
    bench = await accountsBench();
    bench.services.fill();
    meetLee(() => false);
    await read('github');
    await change('Pull request 1', { status: 'snoozed', snoozedUntil: inAnHour() });
    await read('github', LEE);
    expect(statusOf('Pull request 1')).toEqual(['done']);
    await read('github');
    expect(statusOf('Pull request 1')).toEqual(['snoozed']);
  });

  it.each([
    // Another site, another server and another person at the same service.
    ['jira', 'Ticket 1', { site: 'southwind.atlassian.net' }, (req: FakeRequest) => req.url.host.startsWith('southwind'), { issues: [], isLast: true }],
    ['gitlab', 'To-do 1', { baseUrl: 'https://git.southwind.example' }, (req: FakeRequest) => req.url.host.includes('southwind'), []],
    ['github', 'Pull request 1', { apiKey: 'key-of-lee' }, (req: FakeRequest) => req.headers.get('authorization')!.endsWith('key-of-lee'), { total_count: 0, items: [] }],
  ] as const)('over a visit to another account of %s and back', async (id, title, other, isOther, nothing) => {
    bench = await accountsBench();
    bench.services.fill();
    bench.services.services[id].instead = (req) => {
      if (!isOther(req)) return undefined;
      return { body: /user$|myself$/.test(req.url.pathname) ? { login: 'lee-park', username: 'lee-park', displayName: 'Lee Park' } : nothing };
    };
    await read(id);
    await close(title);
    await read(id, other);
    await read(id);
    expect(statusOf(title)).toEqual(['done']);
  });

  it('over a visit to an account that was asked the same, and is no more', async () => {
    bench = await accountsBench();
    bench.services.fill();
    let asked = true;
    meetLee(() => asked);
    await read('github');
    await close('Pull request 1');
    await read('github', LEE);
    asked = false;
    await bench.sync.syncNow(true);
    await read('github');
    expect(statusOf('Pull request 1')).toEqual(['done']);
  });

  it('over a visit to another mailbox, though Outlook names neither', async () => {
    bench = await accountsBench();
    bench.services.fill();
    await read('outlook-zoho');
    await close('Mail 1');
    const mails = bench.services.outlook.messages.splice(0);
    await read('outlook-zoho');
    bench.services.outlook.messages.push(...mails);
    await read('outlook-zoho');
    expect(statusOf('Mail 1')).toEqual(['done']);
  });

  it.each([
    ['github', 'Pull request 1', 'done', () => bench.services.github.review.pop()],
    ['github', 'Pull request 1', 'hidden', () => bench.services.github.review.pop()],
    ['missive', 'Question 1', 'done', () => bench.services.missive.conversations.pop()],
    ['slack', 'Direct message', 'done', () => bench.services.slack.channels[0].messages.push({ ts: slackTs(0), user: bench.services.slack.me, text: 'Yes' })],
  ] as const)('for as long as %s lists %s, and is deleted a month after that ended when it was %s', async (id, title, status, end) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    bench = await accountsBench();
    bench.services.fill();
    await read(id);
    await change(title, { status });
    later(31);
    for (let round = 0; round < 2; round++) await bench.sync.syncNow(true);
    expect(statusOf(title)).toEqual([status]);
    end();
    await bench.sync.syncNow(true);
    later(31);
    for (let round = 0; round < 2; round++) await bench.sync.syncNow(true);
    expect(statusOf(title)).toEqual([]);
  });

  it.each([['github', 'Pull request 1'], ['outlook-zoho', 'Mail 1']] as const)('and opens again once the item was gone for the same account of %s and came back', async (id, title) => {
    bench = await accountsBench();
    bench.services.fill();
    await read(id);
    await close(title);
    await goneAndBack(id);
    expect(statusOf(title)).toEqual(['open']);
  });

  it('and opens again for a person who connected in another way while the item was gone', async () => {
    bench = await accountsBench();
    bench.services.fill();
    await read('github');
    await close('Pull request 1');
    const asked = bench.services.github.review.splice(0);
    // The same account, which goes by another name with another key.
    bench.services.services.github.instead = (req) => (req.url.pathname === '/user' ? { body: { login: 'dana@example.test' } } : undefined);
    await read('github', { apiKey: 'another-key' });
    bench.services.github.review.push(...asked);
    await bench.sync.syncNow(true);
    expect(statusOf('Pull request 1')).toEqual(['open']);
  });

  it.each(['while it was connected', 'over a disconnect'])('and opens at once when the item of a snoozed card was gone and came back, %s', async (when) => {
    bench = await accountsBench();
    bench.services.fill();
    await read('github');
    await change('Pull request 1', { status: 'snoozed', snoozedUntil: inAnHour() });
    if (when === 'over a disconnect') {
      await bench.disconnect('github');
      await bench.tick();
      const asked = bench.services.github.review.splice(0);
      await read('github');
      bench.services.github.review.push(...asked);
      await bench.sync.syncNow(true);
    } else await goneAndBack('github');
    expect(statusOf('Pull request 1')).toEqual(['open']);
  });

  it('also when a GitLab to-do without a link was closed under the ID an earlier version gave it', async () => {
    bench = await accountsBench();
    const old = (externalId: string, title: string, url: string | null = null) => bench.store.upsertCard({ ...linkedItemCard(
      { connectorId: 'gitlab', externalId, reason: 'Assigned', title, where: null, url, from: null, updatedAt: null }, 'work', new Date().toISOString()
    ), title: `Assigned: ${title}` }).card.id;
    const comment = `Please look at this again. ${'It still fails on the second run. '.repeat(20)}`.trim();
    for (const id of [
      old('todo-1', 'To-do 1'), old('todo-2', 'Something else'), old('todo-3', 'To-do 3', 'https://git.southwind.example/a/-/issues/3'), old('todo-4', comment),
    ]) bench.store.updateCardStatus(id, 'done');
    bench.services.gitlab.todos.push(
      ...[1, 2, 3].map((n) => make.gitlabTodo(n, { target_url: null })), make.gitlabTodo(4, { target_url: null, target: null, body: comment }),
    );
    await read('gitlab');
    // The second had another title and the third a link, so those two are other to-dos.
    expect([statusOf('To-do 1'), statusOf('To-do 2'), statusOf('To-do 3').sort(), statusOf('Please look at this again')])
      .toEqual([['done'], ['open'], ['done', 'open'], ['done']]);
  });
});

describe('a change to a tracker item', () => {
  it.each([
    ['linear', 'linear:linear-issue-1', { apiKey: 'key-of-lee' }],
    ['plane', 'plane:project-1:plane-issue-1', { apiKey: 'key-of-lee' }],
  ] as const)('goes out only with the %s account the item was read with', async (id, item, other) => {
    bench = await accountsBench();
    bench.services.fill();
    await read(id);
    const changes = () => bench.services.services[id].requests.filter((req) => req.method === 'PATCH' || req.body.includes('issueUpdate'));
    // The other account can be connected and not read, so the screen still shows what the first one read.
    bench.services.services[id].instead = (req) => {
      const connects = req.body.includes('viewer { name email }') || (req.url.pathname.endsWith('/projects/') && !req.url.search);
      return connects ? undefined : { status: 503, body: null };
    };
    await bench.connect(id, other);
    await bench.sync.syncNow(true);
    for (const payload of [{ close: true }, { dueDate: '2999-01-01' }]) {
      const res = await bench.app.inject({ method: 'POST', url: `/api/trackers/${encodeURIComponent(item)}/mutate`, payload });
      expect([res.statusCode, res.json().error]).toEqual([409, expect.stringContaining('was read with a different')]);
    }
    expect(changes()).toEqual([]);
  });
});
