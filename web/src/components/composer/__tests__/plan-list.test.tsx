import { useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FluidProvider } from '@/lib/fluid-provider';
import { ModelEffortPicker, pickedWords, shortPlanName, type ModelEffortPickerProps } from '@/components/composer/ModelEffortPicker';
import { usePlanRooms } from '@/components/composer/usePlanRooms';
import { planWith } from '@/components/onboarding/__tests__/fixtures';
import { call, mount, stubWindow, unmountAll } from '@/components/onboarding/__tests__/harness';
import { pr11Api, type PlanQuota } from '@/lib/pr11-api';
import type { ProviderCatalogEntry } from '@/lib/pr11-types';

const plan = (providerId: string, provider: string, label: string, status: ProviderCatalogEntry['status'] = 'ok'): ProviderCatalogEntry => ({
  providerId, provider, label, status, models: [{ id: `${providerId}-model`, label: `${label} Model` }],
});
const plans = [
  plan('claude_work', 'claudeAgent', 'Studio Claude'),
  plan('codex', 'codex', 'Codex', 'limited'),
  plan('cursor', 'cursor', 'Cursor', 'signed_out'),
  plan('mystery', 'acpRegistry', 'Northwind Agent', 'unknown'),
];
const show = (props: Partial<ModelEffortPickerProps> = {}) => renderToStaticMarkup(
  <FluidProvider>
    <ModelEffortPicker entries={plans} providerId="claude_work" model="claude_work-model" effort="high" onSelect={() => undefined} {...props} />
  </FluidProvider>
);
/** The words and logos of one plan's button in the list. */
const row = (id: string, html = show({ mode: 'inline' })) => {
  const from = html.indexOf(`data-picker-provider="${id}"`);
  const button = html.slice(from, html.indexOf('</button>', from));
  return { html: button, logo: /data-logo="([^"]+)"/.exec(button)?.[1], text: button.replace(/^[^>]*>/, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() };
};

describe('the list of plans', () => {
  it('names every plan in full, next to its own logo', () => {
    expect(row('claude_work')).toMatchObject({ logo: 'claude', text: 'Studio Claude' });
    expect(row('codex').logo).toBe('openai');
    expect(row('cursor').logo).toBe('cursor');
  });

  it('says that a plan is signed out, and nothing of one that nobody checked', () => {
    expect(row('cursor').text).toBe('Cursor Signed out');
    expect(row('mystery').text).toBe('NA Northwind Agent');
  });

  it('marks the plan in use, not the one whose models are open', () => {
    expect(row('claude_work').html).toContain('lucide-check');
    expect(row('codex').html).not.toContain('lucide-check');
  });

  it('offers no effort for a model that T3 no longer lists, because that would set another model with it', () => {
    const choices = [{ value: 'low', label: 'Low' }, { value: 'high', label: 'High' }];
    const entries = [{ ...plans[0], models: [{ id: 'new', label: 'New', options: [{ id: 'effort', label: 'Effort', choices }] }] }];
    const shows = (model: string) => show({ mode: 'inline', entries, model }).includes('data-picker-effort-choice');
    expect([shows('new'), shows('last-year')]).toEqual([true, false]);
  });

  it('says what was picked by its names, and by the ID where it has none', () => {
    const choices = [{ value: 'xhigh', label: 'Extra high' }];
    const entries = [{ ...plans[0], models: [{ id: 'new', label: 'New', options: [{ id: 'effort', label: 'Effort', choices }] }] }];
    const says = (providerId: string, model: string, effort: string | null) => pickedWords(entries, { providerId, model, effort });
    expect([says('claude_work', 'new', 'xhigh'), says('claude_work', 'last-year', 'high'), says('gone', 'new', null)])
      .toEqual(['Studio Claude, New, Extra high', 'Studio Claude, last-year, High', 'gone, new']);
  });
});

describe('the room left in each plan', () => {
  const http = vi.fn<(url: string) => Promise<Response>>();
  const answer = (rooms: Record<string, Partial<PlanQuota>>) =>
    Response.json({ rooms: Object.fromEntries(Object.entries(rooms).map(([id, quota]) => [id, planWith(quota).quota])) });
  const say = (rooms: Record<string, Partial<PlanQuota>>) => http.mockResolvedValueOnce(answer(rooms));
  const full = (hours: number) => ({ headroomPct: 0, exhausted: true, healthy: false, resetsAt: new Date(Date.now() + hours * 3_600_000).toISOString() });
  /** The open list once the room was read. */
  const list = async (entries = plans) =>
    (await mount(() => ModelEffortPicker({ entries, providerId: 'claude_work', model: 'claude_work-model', onSelect: () => undefined, mode: 'inline' }))).markup();

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    stubWindow();
    vi.stubGlobal('fetch', http.mockReset());
  });
  afterEach(async () => {
    await unmountAll();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('stands under its name', async () => {
    say({ claude_work: { headroomPct: 63 }, mystery: { headroomPct: 8 } });
    const html = await list();
    expect(row('claude_work', html).text).toBe('Studio Claude 63% left');
    expect(row('mystery', html).text).toBe('NA Northwind Agent 8% left');
    expect(http.mock.calls.map(([url]) => url)).toEqual(['/api/providers/room']);
  });

  it('says of a full plan when it has room again: the time within a day, else the day', async () => {
    say({ claude_work: full(23), codex: full(25), mystery: { ...full(1), resetsAt: null } });
    const html = await list();
    expect(row('claude_work', html).text).toMatch(/^Studio Claude Room again \d{2}:\d{2}$/);
    // September is "Sept".
    expect(row('codex', html).text).toMatch(/^Codex Room again \d{2} \w{3,4}$/);
    expect(row('codex', html).html).toMatch(/title="Codex: Out of room\. Room again \d{2} \w{3,4}, \d{2}:\d{2}"/);
    expect(row('mystery', html).text).toBe('NA Northwind Agent Out of room');
    // Above the models of the plan in view, where the list may have scrolled it away.
    expect(html).toMatch(/Studio Claude<\/span><span class="[^"]*rounded-full[^"]*">Out of room<\/span>/);
  });

  it('says when some of the models of a plan have less', async () => {
    say({ claude_work: { headroomPct: 70, someLess: true }, mystery: { headroomPct: 0, someLess: true } });
    const html = await list();
    expect(row('claude_work', html).text).toBe('Studio Claude Up to 70% left');
    expect(row('claude_work', html).html).toContain('title="Studio Claude: Up to 70% left. Some of its models have less"');
    expect(row('mystery', html).text).toBe('NA Northwind Agent Less than 1% left');
  });

  it('waits for T3 where the last check found a plan full, and goes by its numbers', async () => {
    let late!: () => void;
    http.mockReturnValueOnce(new Promise((resolve) => { late = () => resolve(answer({ codex: { headroomPct: 40 } })); }));
    const { markup } = await mount(() => ModelEffortPicker({ entries: plans, providerId: 'codex', model: 'codex-model', onSelect: () => undefined, mode: 'inline' }));
    expect(row('codex', markup()).text).toBe('Codex');
    expect(markup()).not.toContain('Out of room');
    await call(late);
    expect(row('codex', markup()).text).toBe('Codex 40% left');
  });

  it('gives a long reason in fewer words, and in full in the title', async () => {
    say({ claude_work: { headroomPct: null, healthy: false, note: 'T3 cannot find its program' } });
    const html = await list();
    expect(row('claude_work', html).text).toBe('Studio Claude Program not found');
    expect(row('claude_work', html).html).toContain('title="Studio Claude: T3 cannot find its program"');
    expect(html).toMatch(/Studio Claude<\/span><span class="[^"]*rounded-full[^"]*">Program not found<\/span>/);
  });

  it('says that a plan is signed out, whatever room it has', async () => {
    say({ cursor: { headroomPct: 40 }, mystery: { ...full(1), note: 'Signed out in T3' } });
    const html = await list();
    expect(row('cursor', html).text).toBe('Cursor Signed out');
    expect(row('mystery', html).text).toBe('NA Northwind Agent Signed out in T3');
  });

  it('goes by the last check where T3 does not know it, or where it could not be read', async () => {
    const unread = [
      () => say({ claude_work: { headroomPct: null, note: 'No usage reading yet' }, codex: { headroomPct: null, note: 'T3 has no usage for it' } }),
      () => http.mockRejectedValueOnce(new TypeError('Failed to fetch')),
      () => http.mockResolvedValueOnce(Response.json({ rooms: { claude_work: { headroomPct: 'much' } } })),
      () => http.mockResolvedValueOnce(Response.json({ error: 'Not Found' }, { status: 404 })),
    ];
    for (const fails of unread) {
      fails();
      const html = await list();
      expect([row('claude_work', html).text, row('codex', html).text]).toEqual(['Studio Claude', 'Codex Out of room']);
    }
  });

  it('is read each time the list opens, and an old number is never shown', async () => {
    let open!: (yes: boolean) => void;
    const { view } = await mount(() => {
      const [isOpen, setOpen] = useState(false);
      open = setOpen;
      return usePlanRooms(isOpen)?.codex?.text ?? null;
    });
    expect(http).not.toHaveBeenCalled();
    say({ codex: { headroomPct: 40 } });
    await call(open, true);
    expect(view()).toBe('40% left');
    await call(open, false);
    // T3 answers late this time.
    let late!: () => void;
    http.mockReturnValueOnce(new Promise((resolve) => { late = () => resolve(answer({ codex: { headroomPct: 31 } })); }));
    await call(open, true);
    expect(view()).toBeNull();
    await call(late);
    expect(view()).toBe('31% left');
    await call(open, false);
    http.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await call(open, true);
    expect(view()).toBeNull();
    expect(http).toHaveBeenCalledTimes(3);
  });

  it('is read again each minute while the list stays open, so a full plan does not stay full', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const pass = (seconds: number) => call(() => vi.advanceTimersByTimeAsync(seconds * 1000));
    let open!: (yes: boolean) => void;
    say({ codex: full(1) });
    const { view } = await mount(() => {
      const [isOpen, setOpen] = useState(true);
      open = setOpen;
      return usePlanRooms(isOpen)?.codex?.text ?? null;
    });
    await pass(59);
    expect([view(), http.mock.calls.length]).toEqual(['Out of room', 1]);
    say({ codex: { headroomPct: 100 } });
    await pass(1);
    expect(view()).toBe('100% left');
    http.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await pass(60);
    expect(view()).toBeNull();
    await call(open, false);
    await pass(300);
    expect(http).toHaveBeenCalledTimes(3);
  });
});

describe('the button that opens the list', () => {
  it('shows the logo and the name of the plan with its model, and says all of it in its title', () => {
    const html = show();
    expect(html).toContain('data-logo="claude"');
    expect(html).toContain('Studio Claude · ');
    expect(html).toContain('title="Studio Claude · Studio Claude Model · High"');
  });

  it('leaves the name of the plan to its logo in a narrow reply box, unless two plans have the same logo', () => {
    const narrow = /<span data-pill-plan="true" class="[^"]*@max-\[36rem\]\/composer:hidden/;
    expect(show()).toMatch(narrow);
    const two = [...plans, plan('claude_home', 'claudeAgent', 'Home Claude')];
    expect(show({ entries: two })).toContain('data-pill-plan');
    expect(show({ entries: two })).not.toMatch(narrow);
    // The other plans of the list still have a logo of their own.
    expect(show({ entries: two, providerId: 'codex', model: 'codex-model' })).toMatch(narrow);
  });

  it('keeps what tells two plans of one company apart where there is little room', () => {
    const two = [plan('a', 'claudeAgent', 'Claude Work'), plan('b', 'claudeAgent', 'Claude Home')];
    const html = show({ entries: two, providerId: 'a', model: 'a-model' });
    expect(html).toMatch(/<span class="truncate @max-\[36rem\]\/composer:hidden">Claude Work<\/span><span class="truncate @min-\[36rem\]\/composer:hidden">Work<\/span>/);
    expect(html).toContain('title="Claude Work · Claude Work Model · High"');
  });

  it.each([
    ['claude-slot-2', ['claude-slot-1', 'Home'], 'slot-2'],
    ['Claude Max (US East)', ['Claude Pro', 'Claude Max (US West)'], '(US East)'],
    ['Claude dana-work@northwind.example', ['Claude dana-home@northwind.example'], 'dana-work@northwind.example'],
    ['Claude Work', ['Claude'], 'Work'],
    ['claude-work', ['claude'], 'work'],
    ['Claude - Work', ['Claude Home'], 'Work'],
    ['Claude 2', ['Claude 1'], '2'],
    // Words that also stand in the name of another plan are not enough by themselves.
    ['Claude Max Work', ['Claude Max Home', 'Claude Pro Work'], 'Max Work'],
    ['Claude Work', ['Claude Home', 'Work'], 'Claude Work'],
    ['Claude Code', ['Claude Code 2'], 'Claude Code'],
    ['Claude Code 2', ['Claude Code'], 'Code 2'],
    // Nothing is left out where the first word differs, or where nothing else would be left.
    ['Studio Claude', ['Home Claude'], 'Studio Claude'],
    ['Claudette Work', ['Claude Home'], 'Claudette Work'],
    ['Claude', ['Claude Work'], 'Claude'],
    ['Claude', ['Claude'], 'Claude'],
  ])('shortens %s beside %j to %s', (name, others, short) => {
    expect(shortPlanName(name, others)).toBe(short);
  });

  it('names no plan while T3 has the choice and nobody knows what it takes', () => {
    const nothingKnown = { providerId: '', model: '', effort: null, t3Default: { picked: true, onPick: () => undefined } };
    const html = show(nothingKnown);
    expect(html).not.toContain('data-logo');
    expect(html).toContain('title="T3&#x27;s default"');
    expect(show({ ...nothingKnown, reading: true })).toContain('title="Reading the plans…"');
    expect(show({ ...nothingKnown, mode: 'inline' })).not.toContain('lucide-check');
  });

  it('names the plan that T3 takes, and marks both it and that the choice is T3\'s', () => {
    const t3Default = { picked: true, onPick: () => undefined };
    expect(show({ t3Default })).toContain('title="Studio Claude · Studio Claude Model · High"');
    const html = show({ t3Default, mode: 'inline' });
    expect(row('claude_work', html).html).toContain('lucide-check');
    expect(html).toMatch(/<button type="button" aria-pressed="true"[^>]*><span[^>]*>T3&#x27;s default/);
    expect(show({ t3Default: { ...t3Default, picked: false }, mode: 'inline' })).toMatch(/aria-pressed="false"[^>]*><span[^>]*>T3&#x27;s default/);
  });
});
