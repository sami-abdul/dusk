import { useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MaintenanceModelCandidate } from '@dusk/shared';
import { FluidProvider } from '@/lib/fluid-provider';
import { ModelEffortPicker, shortPlanName, type ModelEffortPickerProps } from '@/components/composer/ModelEffortPicker';
import { usePlanRooms } from '@/components/composer/usePlanRooms';
import { planWith } from '@/components/onboarding/__tests__/fixtures';
import { call, mount, stubWindow, unmountAll } from '@/components/onboarding/__tests__/harness';
import { pr11Api } from '@/lib/pr11-api';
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

  it('says in words what keeps a plan from serving, and nothing when that is not known', () => {
    expect(row('codex').text).toBe('Codex Out of room');
    expect(row('cursor').text).toBe('Cursor Signed out');
    expect(row('mystery').text).toBe('NA Northwind Agent');
  });

  it('marks the plan in use, not the one whose models are open', () => {
    expect(row('claude_work').html).toContain('lucide-check');
    expect(row('codex').html).not.toContain('lucide-check');
  });
});

describe('the room left in each plan', () => {
  const asked = vi.spyOn(pr11Api, 'getTidyingPlans');
  const say = (...candidates: MaintenanceModelCandidate[]) => asked.mockResolvedValueOnce({ candidates, inUse: null, profile: 'local', notes: [] });
  const room = (providerInstanceId: string, quota: Parameters<typeof planWith>[0]) => planWith(quota, { providerInstanceId });
  const full = (hours: number) => ({ headroomPct: 0, exhausted: true, healthy: false, resetsAt: new Date(Date.now() + hours * 3_600_000).toISOString() });
  /** The open list once the room was read. */
  const list = async (entries = plans) =>
    (await mount(() => ModelEffortPicker({ entries, providerId: 'claude_work', model: 'claude_work-model', onSelect: () => undefined, mode: 'inline' }))).markup();

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    stubWindow();
    asked.mockReset();
  });
  afterEach(async () => {
    await unmountAll();
    vi.unstubAllGlobals();
  });

  it('stands under its name', async () => {
    say(room('claude_work', { headroomPct: 63 }), room('mystery', { headroomPct: 8 }));
    const html = await list();
    expect(row('claude_work', html).text).toBe('Studio Claude 63% left');
    expect(row('mystery', html).text).toBe('NA Northwind Agent 8% left');
  });

  it('says of a full plan when it has room again: the time within a day, else the day', async () => {
    say(room('claude_work', full(23)), room('codex', full(25)), room('mystery', { ...full(1), resetsAt: null }));
    const html = await list();
    expect(row('claude_work', html).text).toMatch(/^Studio Claude Room again \d{2}:\d{2}$/);
    expect(row('codex', html).text).toMatch(/^Codex Room again \d{2} \w{3}$/);
    expect(row('codex', html).html).toMatch(/title="Codex: Out of room\. Room again \d{2} \w{3}, \d{2}:\d{2}"/);
    expect(row('mystery', html).text).toBe('NA Northwind Agent Out of room');
    // Above the models of the plan in view, where the list may have scrolled it away.
    expect(html).toMatch(/Studio Claude<\/span><span class="[^"]*rounded-full[^"]*">Out of room<\/span>/);
  });

  it('goes by the numbers when the catalog still says a plan is full', async () => {
    say(room('codex', { headroomPct: 40 }));
    expect(row('codex', await list()).text).toBe('Codex 40% left');
  });

  it('says that a plan is signed out, whatever room it has', async () => {
    say(room('cursor', { headroomPct: 40 }), room('mystery', { ...full(1), note: 'Signed out in T3' }));
    const html = await list();
    expect(row('cursor', html).text).toBe('Cursor Signed out');
    expect(row('mystery', html).text).toBe('NA Northwind Agent Signed out in T3');
  });

  it('says nothing where nobody knows it, or where it could not be read', async () => {
    say(room('claude_work', { headroomPct: null, note: 'No usage reading yet' }));
    expect(row('claude_work', await list()).text).toBe('Studio Claude');
    asked.mockRejectedValueOnce(new Error('away'));
    const html = await list();
    expect([row('claude_work', html).text, row('codex', html).text]).toEqual(['Studio Claude', 'Codex Out of room']);
  });

  it('is read each time the list opens, and an old number is never shown', async () => {
    let open!: (yes: boolean) => void;
    const { view } = await mount(() => {
      const [isOpen, setOpen] = useState(false);
      open = setOpen;
      return usePlanRooms(isOpen).codex?.text ?? null;
    });
    expect(asked).not.toHaveBeenCalled();
    say(room('codex', { headroomPct: 40 }));
    await call(open, true);
    expect(view()).toBe('40% left');
    await call(open, false);
    // T3 answers late this time.
    let answer!: () => void;
    asked.mockReturnValueOnce(new Promise((resolve) => {
      answer = () => resolve({ candidates: [room('codex', { headroomPct: 31 })], inUse: null, profile: 'local', notes: [] });
    }));
    await call(open, true);
    expect(view()).toBeNull();
    await call(answer);
    expect(view()).toBe('31% left');
    await call(open, false);
    asked.mockRejectedValueOnce(new Error('away'));
    await call(open, true);
    expect(view()).toBeNull();
    expect(asked).toHaveBeenCalledTimes(3);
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

  it('shows no plan while a new thread uses the choice of its project', () => {
    const html = show({ providerId: '', model: '', effort: null, projectDefaultSelected: true });
    expect(html).not.toContain('data-logo');
    expect(html).toContain('title="Project default"');
  });
});
