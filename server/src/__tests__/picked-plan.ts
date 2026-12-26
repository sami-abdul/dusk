import { vi } from 'vitest';
import type { Ask, WhyNot } from '../workstreams/found/plan.js';
import type { Sorter } from '../workstreams/found/planning.js';
import { dataOf, Ids } from './made-up-plan.js';

const NAMES: Record<string, string> = { studio: 'Studio Max', dana: 'Dana Pro' };
export const SILENT: WhyNot = { reason: 'no_answer', note: 'Studio Max did not answer in time.' };

/** A plan that the person picked to sort their work. It answers when a test has it answer. */
export class Plan implements Sorter {
  readonly buildQuestions: string[] = [];
  readonly questions: { ids: Ids; signal: AbortSignal; answer: (say: (ids: Ids) => unknown) => void; fail: (why: WhyNot) => void }[] = [];
  /** The one that is picked, why no plan may sort, and why this one gets no question. */
  id = 'studio';
  why: WhyNot | null = null;
  full: WhyNot | null = null;
  alone = true;
  /** What T3 still has to say of the plan before a question goes out. */
  ready: Promise<void> | null = null;

  picked = () => (this.why ? null : this.id);
  isPicked = (id: string | null) => !this.why && this.id === id;
  refusal = () => this.why;
  byItself = () => this.alone;
  asking: Sorter['asking'] = ({ onAsk, isCurrent }): Ask => async (text, _schema, validator, signal) => {
    await this.ready;
    const why = this.why ?? this.full;
    if (why) return { ok: false, ...why };
    if (signal!.aborted || !isCurrent()) return { ok: false, ...SILENT };
    onAsk(NAMES[this.id]);
    if (text.startsWith('Match each pull request')) {
      this.buildQuestions.push(text);
      const { builds } = JSON.parse(text.split('\n').at(-1)!);
      const matches = builds.map(([build]: string[]) => ({ build, target: '' }));
      return { ok: true, data: validator.parse({ matches }), plan: NAMES[this.id] };
    }
    const ids = new Ids(dataOf(text));
    return new Promise((resolve) => {
      this.questions.push({ ids, signal: signal!, answer: (say) => resolve({ ok: true, data: validator.parse(say(ids)), plan: NAMES[this.id] }), fail: (why) => resolve({ ok: false, ...why }) });
    });
  };

  /** The question that is out. */
  get now() {
    return this.questions.at(-1)!;
  }
}

/** Lets this much time pass on a clock that a test holds, with the work of each look done in between. */
export async function pass(ms = 0) {
  await vi.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve));
  await vi.advanceTimersByTimeAsync(0);
}
