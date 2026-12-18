import type { SubscriptionStatus, Workstream } from './types';

export const MODEL_PRESETS_BY_PROVIDER: Record<string, string[]> = {
  claude: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
  codex: ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.2-astra'],
  antigravity: ['gemini-4-neon'],
};

export const DEFAULT_MODEL_BY_PROVIDER: Record<string, string> = {
  claude: 'claude-opus-5-5',
  codex: 'gpt-6.2-sol',
  antigravity: 'gemini-4-neon',
};

export function inferProviderFamily(providerOrId: string): string {
  const low = providerOrId.toLowerCase();
  if (low.startsWith('claude')) return 'claude';
  if (low.startsWith('codex')) return 'codex';
  if (low.startsWith('antigravity')) return 'antigravity';
  return 'other';
}

export function chooseTargetModel(
  ws: Pick<Workstream, 'activeProvider' | 'activeModel'>,
  targetProvider: string | undefined
): string {
  const currentFamily = inferProviderFamily(ws.activeProvider);
  const targetFamily = targetProvider ? inferProviderFamily(targetProvider) : undefined;
  if (
    ws.activeModel &&
    ws.activeModel !== 'unknown' &&
    (!targetFamily || targetFamily === currentFamily || targetFamily === 'other')
  ) {
    return ws.activeModel;
  }
  return (
    (targetFamily && DEFAULT_MODEL_BY_PROVIDER[targetFamily]) ||
    ws.activeModel ||
    'claude-opus-5-5'
  );
}

export function worstQuotaPct(sub: SubscriptionStatus | undefined): number {
  if (!sub) return 0;
  return Math.max(sub.sevenDayPct ?? 0, sub.fiveHourPct ?? 0);
}

export function isSubscriptionStressed(sub: SubscriptionStatus | undefined): boolean {
  if (!sub) return false;
  if (!sub.canServe) return true;
  if (sub.sevenDayPct !== null && sub.sevenDayPct >= 85) return true;
  if (sub.fiveHourPct !== null && sub.fiveHourPct >= 90) return true;
  return false;
}

/**
 * Find the healthiest serving subscription slot in the same provider family,
 * excluding the current slot. Prefers non-stressed, non-last-resort slots with lowest quota usage.
 */
export function findBestFailoverTarget(
  currentProviderId: string,
  subscriptions: SubscriptionStatus[]
): SubscriptionStatus | null {
  const currentSub = subscriptions.find((s) => s.providerId === currentProviderId);
  const family = inferProviderFamily(currentSub?.provider || currentProviderId);
  if (family === 'other') return null;

  const candidates = subscriptions.filter((s) => {
    if (s.providerId === currentProviderId) return false;
    if (!s.canServe) return false;
    return inferProviderFamily(s.provider || s.providerId) === family;
  });
  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    // Unstressed slots always beat nearly-full slots
    const aStressed = isSubscriptionStressed(a) ? 1 : 0;
    const bStressed = isSubscriptionStressed(b) ? 1 : 0;
    if (aStressed !== bStressed) return aStressed - bStressed;
    if (a.isLastResort !== b.isLastResort) return a.isLastResort ? 1 : -1;
    const ap = worstQuotaPct(a);
    const bp = worstQuotaPct(b);
    if (Math.abs(ap - bp) >= 15) return ap - bp;
    const ao = a.routingOrder ?? 99;
    const bo = b.routingOrder ?? 99;
    if (ao !== bo) return ao - bo;
    return ap - bp;
  });

  const best = candidates[0];
  // If the current slot is still serving, only suggest failover if the target actually has more headroom
  if (currentSub?.canServe && worstQuotaPct(best) >= worstQuotaPct(currentSub)) {
    return null;
  }
  return best;
}
