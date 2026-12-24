import { FolderKanban, Inbox, Layers, ListChecks, type LucideIcon } from 'lucide-react';
import type { Tone } from '@/components/ToneBadge';
import { plannedWords } from '@/lib/comms-words';
import type { MaintenanceAbout, MaintenanceAgent, MaintenanceAnswer, MaintenanceChange, MaintenancePlan } from '@/lib/types';

/** What the chat, its button, Search and the menus call things. */
export const AGENT = 'Maintenance agent';
export const WRONG_HERE = 'Something is wrong here';
export const EMPTY = 'Tell me what is wrong or what you want changed.';

export const ABOUT_ICON: Record<MaintenanceAbout['kind'], LucideIcon> = { card: Inbox, workstream: ListChecks, group: Layers, place: FolderKanban };
/** What the thing is, for a screen reader, which sees no icon. */
export const ABOUT_KIND: Record<MaintenanceAbout['kind'], string> = {
  card: 'the card', workstream: 'the workstream', group: 'the group', place: 'the repository or project',
};

/** A name without the marks for code and bold, for a tip or a screen reader. */
export const plainName = (name: string): string => name.replace(/[`*]/g, '');

/** A line of what was done: "Put off until tomorrow at 09:00: Review the checkout". The page knows the zone of the reader. */
export const changeWords = ({ text, until, name }: MaintenanceChange): string =>
  `${text}${until ? ` ${plannedWords(until, Date.now()).replace('today at ', '')}` : ''}${name ? `: ${name}` : ''}`;

/** The notice for an answer that came while the chat was closed. */
export function newsWords({ state, text, done, question }: MaintenanceAnswer): { title: string; line?: string; press: string; type: 'info' | 'success' | 'warning' } {
  const words = plainName(text).trim() || undefined;
  if (state === 'failed') return { title: 'No answer from the maintenance agent', line: words, press: 'Open', type: 'warning' };
  if (question?.open) return { title: 'The maintenance agent asks you something', line: words, press: 'Answer', type: 'info' };
  const changed = done.filter((one) => one.state !== 'refused');
  if (changed.length > 0) {
    const [first, ...others] = changed.map(changeWords);
    return { title: 'The maintenance agent is done', line: others.length > 0 ? `${first}, and ${others.length} more` : first, press: 'Open', type: 'success' };
  }
  return { title: 'The maintenance agent answered', line: words ?? done[0]?.why ?? undefined, press: 'Open', type: 'info' };
}

export const AGENT_STATE: Record<MaintenanceAgent['state'], { label: string; tone: Tone }> = {
  starting: { label: 'Starting', tone: 'neutral' },
  working: { label: 'Working', tone: 'brand' },
  asks: { label: 'Needs you', tone: 'high' },
  answered: { label: 'Answered', tone: 'ok' },
  failed: { label: 'Did not start', tone: 'urgent' },
  away: { label: 'Its computer is away', tone: 'neutral' },
};

/** What stands in place of the box, or above it, while the plan cannot answer. */
export function planTrouble({ state, name, line }: MaintenancePlan): { title: string; line: string; press: string } | null {
  if (state === 'ready') return null;
  if (state === 'none') return { title: 'Pick a plan first', line: line ?? 'One of your plans reads what you write here, and does it.', press: 'Pick a plan' };
  return { title: state === 'room' ? `${name ?? 'Your plan'} has no room now` : `${name ?? 'Your plan'} cannot answer now`, line: line ?? 'What you write waits here until then.', press: 'Pick another plan' };
}
