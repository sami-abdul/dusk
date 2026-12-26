import { act, useEffect, type ReactNode } from 'react';
import { BRAND } from '@dusk/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { group, row } from '@/lib/__tests__/work-builders';
import { notifyWorkstreamsFound } from '@/lib/live-events';
import type { WorkstreamsAnswer } from '@/lib/types';
import { forgetTypedContext, keepTypedContext, typedContext } from '@/lib/work-context-typed';
import { ContextField, type ContextFieldProps } from '../../workstreams/ContextField';
import { NameField, type NameFieldProps } from '../../workstreams/NameField';
import { forgetWorkForTest } from '../../workstreams/useFoundWork';
import { WorkMenu, type WorkAct, type WorkMenuProps } from '../../workstreams/WorkMenu';
import { FOUND_NAME } from '../../workstreams/WorkRow';
import { WorkstreamsStep } from '../WorkstreamsStep';
import { byAttr, byType, call, click, findAll, hasAttr, mount, reply, settle, stubWindow, unmountAll, type Mounted } from './harness';
import { dismissed, foundWork, workServer } from './work-server';

const http = vi.fn<typeof fetch>();
const onPickPlan = vi.fn();
const onContinue = vi.fn();
let server: ReturnType<typeof workServer>;
let saver: { current: (() => Promise<boolean>) | null };
/** The places that stand on the page, and those that the keyboard was sent to. */
let places: string[];
let went: string[];
/** What has the focus. Nothing, unless a test sets it. */
let focused: { closest: (selector: string) => unknown; dataset?: { workContextField?: string } } | null;
/** What waits for the next frame. */
let frames: (() => void)[];
let win: ReturnType<typeof stubWindow>;
/** What the step showed, each time that it was drawn. */
let views: unknown[];

beforeEach(() => {
  forgetWorkForTest();
  vi.stubGlobal('fetch', http);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  win = stubWindow();
  [server, saver, places, went, focused, frames, views] = [workServer(), { current: null }, [], [], null, [], []];
  vi.stubGlobal('CSS', { escape: (text: string) => text });
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => frames.push(frame));
  vi.stubGlobal('document', {
    hidden: false, body: {}, addEventListener() {}, removeEventListener() {},
    get activeElement() { return focused; },
    querySelector: (selector: string) => {
      const mark = /^\[data-work-at="(.*)"\]$/.exec(selector)?.[1];
      return mark && places.includes(mark) ? { focus: () => went.push(mark), matches: () => false } : null;
    },
  });
  onPickPlan.mockReset();
  onContinue.mockReset();
  http.mockImplementation(async (url, init) => {
    const answer = server.handle(String(url), init?.method, init?.body as string);
    if (!answer) throw new Error(`Unexpected request ${String(url)}`);
    return reply(answer.body, answer.status);
  });
});
afterEach(async () => {
  await unmountAll();
  http.mockReset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Lets the answers and the next frame come. */
async function come() {
  await settle();
  await act(async () => { for (const frame of frames.splice(0)) frame(); });
}
/** The step as somebody opens it, with a list on the server. */
async function openStep(list?: WorkstreamsAnswer, more: Partial<Parameters<typeof WorkstreamsStep>[0]> = {}, inside?: (view: ReactNode) => ReactNode) {
  if (list) server.list = list;
  const screen = await mount(() => {
    const drawn = WorkstreamsStep({ live: true, t3: 'here', planName: 'Studio Max', touch: false, saver, onPickPlan, onContinue, onBack: vi.fn(), ...more });
    views.push(byAttr(drawn, 'data-onb-work')['data-onb-work']);
    return drawn;
  }, inside);
  await come();
  return screen;
}
const plain = (html: string) => html.replace(/<[^>]*>/g, ' ').replaceAll('&#x27;', "'").replaceAll('&amp;', '&').replace(/\s+/g, ' ').trim();
const part = (html: string, start: RegExp) => plain(html.match(start)?.[1] ?? '');
/** The title and the text under it. */
const words = (screen: Mounted) => {
  const html = screen.markup();
  return [part(html, /data-onb-title="true">(.*?)<\/h1>/), part(html, /class="onb-copy">(.*?)<\/p>/)];
};
const view = (screen: Mounted) => byAttr(screen.view(), 'data-onb-work')['data-onb-work'];
/** What stands over the list. */
const head = (screen: Mounted) => part(screen.markup(), /class="onb-float-head">(.*?)<\/div>/);
const why = (screen: Mounted) => part(screen.markup(), /data-work-why="[^"]*"><p>(.*?)<\/p>/);
const notes = (screen: Mounted) => [...screen.markup().matchAll(/data-work-note="true">(.*?)<\/p>/g)].map((m) => plain(m[1]));
const said = (screen: Mounted) => part(screen.markup(), /data-work-said="true">(.*?)<\/p>/);
const refused = (screen: Mounted) => part(screen.markup(), /data-work-refused="true">(.*?)<\/p>/);
const COUNTED = 'Only your own open threads count, since they say what you work on. Settled ones and those that agents started stay out.';
/** Each group with its rows, as they are read. */
const rows = (screen: Mounted) => [...screen.markup().matchAll(/<section[^>]*data-work-group.*?<\/section>/g)].map(([html]) => [
  part(html, /<h2[^>]*>(.*?)<\/h2>/), ...[...html.matchAll(/<li[^>]*>(.*?)<\/li>/g)].map((m) => plain(m[1])),
]);
/** What stands folded at the end, once it is open. */
const away = (screen: Mounted) => [...(screen.markup().split('class="onb-work-away"')[1] ?? '').matchAll(/<li[^>]*>(.*?)<\/li>/g)].map((m) => plain(m[1]));
const lit = (screen: Mounted) => findAll(screen.view(), (el) => el.props['data-changed'] === true).map(({ props }) => props['data-work'] ?? 'a group');
const at = (screen: Mounted, mark: string) => byAttr(screen.view(), 'data-work-at', mark);
const has = (screen: Mounted, mark: string) => hasAttr(screen.view(), 'data-work-at', mark);
const menu = (screen: Mounted) => byType(screen.view(), WorkMenu) as unknown as WorkMenuProps;
const nameField = (screen: Mounted) => byType(screen.view(), NameField) as unknown as NameFieldProps;
const contextField = (screen: Mounted) => byType(screen.view(), ContextField) as unknown as ContextFieldProps;
const isOpen = (screen: Mounted, type: unknown) => findAll(screen.view(), (el) => el.type === type).length > 0;
const changes = () => server.asked.filter((one) => one !== 'GET');
const news = async () => { await act(async () => notifyWorkstreamsFound()); await come(); };
const openMenu = (screen: Mounted, button: string) =>
  call(at(screen, button).onClick, { currentTarget: { getBoundingClientRect: () => ({ left: 300, top: 200, width: 30, height: 30 }) } });
/** Picks something in the menu of a row, which closes with it. */
async function pick(screen: Mounted, button: string, what: WorkAct) {
  await openMenu(screen, button);
  const { menu: open, onAct, onClose } = menu(screen);
  await call(() => {
    onClose();
    onAct(open!, what);
    onClose();
  });
  await come();
}
const undo = async (screen: Mounted) => { await click(byAttr(screen.view(), 'data-work-undo')); await come(); };
const NO_ANSWER = { status: 500, error: 'It did not answer.' };
/** The same for a change, however often the list is read meanwhile. */
const NOT_SAVED = { ...NO_ANSWER, ofChange: true as const };

describe('what the workstreams step shows', () => {
  it('lists the groups with their workstreams and what each has, under a name a person would use', async () => {
    const screen = await openStep(foundWork({ groups: [group('g1', 'Northwind', { loose: { tasks: 1, pullRequests: 0 } }), group('g2', 'Studio')] }));
    expect(view(screen)).toBe('list');
    expect(words(screen)).toEqual([
      "Here's what you're working on", `Press a name to change it. The cross dismisses a workstream, and you can bring it back any time. The dots let you move it, merge it or tell ${BRAND.name} more about it.`,
    ]);
    expect(rows(screen)).toEqual([
      ['Northwind', 'Online store 12 threads · 4 pull requests · 6 tasks', 'Billing 1 thread · 1 pull request', '1 task without a workstream'],
      ['Studio', 'Website relaunch 3 threads · 2 tasks', 'Hiring Nothing open'],
    ]);
    expect(head(screen)).toBe('4 workstreams Sorted by Studio Max');
    expect(why(screen)).toBe('');
    expect(notes(screen)).toEqual([COUNTED]);
    expect(screen.markup()).not.toMatch(/workspace|machine|import/i);
    // Reading the list changes nothing on the server.
    expect(server.asked).toEqual(['GET']);
  });

  it('waits for the first answer, and says when none came, with a way to try again', async () => {
    http.mockImplementationOnce(() => new Promise(() => undefined));
    const waiting = await openStep();
    expect(view(waiting)).toBe('loading');
    expect(words(waiting)[0]).toBe('Finding your workstreams');
    await waiting.unmount();
    server.refusals.push(NO_ANSWER);
    const screen = await openStep();
    expect(view(screen)).toBe('unread');
    expect(words(screen)).toEqual(['Your workstreams could not be read', 'Press Try again, or Continue to go on without them for now.']);
    expect(screen.markup()).toContain(`${BRAND.name} did not send the list.`);
    expect(plain(screen.markup())).toContain('Try again');
    await click(at(screen, 'look'));
    await come();
    expect(view(screen)).toBe('list');
    // Trying again only reads. It does not start a new look.
    expect(server.asked).toEqual(['GET', 'GET']);
  });

  it('looks by itself where nothing was looked for yet, and fills as the work comes in', async () => {
    const none = foundWork({ groups: [], workstreams: [], finding: { state: 'never', by: null, plan: null } });
    server.look = (list) => ({ ...list, finding: { ...list.finding, state: 'reading' } });
    const screen = await openStep(none);
    expect(changes()).toEqual(['POST find']);
    expect(view(screen)).toBe('finding');
    expect(words(screen)).toEqual(['Finding your workstreams', `${BRAND.name} looks through your threads, projects, pull requests and tasks. You can go on, the list fills by itself.`]);
    expect(byAttr(screen.view(), 'data-onb-work')['aria-busy']).toBe(true);
    // The first list by the rules is there while the plan still sorts.
    server.list = foundWork({ finding: { state: 'asking', by: 'rules', plan: 'Studio Max' } });
    await news();
    expect(view(screen)).toBe('list');
    expect(words(screen)[1]).toBe('Studio Max is still sorting, so names and groups can change in a moment. You can go on.');
    expect(screen.markup()).toContain('Studio Max is sorting');
    // A screen reader may keep quiet about what changes in a busy part, and somebody can work in this one.
    expect(byAttr(screen.view(), 'data-onb-work')['aria-busy']).toBe(false);
    server.list = foundWork();
    await news();
    expect(screen.markup()).toContain('Sorted by Studio Max');
    expect(changes()).toEqual(['POST find']);
  });

  it('looks by itself when the machine that the first look waited for is taken out again', async () => {
    const none = { groups: [], workstreams: [] };
    const screen = await openStep(foundWork({ ...none, finding: { state: 'reading', by: null, plan: null, foundAt: null } }));
    expect([view(screen), changes()]).toEqual(['finding', []]);
    server.list = foundWork({ ...none, finding: { state: 'never', by: null, plan: null, foundAt: null } });
    server.look = (list) => ({ ...list, finding: { ...list.finding, state: 'done' } });
    await news();
    expect([view(screen), changes()]).toEqual(['empty', ['POST find']]);
  });

  it('looks once more on opening when work came since or the last look failed, and not when nothing did', async () => {
    const opened = async (list: WorkstreamsAnswer, live = true) => {
      forgetWorkForTest();
      server.asked = [];
      const screen = await openStep(list, { live });
      await news();
      const asked = changes();
      await screen.unmount();
      return asked;
    };
    expect(await opened(foundWork())).toEqual([]);
    expect(await opened(foundWork({ unsorted: 2 }))).toEqual(['POST find']);
    expect(await opened(foundWork({ finding: { state: 'failed' } }))).toEqual(['POST find']);
    expect(await opened(foundWork({ unsorted: 2, finding: { state: 'asking' } }))).toEqual([]);
    // The look worked, and only the plan did not answer. Another question would take of its room each time.
    expect(await opened(foundWork({ unsorted: 2, finding: { state: 'failed', reason: 'no_answer', note: 'Studio Max did not answer.' } }))).toEqual([]);
    // A replay leaves the list as it is.
    expect(await opened(foundWork({ unsorted: 2 }), false)).toEqual([]);
    expect(await opened(foundWork({ finding: { state: 'failed' } }), false)).toEqual([]);
  });

  it('shows the list of the last visit at once, and lets the newest one say whether to look', async () => {
    const first = await openStep(foundWork({ unsorted: 2 }));
    server.look = (list) => ({ ...list, unsorted: 0 });
    await click(at(first, 'look'));
    await come();
    await first.unmount();
    server.asked = [];
    let answer = (_: Response) => {};
    http.mockImplementationOnce(() => new Promise((done) => { answer = done; }));
    const screen = await openStep();
    expect(rows(screen)).toHaveLength(2);
    expect(changes()).toEqual([]);
    await act(async () => answer(reply(foundWork({ unsorted: 1 })) as Response));
    await come();
    expect(changes()).toEqual(['POST find']);
  });

  it('says that there is nothing yet, or that the look did not work, and never one for the other', async () => {
    const nothing = { groups: [group('g1', 'Northwind')], workstreams: [] };
    const none = await openStep(foundWork(nothing));
    expect([view(none), head(none)]).toEqual(['empty', 'Your workstreams']);
    expect(words(none)).toEqual(['No workstreams yet', 'You can go on. Workstreams appear by themselves as soon as there is work.']);
    expect(rows(none)).toEqual([]);
    await none.unmount();
    forgetWorkForTest();
    const failed = await openStep(foundWork({ ...nothing, finding: { state: 'failed', by: null, plan: null, note: 'T3 did not answer.' } }));
    expect(view(failed)).toBe('unfound');
    expect(words(failed)).toEqual(['Your workstreams could not be found', 'Press Look again, or Continue to go on without them for now.']);
    expect(failed.markup()).toContain('T3 did not answer.');
    server.asked = [];
    server.refusals.push(NO_ANSWER);
    await click(at(failed, 'look'));
    await come();
    expect(changes()).toEqual(['POST find']);
    expect(refused(failed)).toBe(`${BRAND.name} could not look for your work. It did not answer.`);
  });

  it('never says that there is nothing before Dusk has looked', async () => {
    const never = foundWork({ groups: [], workstreams: [], finding: { state: 'never', by: null, plan: null } });
    http.mockImplementationOnce(async () => reply(never));
    server.refusals.push(NO_ANSWER);
    const screen = await openStep(never);
    expect(changes()).toEqual(['POST find']);
    expect([...new Set(views)]).toEqual(['loading', 'finding', 'unfound']);
    expect(words(screen)[0]).toBe('Your workstreams could not be found');
    expect(refused(screen)).toBe(`${BRAND.name} could not look for your work. It did not answer.`);
    // The next answer says the same. One look in a visit goes out by itself, and no more after it.
    await news();
    expect([changes(), view(screen)]).toEqual([['POST find'], 'unfound']);
    await screen.unmount();
    // The list of that visit is still there, and now the server does not answer at all
    views = [];
    server.refusals.push(NO_ANSWER);
    const again = await openStep(never);
    expect([...new Set(views)]).toEqual(['finding', 'unfound']);
    expect(at(again, 'look')['aria-disabled']).toBeUndefined();
  });

  it.each([
    ['no_plan', { plan: null }, `Without a plan, ${BRAND.name} can only sort by T3 project. You can add one later in Settings.`, 'Pick a plan'],
    ['no_plan', { plan: null, note: 'The plan you picked is no longer in T3. Pick another one.' }, 'The plan you picked is no longer in T3. Pick another one. For now the list goes by T3 project.', 'Pick a plan'],
    ['not_agreed', { plan: null }, 'Studio Max sorts your work as soon as you agree to it. Until then the list goes by T3 project.', 'Go to the plan'],
    ['off', { note: 'Tidying is off, so no plan sorts.' }, 'Tidying is off, so no plan sorts.', null],
    ['no_room', { note: null }, 'No plan could sort your work this time.', null],
  ] as const)('says why no plan sorted the list, once: %s', async (reason, more, text, button) => {
    const screen = await openStep(foundWork({ finding: { by: 'rules', reason, ...more } }));
    expect(why(screen)).toBe(text);
    expect(screen.markup()).not.toContain('Sorted by');
    expect(notes(screen)).toEqual([COUNTED]);
    expect(hasAttr(screen.view(), 'data-onb-pick-plan')).toBe(button !== null);
    if (!button) return;
    expect(part(screen.markup(), /data-onb-pick-plan="true"[^>]*>(.*?)<\/button>/)).toBe(button);
    await click(byAttr(screen.view(), 'data-onb-pick-plan'));
    expect(onPickPlan).toHaveBeenCalledTimes(1);
  });

  it('keeps saying what the last look came to while Dusk looks again, and nothing from before this visit', async () => {
    const byRules = { by: 'rules' as const, plan: null, reason: 'no_plan' as const };
    const screen = await openStep(foundWork({ finding: { ...byRules, note: 'Studio Max is no longer in T3.' } }));
    const GONE = 'Studio Max is no longer in T3. For now the list goes by T3 project.';
    expect(why(screen)).toBe(GONE);
    // The server drops the note as it starts, and keeps the reason.
    server.look = (list) => ({ ...list, finding: { ...list.finding, state: 'reading', note: null } });
    await click(at(screen, 'look'));
    await come();
    expect([head(screen), why(screen)]).toEqual(['4 workstreams Looking', GONE]);
    server.list = foundWork({ finding: { ...byRules, state: 'asking', plan: 'Studio Max' } });
    await news();
    expect(why(screen)).toBe('');
    server.list = foundWork({ finding: byRules });
    await news();
    await screen.unmount();
    // The person goes back, picks a plan, and is here again while Dusk still looks.
    server.list = foundWork({ finding: { ...byRules, state: 'reading' } });
    const next = await openStep();
    expect(rows(next)).toHaveLength(2);
    expect(why(next)).toBe('');
    server.list = foundWork();
    await news();
    expect([head(next), why(next)]).toEqual(['4 workstreams Sorted by Studio Max', '']);
  });

  it('keeps the list of a plan that cannot sort it again and says why, and does not blame the look', async () => {
    const answers = (reason: 'no_room' | 'no_plan', note: string, more = {}) => {
      server.look = (list) => ({ ...list, ...more, finding: { ...list.finding, state: 'failed', reason, note } });
    };
    const screen = await openStep();
    const FULL = 'Studio Max is out of room until 18:00, so it did not sort your work.';
    answers('no_room', FULL);
    await click(at(screen, 'look'));
    await come();
    expect([view(screen), head(screen), why(screen), notes(screen)]).toEqual(['list', '4 workstreams Sorted by Studio Max', `${FULL} This is the list from before.`, [COUNTED]]);
    expect(hasAttr(screen.view(), 'data-onb-pick-plan')).toBe(false);
    answers('no_plan', 'The plan you picked is no longer in T3. Pick another one.');
    await click(at(screen, 'look'));
    await come();
    expect(why(screen)).toBe('The plan you picked is no longer in T3. Pick another one. This is the list from before.');
    expect(hasAttr(screen.view(), 'data-onb-pick-plan')).toBe(true);
    // Dusk looks by itself as news comes in. Then the server says no more what kept the plan from sorting.
    const { finding } = server.list;
    server.list = foundWork({ finding: { ...finding, state: 'done', reason: null, note: null } });
    await news();
    expect([head(screen), why(screen)]).toEqual(['4 workstreams Sorted by Studio Max', 'The plan you picked is no longer in T3. Pick another one. This is the list from before.']);
    server.list = foundWork({ finding: { foundAt: '2026-12-24T10:05:00.000Z' } });
    await news();
    expect(why(screen)).toBe('');
    answers('no_room', FULL, { workstreams: [] });
    await click(at(screen, 'look'));
    await come();
    expect(view(screen)).toBe('empty');
  });

  it('leads back to the plan when nobody picked one, also while the server does not say so', async () => {
    const byRules = foundWork({ finding: { by: 'rules', plan: null, reason: null } });
    const without = await openStep(byRules, { planName: null });
    expect(why(without)).toBe(`Without a plan, ${BRAND.name} can only sort by T3 project. You can add one later in Settings.`);
    await click(byAttr(without.view(), 'data-onb-pick-plan'));
    expect(onPickPlan).toHaveBeenCalledTimes(1);
    await without.unmount();
    // With one picked, or in a replay, which knows nothing of the plan in use, the step claims nothing.
    for (const more of [{}, { live: false, planName: null }]) {
      const other = await openStep(byRules, more);
      expect(rows(other)).toHaveLength(2);
      expect(hasAttr(other.view(), 'data-work-why')).toBe(false);
      await other.unmount();
    }
  });

  describe('without a T3 on this computer', () => {
    const NO_T3 = { by: 'rules' as const, plan: null, reason: 'no_t3' as const, note: 'There is no T3 on this computer, so no plan sorts your work.' };
    const speaks = (screen: Mounted) => plain(screen.markup()).match(/\bT3\b|\bplans?\b|\bthreads?\b/gi);

    it('names the tools that can bring work, and neither T3 nor a plan', async () => {
      const screen = await openStep(foundWork({ groups: [], workstreams: [], finding: NO_T3 }), { t3: 'none', planName: null });
      expect([view(screen), words(screen)[0]]).toEqual(['empty', 'No workstreams yet']);
      expect(part(screen.markup(), /class="onb-work-none">(.*?)<\/p>/)).toBe('Connect GitHub, Linear or Plane, and your work comes up here.');
      expect(speaks(screen)).toBeNull();
    });

    it('shows the work from a tool, and misses no plan', async () => {
      const tasks = foundWork({ finding: NO_T3 });
      const list = { ...tasks, workstreams: tasks.workstreams.map((one) => ({ ...one, counts: { ...one.counts, threads: 0 } })) };
      const screen = await openStep(list, { t3: 'none', planName: null });
      expect(rows(screen)).toHaveLength(2);
      expect(hasAttr(screen.view(), 'data-onb-pick-plan')).toBe(false);
      expect(speaks(screen)).toBeNull();
    });

    it('counts the threads of another computer, whose plans are of no use here', async () => {
      const screen = await openStep(foundWork({ finding: NO_T3 }), { t3: 'elsewhere', planName: null });
      expect(rows(screen)[0]).toEqual(rows(await openStep(foundWork()))[0]);
      expect(notes(screen)).toEqual([COUNTED]);
      expect(hasAttr(screen.view(), 'data-work-why')).toBe(false);
    });

    it('leads to the plan as soon as T3 is there, whatever the last look says', async () => {
      const screen = await openStep(foundWork({ finding: NO_T3 }), { planName: null });
      expect(why(screen)).toBe(`Without a plan, ${BRAND.name} can only sort by T3 project. You can add one later in Settings.`);
      await click(byAttr(screen.view(), 'data-onb-pick-plan'));
      expect(onPickPlan).toHaveBeenCalledTimes(1);
    });
  });

  it('names what is not in the list, and keeps an old list when a new one cannot be read', async () => {
    const screen = await openStep(foundWork({
      finding: { missing: ['Tower'] }, tools: { configured: ['linear'], syncedAt: null, unavailable: ['linear'], signedOut: ['linear'] },
    }));
    expect(notes(screen)).toEqual([
      'Linear waits for a new sign-in. The work from there may be old or missing.',
      'Tower has not sent its threads yet. Until then its work may be old or missing.',
      COUNTED,
    ]);
    server.refusals.push(NO_ANSWER);
    await news();
    expect(rows(screen)).toHaveLength(2);
    expect(notes(screen)[0]).toBe('The newest list could not be read, so this one may be old.');
  });

  it('shows a replay as it is, with nothing to change', async () => {
    const screen = await openStep(foundWork({ dismissed: [dismissed('d1', 'g2', 'Archive')] }), { live: false });
    expect(rows(screen)).toHaveLength(2);
    expect(words(screen)[1]).toBe('This is a preview, so nothing changes here.');
    expect(isOpen(screen, WorkMenu)).toBe(false);
    const buttons = () => findAll(screen.view(), (el) => el.props['data-work-at'] !== undefined).map(({ props }) => props['data-work-at']);
    expect(buttons()).toEqual(['away']);
    await click(at(screen, 'away'));
    expect(away(screen)).toEqual(['Archive Studio · Out of date']);
    expect(buttons()).toEqual(['away']);
  });
});

describe('putting the list right in setup', () => {
  it('changes a name where it stands, and the keyboard stays there', async () => {
    places = ['name work:w2', 'look'];
    const screen = await openStep();
    await click(at(screen, 'name work:w2'));
    expect(nameField(screen)).toMatchObject({ value: 'Billing', label: 'New name for Billing', placeholder: FOUND_NAME });
    await call(nameField(screen).onDone, 'Invoices', true);
    await come();
    expect(changes()).toEqual(['PATCH w2 {"name":"Invoices"}']);
    expect(rows(screen)[0][2]).toBe('Invoices 1 thread · 1 pull request');
    expect(said(screen)).toBe('Renamed “Billing” to “Invoices”.');
    expect(lit(screen)).toEqual(['w2']);
    expect(new Set(went)).toEqual(new Set(['name work:w2']));
    // Left with the mouse, the focus is wherever that went.
    went = [];
    await click(at(screen, 'name group:g2'));
    expect(nameField(screen)).toMatchObject({ label: 'New name for Studio', placeholder: undefined });
    await call(nameField(screen).onDone, 'Office', false);
    await come();
    expect(changes().slice(1)).toEqual(['PATCH groups/g2 {"name":"Office"}']);
    expect(went).toEqual([]);
    // Giving it up changes nothing, and neither does the same name.
    for (const typed of [null, 'Invoices']) {
      await click(at(screen, 'name work:w2'));
      await call(nameField(screen).onDone, typed, true);
      await come();
    }
    expect(changes()).toHaveLength(2);
    expect(went).toEqual(['name work:w2', 'name work:w2']);
  });

  it('takes a name back that the server refuses, and says why', async () => {
    places = ['name work:w2'];
    const screen = await openStep();
    await click(at(screen, 'name work:w2'));
    server.refusals.push({ status: 409, error: 'There is one with this name.' });
    await call(nameField(screen).onDone, 'Online store', false);
    await come();
    expect(rows(screen)[0][2]).toBe('Billing 1 thread · 1 pull request');
    expect(refused(screen)).toBe('“Billing” could not be renamed. There is one with this name.');
    expect([said(screen), hasAttr(screen.view(), 'data-work-undo')]).toEqual(['', false]);
    expect(went).toEqual(['name work:w2']);
  });

  it('moves, merges and dismisses, says what came of it, and takes it back', async () => {
    places = ['menu work:w1', 'menu work:w2', 'menu work:w3', 'menu work:w4', 'dismiss work:w3', 'dismiss work:w4', 'away'];
    const screen = await openStep();
    await openMenu(screen, 'menu work:w1');
    expect(menu(screen)).toMatchObject({ without: ['pin', 'about'], menu: { kind: 'work', id: 'w1', page: 'all', at: { left: 300, top: 200, width: 30, height: 30 }, end: true } });
    expect([at(screen, 'menu work:w1')['aria-expanded'], at(screen, 'dismiss work:w1')['aria-expanded'], at(screen, 'menu work:w2')['aria-expanded']]).toEqual([true, false, false]);
    // The menu has the keyboard now, and gives it back to its button.
    expect(went).toEqual([]);
    await call(menu(screen).onClose);
    await come();
    expect(went).toEqual(['menu work:w1']);

    await pick(screen, 'menu work:w1', { do: 'move', groupId: 'g2' });
    expect(said(screen)).toBe('“Online store” moved to Studio.');
    expect(rows(screen).map((one) => one.length)).toEqual([2, 4]);
    expect(lit(screen)).toEqual(['w1']);
    await undo(screen);
    expect([said(screen), refused(screen), hasAttr(screen.view(), 'data-work-undo')]).toEqual(['', '', false]);
    expect(rows(screen).map((one) => one.length)).toEqual([3, 3]);
    expect([lit(screen), went.at(-1)]).toEqual([['w1'], 'menu work:w1']);

    await pick(screen, 'menu work:w1', { do: 'newGroup', name: 'Harbour' });
    expect(said(screen)).toBe('“Online store” moved to the new group Harbour.');
    expect(rows(screen).at(-1)?.[0]).toBe('Harbour');

    await pick(screen, 'menu work:w2', { do: 'merge', into: 'w3' });
    expect(said(screen)).toBe('“Billing” is part of “Website relaunch” now.');
    expect([lit(screen), went.at(-1)]).toEqual([['w3'], 'menu work:w3']);

    // The cross leads straight to the reasons. The same button of the next row takes the keyboard.
    await openMenu(screen, 'dismiss work:w3');
    expect(menu(screen).menu).toMatchObject({ id: 'w3', page: 'dismiss' });
    await call(menu(screen).onClose);
    await pick(screen, 'dismiss work:w3', { do: 'dismiss', how: { why: 'out_of_date' } });
    expect(said(screen)).toBe('“Website relaunch” is dismissed.');
    expect(plain(screen.markup())).toContain('1 dismissed');
    expect([lit(screen), went.at(-1)]).toEqual([[], 'dismiss work:w4']);
    await undo(screen);
    expect([lit(screen), went.at(-1)]).toEqual([['w3'], 'dismiss work:w3']);
    await pick(screen, 'dismiss work:w4', { do: 'dismiss', how: { why: 'duplicate', of: 'w3' } });
    expect(said(screen)).toBe('“Hiring” is part of “Website relaunch” now.');
    expect([lit(screen), went.at(-1)]).toEqual([['w3'], 'dismiss work:w3']);
    expect(changes()).toEqual([
      'PATCH w1 {"groupId":"g2"}', 'POST undo {"undo":"back"}', 'PATCH w1 {"newGroup":"Harbour"}', 'POST w2/merge {"into":"w3"}',
      'POST w3/dismiss {"why":"out_of_date"}', 'POST undo {"undo":"back"}', 'POST w4/dismiss {"why":"duplicate","of":"w3"}',
    ]);
  });

  it('brings back what was dismissed, and shows a hidden group again', async () => {
    places = ['menu group:g1', 'menu work:w3', 'back group:g2', 'back work:w2', 'away'];
    const screen = await openStep();
    await pick(screen, 'menu group:g2', { do: 'hide' });
    expect(said(screen)).toBe('Studio is hidden. So are its cards and conversations. The work in it goes on.');
    expect(rows(screen).map((one) => one[0])).toEqual(['Northwind']);
    expect(went.at(-1)).toBe('menu group:g1');
    await pick(screen, 'dismiss work:w2', { do: 'dismiss', how: { why: 'wrong' } });
    expect(said(screen)).toBe('“Billing” is taken apart.');
    expect(at(screen, 'away')['aria-expanded']).toBe(false);
    expect(plain(screen.markup())).toContain('1 dismissed and 1 hidden group');
    await click(at(screen, 'away'));
    expect(away(screen)).toEqual(['Billing Northwind · Wrong Bring back', 'Studio Group with 2 workstreams Show again']);

    await click(at(screen, 'back work:w2'));
    await come();
    expect(said(screen)).toBe('“Billing” is back.');
    expect(rows(screen)[0]).toHaveLength(3);
    // The next line of the fold takes the keyboard.
    expect([lit(screen), went.at(-1)]).toEqual([['w2'], 'back group:g2']);
    await click(at(screen, 'back group:g2'));
    await come();
    expect(said(screen)).toBe('Studio shows again.');
    expect(rows(screen).map((one) => one[0])).toEqual(['Northwind', 'Studio']);
    expect(has(screen, 'away')).toBe(false);
    expect(changes()).toEqual(['PATCH groups/g2 {"hidden":true}', 'POST w2/dismiss {"why":"wrong"}', 'POST w2/restore', 'PATCH groups/g2 {"hidden":false}']);
  });

  it('says which hidden group a workstream went back into', async () => {
    const screen = await openStep(foundWork({ groups: [group('g1', 'Northwind'), group('g2', 'Studio', { hidden: true })], dismissed: [dismissed('d1', 'g2', 'Archive')] }));
    await click(at(screen, 'away'));
    await click(at(screen, 'back work:d1'));
    await come();
    expect(said(screen)).toBe('“Archive” is back. Its group Studio is hidden.');
  });

  it('tells somebody who took everything out that it can come back', async () => {
    places = ['away'];
    const screen = await openStep(foundWork({ workstreams: foundWork().workstreams.slice(0, 1) }));
    await pick(screen, 'dismiss work:w1', { do: 'dismiss', how: { why: 'out_of_date' } });
    expect(rows(screen)).toEqual([]);
    expect(view(screen)).toBe('cleared');
    expect(words(screen)).toEqual(['No workstream is left', 'You can go on. New work comes up by itself, and you can bring back what you took out.']);
    expect(went.at(-1)).toBe('away');
  });

  it('opens a field for the context under the row, and keeps what is written there', async () => {
    places = ['menu work:w2'];
    const screen = await openStep();
    await pick(screen, 'menu work:w2', { do: 'context' });
    expect(contextField(screen)).toMatchObject({ kind: 'work', id: 'w2', name: 'Billing', value: null, asked: true });
    // The field takes the keyboard by itself.
    expect(went).toEqual([]);
    await call(contextField(screen).onAsked);
    expect(contextField(screen).asked).toBe(false);
    let error: unknown;
    server.refusals.push({ status: 409, error: 'It changed meanwhile.' });
    await call(async () => { error = await contextField(screen).onSave('Invoices of the shop', null); });
    await come();
    // The field says so itself, next to what was typed.
    expect(error).toMatchObject({ message: 'It changed meanwhile.', status: 409 });
    expect([refused(screen), said(screen), isOpen(screen, ContextField)]).toEqual(['', '', true]);
    await call(async () => { error = await contextField(screen).onSave('Invoices of the shop', null); });
    await call(contextField(screen).onDone);
    await come();
    expect([error, said(screen), isOpen(screen, ContextField)]).toEqual([null, 'The context of “Billing” is saved.', false]);
    expect([lit(screen), went.at(-1)]).toEqual([['w2'], 'menu work:w2']);
    expect(changes().at(-1)).toBe('PATCH w2 {"context":"Invoices of the shop","contextWas":null}');

    await pick(screen, 'menu group:g1', { do: 'context' });
    expect(contextField(screen)).toMatchObject({ kind: 'group', id: 'g1', name: 'Northwind' });
    await call(async () => { await contextField(screen).onSave(null, 'Old words'); });
    await come();
    expect(said(screen)).toBe('The context of “Northwind” is gone.');
  });

  it('says what did not work and why, and leaves the list as it is', async () => {
    places = ['dismiss work:w1', 'look'];
    const screen = await openStep();
    server.refusals.push(NO_ANSWER);
    await pick(screen, 'dismiss work:w1', { do: 'dismiss', how: { why: 'out_of_date' } });
    expect(refused(screen)).toBe('“Online store” could not be dismissed. It did not answer.');
    expect([said(screen), hasAttr(screen.view(), 'data-work-undo'), rows(screen)[0].length]).toEqual(['', false, 3]);
    expect(went.at(-1)).toBe('dismiss work:w1');
    await pick(screen, 'menu work:w1', { do: 'move', groupId: 'g2' });
    expect(refused(screen)).toBe('');
    server.refusals.push({ status: 404, error: 'No such change.' });
    await undo(screen);
    expect(refused(screen)).toBe('This could not be taken back. No such change.');
    // The button that was pressed is gone.
    expect([went.at(-1), hasAttr(screen.view(), 'data-work-undo')]).toEqual(['look', false]);
    expect(rows(screen).map((one) => one.length)).toEqual([2, 4]);

    // A server that only did not answer may do so the next time.
    await pick(screen, 'menu work:w2', { do: 'move', groupId: 'g2' });
    server.refusals.push(NO_ANSWER);
    await undo(screen);
    expect(refused(screen)).toBe('This could not be taken back. It did not answer.');
    expect([byAttr(screen.view(), 'data-work-undo').children, rows(screen).length]).toEqual(['Try again', 1]);
    await undo(screen);
    expect([refused(screen), said(screen), rows(screen).map((one) => one.length)]).toEqual(['', '', [2, 4]]);
  });

  it('changes nothing in a new group until the server has given it an ID', async () => {
    let answer: (() => void) | undefined;
    const screen = await openStep();
    http.mockImplementationOnce(() => new Promise((done) => {
      const { body, status } = server.handle('/api/workstreams/w1', 'PATCH', '{"newGroup":"Harbour"}')!;
      answer = () => done(reply(body, status));
    }));
    await pick(screen, 'menu work:w1', { do: 'newGroup', name: 'Harbour' });
    expect(rows(screen).at(-1)?.[0]).toBe('Harbour');
    expect(findAll(screen.view(), (el) => String(el.props['data-work-at']).endsWith('group:new-group'))).toEqual([]);
    // Its workstream has one.
    expect(has(screen, 'menu work:w1')).toBe(true);
    await call(() => answer!());
    await come();
    expect([has(screen, 'name group:g-new'), has(screen, 'menu group:g-new')]).toEqual([true, true]);
  });

  it('leaves the keyboard with somebody who went on to something else meanwhile', async () => {
    places = ['name work:w1', 'menu work:w1'];
    const screen = await openStep();
    await click(at(screen, 'name work:w1'));
    focused = { closest: () => null };
    await call(nameField(screen).onDone, 'Shop', true);
    await come();
    expect(went).toEqual([]);
    // The same for a press beside an open menu, which closes that
    focused = null;
    await openMenu(screen, 'menu work:w1');
    focused = { closest: () => null };
    await call(menu(screen).onClose);
    await come();
    expect(went).toEqual([]);
    // A menu that goes away keeps the focus a moment longer
    await openMenu(screen, 'menu work:w1');
    focused = { closest: (selector) => (selector === '[role="menu"]' ? {} : null) };
    await call(menu(screen).onClose);
    expect(went).toEqual([]);
    await come();
    expect(went).toEqual(['menu work:w1']);
  });

  it('holds a newer list back while a menu, a name or a context is open, and shows it after that', async () => {
    const screen = await openStep();
    const first = () => rows(screen)[0][0];
    const renamed = async (name: string) => {
      server.list = foundWork({ groups: [group('g1', name), group('g2', 'Studio')] });
      await news();
    };
    await openMenu(screen, 'menu work:w1');
    await renamed('Northwind Trading');
    expect(menu(screen).groups[0].name).toBe('Northwind');
    await call(menu(screen).onClose);
    expect(first()).toBe('Northwind Trading');

    await click(at(screen, 'name work:w2'));
    await renamed('Harbour');
    expect(first()).toBe('Northwind Trading');
    await call(nameField(screen).onDone, null, true);
    expect(first()).toBe('Harbour');

    await pick(screen, 'menu work:w2', { do: 'context' });
    const box = () => findAll(screen.view(), (el) => el.props.className === 'onb-work-context')[0].props;
    const into = (field: boolean) => call(box().onFocus, { target: { matches: (selector: string) => field && selector === '[data-work-context-field]' } });
    await into(true);
    await renamed('Studio North');
    expect(first()).toBe('Harbour');
    // Somebody who looks at something else is not writing. The field stays.
    await call(box().onBlur);
    expect([first(), isOpen(screen, ContextField)]).toEqual(['Studio North', true]);
    // Nor is somebody at a button in it, which can go away under the keyboard.
    await into(false);
    await renamed('Office');
    expect(first()).toBe('Office');
    // The field can close with the keyboard still in it, and then nothing says that it was left.
    await into(true);
    await call(contextField(screen).onDone);
    await renamed('Northwind');
    expect(first()).toBe('Northwind');
  });

  it('closes a context no sooner than the menu that was opened from it, and never waits for ever', async () => {
    places = ['menu work:w2', 'menu work:w3'];
    const screen = await openStep();
    await pick(screen, 'menu work:w2', { do: 'context' });
    /** Sends a context and returns whether the field has heard what came of it. */
    const save = async (text: string) => {
      const { onSave } = contextField(screen);
      let heard = false;
      await act(async () => { void onSave(text, null).then(() => { heard = true; }); });
      await come();
      return () => heard;
    };
    await openMenu(screen, 'menu work:w3');
    const first = await save('Invoices of the shop');
    expect([changes().at(-1), first()]).toEqual(['PATCH w2 {"context":"Invoices of the shop","contextWas":null}', false]);
    // A menu that goes away keeps the focus a moment longer, and the field closes by then.
    focused = { closest: (selector) => (selector === '[role="menu"]' ? {} : null) };
    await call(menu(screen).onClose);
    await settle();
    expect([first(), said(screen)]).toEqual([true, 'The context of “Billing” is saved.']);
    await call(contextField(screen).onDone);
    await come();
    // The keyboard goes back to the button of that menu, not to the row whose context was saved.
    expect(went).toEqual(['menu work:w3']);
    focused = null;

    await pick(screen, 'menu work:w2', { do: 'context' });

    // Whoever is back in the field by then has it stay open, so nothing has to wait.
    focused = { closest: (selector) => (selector === '[data-work-context-field]' ? {} : null) };
    await call(findAll(screen.view(), (el) => el.props.className === 'onb-work-context')[0].props.onFocus, { target: { matches: () => true } });
    expect((await save('Invoices and refunds'))()).toBe(true);

    focused = null;
    await openMenu(screen, 'menu work:w3');
    const last = await save('Invoices');
    expect(last()).toBe(false);
    await screen.unmount();
    await settle();
    expect(last()).toBe(true);
  });
});

describe('leaving the workstreams step', () => {
  /** The field that is open has the keyboard, and gives it up as a press on another button does it. */
  const leaving = (selector: string, blur: () => void) => {
    focused = { closest: (asked) => (asked.includes(selector) ? { blur: () => { focused = null; blur(); } } : null) };
  };
  const leave = async () => {
    let free: boolean | 'still waits' = 'still waits';
    await act(async () => { void saver.current!().then((answer) => { free = answer; }); });
    await settle();
    return () => free;
  };

  it('has nothing to wait for while nothing is typed or on its way', async () => {
    const screen = await openStep();
    expect((await leave())()).toBe(true);
    await click(byAttr(screen.view(), 'data-onb-continue', true));
    expect(onContinue).toHaveBeenCalledTimes(1);
    expect(changes()).toEqual([]);
    await screen.unmount();
    expect(saver.current).toBeNull();
  });

  it('saves a name that is still typed, and stays when it was refused', async () => {
    const screen = await openStep();
    await click(at(screen, 'name work:w2'));
    leaving('data-work-rename', () => nameField(screen).onDone('Invoices', false));
    expect((await leave())()).toBe(true);
    expect(changes()).toEqual(['PATCH w2 {"name":"Invoices"}']);

    await click(at(screen, 'name work:w2'));
    leaving('data-work-rename', () => nameField(screen).onDone('Online store', false));
    server.refusals.push({ status: 409, error: 'There is one with this name.' });
    expect((await leave())()).toBe(false);
    expect(refused(screen)).toBe('“Invoices” could not be renamed. There is one with this name.');
    // Whoever has read that can go.
    expect((await leave())()).toBe(true);
  });

  it('leaves the field as a press on a button ends, so that no refusal comes and goes unseen', async () => {
    const screen = await openStep();
    await click(at(screen, 'name work:w2'));
    leaving('data-work-rename', () => void nameField(screen).onDone('Online store', false));
    server.refusals.push({ status: 409, error: 'There is one with this name.' });
    /** What the window hears of a press, before anything on the page. */
    const hears = (type: 'mousedown' | 'click', on: 'button' | 'words', button = 0) => {
      let kept = false;
      const event = { button, target: { closest: (selector: string) => (selector === on ? {} : null) }, preventDefault: () => { kept = true; } };
      for (const heard of [...(win.listeners.get(type) ?? [])]) heard(event);
      return kept;
    };
    // The field keeps the keyboard as the press begins. Beside a button, or with another button of the mouse, all is as always.
    expect([hears('mousedown', 'button'), hears('mousedown', 'words'), hears('mousedown', 'button', 2)]).toEqual([true, false, false]);
    await act(async () => void hears('click', 'words'));
    expect([isOpen(screen, NameField), changes()]).toEqual([true, []]);
    // Continue hears the click right after the window, and finds the change on its way.
    let free: unknown = 'still waits';
    await act(async () => {
      hears('click', 'button');
      void saver.current!().then((answer) => { free = answer; });
    });
    await settle();
    expect([free, refused(screen)]).toEqual([false, '“Billing” could not be renamed. There is one with this name.']);
    // Any other button takes along what is typed as well.
    await click(at(screen, 'name work:w3'));
    leaving('data-work-rename', () => void nameField(screen).onDone('Relaunch', false));
    await act(async () => void hears('click', 'button'));
    await settle();
    expect(changes().at(-1)).toBe('PATCH w3 {"name":"Relaunch"}');
    // With nothing typed a press is a press.
    expect(hears('mousedown', 'button')).toBe(false);
    await screen.unmount();
    expect([win.listeners.get('mousedown')?.size, win.listeners.get('click')?.size]).toEqual([0, 0]);
  });

  it('saves a context that is still written', async () => {
    const screen = await openStep();
    await pick(screen, 'menu work:w2', { do: 'context' });
    leaving('data-work-context-field', () => void contextField(screen).onSave('Invoices of the shop', null));
    expect((await leave())()).toBe(true);
    expect(changes()).toEqual(['PATCH w2 {"context":"Invoices of the shop","contextWas":null}']);
  });

  describe('with a context that the server did not take', () => {
    /** What the field of a context draws. Null while none is open. */
    let drawn: ReactNode;
    const Field = (props: ContextFieldProps) => {
      drawn = ContextField(props);
      useEffect(() => () => { drawn = null; }, []);
      return null;
    };
    const elsewhere = { closest: () => null };
    /** The step with the field itself in it, so that what is typed goes all the way. */
    const openAll = (list?: WorkstreamsAnswer, more?: Partial<Parameters<typeof WorkstreamsStep>[0]>) =>
      openStep(list, more, (shown) => findAll(shown, (el) => el.type === ContextField).map(({ props }) => <Field key={`${props.kind}:${props.id}`} {...(props as unknown as ContextFieldProps)} />));
    const box = () => byAttr(drawn, 'data-work-context-field') as { value: string; 'data-work-context-field': string; onChange: (event: unknown) => void; onBlur: () => void };
    /** The one that stands open, with its text. */
    const open = () => (hasAttr(drawn, 'data-work-context-field') ? [box()['data-work-context-field'], box().value] : null);
    /** The keyboard goes into the field that is open. */
    const into = () => {
      const own = box()['data-work-context-field'];
      focused = { dataset: { workContextField: own }, closest: (asked) => (asked.includes('data-work-context-field') ? { blur: () => { focused = elsewhere; box().onBlur(); } } : null) };
    };
    const typeIn = async (text: string) => {
      into();
      await act(async () => box().onChange({ target: { value: text } }));
    };
    const leaveField = async () => {
      await act(async () => (focused!.closest('data-work-context-field') as { blur: () => void }).blur());
      await settle();
    };
    /** Opens the field of one, types in it and presses somewhere else. */
    const write = async (screen: Mounted, one: string, text: string) => {
      focused = null;
      await pick(screen, `menu ${one}`, { do: 'context' });
      await typeIn(text);
      await leaveField();
    };
    /** Continue as a press with the mouse: the window hears of it first. Tells what each of `times` presses came to. */
    const pressContinue = async (times = 1) => {
      const free: unknown[] = Array.from({ length: times }, () => 'still waits');
      focused ??= elsewhere;
      await act(async () => {
        for (let i = 0; i < times; i++) {
          for (const heard of [...(win.listeners.get('click') ?? [])]) heard({ target: { closest: (selector: string) => (selector === 'button' ? {} : null) } });
          void saver.current!().then((answer) => { free[i] = answer; });
        }
      });
      await settle();
      return () => (times === 1 ? free[0] : free);
    };
    /** The next request has no answer until the function is called that this returns. */
    const later = () => {
      let answer = () => {};
      http.mockImplementationOnce((url, init) => new Promise((done) => {
        answer = () => {
          const { body, status } = server.handle(String(url), init?.method, init?.body as string)!;
          done(reply(body, status));
        };
      }));
      return async () => { await act(async () => answer()); await settle(); };
    };
    const sent = (text: string | null, was: string | null = null, id = 'w2') => `PATCH ${id} ${JSON.stringify({ context: text, contextWas: was })}`;
    const [ONE, MORE] = ['Invoices of the shop', 'Invoices of the shop and the cafés'];
    beforeEach(() => { drawn = null; });
    afterEach(() => {
      for (const id of ['w1', 'w2', 'w3']) forgetTypedContext('work', id);
      forgetTypedContext('group', 'g1');
    });

    it('sends it once more, stays when that does not work either, and then lets the person go', async () => {
      const screen = await openAll();
      server.refusals.push(NOT_SAVED);
      await write(screen, 'work:w2', `${ONE} `);
      // The field says so itself, next to what was typed.
      expect([changes(), refused(screen), open()]).toEqual([[sent(ONE)], '', ['work:w2', `${ONE} `]]);
      server.refusals.push({ ...NOT_SAVED, error: 'T3 is starting.' });
      // Also for somebody who presses twice at once
      expect((await pressContinue(2))()).toEqual([false, false]);
      expect([changes(), refused(screen)]).toEqual([[sent(ONE), sent(ONE)], 'The context of “Billing” is not saved. T3 is starting.']);
      // Whoever has read that can go. It is sent once more, and the text is still there.
      server.refusals.push(NOT_SAVED);
      expect((await pressContinue())()).toBe(true);
      expect([changes().length, typedContext('work', 'w2')?.text]).toEqual([3, `${ONE} `]);
      await screen.unmount();

      // It stands open for whoever comes back, and is saved as they go on.
      focused = null;
      const again = await openAll();
      expect(open()).toEqual(['work:w2', `${ONE} `]);
      expect((await pressContinue())()).toBe(true);
      expect([changes().length, server.list.workstreams[1].context, typedContext('work', 'w2'), open()]).toEqual([4, ONE, null, null]);
      await again.unmount();
      // A replay changes nothing.
      keepTypedContext('group', 'g1', { text: 'The shop', was: null });
      const replay = await openAll(undefined, { live: false });
      expect([open(), (await pressContinue())(), changes().length]).toEqual([null, true, 4]);
    });

    it('sends only the newest text, once, when the person corrected it before they went on', async () => {
      const screen = await openAll();
      server.refusals.push(NOT_SAVED);
      await write(screen, 'work:w2', ONE);
      await typeIn(MORE);
      expect((await pressContinue())()).toBe(true);
      expect([changes(), server.list.workstreams[1].context, typedContext('work', 'w2'), refused(screen)]).toEqual([[sent(ONE), sent(MORE)], MORE, null, '']);
      // An empty one is a text as well
      server.refusals.push(NOT_SAVED, NOT_SAVED);
      await write(screen, 'work:w2', '');
      expect((await pressContinue())()).toBe(false);
      expect([changes().slice(2), open()]).toEqual([[sent(null, MORE), sent(null, MORE)], ['work:w2', '']]);
      expect((await pressContinue())()).toBe(true);
      expect([server.list.workstreams[1].context, typedContext('work', 'w2')]).toEqual([null, null]);
    });

    it('keeps what is typed while it is sent once more, and stays with whoever types', async () => {
      const screen = await openAll();
      server.refusals.push(NOT_SAVED);
      await write(screen, 'work:w2', ONE);
      const answer = later();
      const free = await pressContinue();
      await typeIn(MORE);
      await answer();
      expect([free(), open(), typedContext('work', 'w2'), refused(screen)]).toEqual([false, ['work:w2', MORE], { text: MORE, was: ONE }, '']);
      expect((await pressContinue())()).toBe(true);
      expect([changes(), server.list.workstreams[1].context, typedContext('work', 'w2')]).toEqual([[sent(ONE), sent(ONE), sent(MORE, ONE)], MORE, null]);
    });

    it('forgets none of them when another one is saved after it', async () => {
      const screen = await openAll();
      server.refusals.push(NOT_SAVED);
      await write(screen, 'work:w2', ONE);
      focused = null;
      await pick(screen, 'menu work:w1', { do: 'context' });
      await typeIn('The shop');
      expect((await pressContinue())()).toBe(false);
      await come();
      expect([changes(), refused(screen), open()]).toEqual([[sent(ONE), sent('The shop', null, 'w1')], 'The context of “Billing” is not saved.', ['work:w2', ONE]]);
      expect((await pressContinue())()).toBe(true);
      expect([changes().at(-1), server.list.workstreams[1].context]).toEqual([sent(ONE), ONE]);
      // Two at a time are named together
      server.refusals.push(NOT_SAVED, NOT_SAVED, NOT_SAVED);
      await write(screen, 'work:w3', 'The website');
      await write(screen, 'group:g1', 'All of the shop');
      expect((await pressContinue())()).toBe(false);
      expect(refused(screen)).toBe('The context of “Northwind” and “Website relaunch” is not saved. It did not answer.');
      // The next press sends the one that is open once more, and leads on. The other is still kept.
      expect((await pressContinue())()).toBe(true);
      expect([server.list.groups[0].context, typedContext('group', 'g1'), typedContext('work', 'w3')?.text]).toEqual(['All of the shop', null, 'The website']);
    });

    it('holds nobody up over a workstream that they took out of the list', async () => {
      const screen = await openAll();
      server.refusals.push(NOT_SAVED);
      await write(screen, 'work:w2', ONE);
      keepTypedContext('work', 'w3', { text: 'The website', was: null });
      focused = null;
      await pick(screen, 'dismiss work:w2', { do: 'dismiss', how: { why: 'out_of_date' } });
      // Its field makes room for another one that is not saved
      expect(open()).toEqual(['work:w3', 'The website']);
      expect((await pressContinue())()).toBe(true);
      expect(changes()).toEqual([sent(ONE), 'POST w2/dismiss {"why":"out_of_date"}', sent('The website', null, 'w3')]);
      // Once it is back, so is what was typed
      await click(at(screen, 'away'));
      await click(at(screen, 'back work:w2'));
      await come();
      expect(open()).toEqual(['work:w2', ONE]);
      // Another window takes it out while Continue waits
      const answer = later();
      const free = await pressContinue();
      server.list = { ...server.list, workstreams: server.list.workstreams.filter(({ id }) => id !== 'w2') };
      await news();
      server.refusals.push({ ...NOT_SAVED, status: 404, error: 'This workstream is no longer in the list.' });
      await answer();
      expect([free(), refused(screen), typedContext('work', 'w2')?.text]).toEqual([true, '', ONE]);
    });

    it('closes an open menu, which the field of a saved one waits for', async () => {
      const screen = await openAll();
      await pick(screen, 'menu work:w2', { do: 'context' });
      await typeIn(ONE);
      await openMenu(screen, 'menu work:w3');
      await leaveField();
      expect([changes(), open()]).toEqual([[sent(ONE)], ['work:w2', ONE]]);
      expect((await pressContinue())()).toBe(true);
      expect([menu(screen).menu, open(), typedContext('work', 'w2')]).toEqual([null, null, null]);
    });

    it('leaves the question which of two texts stays to the person', async () => {
      const screen = await openAll();
      server.list = foundWork({ workstreams: foundWork().workstreams.map((one) => (one.id === 'w2' ? { ...one, context: 'Theirs' } : one)) });
      await write(screen, 'work:w2', ONE);
      expect([changes(), hasAttr(drawn, 'data-work-context-changed')]).toEqual([[sent(ONE)], true]);
      expect((await pressContinue())()).toBe(false);
      expect([changes().length, refused(screen)]).toEqual([1, 'The context of “Billing” is not saved.']);
      expect((await pressContinue())()).toBe(true);
      expect([changes().length, server.list.workstreams[1].context, typedContext('work', 'w2')?.text]).toEqual([1, 'Theirs', ONE]);
    });
  });

  it('waits for every change on its way, and for one that is taken back', async () => {
    const screen = await openStep();
    await pick(screen, 'menu work:w1', { do: 'move', groupId: 'g2' });
    server.refusals.push({ status: 404, error: 'This can no longer be taken back.' });
    let free = await act(async () => {
      (byAttr(screen.view(), 'data-work-undo').onClick as () => void)();
      return saver.current!();
    });
    expect([free, refused(screen)]).toEqual([false, 'This could not be taken back. This can no longer be taken back.']);
    expect((await leave())()).toBe(true);
    // The first of two is refused, and the second one is not.
    server.refusals.push(NO_ANSWER);
    const { onAct } = menu(screen);
    const open = (id: string) => ({ kind: 'work' as const, id, page: 'all' as const, at: { left: 0, top: 0, width: 0, height: 0 }, end: true, from: 'row' as const });
    free = await act(async () => {
      onAct(open('w3'), { do: 'dismiss', how: { why: 'wrong' } });
      onAct(open('w2'), { do: 'move', groupId: 'g2' });
      return saver.current!();
    });
    expect([free, changes().slice(-2)]).toEqual([false, ['POST w3/dismiss {"why":"wrong"}', 'PATCH w2 {"groupId":"g2"}']]);
  });

  it('takes a change back before it saves a name that is still typed', async () => {
    const screen = await openStep();
    await pick(screen, 'menu work:w1', { do: 'move', groupId: 'g2' });
    await click(at(screen, 'name work:w2'));
    leaving('data-work-rename', () => void nameField(screen).onDone('Invoices', false));
    // The window hears of the press first and leaves the field to the button.
    const on = ['button', '[data-work-undo]'];
    await act(async () => {
      for (const heard of [...(win.listeners.get('click') ?? [])]) heard({ target: { closest: (selector: string) => (on.includes(selector) ? {} : null) } });
    });
    expect(isOpen(screen, NameField)).toBe(true);
    await undo(screen);
    expect(changes()).toEqual(['PATCH w1 {"groupId":"g2"}', 'POST undo {"undo":"back"}', 'PATCH w2 {"name":"Invoices"}']);
    expect(said(screen)).toBe('Renamed “Billing” to “Invoices”.');
  });

  it('keeps a refusal in sight beside what worked after it', async () => {
    const screen = await openStep();
    const button = () => byAttr(screen.view(), 'data-work-undo').children;
    /** Moves one, types a name for another and presses Undo. */
    const both = async (id: string, name: string, ...refusals: typeof server.refusals) => {
      await pick(screen, `menu work:${id}`, { do: 'move', groupId: server.list.workstreams.find((one) => one.id === id)!.groupId === 'g1' ? 'g2' : 'g1' });
      await click(at(screen, 'name work:w2'));
      leaving('data-work-rename', () => void nameField(screen).onDone(name, false));
      server.refusals.push(...refusals);
      await undo(screen);
    };
    await both('w1', 'Invoices', NOT_SAVED);
    // Only the newest change can be taken back.
    expect([refused(screen), said(screen), button()]).toEqual(['This could not be taken back. It did not answer.', 'Renamed “Billing” to “Invoices”.', 'Undo']);
    await undo(screen);
    expect([refused(screen), said(screen), changes().at(-1)]).toEqual(['', '', 'POST undo {"undo":"back"}']);
    // When neither works, both are said, and the first can still be tried again.
    await both('w3', 'Online store', NOT_SAVED, { ...NOT_SAVED, status: 409, error: 'There is one with this name.' });
    expect([refused(screen), said(screen), button()]).toEqual([
      'This could not be taken back. It did not answer. “Billing” could not be renamed. There is one with this name.', '', 'Try again',
    ]);
    await undo(screen);
    expect([refused(screen), hasAttr(screen.view(), 'data-work-undo')]).toEqual(['', false]);
  });

  it('holds nobody up for longer than a moment when no answer comes', async () => {
    const screen = await openStep();
    vi.useFakeTimers();
    http.mockImplementation(() => new Promise(() => undefined));
    await pick(screen, 'menu work:w1', { do: 'move', groupId: 'g2' });
    // It shows at once all the same.
    expect(rows(screen).map((one) => one.length)).toEqual([2, 4]);
    const free = await leave();
    expect(free()).toBe('still waits');
    await act(async () => vi.advanceTimersByTime(3_900));
    expect(free()).toBe('still waits');
    await act(async () => vi.advanceTimersByTime(200));
    await settle();
    expect(free()).toBe(true);
  });
});
