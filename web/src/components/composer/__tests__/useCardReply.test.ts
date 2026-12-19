import { describe, expect, it } from 'vitest';
import {
  clearAllSentHistory,
  getScopedSentHistory,
  matchesOutgoingMessage,
  rememberSentForScope,
  replyNeedle,
  sentHistoryScopeKey,
} from '../useCardReply';

describe('unconfirmed send verification matching', () => {
  it('does not allow short replies like "yes" to match unrelated substrings', () => {
    const outgoing = 'yes';
    const needle = replyNeedle(outgoing);
    expect(matchesOutgoingMessage('yesterday was fine', outgoing, needle)).toBe(false);
    expect(matchesOutgoingMessage('yes, let us wait until Monday', outgoing, needle)).toBe(false);
    expect(matchesOutgoingMessage('yes', outgoing, needle)).toBe(true);
    expect(matchesOutgoingMessage('max lane\n\nyes', outgoing, needle)).toBe(true);
    expect(matchesOutgoingMessage('Yes\nOnly for the demo', 'Yes', replyNeedle('Yes'))).toBe(false);
    expect(
      matchesOutgoingMessage(
        'Use the blue ribbon in the French release\nDEPLOY TO LIVE',
        'Use the blue ribbon in the French release\nDO NOT DEPLOY',
        replyNeedle('Use the blue ribbon in the French release\nDO NOT DEPLOY')
      )
    ).toBe(false);
  });

  it('matches multi-line decision replies reliably without matching unrelated messages', () => {
    const outgoing = '1. Default: Keep the old replica for 7 days\n2. Override: Use Friday 19:00 PKT';
    const needle = replyNeedle(outgoing);
    expect(matchesOutgoingMessage(outgoing, outgoing, needle)).toBe(true);
    expect(matchesOutgoingMessage(`max lane\n\n${outgoing}`, outgoing, needle)).toBe(true);
    expect(matchesOutgoingMessage('Keep the old replica?', outgoing, needle)).toBe(false);
  });

  it('matches short replies with lane and attachments, handles symlinked upload paths, and rejects mismatched files', () => {
    const outgoing = 'max lane\n\nyes\n\nAttached files:\n- /tmp/uploads/report-123.png';
    const needle = replyNeedle(outgoing);
    const deliveredRealpath = 'max lane\n\nyes\n\nAttached files:\n- /real/var/uploads/report-123.png';
    const wrongFile = 'max lane\n\nyes\n\nAttached files:\n- /real/var/uploads/other-999.png';
    expect(matchesOutgoingMessage(deliveredRealpath, outgoing, needle, ['/tmp/uploads/report-123.png'])).toBe(true);
    expect(matchesOutgoingMessage(wrongFile, outgoing, needle, ['/tmp/uploads/report-123.png'])).toBe(false);

    const filesOnly = 'See the attached files.\n\nAttached files:\n- /tmp/uploads/a.png';
    expect(
      matchesOutgoingMessage(
        'See the attached files.\n\nAttached files:\n- /tmp/uploads/b.png',
        filesOnly,
        replyNeedle(filesOnly),
        ['/tmp/uploads/a.png']
      )
    ).toBe(false);
  });

  it('isolates sent reply history strictly per workspace and target thread/card', () => {
    clearAllSentHistory();
    const alphaScope = sentHistoryScopeKey({ workspace: 'alpha', threadId: 'th-1', id: 'card-1' });
    const betaScope = sentHistoryScopeKey({ workspace: 'beta', threadId: 'th-2', id: 'card-2' });
    const sameThreadOtherWs = sentHistoryScopeKey({ workspace: 'beta', threadId: 'th-1', id: 'card-3' });

    rememberSentForScope(alphaScope, 'Confidential Alpha reply');
    expect(getScopedSentHistory(alphaScope)).toEqual(['Confidential Alpha reply']);
    expect(getScopedSentHistory(betaScope)).toEqual([]);
    expect(getScopedSentHistory(sameThreadOtherWs)).toEqual([]);

    clearAllSentHistory();
    expect(getScopedSentHistory(alphaScope)).toEqual([]);
  });
});
