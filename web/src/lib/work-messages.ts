import { aboutTask } from '@dusk/shared/types';
import { momentWords, sinceWords, whenWords } from './comms-words';
import type { WorkBuild, WorkMatter, WorkMessage, WorkMessagesAnswer, WorkstreamWait } from './types';

/** What was said about a piece of work: what stands under which heading, and the words around it. No screen. */

export interface Heading {
  matter: WorkMatter;
  /** The newest one last, as people read a talk. */
  said: WorkMessage[];
}

/** The headings in their order, each with its messages. One without a message and without somebody to wait for is none. */
export function headingsOf({ messages, matters }: WorkMessagesAnswer): Heading[] {
  return matters.map((matter) => ({ matter, said: messages.filter(({ about }) => matter.abouts.includes(about)).reverse() }))
    .filter(({ matter, said }) => said.length > 0 || matter.waits.length > 0);
}

/** About groups all pulls for a task. Under one build, leave out its siblings. */
export function forBuild(headings: Heading[], { id, taskId, taskBy }: Pick<WorkBuild, 'id' | 'taskId'> & Partial<Pick<WorkBuild, 'taskBy'>>): Heading[] {
  const task = taskBy !== 'plan' && taskId ? aboutTask({ id: taskId }) : null;
  const matches = (about: string | null) => about === id || (about !== null && about === task);
  return headings.flatMap(({ matter, said }) => {
    const abouts = matter.abouts.filter(matches);
    if (!abouts.length) return [];
    const waits = matter.waits.filter(({ about }) => matches(about));
    const messages = said.filter(({ about }) => matches(about));
    return waits.length || messages.length ? [{ matter: { ...matter, abouts, waits }, said: messages }] : [];
  });
}

/** "Theo", "You to Theo" */
export const saidBy = ({ direction, person }: Pick<WorkMessage, 'direction' | 'person'>) =>
  direction === 'in' ? person ?? 'Somebody' : person ? `You to ${person}` : 'You';

/** "Slack, Tuesday" */
export const saidWhere = ({ channel, at }: Pick<WorkMessage, 'channel' | 'at'>, nowMs: number) =>
  [channel !== 'Other' && channel, momentWords(at, nowMs)].filter(Boolean).join(', ');

/** Why a message stands where it does. */
export const reasonWords = ({ link, why }: Pick<WorkMessage, 'link' | 'why'>) => (link === 'confirmed' ? 'You said so' : why);

/** Somebody the work waits on: "Waits on Theo since Monday", "Waits on Theo, was due on Friday" */
export function waitsOnWords({ on, kind, since }: Pick<WorkstreamWait, 'on' | 'kind' | 'since'>, nowMs: number): string {
  if (!since) return `Waits on ${on}`;
  if (kind === 'late' || kind === 'due') return `Waits on ${on}, ${kind === 'late' ? 'was due' : 'due'} ${whenWords(since, nowMs)}`;
  return `Waits on ${on} ${sinceWords(since, nowMs)}`;
}
