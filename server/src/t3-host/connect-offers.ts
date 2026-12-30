import type { AlertInfo } from '@dusk/shared/alerts';
import { BRAND } from '@dusk/shared/brand';
import { fallbackWorkspaceId } from '../config.js';
import type { Store } from '../db.js';
import type { RuntimeConfig } from '../types.js';
import type { Linked } from './adapter.js';

/** The machines that had their card, by ID. It outlives the card itself, which is deleted a month after it closed. */
const OFFERED_KEY = 'machines_offered_v1';
const CHECK = 'connect-machine';
const cardId = (machine: string) => `auto-health:${CHECK}:${machine}`;

/** Why the card of a machine closes by itself. */
export type OfferEnd = 'machine_connected' | 'no_longer_linked' | 'machine_removed';

/**
 * One quiet card for each machine that T3 links to and that could be connected, but is not. The person went on in setup while
 * it slept, or linked it later, and only Connections would show it. It has the press that connects the machine, never alerts
 * a phone, and does not come back once the person is done with it.
 */
export class ConnectOffers {
  private readonly offered: Set<string>;

  constructor(private readonly store: Store, private readonly config: Pick<RuntimeConfig, 'workspaces'>) {
    this.offered = new Set(JSON.parse(store.getMeta(OFFERED_KEY) ?? '[]') as string[]);
  }

  /** Files a card for each of these machines that had none yet and can be connected now. True when there was one. */
  file(machines: readonly Linked[], ready: (machine: Linked) => boolean): boolean {
    const fresh = machines.filter((machine) => !this.offered.has(machine.environmentId) && ready(machine));
    if (!fresh.length) return false;
    for (const { environmentId, label } of fresh) {
      const id = cardId(environmentId);
      const title = `${label} can be connected`;
      const summary = 'Your T3 links to it, but its threads are not in this inbox yet. Connect it to see what waits for you there.';
      const alert: AlertInfo = { fix: { text: 'Connect', to: 'connect', machine: environmentId }, since: null };
      this.store.upsertCard({
        id, fingerprint: id, source: 'health', sourceRef: `health:${CHECK}:${environmentId}`, workspace: fallbackWorkspaceId(this.config),
        kind: 'connector_alert', priority: 'low', basePriority: 'low', score: 43,
        title, summary, body: `${summary}\n\nIf you do not want it here, press Close. ${BRAND.name} does not ask again.`,
        status: 'open', askCreatedAt: new Date().toISOString(), threadId: null, threadLink: null, threadTitle: null, askMessageId: null,
        dueAt: null, sender: label, channel: 'Health', buriedTurns: 0, recommendedDefault: null, defaultDeadlinePkt: null, reversibleDefault: false,
        items: [{ ask: title, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }],
        appliedRuleIds: [], snoozedUntil: null, resolvedAt: null, resolutionNote: null, metadata: { checkId: CHECK, alert },
      });
      this.offered.add(environmentId);
    }
    this.store.setMeta(OFFERED_KEY, JSON.stringify([...this.offered]));
    return true;
  }

  /** Closes the cards that wait for the person and whose machine needs them no more. True when there was one. */
  close(over: (machine: string) => OfferEnd | null): boolean {
    let closed = false;
    for (const machine of this.offered) {
      const status = this.store.getCardById(cardId(machine))?.status;
      const resolutionNote = (status === 'open' || status === 'snoozed') && over(machine);
      if (!resolutionNote) continue;
      this.store.updateCardStatus(cardId(machine), 'done', { resolutionNote });
      closed = true;
    }
    return closed;
  }
}
