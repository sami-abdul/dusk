import type { ThreadMessageItem } from '@/lib/types';

export function isOperatorTurn(item: ThreadMessageItem): boolean {
  return item.role === 'user' && (item.createdBy === 'user' || item.sentByOperator === true);
}

/** A reply with files and no words still needs a line for the agent to read. */
export const FILES_ONLY_MESSAGE = 'See the attached files.';
