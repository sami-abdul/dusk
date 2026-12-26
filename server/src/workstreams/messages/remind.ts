import { randomUUID } from 'node:crypto';
import { normalizeChannelGroup } from '@dusk/shared/comms-people';
import { personOffsetMs, personToday } from '../../person-time.js';
import type { CommsItem } from '../../types.js';
import type { Waiting } from './matters.js';
import { lineOf } from './signs.js';

const DAY = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });

/** A day as the person would write it. `since` is a moment, or only the day of a task. */
function dayWords(since: string): string {
  const at = Date.parse(since);
  const day = new Date(since.length > 10 ? at + personOffsetMs(at) : at);
  return day.toISOString().slice(0, 10) === personToday() ? 'today' : DAY.format(day);
}

/** What waits, in the words of somebody who asks kindly. */
function askOf({ matter: { title, ref }, kind, since }: Waiting): string {
  const name = [title && `“${lineOf(title)}”`, ref && (title ? `(${ref})` : ref)].filter(Boolean).join(' ');
  const day = since && Date.parse(since) ? dayWords(since) : null;
  if (kind === 'late' || kind === 'due') return `how far is ${name}?${day ? ` It ${day === 'today' ? 'is' : 'was'} due ${day === 'today' ? '' : 'on '}${day}.` : ''}`;
  if (kind === 'review') return `could you review ${name}?${day ? ` It has waited since ${day}.` : ''}`;
  return `could you look at ${name}? It waits for you${day ? ` since ${day}` : ''}.`;
}

/**
 * The draft of a reminder: who, what, since when and the link. It goes where the person last wrote to them. The person
 * changes it as they like, and only they send it.
 */
export function reminderFor(waiting: Waiting, chat: CommsItem | null, workspace: string): CommsItem {
  const { matter: { title, ref, url }, called, on } = waiting;
  const [channel, contact] = chat ? [chat.channel, chat.contact] : ['Other', on];
  const link = url && /^https?:\/\//i.test(url) ? `\n${url}` : '';
  const isMail = normalizeChannelGroup(channel) === 'Email' || normalizeChannelGroup(channel) === 'Missive';
  const [hello, ask] = [`Hi ${called.split(/\s+/u)[0]},`, askOf(waiting)];
  const text = isMail ? `Subject: ${lineOf(title || ref || 'A reminder')}\n\n${hello}\n\n${ask}${link}` : `${hello} ${ask}${link}`;
  const now = new Date().toISOString();
  return {
    id: `reminder:${randomUUID()}`, workspace: chat?.workspace ?? workspace, channel, direction: 'outbound_draft', state: 'pending_review', contact, subject: `Reminder for ${called}`,
    preview: text.slice(0, 220), fullText: text, sourceFile: null, threadId: null, threadLink: null, createdAt: now, updatedAt: now,
  };
}
