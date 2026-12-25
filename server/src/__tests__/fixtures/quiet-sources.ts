import { vi } from 'vitest';

/*
 * What a sync reads besides T3, with nothing to say: no checks of this machine, no trackers and no
 * alerts. A test file puts them in place itself, because `vi.mock` has to name the module:
 *
 *   vi.mock('../collectors/health.js', async () => (await import('./fixtures/quiet-sources.js')).quietHealth());
 */

export const quietHealth = () => ({
  collectHealthAndUsage: vi.fn(async () => ({
    health: [],
    subscriptions: [],
    alertCards: [],
    failedSourcePrefixes: [],
  })),
  isActionableHealthIssue: () => false,
  isTrackerAuthError: () => false,
});

export const quietTrackers = (today: string) => ({
  getTodayPkt: () => today,
  collectLinearTrackers: vi.fn(async () => ({ items: [], error: null })),
  collectPlaneTrackers: vi.fn(async () => ({ items: [], error: null })),
});

/** Everything of the alerts but the service itself: a linked card is filed under the names that the real module gives it. */
export const quietPush = async () => ({
  ...(await vi.importActual<typeof import('../../services/push.js')>('../../services/push.js')),
  PushService: class {
    getPublicKey() {
      return null;
    }
    async notifyForCard() {
      return false;
    }
    async notifyTogether() {
      return false;
    }
    bringTogether() {}
    untold() {
      return [];
    }
    sortOut(cards: unknown[]) {
      return { alone: cards, together: [] };
    }
  },
});
