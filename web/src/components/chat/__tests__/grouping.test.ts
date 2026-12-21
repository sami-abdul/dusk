import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  avatarHue,
  bubbleRadius,
  datePillLabel,
  groupChatMessages,
  initialsOf,
  localClock,
  localDayKey,
  type ChatMessage,
} from '../grouping';

// 19 Dec 2026, 12:00 in Pakistan time, the zone the tests run in
const NOW = Date.parse('2026-12-19T07:00:00.000Z');

const msg = (id: string, side: 'in' | 'out', sender: string, sentAt: string | null, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  side,
  sender,
  sentAt,
  text: `text ${id}`,
  ...extra,
});

describe('days and clocks on the viewer\'s clock', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('rolls the day at 19:00 UTC, which is midnight in Pakistan', () => {
    expect(localDayKey('2026-12-18T18:59:59.000Z')).toBe('2026-12-18');
    expect(localDayKey('2026-12-18T19:00:00.000Z')).toBe('2026-12-19');
    expect(localDayKey(null)).toBeNull();
    expect(localDayKey('not a date')).toBeNull();
  });

  it('labels today, yesterday and older days', () => {
    expect(datePillLabel('2026-12-19', NOW)).toBe('Today');
    expect(datePillLabel('2026-12-18', NOW)).toBe('Yesterday');
    expect(datePillLabel('2026-12-17', NOW)).toBe('17 Dec');
    expect(datePillLabel('2026-01-05', NOW)).toBe('5 Jan');
    expect(datePillLabel('2025-12-17', NOW)).toBe('17 Dec 2025');
  });

  it('shows the clock in Pakistan time', () => {
    expect(localClock('2026-12-19T09:05:00.000Z')).toBe('14:05');
    expect(localClock('2026-12-18T19:30:00.000Z')).toBe('00:30');
    expect(localClock(null)).toBe('');
  });

  it('follows a viewer in another zone, day and clock alike', () => {
    vi.stubEnv('TZ', 'America/New_York');
    expect(localClock('2026-12-19T09:05:00.000Z')).toBe('04:05');
    expect(localDayKey('2026-12-19T04:59:00.000Z')).toBe('2026-12-18');
    expect(localDayKey('2026-12-19T05:00:00.000Z')).toBe('2026-12-19');
    expect(datePillLabel('2026-12-19', NOW)).toBe('Today');
  });
});

describe('chat grouping', () => {
  it('groups one sender inside five minutes and splits on a longer gap', () => {
    const rows = groupChatMessages(
      [
        msg('a', 'in', 'Contact A', '2026-12-19T05:00:00.000Z'),
        msg('b', 'in', 'Contact A', '2026-12-19T05:04:00.000Z'),
        msg('c', 'in', 'Contact A', '2026-12-19T05:09:00.000Z'),
        msg('d', 'in', 'Contact A', '2026-12-19T05:15:00.000Z'),
      ],
      NOW
    );
    expect(rows.map((r) => r.type)).toEqual(['date', 'message', 'message', 'message', 'message']);
    const flags = rows.filter((r) => r.type === 'message').map((r) => (r.type === 'message' ? [r.first, r.last] : []));
    // a, b and c chain (each within five minutes of the one before); d starts a new group
    expect(flags).toEqual([
      [true, false],
      [false, false],
      [false, true],
      [true, true],
    ]);
  });

  it('splits a group when the sender or the side changes', () => {
    const rows = groupChatMessages(
      [
        msg('a', 'in', 'Contact A', '2026-12-19T05:00:00.000Z'),
        msg('b', 'in', 'Partner One', '2026-12-19T05:01:00.000Z'),
        msg('c', 'out', 'You', '2026-12-19T05:02:00.000Z'),
        msg('d', 'out', 'You', '2026-12-19T05:03:00.000Z'),
      ],
      NOW
    ).filter((r) => r.type === 'message');
    expect(rows.map((r) => (r.type === 'message' ? `${r.message.id}:${r.first}:${r.last}` : ''))).toEqual([
      'a:true:true',
      'b:true:true',
      'c:true:false',
      'd:false:true',
    ]);
  });

  it('puts a date row at each Pakistan-time day change and never groups across it', () => {
    const rows = groupChatMessages(
      [
        msg('a', 'in', 'Contact A', '2026-12-17T10:00:00.000Z'),
        msg('b', 'in', 'Contact A', '2026-12-18T18:58:00.000Z'),
        msg('c', 'in', 'Contact A', '2026-12-18T19:01:00.000Z'),
      ],
      NOW
    );
    expect(rows.filter((r) => r.type === 'date').map((r) => (r.type === 'date' ? r.label : ''))).toEqual([
      '17 Dec',
      'Yesterday',
      'Today',
    ]);
    // b and c are three minutes apart but on different days
    const c = rows[rows.length - 1];
    expect(c.type === 'message' && c.first).toBe(true);
  });

  it('keeps an ask and a draft out of any group', () => {
    const rows = groupChatMessages(
      [
        msg('a', 'in', 'Agent', '2026-12-19T05:00:00.000Z'),
        msg('ask', 'in', 'Agent', '2026-12-19T05:01:00.000Z', { variant: 'ask' }),
        msg('draft', 'out', 'You', '2026-12-19T05:02:00.000Z', { variant: 'draft' }),
        msg('z', 'out', 'You', '2026-12-19T05:03:00.000Z'),
      ],
      NOW
    ).filter((r) => r.type === 'message');
    expect(rows.every((r) => r.type === 'message' && r.first && r.last)).toBe(true);
  });

  it('keeps messages without a time in place, ungrouped and without a date row', () => {
    const rows = groupChatMessages([msg('a', 'in', 'Contact A', null), msg('b', 'in', 'Contact A', null)], NOW);
    expect(rows.map((r) => r.type)).toEqual(['message', 'message']);
    expect(rows.every((r) => r.type === 'message' && r.first && r.last)).toBe(true);
  });
});

describe('bubble shape and avatars', () => {
  it('tightens the foot corner, and the top corner inside a group, mirrored for the operator', () => {
    expect(bubbleRadius('in', true)).toEqual([18, 18, 18, 5]);
    expect(bubbleRadius('in', false)).toEqual([5, 18, 18, 5]);
    expect(bubbleRadius('out', true)).toEqual([18, 18, 5, 18]);
    expect(bubbleRadius('out', false)).toEqual([18, 5, 5, 18]);
  });

  it('takes initials from the first and last word', () => {
    expect(initialsOf('Partner One')).toBe('PO');
    expect(initialsOf('contact a')).toBe('CA');
    expect(initialsOf('Agent')).toBe('A');
    expect(initialsOf('Client Thread (ops)')).toBe('CO');
    expect(initialsOf('  ')).toBe('?');
  });

  it('gives one name one hue', () => {
    expect(avatarHue('Contact A')).toBe(avatarHue('Contact A'));
    expect(avatarHue('Contact A')).toBeGreaterThanOrEqual(0);
    expect(avatarHue('Contact A')).toBeLessThan(360);
  });
});
