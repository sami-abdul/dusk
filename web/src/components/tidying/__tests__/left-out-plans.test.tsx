import { act, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LeftOutPlan } from '@dusk/shared';
import { call, findAll, mount, stubWindow, unmountAll } from '../../onboarding/__tests__/harness';
import { CheckLine, useChecks } from '../CheckLine';
import { LeftOutPlans } from '../LeftOutPlans';
import { NoPlans } from '../NoPlans';
import type { PlanOffer } from '../plans';

const left = (id: string, driver: string, reason: string, advice: string | null): LeftOutPlan =>
  ({ providerInstanceId: id, displayName: id, shortBadge: 'XX', accentColor: null, driver, reason, advice });
const chat = left('ChatGPT', 'codex', 'T3 keeps this sign-in to itself.', 'To use this account, sign in to Codex itself.');
const cursor = left('Cursor', 'cursor', 'Tidying runs on Claude, Codex and Antigravity plans only.', null);

const NOW = Date.parse('2026-12-24T09:00:00.000Z');
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ now: NOW });
  stubWindow();
});

afterEach(async () => {
  await unmountAll();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the plans that tidying cannot use', () => {
  it('stand in rows with the logo, the name, the reason and what helps, and nothing to press', async () => {
    const screen = await mount(() => <LeftOutPlans plans={[chat, cursor]} title="These plans cannot tidy" />);
    const html = screen.markup();
    expect(html.match(/<li /g)).toHaveLength(2);
    for (const text of ['These plans cannot tidy', 'data-provider-logo="codex"', 'data-provider-logo="cursor"', '>ChatGPT<', '>Cursor<',
      'T3 keeps this sign-in to itself. To use this account, sign in to Codex itself.<', 'Tidying runs on Claude, Codex and Antigravity plans only.<']) {
      expect(html).toContain(text);
    }
    expect(html).not.toMatch(/<button|role="radio"|tabindex/i);
  });

  it('leave no empty list behind, also when an older server names none', async () => {
    expect((await mount(() => <LeftOutPlans plans={[]} title="These plans cannot tidy" />)).markup()).toBe('');
    expect((await mount(() => <LeftOutPlans title="These plans cannot tidy" />)).markup()).toBe('');
  });

  it('are named where there is no plan to pick, and those that are known under a list that could not be read', async () => {
    const shown = async (offer: Exclude<PlanOffer, { kind: 'plans' }>) =>
      (await mount(() => <NoPlans offer={offer} checks={{ checking: false, at: new Date(NOW).toISOString() }}><button type="button" /></NoPlans>)).markup();
    const none = await shown({ kind: 'none', leftOut: [chat, cursor] });
    expect(none).toMatch(/None of your plans can tidy yet.*signed in on this computer\. See below what helps, then press Check again\..*ChatGPT.*Cursor/s);
    expect(none).not.toMatch(/No plan to pick yet|Set one up/);
    // Above the button: on a phone the bar at the bottom covers what is below it.
    expect(none).toMatch(/Cursor.*Last checked just now\. No plan can tidy yet\..*<button/s);
    // Nothing helps the plan of another agent, so the way is to set one up.
    const other = await shown({ kind: 'none', leftOut: [cursor] });
    expect(other).toMatch(/None of your plans can tidy yet.*Set one up in T3, under Settings, Providers\. Then press Check again\..*Cursor/s);
    // T3 names no plan at all.
    const nothing = await shown({ kind: 'none', leftOut: [] });
    expect(nothing).toMatch(/No plan to pick yet.*on a Claude, Codex or Antigravity plan that is signed in on this computer\. Set one up in T3, under Settings, Providers\. Then press Check again\./s);
    expect(nothing).not.toContain('plan-left');
    const unread = await shown({ kind: 'unread', why: null, leftOut: [] });
    expect(unread).not.toContain('plan-left');
    const silent = await shown({ kind: 'unread', why: 'T3 did not answer, so this list may be out of date.', leftOut: [chat] });
    expect(silent).toMatch(/Your plans could not be read.*may be out of date\..*These plans cannot tidy.*ChatGPT.*T3 keeps this sign-in to itself\./s);
    // One reason for all of them is said once.
    const all = await shown({ kind: 'unread', why: 'T3 keeps this sign-in to itself, so its plans cannot run here.', leftOut: [chat] });
    expect(all).not.toContain('plan-left');
    expect(unread).toMatch(/data-plan-checked="true">Last checked just now</);
  });
});

describe('a press on "Check again"', () => {
  /** The line beside the button, with the state that its page holds. */
  async function line(readAt: string | null = null, first = false) {
    const box = { press: () => undefined as void, reading: (_: boolean) => undefined as void };
    const screen = await mount(() => {
      const [reading, setReading] = useState(first);
      const checks = useChecks(reading, readAt);
      box.press = checks.press;
      box.reading = setReading;
      return <CheckLine checking={checks.checking} at={checks.at} found="No plan can tidy yet." />;
    });
    const status = () => findAll(screen.view(), (el) => el.type === CheckLine)[0].props;
    return {
      says: () => screen.markup().replace(/<[^>]+>/g, ''), html: screen.markup, status,
      press: () => call(() => { box.press(); box.reading(true); }), answer: () => call(() => box.reading(false)),
    };
  }

  it('says that T3 is checked for long enough to be seen, also when the answer comes at once', async () => {
    const page = await line();
    expect(page.says()).toBe('');
    await page.press();
    expect(page.says()).toBe('Checking T3…');
    await page.answer();
    await tick(599);
    expect(page.says()).toBe('Checking T3…');
    await tick(1);
    expect(page.says()).toBe('Last checked just now. No plan can tidy yet.');
  });

  it('says so for as long as the answer takes, and then no longer', async () => {
    const page = await line();
    await page.press();
    await tick(4000);
    expect(page.says()).toBe('Checking T3…');
    await page.answer();
    await tick(0);
    expect(page.says()).toMatch(/^Last checked just now\./);
  });

  it('is not claimed for a read that nobody asked for, whose time counts all the same', async () => {
    const page = await line(null, true);
    expect(page.says()).toBe('');
    await page.answer();
    expect(page.says()).toMatch(/^Last checked just now\./);
  });

  it('goes by the newest of the two times: that of the list, and that of the last read here', async () => {
    const page = await line('2026-12-24T08:55:00.000Z');
    expect(page.says()).toMatch(/^Last checked 5 min ago\./);
    await page.press();
    await page.answer();
    await tick(600);
    expect(page.says()).toMatch(/^Last checked just now\./);
  });

  it('is read out once, not again each time the minutes go on', async () => {
    const page = await line('2026-12-24T08:55:00.000Z');
    expect(page.html()).toContain('role="status" aria-live="off"');
    await page.press();
    expect(page.html()).toContain('role="status" aria-live="polite"');
    await page.answer();
    await tick(600);
    expect(page.html()).toContain('aria-live="polite"');
    await tick(60_000);
    expect(page.html()).toMatch(/aria-live="off"[^>]*>Last checked 1 min ago\./);
  });
});
