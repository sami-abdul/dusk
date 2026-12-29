import { FolderKanban, Inbox, Layers, ListChecks, type LucideIcon } from 'lucide-react';
import type { Tone } from '@/components/ToneBadge';
import { plannedWords } from '@/lib/comms-words';
import type { MaintenanceAbout, MaintenanceAgent, MaintenanceAnswer, MaintenanceChange, MaintenancePlan } from '@/lib/types';

/** What the chat, its button, Search and the menus call things. */
export const AGENT = 'Maintenance agent';
export const TELL_AGENT = 'Tell the maintenance agent';
export const PREVIOUS = 'Previous chats';
export const EMPTY = 'Tell me what is wrong or what you want changed.';
/** The cover sentence the server returns in place of words that touch a hidden group. */
export const HIDDEN_WORDS = 'Left out while a group is hidden.';

export const ABOUT_ICON: Record<MaintenanceAbout['kind'], LucideIcon> = { card: Inbox, workstream: ListChecks, group: Layers, place: FolderKanban };
/** What the thing is, for a screen reader, which sees no icon. */
export const ABOUT_KIND: Record<MaintenanceAbout['kind'], string> = {
  card: 'the card', workstream: 'the workstream', group: 'the group', place: 'the repository or project',
};

/** A name without the marks for code and bold, for a tip or a screen reader. */
export const plainName = (name: string): string => name.replace(/[`*]/g, '');

/** A line of what was done: "Put off until tomorrow at 09:00: Review the checkout". The page knows the zone of the reader. */
export const changeWords = ({ text, until, name }: MaintenanceChange): string =>
  `${text}${until ? ` ${plannedWords(until, Date.now()).replace('today at ', '')}` : ''}${name ? `: ${plainName(name)}` : ''}`;

/** The notice for an answer that came while the chat was closed. */
export function newsWords({ state, text, task, done, question, opens }: MaintenanceAnswer): { title: string; line?: string; press: string; type: 'info' | 'success' | 'warning' } {
  const words = plainName(text).trim() || undefined;
  if (state === 'failed') return { title: 'No answer from the maintenance agent', line: words, press: 'Open', type: 'warning' };
  if (question?.open) return { title: 'The maintenance agent asks you something', line: task ? words?.replace('the task below', 'a task') : words, press: 'Answer', type: 'info' };
  const changed = done.filter((one) => one.state !== 'refused');
  if (changed.length > 0) {
    const [first, ...others] = changed.map(changeWords);
    return { title: 'The maintenance agent is done', line: others.length > 0 ? `${first}, and ${others.length} more` : first, press: 'Open', type: 'success' };
  }
  return { title: 'The maintenance agent answered', line: words ?? done[0]?.why ?? opens[0]?.label ?? undefined, press: 'Open', type: 'info' };
}

export const AGENT_STATE: Record<MaintenanceAgent['state'], { label: string; tone: Tone }> = {
  starting: { label: 'Starting', tone: 'neutral' },
  working: { label: 'Working', tone: 'brand' },
  asks: { label: 'Needs you', tone: 'high' },
  answered: { label: 'Answered', tone: 'ok' },
  failed: { label: 'Failed', tone: 'urgent' },
  away: { label: 'Its computer is away', tone: 'neutral' },
};

/** What stands in place of the box, or above it, while the plan cannot answer. */
export function planTrouble({ state, name, line }: MaintenancePlan): { title: string; line: string; press: string } | null {
  if (state === 'ready') return null;
  if (state === 'none') return { title: 'Pick a plan first', line: line ?? 'One of your plans reads what you write here, and does it.', press: 'Pick a plan' };
  const who = name ?? 'Your plan';
  if (state === 'room') return { title: `${who} has no room now`, line: line ?? 'Pick another one, or write again later.', press: 'Pick another plan' };
  // It can also be that tidying is off, and then no other plan helps
  return { title: `${who} cannot answer now`, line: line ?? 'Settings say why, and what helps.', press: 'Open Settings' };
}
