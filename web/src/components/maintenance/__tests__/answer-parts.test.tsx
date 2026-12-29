import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { byAttr, byType, call, click, findAll, hasAttr, mount, settle, stubWindow, unmountAll } from '@/components/onboarding/__tests__/harness';
import { toast } from '@/components/liquid-glass/glass-toast';
import { ToneBadge } from '@/components/ToneBadge';
import { dropUnsent, forgetChatForTest, sayAbout, stateForTest, undoChanges } from '@/lib/maintenance-chat';
import type { MaintenanceAnswer, MaintenanceChange } from '@/lib/types';
import { Answer, Reading } from '../AnswerParts';

vi.mock('@/lib/maintenance-chat', async (original) => {
  const real = await original<typeof import('@/lib/maintenance-chat')>();
  return { ...real, sayAbout: vi.fn(real.sayAbout), undoChanges: vi.fn(async () => undefined) };
});
vi.mock('@/lib/open-in-t3', () => ({ useOpenInT3: () => (link: string | null) => ({ link: link && { href: `t3code://${link}` } }) }));

const NOW = '2026-12-24T09:00:00.000Z';
const line = (id: string, text: string, rest: Partial<MaintenanceChange> = {}): MaintenanceChange => ({ id, text, until: null, name: null, to: null, state: 'done', why: null, ...rest });
const answer = (rest: Partial<MaintenanceAnswer>): MaintenanceAnswer => ({
  from: 'agent', id: 'a1', to: 'w1', at: NOW, state: 'ready', text: '', done: [], question: null, agents: [], opens: [], ...rest,
});
const onOpen = vi.fn();
const onAskAgain = vi.fn();
const show = (rest: Partial<MaintenanceAnswer>, again: (() => void) | null = onAskAgain) => mount(() => Answer({ answer: answer(rest), onOpen, onAskAgain: again }));
/** A part of the answer, with a state of its own. */
const partOf = async (rest: Partial<MaintenanceAnswer>, name: string) => {
  const [part] = findAll((await show(rest)).view(), ({ type }) => type instanceof Function && type.name === name);
  return mount(() => (part.type as (props: object) => ReactNode)(part.props));
};
const words = (html: string) => html.replace(/<[^>]+>/g, '\n').replace(/\s*\n\s*/g, '\n').trim().split('\n');

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // A press goes out and has no answer yet
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
  stubWindow();
});
afterEach(async () => {
  await unmountAll();
  forgetChatForTest();
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('what was done', () => {
  const done = [
    line('c1', 'Merged Subscriptions into Online shop', { to: { kind: 'workstream', id: 'shop' } }),
    line('c2', 'Pinned Price list'),
    line('c3', 'Hid the card', { name: 'Newsletter for January', state: 'kept', why: 'A newer card took its place.' }),
    line('c4', 'Moved Billing to Lumen', { state: 'undone' }),
    line('c5', 'Hide Gift cards', { state: 'refused', why: 'An agent waits for you there.' }),
  ];

  it('stands line by line, with Undo only where that takes it back, and says of the others how they stand', async () => {
    const html = (await show({ done })).markup();
    expect(words(html)).toEqual([
      'Merged Subscriptions into Online shop', 'Undo', 'Pinned Price list', 'Undo', 'Hid the card: Newsletter for January', 'A newer card took its place.',
      'Moved Billing to Lumen', 'Taken back', 'Hide Gift cards', 'An agent waits for you there.', 'Not done', 'Undo both',
    ]);
    // One alone needs no second button
    expect((await show({ done: done.slice(1) })).markup()).not.toContain('data-maintenance-undo-all');
  });

  it('is taken back one by one, two at the same time too, or all together', async () => {
    const changes = await partOf({ done }, 'Changes');
    const lines = () => findAll(changes.view(), ({ props }) => props.change !== undefined).map(({ props }) => props);
    let through = () => {};
    vi.mocked(undoChanges).mockImplementationOnce(() => new Promise<void>((resolve) => { through = resolve; }));
    await call(lines()[1].onUndo);
    expect([lines().map(({ busy }) => busy), byAttr(changes.view(), 'data-maintenance-undo-all').disabled]).toEqual([[false, true, false, false, false], true]);
    await call(lines()[0].onUndo);
    // The other one is still on its way
    expect(lines().map(({ busy }) => busy)).toEqual([false, true, false, false, false]);
    await call(through);
    await click(byAttr(changes.view(), 'data-maintenance-undo-all'));
    expect(vi.mocked(undoChanges).mock.calls).toEqual([['a1', ['c2']], ['a1', ['c1']], ['a1', ['c1', 'c2']]]);
  });

  it('has the focus on its line once Undo is pressed, because the button goes away', async () => {
    const changes = await partOf({ done }, 'Changes');
    const [lineAt, focus] = [(props: Record<string, unknown>) => props.ref as { current: object }, vi.fn()];
    const [{ props, type }] = findAll(changes.view(), (one) => one.props.change !== undefined);
    const first = await mount(() => (type as (props: object) => ReactNode)(props));
    lineAt(byAttr(first.view(), 'data-maintenance-change')).current = { focus };
    await click(byAttr(first.view(), 'data-maintenance-undo'));
    expect(focus).toHaveBeenCalledTimes(1);
    lineAt(findAll(changes.view(), (one) => one.type === 'ul')[0].props).current = { focus };
    await click(byAttr(changes.view(), 'data-maintenance-undo-all'));
    expect(focus).toHaveBeenCalledTimes(2);
  });

  it('says so when it could not be taken back', async () => {
    const said = vi.spyOn(toast, 'error').mockReturnValue('id');
    vi.mocked(undoChanges).mockRejectedValueOnce(new Error('It was moved again since then.'));
    const changes = await partOf({ done }, 'Changes');
    await click(byAttr(changes.view(), 'data-maintenance-undo-all'));
    expect(said.mock.calls).toMatchObject([['Not taken back', { description: expect.any(String) }]]);
    expect(byAttr(changes.view(), 'data-maintenance-undo-all').disabled).toBe(false);
  });

  it('leads to where the person sees it, until it is taken back', async () => {
    const lineOf = async (change: MaintenanceChange) => {
      const [part] = findAll((await partOf({ done: [change] }, 'Changes')).view(), ({ props }) => props.change !== undefined);
      return mount(() => (part.type as (props: object) => ReactNode)(part.props));
    };
    await click(byType((await lineOf(done[0])).view(), 'button'));
    expect(onOpen).toHaveBeenCalledWith({ kind: 'workstream', id: 'shop' });
    expect(findAll((await lineOf({ ...done[0], state: 'undone' })).view(), ({ type }) => type === 'button')).toEqual([]);
  });
});

describe('a question back', () => {
  const question = { options: [{ id: 'shop', label: 'Online shop', hint: 'Northwind' }, { id: 'lumen', label: 'Website', hint: null }], picked: null, open: true };
  const optionsOf = (view: ReactNode) => findAll(view, ({ props }) => props['data-maintenance-option'] !== undefined).map(({ props }) => props);

  it('is answered with one press, and takes no second one', async () => {
    const page = await partOf({ text: 'Where do they belong?', question }, 'Question');
    expect(words(page.markup())).toEqual(['Online shop', 'Northwind', 'Website']);
    await click(optionsOf(page.view())[1]);
    expect(vi.mocked(sayAbout).mock.calls).toEqual([['Website', null, { answer: 'a1', option: 'lumen' }]]);
    expect(optionsOf(page.view()).map((one) => [one['aria-pressed'], one.disabled])).toEqual([[false, true], [true, false]]);
    await click(optionsOf(page.view())[1]);
    expect(sayAbout).toHaveBeenCalledOnce();
  });

  it('can be answered again once a press that is not through was taken away', async () => {
    const page = await partOf({ question }, 'Question');
    await click(optionsOf(page.view())[1]);
    // Its words wait below, with a way to remove them
    expect(stateForTest().unsent).toMatchObject([{ text: 'Website' }]);
    expect(optionsOf(page.view()).map((one) => one.disabled)).toEqual([true, false]);
    await call(() => dropUnsent(stateForTest().unsent[0].id));
    await click(optionsOf(page.view())[0]);
    expect(vi.mocked(sayAbout).mock.calls.at(-1)).toEqual(['Online shop', null, { answer: 'a1', option: 'shop' }]);
  });

  it('can be answered again while a press that was refused stands below', async () => {
    const page = await partOf({ question }, 'Question');
    await click(optionsOf(page.view())[1]);
    await call(() => Object.assign(stateForTest().unsent[0], { stopped: true }));
    const again = await partOf({ question }, 'Question');
    expect(optionsOf(again.view()).map((one) => [one['aria-pressed'], one.disabled])).toEqual([[false, false], [false, false]]);
    // The new answer takes the place of the refused one
    await click(optionsOf(again.view())[0]);
    expect(stateForTest().unsent).toMatchObject([{ text: 'Online shop' }]);
  });

  it('shows what was picked on another device, and takes no press once the person wrote something else', async () => {
    const picked = await partOf({ question: { ...question, picked: 'shop', open: false } }, 'Question');
    expect(optionsOf(picked.view()).map((one) => [one['aria-pressed'], one.disabled])).toEqual([[true, false], [false, true]]);
    const over = await partOf({ question: { ...question, open: false } }, 'Question');
    expect(optionsOf(over.view()).map((one) => [one['aria-pressed'], one.disabled])).toEqual([[false, true], [false, true]]);
  });
});

describe('an agent that was started', () => {
  const agent = { id: 'g1', title: 'Look into the tests of the shop', state: 'working' as const, cardId: 'card-9', threadLink: 't3-thread://v2/studio/t1' };
  const lineOf = (rest: Partial<typeof agent> | { cardId: null; threadLink: string | null; state: 'starting' }) => partOf({ agents: [{ ...agent, ...rest }] }, 'AgentLine');

  it('leads to its card, to its thread in T3 until it has one, and nowhere before that', async () => {
    const own = await lineOf({});
    await click(byAttr(own.view(), 'data-maintenance-agent'));
    expect(onOpen).toHaveBeenCalledWith({ kind: 'card', id: 'card-9' });
    expect(byType(own.view(), ToneBadge).children).toBe('Working');
    const starting = { cardId: null, state: 'starting' as const };
    expect(byAttr((await lineOf({ ...starting, threadLink: agent.threadLink })).view(), 'data-maintenance-agent').href).toBe(`t3code://${agent.threadLink}`);
    const alone = byAttr((await lineOf({ ...starting, threadLink: null })).view(), 'data-maintenance-agent');
    expect([alone.href, alone.onClick]).toEqual([undefined, undefined]);
  });
});

describe('the rest of an answer', () => {
  it('opens what this agent may not do itself', async () => {
    const page = await show({ text: 'Only you answer a card.', opens: [{ label: 'Open the card', to: { kind: 'card', id: 'card-1' } }] });
    await click(findAll(page.view(), ({ props }) => props.children === 'Open the card')[0].props);
    expect(onOpen).toHaveBeenCalledWith({ kind: 'card', id: 'card-1' });
  });

  it('offers to ask again when no plan could read it, and only where that is the last word', async () => {
    const lost = { state: 'failed' as const, text: 'Studio Max gave no answer. Nothing was changed.' };
    const page = await show(lost);
    expect(byAttr(page.view(), 'role', 'alert')).toBeTruthy();
    await click(byAttr(page.view(), 'data-maintenance-again'));
    expect(onAskAgain).toHaveBeenCalledOnce();
    expect(hasAttr((await show(lost, null)).view(), 'data-maintenance-again')).toBe(false);
  });

  it('says of one that was stopped whether anything was changed before', async () => {
    const last = async (done: MaintenanceChange[], agents: MaintenanceAnswer['agents'] = []) => words((await show({ state: 'stopped', done, agents })).markup()).at(-1);
    expect(await last([])).toBe('You stopped it. Nothing was changed.');
    expect(await last([line('c1', 'Hide Gift cards', { state: 'refused' })])).toBe('You stopped it. Nothing was changed.');
    expect(await last([line('c1', 'Pinned Price list')])).toBe('You stopped it here.');
    expect(await last([], [{ id: 'a1', title: 'Close NOR-1', state: 'starting', cardId: null, threadLink: null }])).toBe('You stopped it here.');
  });

  it('shows a change in a hidden group without a name or link, and keeps its Undo', async () => {
    const hidden = [
      line('h1', 'A change in a hidden group'),
      line('h2', 'A change in a hidden group', { state: 'refused', why: 'Left out while a group is hidden.' }),
    ];
    const page = await show({ text: 'Left out while a group is hidden.', done: hidden });
    expect(words(page.markup())).toEqual([
      'Left out while a group is hidden.',
      'A change in a hidden group', 'Undo',
      'A change in a hidden group', 'Left out while a group is hidden.', 'Not done',
    ]);
    // Neither hidden line renders as a link button.
    const lineButtons = findAll(page.view(), ({ type, props }) => type === 'button' && props['data-maintenance-undo'] === undefined);
    expect(lineButtons).toEqual([]);
    const changes = await partOf({ done: hidden }, 'Changes');
    const lines = findAll(changes.view(), ({ props }) => props.change !== undefined);
    await call(lines[0].props.onUndo);
    expect(vi.mocked(undoChanges).mock.calls).toEqual([['a1', ['h1']]]);
  });

  it('renders a multi-line confirmation over 25 changes with all kinds and both buttons', async () => {
    const confirmText = 'That would be 30 changes at once. Move workstream to “Security”: “Alpha”, “Beta” and 20 more. Pin workstream: “Gamma” and 7 more. Nothing is changed yet.';
    const page = await show({
      text: confirmText,
      question: {
        options: [
          { id: 'yes', label: 'Yes, make all 30', hint: null },
          { id: 'no', label: 'No, leave it', hint: null },
        ],
        picked: null,
        open: true,
      },
    });
    const text = words(page.markup()).join(' ');
    expect(text).toContain('Move workstream to “Security”');
    expect(text).toContain('Pin workstream: “Gamma” and 7 more.');
    expect(text).toContain('Yes, make all 30');
    expect(text).toContain('No, leave it');
  });

  it('keeps Undo and Undo all on a done line whose last Undo was refused with a reason', async () => {
    const refusedUndo = [
      line('c1', 'Pinned Ash'),
      line('c2', 'Renamed Elm to Oak', { why: 'Other workstream changes happened since, so this stays as it is.' }),
      line('c3', 'Pinned Birch'),
    ];
    const page = await show({ done: refusedUndo });
    expect(words(page.markup())).toEqual([
      'Pinned Ash', 'Undo',
      'Renamed Elm to Oak', 'Other workstream changes happened since, so this stays as it is.', 'Undo',
      'Pinned Birch', 'Undo',
      'Undo all 3',
    ]);
    const changes = await partOf({ done: refusedUndo }, 'Changes');
    await click(byAttr(changes.view(), 'data-maintenance-undo-all', 3));
    expect(vi.mocked(undoChanges).mock.calls).toEqual([['a1', ['c1', 'c2', 'c3']]]);
  });

  it('shows the task for an agent as it was written, above the buttons', async () => {
    const task = 'Update the **billing** tests\n- for `northwind` <!-- and lumen -->\n- see [the list](https://shop.example.com/a?b=1)\n```\n# no heading';
    const page = await show({
      text: 'Fine.\n```\nAn agent in T3 would get your words and the task below. Shall it start?', task: `${task}\u202e`,
      question: {
        options: [
          { id: 'yes', label: 'Yes, start it', hint: null },
          { id: 'no', label: 'No, leave it', hint: null },
        ],
        picked: null,
        open: true,
      },
    });
    const html = page.markup();
    const written = task.replace(/</g, '&lt;').replace(/>/g, '&gt;');
    expect(html).toContain(`>${written}</p>`);
    expect(html).not.toContain('<a ');
    expect(html.indexOf(written)).toBeLessThan(html.indexOf('Yes, start it'));
    expect(html).toContain('No, leave it');
  });

  it('shows a ring while it reads, and says after a while that it can take a minute', async () => {
    vi.useFakeTimers({ now: Date.parse(NOW) });
    const page = await mount(() => Reading({ since: NOW, waits: false }));
    expect(words(page.markup())).toEqual(['Reading']);
    await call(() => vi.advanceTimersByTime(12_100));
    expect(words(page.markup())).toEqual(['Reading, this can take a minute']);
    expect(words((await mount(() => Reading({ since: NOW, waits: true }))).markup())).toEqual(['Comes after the one above']);
    expect(hasAttr((await show({})).view(), 'since')).toBe(false);
  });
});
