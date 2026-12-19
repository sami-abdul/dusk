import { describe, expect, it } from 'vitest';
import { matchesOutgoingMessage, replyNeedle } from '../useCardReply';

describe('unconfirmed send verification matching', () => {
  it('does not allow short replies like "yes" to match unrelated substrings', () => {
    const outgoing = 'yes';
    const needle = replyNeedle(outgoing);
    expect(matchesOutgoingMessage('yesterday was fine', outgoing, needle)).toBe(false);
    expect(matchesOutgoingMessage('yes, let us wait until Monday', outgoing, needle)).toBe(false);
    expect(matchesOutgoingMessage('yes', outgoing, needle)).toBe(true);
    expect(matchesOutgoingMessage('max lane\n\nyes', outgoing, needle)).toBe(true);
  });

  it('matches multi-line decision replies reliably without matching unrelated messages', () => {
    const outgoing = '1. Default: Keep the old replica for 7 days\n2. Override: Use Friday 19:00 PKT';
    const needle = replyNeedle(outgoing);
    expect(matchesOutgoingMessage(outgoing, outgoing, needle)).toBe(true);
    expect(matchesOutgoingMessage(`max lane\n\n${outgoing}`, outgoing, needle)).toBe(true);
    expect(matchesOutgoingMessage('Keep the old replica?', outgoing, needle)).toBe(false);
  });
});
