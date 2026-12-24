import { beforeEach, describe, expect, it } from 'vitest';
import { extractDeadlineLabel, parseClosingBlock, parseDeadlineToIso } from '../collectors/t3.js';
import { setPersonTimeZone } from '../person-time.js';

beforeEach(() => setPersonTimeZone('Asia/Karachi'));

const thursday = '2026-12-17T05:00:00.000Z';

describe('fulfillment times from closing blocks', () => {
  it.each([
    ['On Friday, approve the change at 11:25 PKT', 'Friday 11:25 PKT', '2026-12-18T06:25:00.000Z'],
    ['Saturday at 11:00 PKT', 'Saturday 11:00 PKT', '2026-12-19T06:00:00.000Z'],
    ['on Friday', 'Friday', '2026-12-18T13:00:00.000Z'],
    ['by 13:00 PKT', '13:00 PKT', '2026-12-17T08:00:00.000Z'],
    ['at 11:25 PKT', '11:25 PKT', '2026-12-17T06:25:00.000Z'],
    ['From 11:20 PKT, no later than 13:00 PKT', '13:00 PKT', '2026-12-17T08:00:00.000Z'],
    ['no earlier than 11:20 ... finish by 13:00', '13:00', '2026-12-17T08:00:00.000Z'],
    ['Build started at 09:30 PKT. Approve by 10:00 UTC', '10:00 UTC', '2026-12-17T10:00:00.000Z'],
    ['Read at 09:30 UTC, reply before 11:00 PKT', '11:00 PKT', '2026-12-17T06:00:00.000Z'],
    ['Wait until 15:00 PKT. Logs at 18:00 UTC', '15:00 PKT', '2026-12-17T10:00:00.000Z'],
    ['Due Friday 10:20 UTC', 'Friday 10:20 UTC', '2026-12-18T10:20:00.000Z'],
    ['Finish by 11:00 PKT on Friday', 'Friday 11:00 PKT', '2026-12-18T06:00:00.000Z'],
    ['Due 7 Jan', '7 Jan', '2027-01-07T18:59:00.000Z'],
    ['Due 21 Dec', '21 Dec', '2026-12-21T18:59:00.000Z'],
    ['Approve by 9:00 AM EST', '9:00 AM EST', '2026-12-17T14:00:00.000Z'],
    ['By 2026-12-22T14:00Z', '2026-12-22 14:00Z', '2026-12-22T14:00:00.000Z'],
  ])('chooses one date, clock and zone in %s', (text, label, expected) => {
    expect(extractDeadlineLabel(text)).toBe(label);
    expect(parseDeadlineToIso(text, thursday)).toBe(expected);
    for (const [ask, fallback] of [[text, 'Wait.'], ['Approve the change.', text]]) {
      const block = parseClosingBlock(`NEEDS YOU\nNeeds operator: ${ask}\nDefault: ${fallback}`, thursday);
      expect(block?.items[0]).toMatchObject({ deadlinePkt: label, deadlineAt: expected });
    }
  });

  it.each([
    ['Approve by 13:00 PKT.', 'Start at 11:20 UTC.'],
    ['Window opens at 11:20 UTC.', 'Wait until 13:00 PKT.'],
    ['From 11:20 UTC', 'Finish by 13:00 PKT.'],
  ])('prefers a finish cue from either line over a start in %s / %s', (ask, fallback) => {
    const block = parseClosingBlock(`NEEDS YOU\nNeeds operator: ${ask}\nDefault: ${fallback}`, thursday);
    expect(block?.items[0]).toMatchObject({ deadlinePkt: '13:00 PKT', deadlineAt: '2026-12-17T08:00:00.000Z' });
  });

  it('uses the day from the ask when the default supplies its clock', () => {
    const block = parseClosingBlock('NEEDS YOU\nNeeds operator: Approve on Friday.\nDefault: Wait until 11:25 PKT.', thursday);
    expect(block?.items[0]).toMatchObject({ deadlinePkt: 'Friday 11:25 PKT', deadlineAt: '2026-12-18T06:25:00.000Z' });
  });

  it.each(['now', 'immediately', 'ASAP'])('marks %s without inventing a clock', (word) => {
    const block = parseClosingBlock(`NEEDS YOU\nNeeds operator: Approve ${word}.\nDefault: Wait.`, thursday);
    expect(block?.items[0]).toMatchObject({ deadlinePkt: 'Now', deadlineAt: null });
  });

  it.each(['Build started at 09:30 PKT.', 'No earlier than 11:20 PKT', 'Hold for now.', 'not now', 'The job sat idle.'])(
    'ignores non-deadline prose in %s', (text) => {
      expect(extractDeadlineLabel(text)).toBeNull();
      expect(parseDeadlineToIso(text, thursday)).toBeNull();
    }
  );
});
