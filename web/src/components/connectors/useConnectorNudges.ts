import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ConnectorPublicItem, ConnectorsOverviewResponse } from '@dusk/shared';
import { toast } from '@/components/liquid-glass/glass-toast';
import { useAgainWhenBack } from '@/lib/away';
import { connectorsApi } from '@/lib/connectors-api';
import type { HealthCheck } from '@/lib/types';
import { detectConnectorNudge, type ConnectorNudgeDefinition, type ConnectorNudgeMatch } from './ConnectorNudgeChip';

/**
 * The server's catalog rules for in-card suggestions, so the browser offers the same connectors
 * with the same words. A pattern that does not compile is skipped rather than breaking the card.
 */
export function nudgeRules(connectors: readonly ConnectorPublicItem[]): ConnectorNudgeDefinition[] {
  return connectors.flatMap((item) => {
    const patterns = item.nudge.regexSources.flatMap((source) => {
      try {
        return [new RegExp(source, 'i')];
      } catch {
        return [];
      }
    });
    if (patterns.length === 0) return [];
    return [{
      connectorId: item.id,
      mentionLabel: item.nudge.mentionLabel,
      ctaLabel: item.nudge.ctaLabel,
      accessSummary: item.sendPolicy === 'read_only' ? 'read-only' : 'draft-only',
      patterns,
    } satisfies ConnectorNudgeDefinition];
  });
}

/**
 * Connectors the operator has already dealt with, which are never suggested: any account that is
 * not plainly disconnected, a T3 server reused under the same name, and a tracker set up through
 * its settings file, which shows as a Health row.
 */
export function settledConnectorIds(
  overview: Pick<ConnectorsOverviewResponse, 'connectors' | 't3Bridge'>,
  health: readonly Pick<HealthCheck, 'id'>[]
): Set<string> {
  const ids = new Set<string>();
  for (const item of overview.connectors) if (item.status !== 'disconnected') ids.add(item.id);
  for (const server of overview.t3Bridge.servers) if (server.enabled) ids.add(server.name.toLowerCase());
  // Health rows for a connector come as `connector:<id>`, or as `vault-connector:<id>` when the
  // connector is set up through the vault's settings.
  for (const check of health) {
    for (const prefix of ['connector:', 'vault-connector:']) {
      if (check.id.startsWith(prefix)) ids.add(check.id.slice(prefix.length));
    }
  }
  return ids;
}

export interface ConnectorNudges {
  /** The one suggestion for this text, or null. */
  match: (text: string) => ConnectorNudgeMatch | null;
  dismiss: (connectorId: string) => Promise<void>;
  busyId: string | null;
}

/** Loads the connectors overview while the inbox shows, and keeps dismissals on the server. */
export function useConnectorNudges(enabled: boolean, health: readonly HealthCheck[]): ConnectorNudges | null {
  const [overview, setOverview] = useState<ConnectorsOverviewResponse | null>(null);
  const [dismissed, setDismissed] = useState<string[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [unread, setUnread] = useState(false);
  const [reads, setReads] = useState(1);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    connectorsApi.getOverview().then(
      (next) => {
        if (cancelled) return;
        setUnread(false);
        setOverview(next);
        setDismissed(next.dismissedNudges);
      },
      () => !cancelled && setUnread(true)
    );
    return () => {
      cancelled = true;
    };
  }, [enabled, reads]);
  useAgainWhenBack(unread, () => setReads((n) => n + 1));

  const rules = useMemo(() => (overview ? nudgeRules(overview.connectors) : []), [overview]);
  const settled = useMemo(() => (overview ? settledConnectorIds(overview, health) : new Set<string>()), [overview, health]);

  const match = useCallback(
    (text: string) => detectConnectorNudge(text, settled, dismissed, rules),
    [settled, dismissed, rules]
  );

  const dismiss = useCallback(async (connectorId: string) => {
    setBusyId(connectorId);
    setDismissed((current) => (current.includes(connectorId) ? current : [...current, connectorId]));
    try {
      const saved = await connectorsApi.dismissNudge(connectorId);
      setDismissed(saved.dismissedNudges);
    } catch {
      setDismissed((current) => current.filter((id) => id !== connectorId));
      toast.error('Could not hide the suggestion');
    } finally {
      setBusyId(null);
    }
  }, []);

  return useMemo(() => (overview ? { match, dismiss, busyId } : null), [overview, match, dismiss, busyId]);
}
