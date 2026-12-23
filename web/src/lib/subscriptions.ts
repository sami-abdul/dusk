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

/**
 * A model's id or name as its vendor prefix and the part that tells one model from the next, so a
 * narrow control can drop the prefix and still say which model it is.
 */
export function splitModelId(model: string): { prefix: string; name: string } {
  const match = /^(claude[- ])(.+)$/i.exec(model);
  return match ? { prefix: match[1], name: match[2] } : { prefix: '', name: model };
}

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

export function measuredQuotaPct(sub: SubscriptionStatus | undefined): number | null {
  if (!sub) return null;
  if (sub.sevenDayPct === null && sub.fiveHourPct === null) return null;
  return Math.max(sub.sevenDayPct ?? 0, sub.fiveHourPct ?? 0);
}

export function worstQuotaPct(sub: SubscriptionStatus | undefined): number {
  return measuredQuotaPct(sub) ?? 0;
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
 * excluding the current slot. Uses a strictly transitive lexicographic ranking:
 * unstressed -> measured quota -> non-last-resort -> 20% quota bucket -> routingOrder -> exact quota -> id.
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

  const rankTuple = (s: SubscriptionStatus): [number, number, number, number, number, number] => {
    const pct = measuredQuotaPct(s);
    const stressed = isSubscriptionStressed(s) ? 1 : 0;
    const unmeasured = pct === null ? 1 : 0;
    const lastResort = s.isLastResort ? 1 : 0;
    const bucket = pct === null ? 99 : Math.floor(pct / 20);
    const order = s.routingOrder ?? 99;
    return [stressed, unmeasured, lastResort, bucket, order, pct ?? 100];
  };

  candidates.sort((a, b) => {
    const ra = rankTuple(a);
    const rb = rankTuple(b);
    for (let i = 0; i < ra.length; i++) {
      if (ra[i] !== rb[i]) return ra[i] - rb[i];
    }
    return a.providerId.localeCompare(b.providerId);
  });

  const best = candidates[0];
  const bestPct = measuredQuotaPct(best);
  const currentPct = measuredQuotaPct(currentSub);
  // If the current slot is still serving, only suggest a target with a measured quota strictly lower than current
  if (currentSub?.canServe) {
    if (bestPct === null) return null;
    if (currentPct !== null && bestPct >= currentPct) return null;
  }
  return best;
}
