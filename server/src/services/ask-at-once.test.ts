import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { RuntimeConfig } from '../types.js';
import { PlanAtOnce, type AtOnceAnswer, type AtOnceAsk } from './ask-at-once.js';
import type { AutomationService } from './automation.js';
import type { runStructuredLlm } from './automation-llm.js';

type Chosen = Awaited<ReturnType<AutomationService['planAtOnce']>>;
type Outcome = Awaited<ReturnType<typeof runStructuredLlm>>;
const HOUR = 3_600_000;
const later = () => new Promise((resolve) => setImmediate(resolve));
afterEach(() => { vi.restoreAllMocks(); });

/** Plans that are asked at once, with a program that answers when the test says so. */
function atOnce(plan: (about: { workspace: string; groupId?: string | null }) => Chosen | Promise<Chosen> = () => chosen()) {
  const meta = new Map<string, string>();
  const runs: { prompt: string; allow: () => string | null; signal: AbortSignal; ends: (outcome: Partial<Outcome>) => Promise<void> }[] = [];
  const clock = { now: 100 * HOUR };
  const quicks: boolean[] = [];
  const make = () => new PlanAtOnce({
    config: {} as RuntimeConfig, store: { getMeta: (key) => meta.get(key) ?? null, setMeta: (key, value) => { meta.set(key, value); } }, now: () => clock.now,
    automation: { planAtOnce: async (about, _signal, quick) => { quicks.push(quick === true); return plan(about!); } },
    run: ((_config: unknown, _plan: unknown, prompt: string, _schema: unknown, _validator: unknown, signal: AbortSignal, allow: () => string | null) => new Promise((resolve) => {
      runs.push({ prompt, allow, signal, ends: async (outcome) => { resolve({ ok: true, data: 'yes', error: '', ...outcome }); await later(); await later(); } });
    })) as unknown as typeof runStructuredLlm,
  });
  let asks = make();
  const ask = (prompt: string, more: Partial<AtOnceAsk<string>> = {}) => {
    const box: { answer: AtOnceAnswer<string> | null } = { answer: null };
    void asks.ask({ key: prompt, workspace: 'general', prompt, schema: {}, validator: z.string(), ...more }).then((answer) => { box.answer = answer; });
    return box;
  };
  return { runs, clock, ask, quicks, prompts: () => runs.map((run) => run.prompt), restart: () => { asks = make(); } };
}
const chosen = (more: object = {}): Chosen => ({ plan: { provider: 'p', model: 'm', effort: null }, name: 'Plan', signal: new AbortController().signal, allow: () => null, ...more }) as Chosen;

it('asks the plan that tidying would take now, and gives one answer to all who ask the same', async () => {
  const { runs, ask, quicks } = atOnce();
  const [first, second] = [ask('one'), ask('one')];
  await later();
  expect(runs).toHaveLength(1);
  await runs[0].ends({ data: 'blue' } as Partial<Outcome>);
  expect([first.answer, second.answer]).toEqual([{ data: 'blue', by: 'Plan' }, { data: 'blue', by: 'Plan' }]);
  ask('one', { quick: true });
  await later();
  expect(runs).toHaveLength(2);
  expect(quicks).toEqual([false, true]);
});

it('says why no plan answered', async () => {
  const none = atOnce(() => ({ none: 'no-plan', why: 'Tidying is off.' }));
  const off = none.ask('one');
  await later();
  expect(off.answer).toEqual({ none: 'no-plan', why: 'Tidying is off.' });
  expect(none.runs).toHaveLength(0);

  const { runs, ask } = atOnce();
  const asked = ['failed', 'unusable', 'refused'].map((name) => ask(name));
  await later();
  await runs[0].ends({ ok: false, error: 'It broke.' } as Partial<Outcome>);
  await runs[1].ends({ ok: false, error: 'No JSON.', unusable: true } as Partial<Outcome>);
  await runs[2].ends({ ok: false, error: 'Off now.', refused: true } as Partial<Outcome>);
  expect(asked.map(({ answer }) => answer)).toEqual([
    { none: 'failed', why: 'It broke.' }, { none: 'unusable', why: 'No JSON.' }, { none: 'stopped', why: 'Off now.' }]);
});

it('sends nothing that a plan may not read, or that nobody needs any more', async () => {
  let refusal: string | null = null;
  let wanted = true;
  const { runs, ask } = atOnce(() => chosen({ allow: () => refusal }));
  ask('one', { stillWanted: () => wanted });
  await later();
  expect(runs[0].allow()).toBeNull();
  refusal = 'This group is hidden.';
  expect(runs[0].allow()).toBe('This group is hidden.');
  refusal = null;
  wanted = false;
  expect(runs[0].allow()).toBe('Nobody needs this answer any more.');
  const two = ask('two', { stillWanted: () => false });
  await later();
  expect(two.answer).toMatchObject({ none: 'stopped' });
  expect(runs).toHaveLength(1);
});

it('takes four at a time, two of them that nobody waits for, and the person first', async () => {
  const { runs, ask, prompts } = atOnce();
  for (const name of ['b1', 'b2', 'b3', 'b4']) ask(name);
  for (const name of ['p1', 'p2', 'p3']) ask(name, { first: true });
  await later();
  expect(prompts()).toEqual(['b1', 'b2', 'p1', 'p2']);
  await runs[0].ends({});
  expect(prompts().slice(4)).toEqual(['p3']);
  await runs[1].ends({});
  expect(prompts().slice(5)).toEqual(['b3']);
});

it('stops asking after enough of them in an hour, also across a restart, and the two kinds do not use up each other', async () => {
  const { runs, clock, ask, restart } = atOnce();
  for (let i = 0; i < 60; i++) {
    ask(`b${i}`);
    await later();
    await runs.at(-1)!.ends(i === 0 ? { ok: false, error: 'It broke.', sent: true } as Partial<Outcome> : {});
  }
  expect(runs).toHaveLength(60);
  restart();
  const enough = ask('one more');
  await later();
  expect(enough.answer).toMatchObject({ none: 'no-room' });
  ask('words of the person', { first: true });
  await later();
  expect(runs).toHaveLength(61);
  clock.now += HOUR;
  ask('an hour later');
  await later();
  expect(runs).toHaveLength(62);
});
