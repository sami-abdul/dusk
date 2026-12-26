import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clients, Talks } from '../../__tests__/made-up-talk.js';
import { apart, NOW, row, thread } from '../../__tests__/made-up-work.js';
import { BuildMatches, buildQuestion, readBuildAnswer, type BuildNames } from './build-matches.js';
import { DAY } from './facts.js';
import type { Sorter } from './planning.js';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); });
afterEach(() => { vi.useRealTimers(); });

function names(): BuildNames {
  return {
    tasks: [{ id: 'secret-task', title: 'ENG-15 Birthday cards', module: 'secret-module' }],
    modules: [{ id: 'secret-module' }],
    builds: [{ id: 'secret-build', title: 'Send birthday cards', thread: 'Cards https://example.com', open: true }],
  };
}

function picked(questions: string[]): Sorter {
  return {
    picked: () => 'chosen', refusal: () => null, isPicked: () => true, byItself: () => true,
    asking: ({ isCurrent, onAsk, retry }) => async (question, _schema, validator) => {
      expect(retry).toBe(false);
      expect(isCurrent()).toBe(true);
      questions.push(question);
      onAsk('chosen');
      const { builds, tasks } = JSON.parse(question.split('\n').at(-1)!);
      const target = tasks.find(([, title]: string[]) => title.includes('birthday'))?.[0] ?? 'T1';
      return { ok: true, plan: 'chosen', data: validator.parse({ matches: builds.map(([build]: string[]) => ({ build, target })) }) };
    },
  };
}

it('asks with local references and accepts only one answer for each build in the question', () => {
  const q = buildQuestion(names());
  expect(q.question).not.toMatch(/secret|ENG-15|example.com/);
  expect(q.question).toContain('Birthday cards');
  const entry = { build: 'B1', target: 'T1' };
  for (const [target, got] of [['T1', { task: 'secret-task' }], ['M1', { module: 'secret-module' }], ['', null]] as const)
    expect(readBuildAnswer(q, { matches: [{ ...entry, target }] })?.get('secret-build')).toEqual(got);
  for (const matches of [[], [entry, entry], [{ build: 'B2', target: '' }], [{ ...entry, target: 'T2' }], [null]])
    expect(readBuildAnswer(q, { matches })).toBeNull();
});

function rig(count = 1) {
  const questions: string[] = [];
  const sorter = picked(questions);
  const stored = new Map<string, string>();
  const store = { getMeta: (k: string) => stored.get(k) ?? null, setMeta: (k: string, v: string) => stored.set(k, v) };
  const panels = Array.from({ length: count }, (_, i) => {
    const data = names();
    data.builds[0].title += ' ' + i;
    return { id: String(i), group: 'shop', names: () => data };
  });
  const start = () => new BuildMatches(store, sorter, () => panels, vi.fn(), vi.fn());
  return { start, questions, sorter, first: panels[0].names() };
}

it('respects off, remembers a question across restart and asks again only for a rename or new work after a day', async () => {
  const { start, first, questions, sorter } = rig();
  sorter.byItself = () => false;
  await start().run();
  expect(questions).toHaveLength(0);
  sorter.byItself = () => true;
  await start().run();
  first.tasks.push({ id: 'next', title: 'Christmas cards', module: null });
  await start().run();
  expect(questions).toHaveLength(1);
  vi.setSystemTime(NOW + DAY);
  await start().run();
  expect(questions).toHaveLength(2);
  first.builds[0].open = false;
  first.tasks.push({ id: 'last', title: 'Shipping', module: null });
  vi.setSystemTime(NOW + 2 * DAY);
  await start().run();
  expect(questions).toHaveLength(2);
  first.builds[0].title = 'New name';
  await start().run();
  expect(questions).toHaveLength(3);
});

const HOUR = DAY / 24;
it('retries failed and unreadable questions after a growing pause, even for merged pulls', async () => {
  const { start, first, sorter, questions } = rig();
  first.builds[0].open = false;
  const success = sorter.asking;
  sorter.asking = ({ onAsk }) => async (text, _schema, validator) => {
    onAsk('chosen');
    questions.push(text);
    if (questions.length === 2) return { ok: true, plan: 'chosen', data: validator.parse({ matches: [] }) };
    return { ok: false, reason: 'no_answer', note: 'No answer.' };
  };
  let at = NOW;
  await start().run();
  for (const hours of [1, 2, 4, 8, 16, 24, 24]) {
    const count = questions.length;
    at += hours * HOUR;
    vi.setSystemTime(at - 1);
    await start().run();
    expect(questions).toHaveLength(count);
    vi.setSystemTime(at);
    await start().run();
    expect(questions).toHaveLength(count + 1);
  }
  sorter.asking = success;
  vi.setSystemTime(at + DAY);
  await start().run();
  expect(questions).toHaveLength(9);
  vi.setSystemTime(at + 2 * DAY);
  await start().run();
  expect(questions).toHaveLength(9);
});

it('remembers an interrupted call against the budget without treating it as a negative answer', async () => {
  const { start, first, sorter, questions } = rig(13);
  first.builds[0].open = false;
  const success = sorter.asking;
  sorter.asking = ({ onAsk }) => async (text, _schema, _validator, signal) => {
    onAsk('chosen');
    questions.push(text);
    await new Promise<void>((resolve) => signal!.addEventListener('abort', () => resolve()));
    return { ok: false, reason: 'no_answer', note: 'Stopped.' };
  };
  const interrupted = start();
  const waiting = interrupted.run();
  interrupted.stop();
  await waiting;
  sorter.asking = success;
  await start().run();
  expect(questions).toHaveLength(12);
  expect(questions.slice(1)).not.toContain(questions[0]);
  vi.setSystemTime(NOW + HOUR);
  await start().run();
  expect(questions).toHaveLength(14);
  expect(questions[12]).toBe(questions[0]);
});

it('limits all panels together to twelve questions an hour and sixty a day across restarts', async () => {
  const { start, questions } = rig(61);
  for (let hour = 0; hour < 6; hour++) {
    vi.setSystemTime(NOW + hour * DAY / 24);
    await start().run();
    expect(questions).toHaveLength(Math.min(60, (hour + 1) * 12));
  }
  vi.setSystemTime(NOW + DAY);
  await start().run();
  expect(questions).toHaveLength(61);
});

it('keeps suggestions on the panel, with no effect on holds or counts, and honours a correction and a hidden group', async () => {
  const work = clients();
  work.machines[0].threads = work.machines[0].threads.map((one) => one.id !== 'cards' ? one :
    thread('shop', 'Acme: Gift cards', { id: 'cards', pulls: [
      ['acme/shop', 230, 'Send birthday cards', 'feat/birthday', { source: 'created' }],
      ['acme/shop', 231, 'New sizes', 'feat/eng-15-sizing', { source: 'created' }],
    ] }));
  const closed = row('linear:linearProjects', 'Gift cards', 'Acme', [
    ['ENG-55', 'Recent receipt', { state: 'completed' }], ['ENG-56', 'Old design', { state: 'completed' }],
  ]).issues;
  closed[0].doneAt = new Date(NOW - DAY).toISOString();
  closed[1].doneAt = new Date(NOW - DAY * 31).toISOString();
  const all = [...work.board[0].issues, ...closed];
  const talks = await Talks.start(work, { whole: () => new Map([['linear:linearProjects:gift-cards', all]]) });
  try {
    const { found, store } = talks;
    const id = talks.workstream('Gift cards');
    const before = found.detail(id);
    const build = before.builds.find((one) => one.pull?.number === 230)!;
    expect(build.taskBy).toBeNull();
    const questions: string[] = [];
    const matches = new BuildMatches(store, picked(questions), () => found['matchPanels'](), vi.fn(), vi.fn());
    Object.assign(found, { matches, made: null });
    await matches.run();
    expect(questions).toHaveLength(1);
    expect(questions[0]).toContain('Send birthday cards');
    expect(questions[0]).toContain('Recent receipt');
    expect(questions[0]).not.toMatch(/Old design|New sizes|Invoices|Shift table|feat\//);
    const after = found.detail(id);
    expect(after.builds.find((one) => one.id === build.id)).toMatchObject({ taskBy: 'plan', task: 'ENG-14', holds: build.holds });
    expect(before.progress?.all).toBe(5);
    expect(after.progress).toEqual(before.progress);
    expect(after.stages).toEqual(before.stages);
    found.moveBuild(build.id, { task: 'ENG-12' }, id);
    expect(found.detail(id).builds.find((one) => one.id === build.id)).toMatchObject({ taskBy: 'person', task: 'ENG-12' });
    const panels = found['matchPanels']();
    found['saved'].hideGroup(before.groupId, true);
    expect(panels.find((one) => one.id === id)?.names()).toBeNull();
    matches.stop();
  } finally { talks.stop(); }
});

async function recorder(group = 'abc') {
  const work = apart();
  if (group !== 'abc') {
    work.workspaces[0].context = group;
    for (const row of work.board) if (row.workspaceId === 'abc') row.contextId = group;
  }
  work.machines[0].threads.push(thread('rec', `${group === 'abc' ? 'ABC' : group}: Recorder`, {
    id: 'rec2', pulls: [['abc-laboratories/recorder', 230, 'Record the wind', 'feat/birthday', { source: 'created' }]],
  }));
  return Talks.start(work);
}

async function questionsFor({ found, store }: Talks) {
  const questions: string[] = [];
  const matches = new BuildMatches(store, picked(questions), () => found['matchPanels'](), vi.fn(), vi.fn());
  try {
    await matches.run();
    return questions;
  } finally { matches.stop(); }
}

it.each(['abc', 'Studio projects'])('asks separately about the group kept apart as %s', async (group) => {
  const talks = await recorder(group);
  try {
    const { found } = talks;
    expect(found.work().list!.work.apart.has(group)).toBe(true);
    expect(found.answer().workstreams.find(({ name }) => name === 'Recorder')?.groupId).toBe(group);
    const questions = await questionsFor(talks);
    expect(questions).toHaveLength(2);
    const abc = questions.find((q) => q.includes('Longer recordings'));
    const globex = questions.find((q) => q.includes('Name the release'));
    expect(abc).toContain('Record the wind');
    expect(abc).toContain(`${group === 'abc' ? 'ABC' : group}: Recorder`);
    expect(abc).not.toMatch(/Name the release|Add a flag|Correct a page/);
    expect(globex).toContain('Add a flag');
    expect(globex).not.toMatch(/Longer recordings|Record the wind|Recorder/);
  } finally { talks.stop(); }
});

it.each(['hidden', 'shared', 'refiled'])('keeps titles out of other questions when the source is %s', async (kind) => {
  const talks = await recorder();
  try {
    const { found } = talks;
    if (kind === 'hidden') found.changeGroup('abc', { hidden: true });
    if (kind === 'shared') {
      found.moveTasks(['plane:REC-1'], { workstreamId: talks.workstream('Invoices') });
      const holders = found.answer().workstreams.filter(({ places }) => places.some(({ id }) => id.startsWith('plane:planeProjects:recorder')));
      expect(new Set(holders.map(({ groupId }) => groupId))).toEqual(new Set(['abc', 'globex']));
    }
    if (kind === 'refiled') {
      const place = 'repository:github.com/abc-laboratories/recorder';
      const invoices = talks.workstream('Invoices');
      found.move(place, { workstreamId: invoices });
      expect(found.detail(invoices).places.some(({ id }) => id === place)).toBe(true);
    }
    const questions = await questionsFor(talks);
    expect(questions.join(' ')).toContain('Add a flag');
    expect(questions.join(' ')).not.toMatch(/Longer recordings|Record the wind|ABC: Recorder/);
  } finally { talks.stop(); }
});
