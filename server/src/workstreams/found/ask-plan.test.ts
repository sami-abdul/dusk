import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PlanProblem } from '@dusk/shared/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NO_ANSWER, NOT_STARTED, STILL_UNREADABLE, UNREADABLE, type LlmResult, type runStructuredLlm } from '../../services/automation-llm.js';
import { MaintenancePlanner } from '../../services/maintenance-plans.js';
import type { SortingPlan } from '../../services/sorting-plan.js';
import type { T3ProviderLimits } from '../../t3-host/provider-limits.js';
import { answerSchema } from './answer.js';
import { askPickedPlan, pickedSorter, type PlanAsking } from './ask-plan.js';

const picked = (providerInstanceId: string, more: object = {}): SortingPlan => ({ plan: { providerInstanceId, model: 'opus', effort: 'medium', ...more }, profile: 'A' });
const NAMES: Record<string, string> = { studio: 'Studio Max', dana: 'Dana Plus' };

/** What T3 says of a plan: how much of its week is used, or more. */
const plan = (instanceId: string, usedPercent: number, more: Partial<T3ProviderLimits> = {}): T3ProviderLimits => ({
  instanceId, driver: 'claudeAgent', displayName: NAMES[instanceId], enabled: true, status: 'ready', auth: 'authenticated',
  limits: { windows: [{ kind: 'weekly', label: 'Week', usedPercent, resetsAt: null }], needsUsageAccess: false, unavailable: null }, ...more,
});
const planner = (t3: T3ProviderLimits[] | null, models = ['opus', 'haiku'], problem: PlanProblem | null = null) => new MaintenancePlanner({
  getCatalog: async () => ({ live: t3 !== null, providers: (t3 ?? []).map(({ instanceId, driver }) => ({
    providerInstanceId: instanceId, driver, displayName: NAMES[instanceId], shortBadge: '', accentColor: null, enabled: true, status: 'unknown' as const,
    models: models.map((id) => ({ id, label: id, options: [] })),
  })) }),
  t3Limits: async () => t3 && t3.map((one) => ({ ...one, models: models.map((id) => ({ id, name: id, options: [] })) })) as unknown as T3ProviderLimits[],
  listSubscriptions: () => [], problem: () => problem,
});

const ANSWER = { groups: [], workstreams: [{ name: 'Shop', group: 'G1', has: ['W1'] }] };
const failed = (error: string, more: object = {}): LlmResult<unknown> => ({ ok: false, error, ...more });

/** Asks with a run that answers with these, one after the other. Tells what went out, and to whom. */
function asker(answers: (LlmResult<unknown> | (() => LlmResult<unknown>))[] = [{ ok: true, data: ANSWER }], more: Partial<PlanAsking> = {}) {
  const [sent, told]: string[][] = [[], []];
  const run = (async (_config, { provider, model, effort }, question, _schema, _validator, _signal, allow) => {
    const refused = allow?.();
    if (refused) return failed(refused, { refused: true });
    sent.push(`${question} to ${provider}, ${model}, ${effort}`);
    const next = answers[sent.length - 1];
    return typeof next === 'function' ? next() : next;
  }) as typeof runStructuredLlm;
  const ask = askPickedPlan({ config: { t3DataDir: '' }, sorter: () => picked('studio'), planner: planner([plan('studio', 10), plan('dana', 0)]), onAsk: (name) => told.push(name), run, ...more });
  return { sent, told, ask: (question = 'Sort', signal?: AbortSignal) => ask(question, {}, answerSchema, signal) };
}

describe('asking the plan that the person picked', () => {
  it('asks it once, with the model and level they picked, and says its name before the answer is there', async () => {
    const { ask, sent, told } = asker([() => { expect(told).toEqual(['Studio Max']); return { ok: true, data: ANSWER }; }]);
    expect(await ask()).toEqual({ ok: true, data: ANSWER, plan: 'Studio Max' });
    expect(sent).toEqual(['Sort to studio, opus, medium']);
  });

  it.each<[string, Partial<PlanAsking>, object]>([
    ['there is no T3 to have one', { sorter: () => ({ plan: null, why: 'no_t3' }) }, { reason: 'no_t3', note: 'There is no T3 on this computer, so no plan sorts your work.' }],
    ['none is picked', { sorter: () => ({ plan: null, why: 'no_plan' }) }, { reason: 'no_plan', note: 'No plan is picked to sort your work.' }],
    ['the person did not agree', { sorter: () => ({ plan: null, why: 'not_agreed' }) }, { reason: 'not_agreed', note: 'Your plan sorts your work as soon as you agree to it in Settings.' }],
    ['tidying is off', { sorter: () => ({ plan: null, why: 'off' }) }, { reason: 'off', note: 'Tidying is off, so no plan sorts your work.' }],
    ['T3 has another profile on disk', { sorter: () => ({ plan: null, why: 'off' }), config: { t3DataDir: '/nowhere', t3BoundEnvironmentId: 'A' } }, { reason: 'off', note: expect.stringMatching(/^Tidying is paused\. /) }],
    ['it is out of room', { planner: planner([plan('studio', 100), plan('dana', 0)]) }, { reason: 'no_room', note: 'Studio Max is out of room, so it did not sort your work.' }],
    ['it is signed out', { planner: planner([plan('studio', 100, { auth: 'unauthenticated' }), plan('dana', 0)]) }, { reason: 'no_answer', note: 'Studio Max is signed out in T3, so it did not sort your work.' }],
    ['it is off in T3', { planner: planner([plan('studio', 0, { enabled: false }), plan('dana', 0)]) }, { reason: 'no_answer', note: 'Studio Max is turned off in T3, so it did not sort your work.' }],
    ['T3 no longer has it', { planner: planner([plan('dana', 0)]) }, { reason: 'no_plan', note: 'The plan you picked is no longer in T3. Pick another one.' }],
    ['its program cannot run here', { planner: planner([plan('studio', 0)], undefined, { reason: 'Its program is missing.', advice: 'Install it.' }) }, { reason: 'no_plan', note: 'Studio Max cannot sort your work. Its program is missing. Install it.' }],
    ['no plan like it can tidy', { planner: planner([plan('studio', 0, { driver: 'cursor' }), plan('dana', 0)]) }, { reason: 'no_plan', note: 'Studio Max cannot sort your work. Tidying runs on Claude, Codex and Antigravity plans only.' }],
    ['it lost its model', { planner: planner([plan('studio', 0), plan('dana', 0)], ['haiku']) }, { reason: 'no_plan', note: 'Studio Max no longer offers the model you picked. Pick another one.' }],
  ])('sends nothing when %s, also not to another plan', async (_what, more, why) => {
    const { ask, sent, told } = asker(undefined, more);
    expect(await ask()).toEqual({ ok: false, ...why });
    expect([sent, told]).toEqual([[], []]);
  });

  it('asks it although T3 does not name its plans right now', async () => {
    expect(await asker(undefined, { planner: planner(null) }).ask()).toEqual({ ok: true, data: ANSWER, plan: 'Your plan' });
  });

  it('asks once more when the answer could not be read, and no third time', async () => {
    const second = asker([failed(UNREADABLE, { sent: true }), { ok: true, data: ANSWER }]);
    expect(await second.ask()).toMatchObject({ ok: true });
    const never = asker([failed(UNREADABLE, { unusable: true }), failed(UNREADABLE)]);
    expect(await never.ask()).toEqual({ ok: false, reason: 'no_answer', note: 'The answer of Studio Max could not be read.' });
    expect([second.sent.length, never.sent.length]).toEqual([2, 2]);
  });

  it.each([
    [NO_ANSWER, 'Studio Max gave no answer in time, or its program stopped with an error.'], [NOT_STARTED, NOT_STARTED],
    [STILL_UNREADABLE, 'Studio Max tried a few times, and its answer could not be read.'],
  ])('does not ask again after "%s"', async (error, note) => {
    const { ask, sent } = asker([failed(error)]);
    expect(await ask()).toEqual({ ok: false, reason: 'no_answer', note });
    expect(sent).toHaveLength(1);
  });

  it('asks the new plan when the person picks another one in the last moment, and none when they turn tidying off', async () => {
    const after = (next: SortingPlan) => { let looks = 0; return { sorter: () => (looks++ ? next : picked('studio')) }; };
    const changed = asker(undefined, after(picked('dana')));
    expect(await changed.ask()).toMatchObject({ ok: true, plan: 'Dana Plus' });
    expect([changed.sent, changed.told]).toEqual([['Sort to dana, opus, medium'], ['Dana Plus']]);
    const off = asker(undefined, after({ plan: null, why: 'off' }));
    expect(await off.ask()).toMatchObject({ ok: false, reason: 'off' });
    expect(off.sent).toEqual([]);
    let looks = 0;
    expect(await asker(undefined, { sorter: () => picked('studio', { model: `model-${looks++}` }), planner: planner(null) }).ask()).toMatchObject({ ok: false, reason: 'no_answer' });
  });

  it('sends no question that is not right any more, also not a second time', async () => {
    let isCurrent = false;
    const { ask, sent, told } = asker([() => { isCurrent = false; return failed(UNREADABLE); }, { ok: true, data: ANSWER }], { isCurrent: () => isCurrent });
    expect(await ask()).toMatchObject({ ok: false });
    expect([sent, told]).toEqual([[], []]);
    isCurrent = true;
    expect(await ask()).toMatchObject({ ok: false });
    expect([sent.length, told]).toEqual([1, ['Studio Max']]);
  });

  it('tells a plan from one of the same ID under another T3 profile, and knows it when T3 has named its profile since', () => {
    let now: SortingPlan = picked('studio');
    const { picked: which, isPicked, refusal } = pickedSorter({ config: { t3DataDir: '' }, sorter: () => now, planner: planner([]), byItself: () => true });
    const first = which();
    expect([first, 'dana', null].map(isPicked)).toEqual([true, false, false]);
    now = { plan: picked('studio').plan!, profile: 'B' };
    expect([which() === null, isPicked(first), refusal()]).toEqual([false, false, null]);
    now = { plan: picked('studio').plan!, profile: 'local' };
    const before = which();
    now = picked('studio');
    expect([isPicked(before), isPicked(first)]).toEqual([true, true]);
    now = { plan: null, why: 'off' };
    expect([which(), isPicked(first), isPicked(null), refusal()]).toMatchObject([null, false, false, { reason: 'off' }]);
  });

  it('asks one question at a time', async () => {
    let [running, most] = [0, 0];
    const run = (async () => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      if (most > 1) throw new Error('two at once');
      return { ok: true, data: ANSWER };
    }) as unknown as typeof runStructuredLlm;
    const { ask } = asker([], { run });
    expect((await Promise.all([ask(), ask(), ask()])).every(({ ok }) => ok)).toBe(true);
    expect(most).toBe(1);
  });

  it('sends nothing once it was stopped, also while others wait', async () => {
    const { ask, sent, told } = asker();
    const stop = new AbortController();
    const answers = [ask('First'), ask('Second', stop.signal)];
    stop.abort();
    expect((await Promise.all(answers)).map(({ ok }) => ok)).toEqual([true, false]);
    expect([sent, told]).toEqual([['First to studio, opus, medium'], ['Studio Max']]);
  });
});

describe('what the program of a plan writes', () => {
  let dir = '';
  const at = (name: string) => path.join(dir, name);
  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ask-plan-')));
    // Stands in for Claude Code and Codex. It notes that it was asked, and writes what a test has it say.
    fs.writeFileSync(at('program.cjs'), `#!/usr/bin/env node
const fs = require('node:fs'), at = (name) => require('node:path').join(__dirname, name);
fs.appendFileSync(at('asked'), fs.readFileSync(0, 'utf8') + '|');
process.stdout.write(fs.readFileSync(at('says'), 'utf8'));
`, { mode: 0o700 });
    vi.stubEnv('HOME', dir);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const askProgram = (driver: 'claudeAgent' | 'codex', text: string) => {
    fs.writeFileSync(at('settings.json'), JSON.stringify({ providerInstances: { studio: { driver, config: { homePath: dir, binaryPath: at('program.cjs') } } } }));
    fs.writeFileSync(at('says'), driver === 'codex' ? text : JSON.stringify({ result: text }));
    return askPickedPlan({ config: { t3DataDir: dir }, sorter: () => picked('studio'), planner: planner(null) })('Sort', {}, answerSchema);
  };

  it.each(['claudeAgent', 'codex'] as const)('is read with words around it, and to where it broke off: %s', async (driver) => {
    const said = JSON.stringify(ANSWER);
    expect(await askProgram(driver, `Here it is:\n${said}\nAnything else?`)).toMatchObject({ ok: true, data: ANSWER });
    expect(await askProgram(driver, `${said.slice(0, -2)},{"name":"Bak`)).toMatchObject({ ok: true, data: ANSWER });
    expect(fs.readFileSync(at('asked'), 'utf8')).toBe('Sort|Sort|');
    expect(await askProgram(driver, 'I cannot sort this.')).toEqual({ ok: false, reason: 'no_answer', note: UNREADABLE });
    expect(fs.readFileSync(at('asked'), 'utf8')).toBe('Sort|Sort|Sort|Sort|');
  });
});
