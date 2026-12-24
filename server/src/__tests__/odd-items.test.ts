import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountsBench, type AccountsBench } from './fakes/bench.js';
import { make, type FakeReply, type FakeRequest, type ServiceId } from './fakes/services.js';

/**
 * One item, page or project that cannot be read costs no other its place, and nothing counts as done
 * because it could not be read. Every outside service is made up.
 */

type Row = Record<string, unknown>;

let bench: AccountsBench;
afterEach(async () => {
  await bench?.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const numbered = <T>(from: number, to: number, one: (n: number) => T) => Array.from({ length: to - from + 1 }, (_, i) => one(from + i));
const numbersIn = (titles: string[]) =>
  titles.flatMap((title) => / (\d+)$/.exec(title)?.[1] ?? []).map(Number).sort((a, b) => a - b);
/** The numbers of the items on open cards. Every made-up title ends with one. */
const cards = () => numbersIn(bench.openCards());
const signIns = () => bench.openCards().filter((title) => /^Connect .+ again$/.test(title));
const summary = (id: string) => bench.health(id)?.summary;
/** What the tool's own row says in setup and Settings. */
async function line(id: ServiceId): Promise<string> {
  const res = await bench.app.inject({ method: 'GET', url: '/api/connectors/setup' });
  return res.json().services.find((one: { id: string }) => one.id === id).intake.line;
}
/** Answers in place of a service for the requests that `when` picks. */
function answers(id: ServiceId, when: (req: FakeRequest) => boolean, reply: FakeReply) {
  bench.services.services[id].instead = (req) => (when(req) ? reply : undefined);
}
const asBefore = (id: ServiceId) => { bench.services.services[id].instead = undefined; };
/** Reads every tool again each eight minutes, until `minutes` have passed. */
async function readsFor(minutes: number) {
  for (let gone = 8; gone <= minutes; gone += 8) await readsIn(8);
}
async function readsIn(minutes: number) {
  vi.setSystemTime(Date.now() + minutes * 60_000);
  await bench.tick();
}
async function connected(id: ServiceId) {
  await bench.connect(id);
  await bench.tick();
}

const WHOLE = 'Dusk could not read the whole list, so more may wait.';

/** The services whose items become cards, each with an item that lacks what a card needs, and one that does not say which it is. */
const LISTS = [
  {
    id: 'github', word: 'item', item: make.githubPull, odd: { title: null }, nameless: { html_url: undefined },
    put: (rows: Row[]) => { bench.services.github.review = rows; },
  },
  {
    id: 'gitlab', word: 'to-do', item: make.gitlabTodo, odd: { target: null, body: null }, nameless: { id: null },
    put: (rows: Row[]) => { bench.services.gitlab.todos = rows; },
  },
  {
    id: 'jira', word: 'ticket', item: make.jiraIssue, odd: { fields: null }, nameless: { key: 7 },
    put: (rows: Row[]) => { bench.services.jira.issues = rows; },
  },
] as const;
const laterPage = ({ url }: FakeRequest) => Number(url.searchParams.get('page') ?? 1) > 1 || url.searchParams.has('nextPageToken');

describe.each(LISTS)('the cards of $id', ({ id, word, item, odd, nameless, put }) => {
  it('keep one whose item came without what a card needs, and take in every other item', async () => {
    bench = await accountsBench();
    put([item(1), item(2), item(3)]);
    await connected(id);
    expect(cards()).toEqual([1, 2, 3]);
    put([item(1), item(2, odd), item(4)]);
    await bench.tick();
    expect(cards()).toEqual([1, 2, 4]);
    expect(bench.health(`linked:${id}`)).toMatchObject({ state: 'degraded', summary: `2 items need you. 1 ${word} could not be read.` });
    expect(await line(id)).toMatch(new RegExp(`^3 .+\\. 1 ${word} could not be read\\.$`));
    // Its next good answer brings it back in line, and one that is done there closes.
    put([item(2), item(4)]);
    await bench.tick();
    expect(cards()).toEqual([2, 4]);
    expect(bench.health(`linked:${id}`)).toMatchObject({ state: 'ok', summary: '2 items need you.' });
  });

  it('all stay while an item does not say which one it is, for fifteen minutes at most', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    bench = await accountsBench();
    put([item(1), item(2)]);
    await connected(id);
    put([item(1, nameless)]);
    await bench.tick();
    expect(cards()).toEqual([1, 2]);
    expect(summary(`linked:${id}`)).toBe(`0 items need you. 1 ${word} could not be read.`);
    put([item(1)]);
    await bench.tick();
    expect(cards()).toEqual([1]);
    // Another one is done meanwhile, and the odd one never leaves the list.
    put([item(2), item(3)]);
    await bench.tick();
    put([item(3), item(1, nameless)]);
    await readsFor(8);
    expect(cards()).toEqual([2, 3]);
    await readsFor(16);
    expect(cards()).toEqual([3]);
  });

  it('come from the pages that were read when a later one fails, and none closes', async () => {
    bench = await accountsBench();
    put(numbered(1, 150, item));
    answers(id, laterPage, { status: 500 });
    await connected(id);
    expect(cards()).toEqual(numbered(1, 30, (n) => n));
    expect(summary(`linked:${id}`)).toBe(`100 items need you. ${WHOLE}`);
    expect(await line(id)).toMatch(new RegExp(`^At least 30 .+\\. ${WHOLE}$`));
    put(numbered(2, 150, item));
    await bench.tick();
    expect(cards()).toContain(1);
    asBefore(id);
    await bench.tick();
    expect(cards()).not.toContain(1);
    expect(bench.health(`linked:${id}`)).toMatchObject({ state: 'ok', summary: '149 items need you.' });
  });

  it('wait for a new sign-in when a later page refuses this one', async () => {
    bench = await accountsBench();
    put(numbered(1, 150, item));
    answers(id, laterPage, { status: 401 });
    await connected(id);
    expect(signIns()).toHaveLength(1);
  });
});

describe('a list that is read in parts', () => {
  it('shows the review requests while the search for assigned work fails, and closes nothing', async () => {
    bench = await accountsBench();
    bench.services.github.review = [make.githubPull(1)];
    bench.services.github.assigned = [make.githubPull(2)];
    await connected('github');
    bench.services.github.review.push(make.githubPull(3));
    answers('github', ({ url }) => !url.searchParams.get('q')?.includes('review-requested'), { status: 502 });
    await bench.tick();
    expect(cards()).toEqual([1, 2, 3]);
    expect(summary('linked:github')).toBe(`2 items need you. ${WHOLE}`);
  });

  it('closes no GitLab card that slipped onto a page already read', async () => {
    bench = await accountsBench();
    bench.services.gitlab.todos = [make.gitlabTodo(101)];
    await connected('gitlab');
    bench.services.gitlab.todos = numbered(1, 101, (n) => make.gitlabTodo(n));
    // One of the first page is done between the two requests, so number 101 moves up onto that page.
    bench.services.services.gitlab.instead = (req) => {
      if (laterPage(req)) bench.services.gitlab.todos = bench.services.gitlab.todos.slice(1);
      return undefined;
    };
    await bench.tick();
    expect(cards()).toContain(101);
  });

  it('longer than what is read holds the card of a finished to-do for fifteen minutes, and opens none the person closed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    bench = await accountsBench();
    const todos = numbered(1, 350, (n) => make.gitlabTodo(n));
    bench.services.gitlab.todos = todos;
    await connected('gitlab');
    const closed = bench.store.listCards('open').find(({ title }) => title.endsWith(' 2'))!;
    bench.store.updateCardStatus(closed.id, 'done', { resolutionNote: null });
    bench.services.gitlab.todos = todos.slice(2);
    await bench.tick();
    expect(cards()).toContain(1);
    await readsFor(16);
    expect(cards()).toEqual(numbered(3, 32, (n) => n));
    bench.services.gitlab.todos = todos;
    await bench.tick();
    expect(cards()).toContain(1);
    expect(cards()).not.toContain(2);
  });

  it('hands over what it has when its time is up', async () => {
    bench = await accountsBench({ linkedAccounts: { limitMs: 400 } });
    bench.services.gitlab.todos = numbered(1, 150, (n) => make.gitlabTodo(n));
    bench.services.services.gitlab.instead = (req) => (laterPage(req) ? new Promise(() => {}) : undefined);
    await connected('gitlab');
    expect(cards()).toHaveLength(30);
    expect(summary('linked:gitlab')).toBe(`100 items need you. ${WHOLE}`);
  });
});

/** The numbers of the stored tracker items. */
const stored = () => numbersIn(bench.store.listTrackerItems().map(({ title }) => title));

describe('the issues of Linear', () => {
  const put = (rows: unknown[]) => { bench.services.linear.mine = rows; };
  const issue = make.linearIssue;
  const nextPage = ({ body }: FakeRequest) => body.includes('CommandInboxMyIssuesPage');

  it.each<[string, Row]>([
    ['team', { team: 'NOR' }], ['project', { project: { id: 5, name: 'Shop' } }], ['person', { assignee: { name: 'Dana Reyes' } }],
    ['state', { state: null }], ['day', { dueDate: 20200101 }], ['last change', { updatedAt: undefined }],
  ])('keep the row of one whose %s cannot be read, and take in every other one', async (_what, odd) => {
    bench = await accountsBench();
    put([issue(1), issue(2), issue(3)]);
    await connected('linear');
    put([issue(1), issue(2, odd), issue(4)]);
    await bench.tick();
    expect(stored()).toEqual([1, 2, 4]);
    expect(bench.health('connector:linear')).toMatchObject({ state: 'degraded', summary: expect.stringContaining('partial') });
    expect(await line('linear')).toBe('3 open issues are assigned to you, 3 are due. 1 open issue could not be read.');
    expect(signIns()).toEqual([]);
  });

  it('go when they are finished, and one that is a duplicate is', async () => {
    bench = await accountsBench();
    const all = (type: string) => [issue(1), ...['completed', 'canceled', 'duplicate'].map((kind, i) => issue(i + 2, { state: { name: 'State', type: type || kind } }))];
    put(all('started'));
    await connected('linear');
    expect(stored()).toEqual([1, 2, 3, 4]);
    put(all(''));
    await bench.tick();
    expect(stored()).toEqual([1]);
  });

  it('come from the pages that were read when a later one fails, and none goes', async () => {
    bench = await accountsBench();
    put(numbered(1, 150, issue));
    await connected('linear');
    expect(stored()).toHaveLength(150);
    put([issue(151), ...numbered(2, 150, issue)]);
    answers('linear', nextPage, { status: 500 });
    await bench.tick();
    expect(stored()).toEqual(numbered(1, 151, (n) => n));
    expect(await line('linear')).toBe(`151 open issues are assigned to you, 151 are due. ${WHOLE}`);
    asBefore('linear');
    await bench.tick();
    expect(stored()).toEqual(numbered(2, 151, (n) => n));
    expect(bench.health('connector:linear')).toMatchObject({ state: 'ok' });
  });

  it('stay in a part that cannot be read right after the key was replaced', async () => {
    bench = await accountsBench();
    put(numbered(1, 150, issue));
    await connected('linear');
    answers('linear', nextPage, { status: 500 });
    await bench.connect('linear', { apiKey: 'key-linear-2' });
    await bench.tick();
    expect(stored()).toHaveLength(150);
  });

  it('come also when Linear itself could not say all of one, which keeps its row', async () => {
    bench = await accountsBench();
    put([issue(1), issue(2)]);
    await connected('linear');
    // Without its project the issue could go to a workspace it does not belong to.
    put([issue(3), issue(2, { title: 'Moved 9', project: null })]);
    const gap = (path: unknown[]) => {
      bench.services.services.linear.instead = (req) => {
        const { body } = bench.services.answer(req) as { body: Row };
        return { body: { ...body, errors: [{ message: 'Entity not found: Project', path }] } };
      };
    };
    gap(['myIssues', 'nodes', 1, 'project']);
    await bench.tick();
    expect(stored()).toEqual([2, 3]);
    expect(await line('linear')).toBe('2 open issues are assigned to you, 2 are due. 1 open issue could not be read.');
    // Without a name it is still known whose it is.
    put([issue(5, { assignee: { id: 'linear-me', name: null } })]);
    gap(['myIssues', 'nodes', 0, 'assignee', 'name']);
    await bench.tick();
    expect(bench.store.listTrackerItems().map(({ issueKey, assigneeName, ownerBucket }) => [issueKey, assigneeName, ownerBucket])).toEqual([['NOR-5', 'Member', 'me']]);
    // An error about the whole answer leaves nothing to count on.
    put([issue(4)]);
    gap(['myIssues']);
    await bench.tick();
    expect(stored()).toEqual([5]);
    expect(await line('linear')).toBe('Dusk could not read Linear just now. It tries again by itself.');
  });

  it('are the first thousand of a longer list', async () => {
    bench = await accountsBench();
    put(numbered(1, 1050, issue));
    await connected('linear');
    expect(stored()).toEqual(numbered(1, 1000, (n) => n));
    expect(await line('linear')).toContain(WHOLE);
  });

  it('come also when the list of the whole team cannot be read', async () => {
    bench = await accountsBench();
    put([issue(1)]);
    bench.services.services.linear.instead = (req) => {
      const reply = bench.services.answer(req) as { body: { data: Row } };
      return { body: { data: { ...reply.body.data, teamIssues: { nodes: null } } } };
    };
    await connected('linear');
    expect(stored()).toEqual([1]);
    expect(await line('linear')).toContain(WHOLE);
  });

  it('wait for a new sign-in when a later page refuses this one', async () => {
    bench = await accountsBench();
    put(numbered(1, 150, issue));
    answers('linear', nextPage, { status: 401 });
    await connected('linear');
    expect(signIns()).toHaveLength(1);
  });
});

describe('the work items of Plane', () => {
  const issue = make.planeIssue;
  const inProject = (n: number, list = 'issues') => ({ url }: FakeRequest) => url.pathname.endsWith(`/projects/project-${n}/${list}/`);
  const put = (...projects: unknown[][]) => {
    bench.services.plane.projects = projects.map((issues, i) => make.planeProject(i + 1, issues as Row[]));
  };

  it.each<[string, Row]>([
    ['name', { name: null }], ['number', { sequence_id: null }], ['day', { target_date: 20200101 }],
    ['people', { assignees: 'plane-me' }], ['person', { assignees: [{ display_name: 'Dana Reyes' }] }], ['state', { state: 5 }],
  ])('keep the row of one whose %s cannot be read, and take in every other one', async (_what, odd) => {
    bench = await accountsBench();
    put([issue(1), issue(2), issue(3)]);
    await connected('plane');
    put([issue(1), issue(2, odd), issue(4)]);
    await bench.tick();
    expect(stored()).toEqual([1, 2, 4]);
    expect(bench.health('connector:plane')).toMatchObject({ state: 'degraded', summary: expect.stringContaining('partial') });
    expect(await line('plane')).toBe('3 open issues are assigned to you, 3 are due. 1 open issue could not be read.');
  });

  it('come from every project but the one that fails, whose rows stay', async () => {
    bench = await accountsBench();
    put([issue(1)], [issue(2)]);
    await connected('plane');
    put([issue(3)], [issue(4)]);
    answers('plane', inProject(2), { status: 500 });
    await bench.tick();
    expect(stored()).toEqual([2, 3]);
    expect(bench.health('connector:plane')).toMatchObject({ state: 'degraded', summary: expect.stringContaining('P2') });
    expect(await line('plane')).toBe('2 open issues are assigned to you, 2 are due. Dusk could not read all of Project 2.');
    asBefore('plane');
    await bench.tick();
    expect(stored()).toEqual([3, 4]);
  });

  it('come also when half an answer is all that one project sends', async () => {
    bench = await accountsBench();
    put([issue(1)], [issue(2)]);
    bench.services.services.plane.instead = (req) => (inProject(2)(req) ? { ...bench.services.answer(req), half: true } : undefined);
    await connected('plane');
    expect(stored()).toEqual([1]);
    expect(await line('plane')).toContain('Dusk could not read all of Project 2.');
  });

  it('come from the pages of a long project that were read, and only what was not read stays as it was', async () => {
    bench = await accountsBench();
    put(numbered(1, 150, issue));
    await connected('plane');
    const done = { state: 'state-done' };
    put([issue(1, done), ...numbered(2, 149, issue), issue(150, done)]);
    answers('plane', ({ url }) => url.pathname.endsWith('/issues/') && url.searchParams.has('cursor'), { status: 500 });
    await bench.tick();
    expect(stored()).toEqual(numbered(2, 150, (n) => n));
    asBefore('plane');
    await bench.tick();
    expect(stored()).toEqual(numbered(2, 149, (n) => n));
  });

  it('leave out a project the person is not in, and ask for no new sign-in', async () => {
    bench = await accountsBench();
    put([issue(1)], [issue(2)], [issue(3)]);
    await connected('plane');
    bench.services.plane.projects[1].is_member = false;
    // An older server does not say so in its list. It only refuses.
    answers('plane', ({ url }) => url.pathname.includes('/projects/project-3/'), { status: 403 });
    await bench.tick();
    expect(stored()).toEqual([1]);
    expect(bench.health('connector:plane')).toMatchObject({ state: 'ok' });
    expect(signIns()).toEqual([]);
  });

  it('stay as they were in a project of the person that refuses, and its row says which', async () => {
    bench = await accountsBench();
    put([issue(1)], [issue(2)]);
    await connected('plane');
    bench.services.plane.projects[1].is_member = true;
    answers('plane', inProject(2, 'states'), { status: 403 });
    await bench.tick();
    expect(stored()).toEqual([1, 2]);
    expect(await line('plane')).toContain('Dusk could not read all of Project 2.');
    expect(signIns()).toEqual([]);
  });

  it('stay in a project that cannot be read right after the key was replaced', async () => {
    bench = await accountsBench();
    put([issue(1)], [issue(2)]);
    await connected('plane');
    answers('plane', inProject(2), { status: 500 });
    await bench.connect('plane', { apiKey: 'key-plane-2' });
    await bench.tick();
    expect(stored()).toEqual([1, 2]);
  });

  it('wait for a new sign-in when the key is refused in the middle', async () => {
    bench = await accountsBench();
    put([issue(1)], [issue(2)]);
    answers('plane', inProject(2, 'states'), { status: 401 });
    await connected('plane');
    expect(signIns()).toHaveLength(1);
  });

  it('stay as they were in every project left once Plane asks for a pause, and no more is asked', async () => {
    bench = await accountsBench();
    put([issue(1)], [issue(2)], [issue(3)]);
    await connected('plane');
    put([issue(4)], [issue(5)], [issue(6)]);
    answers('plane', inProject(2), { status: 429, headers: { 'retry-after': '600' } });
    const before = bench.services.services.plane.requests.length;
    await bench.tick();
    expect(stored()).toEqual([2, 3, 4]);
    expect(bench.services.services.plane.requests.slice(before).filter(({ url }) => url.pathname.includes('project-3'))).toEqual([]);
    expect(await line('plane')).toContain('Dusk could not read all of Project 2 and Project 3.');
  });

  it('come also for a guest, who may not see the members', async () => {
    bench = await accountsBench();
    put([issue(1), issue(2, { assignees: ['plane-2'] })]);
    const members = ({ url }: FakeRequest) => url.pathname.endsWith('/members/');
    answers('plane', members, { status: 403 });
    await connected('plane');
    expect(stored()).toEqual([1, 2]);
    expect(await line('plane')).toBe('1 open issue is assigned to you, 1 is due');
    // Once Plane does not say whose key it is, a guest cannot be told from a refused key.
    bench.services.services.plane.instead = (req) =>
      (members(req) ? { status: 403 } : req.url.pathname.endsWith('/users/me/') ? { status: 500 } : undefined);
    await bench.tick();
    expect(stored()).toEqual([1, 2]);
    expect(await line('plane')).toBe('Dusk could not read Plane just now. It tries again by itself.');
    expect(signIns()).toEqual([]);
  });

  it('beyond the first thousand of a project stay for fifteen minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    bench = await accountsBench();
    const done = numbered(2, 1000, (n) => issue(n, { state: 'state-done' }));
    // Plane lists the newest first, and the finished ones too.
    put([...done, issue(1)]);
    await connected('plane');
    expect(stored()).toEqual([1]);
    put([issue(1002), issue(1001), ...done, issue(1)]);
    await readsIn(1);
    expect(stored()).toEqual([1, 1001, 1002]);
    expect(await line('plane')).toBe(`3 open issues are assigned to you, 3 are due. ${WHOLE}`);
    // One that Plane still lists, and as finished, needs no time.
    put([issue(1002, { state: 'state-done' }), issue(1001), ...done, issue(1)]);
    await readsIn(1);
    expect(stored()).toEqual([1, 1001]);
    await readsFor(16);
    expect(stored()).toEqual([1001]);
  });

  it('come also when one project or one member in a list cannot be read', async () => {
    bench = await accountsBench();
    put([issue(1)], [issue(2)]);
    await connected('plane');
    bench.services.plane.members.push(null, { id: 7 }, 'Lee Park');
    bench.services.plane.projects[1].name = null as unknown as string;
    bench.services.plane.projects.push(null as never);
    put([issue(3)]);
    bench.services.plane.projects.push({ ...make.planeProject(2, [issue(4)]), name: null as unknown as string });
    await bench.tick();
    expect(stored()).toEqual([2, 3]);
    expect(bench.health('connector:plane')).toMatchObject({ state: 'degraded' });
  });

  it.each(['states', 'issues'])('count as not read when every project refuses its %s, which is no reason to ask for a new sign-in', async (list) => {
    bench = await accountsBench();
    put([issue(1)], [issue(2)]);
    await connected('plane');
    answers('plane', ({ url }) => url.pathname.endsWith(`/${list}/`), { status: 403 });
    await bench.tick();
    expect(stored()).toEqual([1, 2]);
    expect(await line('plane')).toBe('Dusk could not read Plane just now. It tries again by itself.');
    expect(signIns()).toEqual([]);
  });
});

describe('the mail', () => {
  it('of every other Missive conversation comes when one cannot be read, and that one keeps its card', async () => {
    bench = await accountsBench();
    const talk = make.missiveConversation;
    bench.services.missive.conversations = [talk(1), talk(2), talk(3), talk(4)];
    await connected('missive');
    expect(cards()).toEqual([1, 2, 3, 4]);
    const { message } = talk(3);
    bench.services.missive.conversations = [
      talk(1, { id: null }), talk(2), talk(3, { message: { ...message, delivered_at: 1e20 } }), talk(4), talk(5), talk(6),
    ];
    bench.services.services.missive.instead = ({ url }) => {
      if (url.pathname.includes('/conv-4/')) return { status: 500 };
      // The one that came without its ID is there when it is asked for by it.
      return url.pathname.endsWith('/conversations/conv-1') ? { body: { conversations: [{ ...talk(1), users: [] }] } } : undefined;
    };
    await bench.tick();
    // Nobody can say whether the first one is among those that did not come, so all of them stay.
    expect(cards()).toEqual([1, 2, 3, 4, 5, 6]);
    expect(summary('linked:missive')).toBe('3 items need you. 3 conversations could not be read.');
    asBefore('missive');
    bench.services.missive.conversations = [talk(5)];
    await bench.tick();
    expect(cards()).toEqual([5]);
  });

  it('is no fault of Missive when the one conversation there came in an odd shape', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    bench = await accountsBench();
    const talk = make.missiveConversation(1);
    bench.services.missive.conversations = [{ ...talk, message: { ...talk.message, reply_to_fields: [{ address: 'the shop' }] } }];
    await connected('missive');
    await readsFor(24);
    expect(bench.openCards()).toEqual([]);
    expect(bench.health('linked:missive')).toMatchObject({ state: 'degraded', summary: '0 items need you. 1 conversation could not be read.' });
  });

  it('is asked for no more once Missive asks for a pause', async () => {
    bench = await accountsBench();
    const talk = make.missiveConversation;
    bench.services.missive.conversations = [talk(1), talk(2)];
    await connected('missive');
    bench.services.missive.conversations = [talk(2), ...numbered(3, 9, (n) => talk(n))];
    const { requests } = bench.services.services.missive;
    const before = requests.length;
    answers('missive', ({ url }) => url.pathname.includes('/conv-5/'), { status: 429, headers: { 'retry-after': '30' } });
    await bench.tick();
    expect(cards()).toEqual(expect.arrayContaining([1, 2, 3, 4]));
    const asked = requests.slice(before).map(({ url }) => url.pathname.replace('/v1/', ''));
    expect(asked).not.toContain('users');
    expect(asked).not.toContain('conversations/conv-9/messages');
  });

  it('that a teammate answered in Missive counts as answered, not as odd', async () => {
    bench = await accountsBench();
    const talk = make.missiveConversation(1);
    bench.services.missive.conversations = [talk];
    await connected('missive');
    expect(cards()).toEqual([1]);
    bench.services.missive.conversations = [{ ...talk, message: { ...talk.message, author: { id: 'missive-2', name: 'Lee Park' } } }];
    await bench.tick();
    expect(cards()).toEqual([]);
    expect(bench.health('linked:missive')).toMatchObject({ state: 'ok', summary: '0 items need you.' });
  });

  it('that Outlook sends in an odd shape is counted, unless it was read already', async () => {
    bench = await accountsBench();
    const mail = make.outlookMessage;
    bench.services.outlook.messages = [mail(1), mail(2), mail(3, { isRead: true, from: 'nobody' }), mail(4, { receivedDateTime: 'yesterday' })];
    await connected('outlook-zoho');
    expect(cards()).toEqual([1, 2]);
    expect(summary('linked:outlook-zoho')).toBe('2 items need you. 1 email could not be read.');
  });

  it('that names an address for the answer nobody can write to is counted, and never answered to its sender', async () => {
    bench = await accountsBench();
    const { message } = make.missiveConversation(1);
    const from = { address: 'website@shop.example' };
    bench.services.missive.conversations = [
      make.missiveConversation(1, { message: { ...message, from_field: from, reply_to_fields: [{ address: 'the shop' }] } }),
      make.missiveConversation(2, { message: { ...message, id: 'msg-2', subject: 'Question 2', from_field: from, reply_to_fields: [{ address: 'tom&ann@shop.example' }] } }),
    ];
    bench.services.outlook.messages = [
      make.outlookMessage(3, { from: { emailAddress: from }, replyTo: [{ emailAddress: { address: 'the shop' } }] }),
      make.outlookMessage(4, { from: { emailAddress: from }, replyTo: [{ emailAddress: { address: 'lee@shop.xn--p1ai' } }] }),
      make.outlookMessage(5, { from: { emailAddress: { address: 'm&s@shop.example' } }, replyTo: [{ emailAddress: { name: 'Shop' } }] }),
    ];
    await connected('missive');
    await connected('outlook-zoho');
    const answersTo = (id: string) => bench.store.listWaitingLinkedComms(id).map((item) => item.linkedReply?.recipient).sort();
    expect(answersTo('missive')).toEqual(['tom&ann@shop.example']);
    expect(answersTo('outlook-zoho')).toEqual(['lee@shop.xn--p1ai', 'm&s@shop.example']);
    expect(summary('linked:missive')).toBe('1 item needs you. 1 conversation could not be read.');
    expect(summary('linked:outlook-zoho')).toBe('2 items need you. 1 email could not be read.');
  });

  it('that comes without its text keeps its card, and one that has none asks nothing', async () => {
    bench = await accountsBench();
    const mail = make.outlookMessage;
    bench.services.outlook.messages = [mail(1)];
    await connected('outlook-zoho');
    bench.services.outlook.messages = [mail(1, { bodyPreview: null }), mail(2, { subject: 'Accepted: Lunch 2', bodyPreview: '' })];
    await bench.tick();
    expect(cards()).toEqual([1]);
    expect(summary('linked:outlook-zoho')).toBe('0 items need you. 1 email could not be read.');
  });

  it('that left the inbox closes its card, also while another conversation cannot be read', async () => {
    bench = await accountsBench();
    const talk = make.missiveConversation;
    bench.services.missive.conversations = [talk(1), talk(2)];
    await connected('missive');
    const later = { id: 'missive-me', archived: false, closed: false, trashed: false, junked: false, snoozed: true };
    bench.services.missive.conversations = [talk(1, { users: [later] }), talk(2, { message: { ...talk(2).message, delivered_at: 1e20 } })];
    await bench.tick();
    expect(cards()).toEqual([2]);
  });

  it('that says nothing, as a picture alone, leaves what was asked before it', async () => {
    bench = await accountsBench();
    const talk = make.missiveConversation(1);
    const picture = { ...talk.message, id: 'msg-9', preview: null };
    const mail = make.outlookMessage;
    bench.services.missive.conversations = [talk];
    bench.services.outlook.messages = [mail(2)];
    await connected('missive');
    await connected('outlook-zoho');
    expect(cards()).toEqual([1, 2]);
    bench.services.missive.conversations = [{ ...talk, messages_count: 2, message: picture, earlier: [talk.message] }];
    bench.services.outlook.messages = [mail(9, { conversationId: 'thread-2', bodyPreview: '' }), mail(2)];
    await bench.tick();
    expect(cards()).toEqual([1, 2]);
    expect(['missive', 'outlook-zoho'].map((id) => bench.health(`linked:${id}`)?.state)).toEqual(['ok', 'ok']);
    // Answered or read at its service before the picture came, it waits no longer.
    const answer = { ...talk.message, id: 'msg-8', author: { id: 'missive-me', name: 'Dana Reyes' } };
    bench.services.missive.conversations = [{ ...talk, messages_count: 3, message: picture, earlier: [answer, talk.message] }];
    bench.services.outlook.messages = [bench.services.outlook.messages[0], mail(2, { isRead: true })];
    await bench.tick();
    expect(cards()).toEqual([]);
  });

  it('that is the newest of its conversation and came in an odd shape keeps the card of that conversation', async () => {
    bench = await accountsBench();
    const older = make.outlookMessage(1, { conversationId: 'thread-2' });
    bench.services.outlook.messages = [make.outlookMessage(2), older];
    await connected('outlook-zoho');
    expect(cards()).toEqual([2]);
    bench.services.outlook.messages = [make.outlookMessage(2, { receivedDateTime: null }), older];
    await bench.tick();
    expect(cards()).toEqual([2]);
    expect(summary('linked:outlook-zoho')).toBe('0 items need you. 1 email could not be read.');
    bench.services.outlook.messages = [make.outlookMessage(2, { isRead: true, receivedDateTime: null }), older];
    await bench.tick();
    expect(cards()).toEqual([]);
    expect(bench.health('linked:outlook-zoho')).toMatchObject({ state: 'ok' });
  });

  it('that nobody can answer waits for nobody, and a subject in two lines is no reason to leave one out', async () => {
    bench = await accountsBench();
    const { message } = make.missiveConversation(1);
    bench.services.missive.conversations = [
      make.missiveConversation(1, { message: { ...message, from_field: { address: 'MAILER-DAEMON' } } }),
      make.missiveConversation(2, { message: { ...message, id: 'msg-2', subject: `${'A long question '.repeat(20)}\r\n about 2` } }),
    ];
    bench.services.outlook.messages = [make.outlookMessage(3, { from: { emailAddress: { address: 'system' } } }), make.outlookMessage(4, { subject: 'Two\nlines 4' })];
    await connected('missive');
    await connected('outlook-zoho');
    expect(bench.openCards().map((title) => title.slice(0, 22)).sort()).toEqual(['Reply: A long question', 'Reply: Two lines 4']);
    expect(bench.health('linked:missive')).toMatchObject({ state: 'ok', summary: '1 item needs you.' });
    expect(bench.health('linked:outlook-zoho')).toMatchObject({ state: 'ok', summary: '1 item needs you.' });
  });
});
