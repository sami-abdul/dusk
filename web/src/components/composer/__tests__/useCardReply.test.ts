import { describe, expect, it } from 'vitest';
import {
  clearAllSentHistory,
  getScopedSentHistory,
  matchesOutgoingMessage,
  rememberSentForScope,
  replyNeedle,
  sentHistoryScopeKey,
  shouldKeepCardOpenOnReply,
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

  it('matches server auth completion and negation rules on sign-in cards', () => {
    const authCard = { kind: 'auth_grant' as const, items: [] };
    for (const keepOpen of [
      'not renewed yet',
      'I have not renewed it yet',
      'It will be renewed tomorrow',
      'I have not granted it yet',
      'the grant is not renewed',
      'never approved it',
      'nobody approved it',
      'I never did it',
      'granted it to the wrong role',
      'The design is approved',
      'I am not signed in yet. Please continue checking locally.',
      'Use the staging profile instead',
      'ok thanks',
      'Ok, thank you',
      'okay thanks for the link',
      'OK, thanks for sending the link',
      'ok thanks, will look after lunch',
      'I will be all done by 4',
      'tell me when all done',
      'all done except the MFA step',
      'ping me when all done',
      'let me know when all done',
      "I don't think it's done",
      "I'll continue after I'm signed in",
      "I'm done for today",
      "Wait until I'm signed in",
      'who approved it',
      'granted it to staging instead of prod',
      'Hold on this for now.',
      'Proceed once signed in',
      'Continue once signed in',
      'Let me know once signed in',
      'Let you know once signed in',
      'Deploy when signed in',
      'carry on once approved',
      'ping you once done',
      'Back to you when ready',
      'On it, back when done',
      'wait till I am signed in',
      'signed in, then it logged me out',
      'Proceed once I have signed in',
      "Continue once I've signed in",
      "Deploy when I've signed in",
      'signed in but got logged out',
    ]) {
      expect(shouldKeepCardOpenOnReply(authCard, 0, keepOpen), keepOpen).toBe(true);
    }
    for (const closeNow of [
      'Done, try again',
      'Done - try again',
      'done, thanks',
      'all done',
      'I am all done',
      'All done now',
      'all done here',
      'all done thanks',
      'Granted, try again',
      'ok try now',
      'added the key',
      'renewed',
      'I approved it',
      'It is done. I signed in.',
    ]) {
      expect(shouldKeepCardOpenOnReply(authCard, 0, closeNow), closeNow).toBe(false);
    }
    const decisionCard = { kind: 'decision' as const, items: [] };
    for (const deferral of [
      'Not yet',
      'I will decide tomorrow',
      'Hold off',
      'wait until Monday',
      'ask me again tomorrow',
      "I'll think about it",
      'Not sure yet',
      'Later today',
      'Let me sleep on it',
      'Give me a day',
      'Not decided yet',
      'Decide later',
      'Park this for now',
      'Ask me again tomorrow at 9:30',
      'I will decide tomorrow whether to merge',
      'Hold off on the deploy',
      "Not yet, don't merge",
      'Not yet: waiting on legal',
      'Defer the deploy until Monday',
      'Decision 1: Not yet.',
      'Decision 1: **Not decided yet**.',
      'Decision 1: **Still thinking about it.**',
      'Not ready to approve yet',
    ]) {
      expect(shouldKeepCardOpenOnReply(decisionCard, 1, deferral), deferral).toBe(true);
    }
    for (const decAnswer of [
      'Use Postgres instead of MySQL',
      "Go with A, B doesn't scale",
      "Don't deploy, merge only",
      'Everything except the migration',
      'Deploy tomorrow at 9am',
      'Merge now, wait until Monday to deploy',
      'Not yet A, go with B',
      'We should decide on Postgres',
      'Wait until the tests pass, then merge',
      'I want to decide this: B',
      'I need to decide between A and B: A',
      'Decision 1: B. Wait until Monday to start.',
      'Decision 1: **B**. Wait until Monday to start.',
    ]) {
      expect(shouldKeepCardOpenOnReply(decisionCard, 1, decAnswer), decAnswer).toBe(false);
    }
  });
});
