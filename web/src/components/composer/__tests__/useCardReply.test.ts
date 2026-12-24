import { expect, it } from 'vitest';
import { clearAllSentHistory, getScopedSentHistory, rememberSentForScope, sentHistoryScopeKey } from '../useCardReply';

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
