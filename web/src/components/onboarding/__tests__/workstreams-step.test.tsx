import { act } from 'react';
import { BRAND } from '@dusk/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { notifyWorkstreamsFound } from '@/lib/live-events';
import type { WorkstreamsAnswer } from '@/lib/types';
import { foundWork, group, workServer, workstream } from '../../workstreams/__tests__/found-work';
import { GroupMenu, WorkMenu } from '../../workstreams/WorkMenu';
import { WorkNameField } from '../../workstreams/WorkNameField';
import { WorkstreamsStep } from '../WorkstreamsStep';
import { byAttr, byType, call, click, findAll, hasAttr, mount, reply, settle, stubWindow, unmountAll, type Mounted } from './harness';

const http = vi.fn<typeof fetch>();
const onPickPlan = vi.fn();
const onContinue = vi.fn();
let server: ReturnType<typeof workServer>;
let saver: { current: (() => Promise<boolean>) | null };
/** The places the keyboard was sent to. */
let went: string[];
/** Set by a test for something that has the focus. */
let focused: unknown;

beforeEach(() => {
  vi.stubGlobal('fetch', http);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  stubWindow();
  server = workServer();
  saver = { current: null };
  went = [];
  focused = null;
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

/** The step as somebody opens it, with a list on the server. */
async function openStep(list?: WorkstreamsAnswer, more: Partial<Parameters<typeof WorkstreamsStep>[0]> = {}) {
  if (list) server.list = list;
  const screen = await mount(() => WorkstreamsStep({ live: true, planName: 'Studio Max', touch: false, saver, onPickPlan, onContinue, onBack: vi.fn(), ...more }));
  await settle();
  return screen;
}
const plain = (html: string) => html.replace(/<[^>]*>/g, ' ').replaceAll('&#x27;', "'").replaceAll('&amp;', '&').replace(/\s+/g, ' ').trim();
const part = (html: string, start: RegExp) => plain(html.match(start)?.[1] ?? '');
/** What the screen says: its title, its text, and why no plan sorted the list. */
const words = (screen: Mounted) => {
  const html = screen.markup();
  return [part(html, /data-onb-title="true">(.*?)<\/h1>/), part(html, /class="onb-copy">(.*?)<\/p>/)];
};
const view = (screen: Mounted) => byAttr(screen.view(), 'data-onb-work')['data-onb-work'];
const why = (screen: Mounted) => part(screen.markup(), /data-work-why="[^"]*"><p>(.*?)<\/p>/);
const notes = (screen: Mounted) => [...screen.markup().matchAll(/data-work-note="true">(.*?)<\/p>/g)].map((m) => plain(m[1]));
const said = (screen: Mounted) => part(screen.markup(), /data-work-said="true">(.*?)<\/p>/);
const refused = (screen: Mounted) => part(screen.markup(), /data-work-refused="true">(.*?)<\/p>/);
const COUNTED = 'Only your own open threads count, not settled ones or those that agents started.';
/** Each group with its rows, as they are read. */
const rows = (screen: Mounted) => [...screen.markup().matchAll(/<section[^>]*data-work-group.*?<\/section>/g)].map(([html]) => [
  part(html, /<h2[^>]*>(.*?)<\/h2>/), ...[...html.matchAll(/<li[^>]*>(.*?)<\/li>/g)].map((m) => plain(m[1])),
]);
const at = (screen: Mounted, mark: string) => byAttr(screen.view(), 'data-work-at', mark);
const menu = (screen: Mounted, id: string) => {
  const found = findAll(screen.view(), (el) => el.type === WorkMenu && (el.props.work as { id: string }).id === id)[0];
  if (!found) throw new Error(`No menu for ${id}`);
  return found.props;
};
const field = (screen: Mounted) => byType(screen.view(), WorkNameField) as unknown as Parameters<typeof WorkNameField>[0];
const changes = () => server.asked.filter((one) => one !== 'GET');
const news = async () => { await act(async () => notifyWorkstreamsFound()); await settle(); };
/** A page with these places on it, for what the keyboard goes on to. */
const withPlaces = (...marks: string[]) => {
  vi.stubGlobal('CSS', { escape: (text: string) => text });
  vi.stubGlobal('document', {
    get activeElement() { return focused; },
    body: {},
    querySelector: (selector: string) => {
      const mark = /data-work-at="(.*)"\]$/.exec(selector)?.[1];
      return mark && marks.includes(mark) ? { focus: () => went.push(mark), matches: () => false, scrollIntoView: vi.fn() } : null;
    },
  });
};

describe('what the workstreams step shows', () => {
  it('lists the groups with their workstreams and what each has, under a name a person would use', async () => {
    const screen = await openStep(foundWork({ groups: [group('g1', 'Northwind', { loose: { tasks: 1, pullRequests: 0 } }), group('g2', 'Studio')] }));
    expect(view(screen)).toBe('list');
    expect(words(screen)).toEqual(["Here's what you're working on", 'Press a name to change it. The menu beside it moves, merges or hides it.']);
    expect(rows(screen)).toEqual([
      ['Northwind', 'Online store 12 threads · 4 pull requests · 6 tasks', 'Billing 1 thread · 1 pull request', '1 task without a workstream'],
      ['Studio', 'Website relaunch 3 threads · 2 tasks', 'Hiring Nothing open'],
    ]);
    expect(screen.markup()).toContain('Sorted by Studio Max');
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
    server.refusals.push({ status: 500, error: 'It did not answer.' });
    const screen = await openStep();
    expect(view(screen)).toBe('unread');
    expect(words(screen)).toEqual(['Your workstreams could not be read', 'Press Try again, or Continue to go on without them for now.']);
    expect(screen.markup()).toContain(`${BRAND.name} did not send the list.`);
    expect(plain(screen.markup())).toContain('Try again');
    await click(at(screen, 'look'));
    await settle();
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
    server.list = foundWork();
    await news();
    expect(screen.markup()).toContain('Sorted by Studio Max');
    expect(changes()).toEqual(['POST find']);
  });

  it('looks once more on opening when work came since or the last look failed, and not when nothing did', async () => {
    const opened = async (list: WorkstreamsAnswer, live = true) => {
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
    // A replay leaves the list as it is.
    expect(await opened(foundWork({ unsorted: 2 }), false)).toEqual([]);
    expect(await opened(foundWork({ finding: { state: 'failed' } }), false)).toEqual([]);
  });

  it('says that there is nothing yet, or that the look did not work, and never one for the other', async () => {
    const nothing = { groups: [group('g1', 'Northwind')], workstreams: [] };
    const none = await openStep(foundWork(nothing));
    expect(view(none)).toBe('empty');
    expect(words(none)).toEqual(['No workstreams yet', 'You can go on. Workstreams appear by themselves as soon as there is work.']);
    expect(rows(none)).toEqual([]);
    await none.unmount();
    const failed = await openStep(foundWork({ ...nothing, finding: { state: 'failed', by: null, plan: null, note: 'T3 did not answer.' } }));
    expect(view(failed)).toBe('unfound');
    expect(words(failed)).toEqual(['Your workstreams could not be found', 'Press Look again, or Continue to go on without them for now.']);
    expect(failed.markup()).toContain('T3 did not answer.');
    server.asked = [];
    await click(at(failed, 'look'));
    await settle();
    expect(changes()).toEqual(['POST find']);
  });

  it.each([
    ['no_plan', { plan: null }, `Without a plan, ${BRAND.name} can only sort by T3 project. You can add one later in Settings.`, 'Pick a plan'],
    ['not_agreed', { plan: null }, 'Studio Max sorts your work as soon as you agree to it. Until then the list goes by T3 project.', 'Go to the plan'],
    ['off', { note: 'Tidying is off, so no plan sorts.' }, 'Tidying is off, so no plan sorts.', null],
    ['no_room', { note: null }, 'No plan could sort your work this time, so the list goes by T3 project.', null],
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

  it('names what is not in the list, and keeps an old list when a new one cannot be read', async () => {
    const screen = await openStep(foundWork({
      finding: { missing: ['Tower'] }, tools: { configured: ['linear'], syncedAt: null, unavailable: ['linear'], signedOut: ['linear'] },
    }));
    expect(notes(screen)).toEqual([
      'Linear waits for a new sign-in. The work from there may be old or missing.',
      'Tower has not sent its threads yet. Its work comes in as soon as they are here.',
      COUNTED,
    ]);
    server.refusals.push({ status: 500, error: 'It did not answer.' });
    await news();
    expect(rows(screen)).toHaveLength(2);
    expect(notes(screen)[0]).toBe('The newest list could not be read, so this one may be old.');
  });

  it('shows a replay as it is, with nothing to change', async () => {
    const screen = await openStep(foundWork({ workstreams: [...foundWork().workstreams, workstream('w5', 'g2', 'Archive', { hidden: true })] }), { live: false });
    expect(rows(screen)).toHaveLength(2);
    expect(words(screen)[1]).toBe('This is a preview, so nothing changes here.');
    expect(findAll(screen.view(), (el) => el.type === WorkMenu || el.type === GroupMenu)).toEqual([]);
    expect(findAll(screen.view(), (el) => el.type === 'button' && String(el.props['data-work-at'] ?? '').startsWith('name'))).toEqual([]);
    expect(hasAttr(screen.view(), 'data-work-at', 'look')).toBe(false);
    await click(at(screen, 'hidden'));
    expect(screen.markup()).toContain('Archive');
    expect(hasAttr(screen.view(), 'data-work-show')).toBe(false);
  });
});

describe('putting the list right in setup', () => {
  it('changes a name where it stands, and the keyboard stays there', async () => {
    withPlaces('name work:w2', 'look');
    const screen = await openStep();
    await click(at(screen, 'name work:w2'));
    expect(field(screen)).toMatchObject({ name: 'Billing', label: 'Name of the workstream' });
    // The menu of that row is gone, or it would take the keyboard back as it closes.
    expect(() => menu(screen, 'w2')).toThrow();
    await call(field(screen).onSave, 'Invoices', true);
    expect(changes()).toEqual(['PATCH w2 {"name":"Invoices"}']);
    expect(rows(screen)[0][2]).toBe('Invoices 1 thread · 1 pull request');
    expect(hasAttr(screen.view(), 'data-changed', true)).toBe(true);
    expect(went).toEqual(['name work:w2']);
    // Left with the mouse, the focus is wherever that went.
    await click(at(screen, 'name group:g2'));
    expect(field(screen).label).toBe('Name of the group');
    await call(field(screen).onSave, 'Office', false);
    expect(changes().slice(1)).toEqual(['PATCH groups/g2 {"name":"Office"}']);
    expect(went).toHaveLength(1);
    await click(at(screen, 'name work:w2'));
    await call(field(screen).onKeep, true);
    expect(changes()).toHaveLength(2);
    expect(went).toEqual(['name work:w2', 'name work:w2']);
  });

  it('says in the field why a name was not saved, and says when what it named is gone', async () => {
    const screen = await openStep();
    await click(at(screen, 'name work:w2'));
    server.refusals.push({ status: 409, error: 'There is one with this name.' });
    let answer: string | null = null;
    await call(async () => { answer = await field(screen).onSave('Online store', true); });
    expect(answer).toBe('There is one with this name.');
    expect(field(screen).name).toBe('Billing');
    expect(refused(screen)).toBe('');
    server.refusals.push({ status: 404, error: 'It is gone.' });
    server.list = foundWork({ workstreams: foundWork().workstreams.filter((one) => one.id !== 'w2') });
    await call(async () => { answer = await field(screen).onSave('Invoices', true); });
    await settle();
    expect(answer).toBeNull();
    expect(findAll(screen.view(), (el) => el.type === WorkNameField)).toEqual([]);
    expect(refused(screen)).toBe('“Billing” is no longer in the list. This is the list as it is now.');
    expect(rows(screen)[0]).toHaveLength(2);
  });

  it('moves, merges and hides, says what came of it, and takes it back', async () => {
    withPlaces('menu work:w1', 'menu work:w2', 'menu work:w3', 'menu work:w4', 'hidden');
    const screen = await openStep();
    await call(menu(screen, 'w1').onMove, { groupId: 'g2' });
    await settle();
    expect(said(screen)).toBe('“Online store” moved to Studio.');
    expect(rows(screen).map((one) => one.length)).toEqual([2, 4]);
    await click(byAttr(screen.view(), 'data-work-undo'));
    await settle();
    expect(said(screen)).toBe('“Online store” is back as it was.');
    expect(hasAttr(screen.view(), 'data-work-undo')).toBe(false);
    expect(rows(screen).map((one) => one.length)).toEqual([3, 3]);

    await call(menu(screen, 'w1').onMove, { newGroup: 'Harbour' });
    await settle();
    expect(said(screen)).toBe('“Online store” moved to the new group Harbour.');
    expect(rows(screen).at(-1)?.[0]).toBe('Harbour');

    await call(menu(screen, 'w2').onMerge, server.list.workstreams[2]);
    await settle();
    expect(said(screen)).toBe('“Billing” is part of “Website relaunch” now.');
    expect(went.at(-1)).toBe('menu work:w3');

    await call(menu(screen, 'w3').onHide);
    await settle();
    expect(said(screen)).toBe('“Website relaunch” is hidden. The work goes on.');
    expect(plain(screen.markup())).toContain('1 workstream hidden');
    // The row after it takes the keyboard.
    expect(went.at(-1)).toBe('menu work:w4');
    expect(changes()).toEqual([
      'PATCH w1 {"groupId":"g2"}', 'POST undo {"undo":"back"}', 'PATCH w1 {"newGroup":"Harbour"}', 'POST w2/merge {"into":"w3"}', 'PATCH w3 {"hidden":true}',
    ]);
  });

  it('shows again what was hidden, a workstream or a whole group', async () => {
    const screen = await openStep();
    const groupMenu = findAll(screen.view(), (el) => el.type === GroupMenu)[1].props;
    await call(groupMenu.onHide);
    await settle();
    expect(said(screen)).toBe('Studio is hidden. The work in it goes on.');
    expect(rows(screen).map((one) => one[0])).toEqual(['Northwind']);
    expect(at(screen, 'hidden')['aria-expanded']).toBe(false);
    await click(at(screen, 'hidden'));
    expect(plain(screen.markup())).toContain('Studio Group with 2 workstreams Show again');
    await click(byAttr(screen.view(), 'data-work-show', 'g2'));
    await settle();
    expect(said(screen)).toBe('“Studio” shows again.');
    expect(rows(screen).map((one) => one[0])).toEqual(['Northwind', 'Studio']);
    expect(changes()).toEqual(['PATCH groups/g2 {"hidden":true}', 'PATCH groups/g2 {"hidden":false}']);
  });

  it('says what did not work and why, and leaves the list as it is', async () => {
    const screen = await openStep();
    server.refusals.push({ status: 500, error: 'It did not answer.' });
    await call(menu(screen, 'w1').onHide);
    await settle();
    expect(refused(screen)).toBe('“Online store” was not hidden. It did not answer.');
    expect(said(screen)).toBe('');
    expect(hasAttr(screen.view(), 'data-work-undo')).toBe(false);
    expect(rows(screen)[0]).toHaveLength(3);
    await call(menu(screen, 'w1').onMove, { groupId: 'g2' });
    await settle();
    expect(refused(screen)).toBe('');
    server.refusals.push({ status: 404, error: 'No such change.' });
    await click(byAttr(screen.view(), 'data-work-undo'));
    await settle();
    expect(refused(screen)).toBe('This can no longer be taken back.');
  });

  it('sends the keyboard to what was hidden once no row is left', async () => {
    withPlaces('hidden');
    const screen = await openStep(foundWork({ workstreams: foundWork().workstreams.slice(0, 1) }));
    await call(menu(screen, 'w1').onHide);
    await settle();
    expect(rows(screen)).toEqual([]);
    expect(view(screen)).toBe('list');
    expect(went).toEqual(['hidden']);
  });

  it('leaves the keyboard with somebody who went on to something else meanwhile', async () => {
    withPlaces('menu work:w1');
    focused = { id: 'another field' };
    const screen = await openStep();
    await call(menu(screen, 'w1').onMove, { groupId: 'g2' });
    await settle();
    expect(went).toEqual([]);
  });

  it('holds a newer list back while a menu or a name is open, and shows it after that', async () => {
    const screen = await openStep();
    await call(menu(screen, 'w1').onOpenChange, true);
    server.list = foundWork({ groups: [group('g1', 'Northwind Trading'), group('g2', 'Studio')] });
    await news();
    expect(rows(screen)[0][0]).toBe('Northwind');
    await call(menu(screen, 'w1').onOpenChange, false);
    expect(rows(screen)[0][0]).toBe('Northwind Trading');
  });

  it('closes what is open when its row leaves the list, so the next list is not held back for ever', async () => {
    const screen = await openStep();
    await call(menu(screen, 'w1').onMove, { groupId: 'g2' });
    await settle();
    await click(at(screen, 'name work:w2'));
    // Taking the move back brings a list in which another window has merged that row away.
    const gone = foundWork();
    server.before = { ...gone, workstreams: gone.workstreams.filter((one) => one.id !== 'w2') };
    await call(at(screen, 'name work:w3').onClick);
    await call(at(screen, 'name work:w2').onClick);
    server.look = () => server.before!;
    await click(at(screen, 'look'));
    await settle();
    expect(findAll(screen.view(), (el) => el.type === WorkNameField)).toEqual([]);
    server.list = foundWork({ groups: [group('g1', 'Northwind Trading'), group('g2', 'Studio')] });
    await news();
    expect(rows(screen)[0][0]).toBe('Northwind Trading');
  });

  it('gives the open name to whoever leads away from the step', async () => {
    const screen = await openStep();
    await click(at(screen, 'name work:w2'));
    expect(field(screen).saver).toBe(saver);
    await click(byAttr(screen.view(), 'data-onb-continue', true));
    expect(onContinue).toHaveBeenCalledTimes(1);
  });
});
