import { ServiceError, type ServiceProblem } from '../connectors/sign-in/http.js';
import type { ZohoAccount } from '../connectors/zoho/account.js';
import type { LinkedReading } from './index.js';

/** What Zoho's answers are to somebody who only asks. One that says no to this mail, or that nobody can use, brings nothing. */
const STATUS: Partial<Record<ServiceProblem, number>> = { busy: 429, signed_out: 401, forbidden: 403, refused: 404, unexpected: 404 };

/**
 * The connected Zoho mailbox as a look reads it. It asks with the session that the Inbox uses, so that is renewed once for
 * both, and leaves Zoho alone as long as Zoho told either of them to.
 */
export function zohoReading(
  zoho: Pick<ZohoAccount, 'ask' | 'notes' | 'restMs'>, { generation, route, own, report }: Pick<LinkedReading, 'generation' | 'route' | 'own'> & { report: () => void },
): LinkedReading | null {
  const notes = zoho.notes();
  if (!notes) return null;
  const { mailbox, sent, tried } = notes;
  return {
    generation, route, own: { ...own, addresses: [...own.addresses, ...notes.own] }, mailbox: { sent, staysUnread: tried?.keeps === true },
    async ask(path, signal) {
      const restMs = zoho.restMs(generation);
      if (restMs > 0) return { status: 429, body: null, retryAfterMs: restMs };
      try {
        return { status: 200, body: await zoho.ask(generation)(`/${mailbox}/${path}`, { signal }) };
      } catch (error) {
        if (signal.aborted || !(error instanceof ServiceError) || error.problem === 'gone') throw error;
        return { status: STATUS[error.problem] ?? 503, body: null, retryAfterMs: error.waitMs };
      }
    },
    isRefused({ status }) {
      if (status !== 401) return false;
      report();
      return true;
    },
  };
}
