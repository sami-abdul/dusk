import { act, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ModelEffortPicker } from '@/components/composer/ModelEffortPicker';
import { mount, stubWindow, unmountAll } from '@/components/onboarding/__tests__/harness';
import { pr11Api } from '@/lib/pr11-api';
import type { ModelEffortSelection, ProviderCatalogEntry } from '@/lib/pr11-types';
import type { DashboardSnapshot, InboxCard } from '@/lib/types';
import { t3State } from '@/lib/__tests__/t3-state';
import { AgentPlan, AgentStartLine } from '../AgentStartLine';
import { useAgentStart, type AgentStartChoice } from '../useAgentStart';
import { cardAtWork, dueCard, messageCard, project, snapshotOf } from './request-builders';

/* Where the words of a card start an agent, and with what, as the box shows and sends it. */

const plan = (providerId: string, ...models: string[]): ProviderCatalogEntry => ({
  providerId, label: `Plan ${providerId}`, provider: 'claudeAgent', status: 'ok',
  models: models.map((id) => ({ id, label: id, options: [{ id: 'effort', label: 'Effort', choices: [{ value: 'low', label: 'Low' }, { value: 'high', label: 'High' }] }] })),
}) as ProviderCatalogEntry;
/** What T3 has on each machine. */
let plans: Record<string, ProviderCatalogEntry[]>;
const TIDYING = { provider: 'claude', model: 'haiku', options: { effort: 'low' } };
const cardPlans = { laptop: TIDYING };
const pick = (providerId: string, model: string, effort: string | null = null): ModelEffortSelection => ({ providerId, model, effort, effortOptionId: effort && 'effort' });

let kept: Map<string, string>;
let now: AgentStartChoice | null;
let draw: (next: { card?: InboxCard; snapshot?: DashboardSnapshot; typed?: boolean; files?: boolean }) => Promise<void>;
/** Opens the box of a card. `draw` puts later news into it, or what the person did. */
async function open(card = dueCard(), snapshot = snapshotOf([card], { cardPlans }), files = false, typed = files) {
  await mount(() => {
    const [shown, show] = useState({ card, snapshot, typed, files });
    draw = (next) => act(async () => show((before) => ({ ...before, ...next })));
    now = useAgentStart(shown.card, shown.snapshot, shown);
    return null;
  });
}
const on = (what: (box: AgentStartChoice) => void) => act(async () => what(now!));
/** What the box says, without its markup. */
const line = (files = false, onPickPlan?: () => void) => {
  const html = renderToStaticMarkup(<AgentStartLine at={now!} files={files} onPickPlan={onPickPlan} />);
  return { html, text: html.replace(/<select.*?<\/select>/gs, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() };
};
const options = (html: string) => [...html.matchAll(/<option([^>]*)>([^<]*)</g)].map(([, how, text]) => (how.includes('disabled') ? `(${text})` : text));

beforeEach(() => {
  kept = new Map();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  stubWindow({ location: { search: '', href: 'http://localhost/', hostname: 'localhost' }, setInterval, clearInterval, sessionStorage: {
    getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, text: string) => void kept.set(key, text),
  } });
  const codex = plan('codex', 'gpt');
  plans = { laptop: [plan('claude', 'opus', 'haiku'), { ...codex, models: [...codex.models, { id: 'plain', label: 'plain' }] }], studio: [plan('claude', 'opus')] };
  vi.spyOn(pr11Api, 'getProviderCatalog').mockImplementation(async (id) => plans[id!]);
  vi.spyOn(pr11Api, 'getPlanRooms').mockResolvedValue({});
});
afterEach(async () => {
  await unmountAll();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('The box of a card without a thread', () => {
  it('begins with the place that the server suggests and the plan picked for tidying', async () => {
    await open();
    expect(now).toMatchObject({ start: { environmentId: 'laptop', projectId: 'p-shop', plan: TIDYING }, plan: pick('claude', 'haiku', 'low'), byT3: false, problem: null, elsewhere: null });
    expect(line().text).toBe('Starts an agent on Laptop in Shop');
    expect(options(line().html)).toEqual(['Laptop', 'Studio', 'Shop', 'Website']);
  });

  it('leaves the plan to T3 where none is picked for tidying that can start one, and says which it takes', async () => {
    await open(dueCard(), snapshotOf([dueCard()]));
    expect(now).toMatchObject({ start: { environmentId: 'laptop', projectId: 'p-shop' }, plan: pick('claude', 'opus', 'high'), byT3: true });
    expect(now!.start).not.toHaveProperty('plan');
  });

  it('goes to another machine with the project of the same name, and with the plan of that machine', async () => {
    await open();
    await on((box) => box.pickMachine('studio'));
    expect(now).toMatchObject({ start: { environmentId: 'studio', projectId: 'p-far' }, elsewhere: 'Studio', byT3: true, plans: [{ providerId: 'claude' }] });
    expect(now!.start).not.toHaveProperty('plan');
    // The only project there is no choice.
    expect(line().html.match(/<select/g)).toHaveLength(1);
    // The window keeps it for this card, and for no other one.
    await unmountAll();
    await open();
    expect(now!.start).toMatchObject({ environmentId: 'studio' });
    await unmountAll();
    await open(dueCard({ id: 'card-other' }));
    expect(now!.start).toMatchObject({ environmentId: 'laptop' });
  });

  it('takes another project and another plan, or what T3 picks', async () => {
    await open();
    await on((box) => box.pickProject('p-site'));
    await on((box) => box.pickPlan(pick('codex', 'gpt', 'high')));
    expect(now).toMatchObject({ start: { environmentId: 'laptop', projectId: 'p-site', plan: { provider: 'codex', model: 'gpt', options: { effort: 'high' } } }, plan: pick('codex', 'gpt', 'high'), byT3: false });
    // A model without levels has no effort to send.
    await on((box) => box.pickPlan(pick('codex', 'plain')));
    expect(now!.start!.plan).toEqual({ provider: 'codex', model: 'plain' });
    await on((box) => box.pickPlan(null));
    expect(now).toMatchObject({ plan: pick('claude', 'opus', 'high'), byT3: true });
    expect(now!.start).toEqual({ environmentId: 'laptop', projectId: 'p-site' });
    // Another machine has other plans, so the choice begins anew there.
    await on((box) => box.pickMachine('laptop'));
    expect(now!.start!.plan).toEqual(TIDYING);
  });

  it('goes back to the usual plan when the picked one is gone there', async () => {
    await open();
    await on((box) => box.pickPlan(pick('codex', 'gpt', 'high')));
    plans.laptop = plans.laptop.slice(0, 1);
    await on((box) => box.readPlans());
    expect(now).toMatchObject({ plan: pick('claude', 'haiku', 'low'), start: { plan: TIDYING } });
  });

  it('stays where the words were typed for, whatever the server suggests meanwhile', async () => {
    await open();
    const news = dueCard({ start: { environmentId: 'studio', projectId: 'p-far' } });
    await draw({ typed: true });
    await draw({ card: news });
    expect(now!.start).toMatchObject({ environmentId: 'laptop', projectId: 'p-shop' });
    // Also after a look at another card, and with another plan.
    await on((box) => box.pickPlan(pick('codex', 'gpt', 'high')));
    await unmountAll();
    await open(news, snapshotOf([news], { cardPlans }), false, true);
    expect(now!.start).toMatchObject({ environmentId: 'laptop', projectId: 'p-shop' });
    await draw({ typed: false });
    expect(now!.start).toMatchObject({ environmentId: 'studio', projectId: 'p-far' });
  });

  it('stays on that machine too while the person has not picked a project there', async () => {
    const card = dueCard({ start: { environmentId: 'laptop', projectId: null } });
    await open(card, snapshotOf([card], { cardPlans }), false, true);
    await draw({ card: dueCard({ start: { environmentId: 'studio', projectId: 'p-far' } }) });
    expect(now).toMatchObject({ place: { id: 'laptop' }, start: null, problem: { title: 'Pick a project first' } });
  });

  it('tells for a moment that the plan changed by itself, and nothing of what the person picked', async () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(10_000);
    const card = dueCard();
    await open(card, undefined, false, true);
    // What shows for the first time is no news.
    expect(now!.isNews()).toBe(false);
    // The plan picked for tidying has no room any more, so T3 picks one.
    await draw({ snapshot: snapshotOf([card]) });
    expect(now).toMatchObject({ byT3: true, plan: pick('claude', 'opus', 'high') });
    expect(now!.isNews()).toBe(true);
    clock.mockReturnValue(11_500);
    expect(now!.isNews()).toBe(false);
    // T3 would take another model than a moment ago. What goes out names none.
    const projects = [project('p-shop', 'Shop', 'laptop', { defaultModel: 'haiku' }), project('p-far', 'Shop', 'studio')];
    await draw({ snapshot: snapshotOf([card], { projects }) });
    expect([now!.plan?.model, now!.isNews()]).toEqual(['haiku', true]);
    for (const change of [(box: AgentStartChoice) => box.pickPlan(pick('codex', 'gpt', 'high')), (box: AgentStartChoice) => box.pickMachine('studio')]) {
      await on(change);
      expect(now!.isNews()).toBe(false);
    }
  });

  it('waits for a project when nobody can tell which one it is', async () => {
    const card = dueCard({ start: { environmentId: 'laptop', projectId: null } });
    await open(card, snapshotOf([card], { cardPlans }));
    expect(now).toMatchObject({ start: null, problem: { title: 'Pick a project first' } });
    expect(line().text).toBe('Starts an agent on Laptop in Pick a project');
    await on((box) => box.pickProject('p-site'));
    expect(now).toMatchObject({ start: { projectId: 'p-site' }, problem: null });
  });

  it('starts no agent on another computer while files are attached', async () => {
    await open(undefined, undefined, true);
    expect(now!.problem).toBeNull();
    expect(options(line(true).html)).toEqual(['Laptop', '(Studio · Takes no files)', 'Shop', 'Website']);
    await on((box) => box.pickMachine('studio'));
    expect(now!.problem).toEqual({ title: 'Files stay on this computer', description: 'Remove them, or let the agent start on this computer and not on Studio.' });
  });

  it('says why nothing can start, and leads to Connections', async () => {
    const { machines } = t3State();
    const off = machines.map((one) => ({ ...one, state: 'off' as const }));
    const card = dueCard({ start: null });
    await open(card, snapshotOf([card], { t3: { ...t3State(), machines: off } }));
    expect(now).toMatchObject({ start: null, problem: { title: 'No computer can start an agent now' } });
    expect(line().text).toBe('No connected computer can start an agent now. Open Connections');
    expect(line().html).toContain('href="?view=settings&amp;tab=connections"');
    await draw({ snapshot: snapshotOf([card], { t3: { ...t3State(), machines: off.slice(0, 1) } }) });
    expect(line().text).toBe('Laptop is turned off. Turn it on in Settings, Connections. Open Connections');
    // Without any machine it says the same.
    await draw({ snapshot: snapshotOf([card], { t3: { ...t3State(), machines: [] }, projects: [] }) });
    expect(now!.problem).toMatchObject({ description: 'Connect one in Settings, Connections. What you typed is kept.' });
  });

  it('says so when the machine it was on cannot start one any more', async () => {
    await open();
    await draw({ typed: true });
    const [laptop, studio] = t3State().machines;
    await draw({ snapshot: snapshotOf([dueCard()], { t3: { ...t3State(), machines: [{ ...laptop, state: 'read_only' }, studio] } }) });
    expect(now!.problem).toEqual({ title: 'No agent can start there now', description: 'Dusk can read Laptop, but not start threads there. Allow replies for it in Settings, Connections.' });
    expect(line().text).toBe('Starts an agent on Laptop Dusk can read Laptop, but not start threads there. Allow replies for it in Settings, Connections.');
    expect(options(line().html)).toEqual(['(Laptop · Read only)', 'Studio']);
  });

  it('never starts one through the t3 command, for which a second try is a second agent', async () => {
    const card = dueCard({ start: { environmentId: 'studio', projectId: 'p-far' } });
    const own = { ...project('p-own', 'Orchard', ''), environmentId: undefined };
    await open(card, snapshotOf([card], { t3: { ...t3State(), machines: t3State().machines.slice(1) }, projects: [own, project('p-far', 'Shop', 'studio')] }));
    expect(line().text).toBe('Starts an agent on Studio in Shop');
    expect(line().html).not.toContain('<select');
  });

  it('is none for a card that has its thread, is closed, or is for somebody else', async () => {
    for (const card of [cardAtWork(), dueCard({ status: 'done' }), messageCard(), dueCard({ kind: 'auth_grant' }), dueCard({ source: 'health' })]) {
      await open(card);
      expect(now).toBeNull();
      await unmountAll();
    }
  });

  it('explains when a tidying plan reads card words first, and links to picking one otherwise', async () => {
    const card = dueCard();
    await open(card, snapshotOf([card], { cardPlans, readsCardWords: true }));
    expect(now!.isRead).toBe(true);
    expect(line(false, () => {}).text).toBe('If this needs an agent, it starts on Laptop in Shop');

    // Without a plan, the hint links to picking one for tidying.
    await draw({ snapshot: snapshotOf([card], { cardPlans }) });
    expect(now!.isRead).toBe(false);
    expect(line(false, () => {}).text).toBe('Starts an agent on Laptop in Shop It cannot put this card off, close it or hide it. Pick a plan for tidying to write that here too.');

    // With readsCardWords and all computers closed, words without files stay sendable while files still block.
    const off = t3State().machines.map((one) => ({ ...one, state: 'off' as const }));
    await draw({ card: dueCard({ start: null }), snapshot: snapshotOf([dueCard({ start: null })], { t3: { ...t3State(), machines: off }, readsCardWords: true }), files: false });
    expect(now!.problem).toBeNull();
    expect(line().text).toBe('No connected computer can start an agent now. You can still write when to show this again, or to close or hide it. Open Connections');
    await draw({ files: true });
    expect(now!.problem).toMatchObject({ title: 'No computer can start an agent now' });
  });
});

describe('The plan in the box', () => {
  const chip = async () => {
    const view = await mount(() => AgentPlan({ at: now! }));
    return { ...view, words: view.markup().replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() };
  };

  it('is the one that the agent gets, and lets T3 pick', async () => {
    await open();
    const { words, view } = await chip();
    expect(words).toContain('Plan claude');
    const picker = view() as { type: unknown; props: { t3Default: { picked: boolean; onPick: () => void }; providerId: string; model: string; effort: string | null } };
    expect([picker.type, picker.props.providerId, picker.props.model, picker.props.effort, picker.props.t3Default.picked]).toEqual([ModelEffortPicker, 'claude', 'haiku', 'low', false]);
    await act(async () => picker.props.t3Default.onPick());
    expect(now!.byT3).toBe(true);
  });

  it('is left out where the machine names no plan, or none can start there', async () => {
    plans.laptop = [];
    await open();
    expect((await chip()).markup()).toBe('');
    await unmountAll();
    const card = dueCard({ start: null });
    await open(card, snapshotOf([card]));
    expect((await chip()).markup()).toBe('');
  });
});
