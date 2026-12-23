import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EnvironmentCard } from '@/components/environments/EnvironmentCard';
import { InboxView } from '@/components/InboxView';
import { findAll, mount, stubWindow, unmountAll } from '@/components/onboarding/__tests__/harness';
import type { DashboardSnapshot, InboxCard } from '@/lib/types';

afterEach(async () => {
  await unmountAll();
  vi.unstubAllGlobals();
});

/** A card of the machine "studio", as the server sends it. */
const card = (thread: string, askId: string, extra: Partial<InboxCard> = {}, runId?: string) => ({
  id: `@studio/${thread}/${askId}`, fingerprint: `@studio/${thread}/${askId}`, threadId: `@studio/${thread}`, threadTitle: thread,
  title: thread, summary: 'Check the file', body: 'Check the file', status: 'open', kind: 'decision', priority: 'urgent', workspace: 'work',
  items: [], updatedAt: '2026-12-20T05:00:00.000Z', askCreatedAt: '2026-12-20T05:00:00.000Z', ...extra,
  metadata: { environment: { environmentId: 'studio', environmentName: 'Studio', threadId: thread, askId, ...(runId ? { runId } : {}) } },
}) as InboxCard;

/** Opens the app from an alert's link and returns the card the person sees, or null when it says the card is gone. */
async function open(link: string, cards: InboxCard[]) {
  stubWindow({ setInterval, clearInterval });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const snapshot = { cards, workstreams: [], workspaces: [{ id: 'work', label: 'Work' }], comms: [], health: [], rules: [], trackers: [] } as unknown as DashboardSnapshot;
  const { view } = await mount(() => {
    const [selectedCardId, onSelectCard] = useState<string | null>(link);
    const [jumpRequest] = useState({ cardId: link, nonce: 1 });
    return InboxView({ snapshot, workspaceFilter: 'all', selectedCardId, jumpRequest, paletteOpen: false, onSelectCard, onSnapshot() {}, onOpenHealth() {} });
  });
  const shown = findAll(view(), (el) => el.type === EnvironmentCard)[0]?.props.card as InboxCard | undefined;
  return shown?.id ?? null;
}

describe('The link of an alert', () => {
  const first = card('colour', 'ask-colour');
  const report = card('import', 'report', { kind: 'failed_run' }, 'run:import:2');

  it('opens the card it names', async () => {
    expect(await open(report.id, [first, report])).toBe(report.id);
  });

  it('opens the agent\'s report when the alert went out before it, by the run alone', async () => {
    expect(await open('@studio/import/failed:run:import:2', [first, report])).toBe(report.id);
  });

  it('opens no card for another run of that thread, or one that is gone', async () => {
    expect(await open('@studio/import/failed:run:import:1', [first, report])).toBeNull();
    expect(await open('@studio/import/failed:run:import:2', [first])).toBeNull();
  });
});
