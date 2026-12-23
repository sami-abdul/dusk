import type { HealthCheck } from '@dusk/shared/types';
import { fingerprintAsk } from '../collectors/t3.js';
import { readTrackerFileKey, trackerDisconnected } from '../collectors/tracker-credentials.js';
import { trackerTriageContent } from '../collectors/tracker-triage.js';
import {
  collectLinearTrackers, collectPlaneTrackers, getTodayPkt, linkedTrackerKeyInUse,
  type LinkedTrackerAccess, type TrackerReadResult,
} from '../collectors/trackers.js';
import { classifyWorkspace, fallbackWorkspaceId } from '../config.js';
import type { Store } from '../db.js';
import { immediateHealthCards, resolveRecoveredHealth } from '../services/automation.js';
import { connectorAlert } from '../services/connector-alert.js';
import { evaluateCardWithRules } from '../services/preferences.js';
import type { RuntimeConfig, TrackerItem } from '../types.js';
import { LONGEST_WAIT_MS } from './ask.js';
import { connectorName, linkedCheckId, linkedHealthCheck, readSummary, signInAlertCard, type NewCard } from './cards.js';
import { failedFeed, refusedSummary, type LinkedFeedResult, type ReadReport } from './feed.js';
import type { LinkedAccountsProvider } from './index.js';
import { timedRead } from './timed-read.js';

type Tracker = 'linear' | 'plane';
const TRACKERS = ['linear', 'plane'] as const satisfies readonly Tracker[];
const isTracker = (id: string): id is Tracker => id === 'linear' || id === 'plane';

const TRACKER_ITEM = { linear: 'issue', plane: 'work item' } as const;
/** The longest one whole read of a tracker may take. Nothing waits for it. */
const TRACKER_LIMIT_MS = { linear: 3 * 60_000, plane: 10 * 60_000 } as const;

/** How long an account may go on without one whole read before that counts as lasting. */
const PERSISTENT_MS = 15 * 60_000;
const LASTING = 'It has been so for more than 15 minutes.';
/** A read that was given up but never ends frees its account for the next one after this. */
const LINE_FREE_MS = 10 * 60_000;
/** The one Health row for sign-ins that cannot be opened, whichever accounts they are for. */
const COLLECTION_CHECK = 'linked:collection';

/** Since when an account's reads go on in one way, when they last did, and which account it is. */
interface Clock {
  since: number;
  lastSeen: number;
  account: string | null;
}
/** What is kept about one account between its reads, also over a restart. */
interface Memory {
  /** Since when none of its reads was whole. */
  failing?: Clock;
  /** Since when every item missing from its reads is held open, as some came without saying which they are. */
  incomplete?: Clock;
  /** Until when its service asked to be left alone. */
  pause?: { until: number; account: string | null };
}
type Memories = Record<string, Memory>;
const MEMORY_KEY = 'account_reads_v1';

/** Moves `prior` on. Another account, or a gap as long as the window, starts it again from now. */
function tick(prior: Clock | undefined, account: string | null, nowMs: number): Clock {
  const goesOn = prior && prior.account === account && nowMs >= prior.lastSeen && nowMs - prior.lastSeen < PERSISTENT_MS;
  return { since: goesOn ? prior.since : nowMs, lastSeen: nowMs, account };
}
const lasts = (clock: Clock, nowMs: number) => nowMs - clock.since >= PERSISTENT_MS;

interface Visit {
  controller: AbortController;
  /** Whether what it files may alert. */
  notify: boolean;
  /** The read that is still running, also after its time was up. */
  running: Promise<unknown> | null;
  /** Settles once the visit has filed what it read, or the visit that replaced it has. */
  filed: Promise<void>;
}

/** What one visit found out, before any of it is stored. */
interface Found {
  /** The generation of the account it read, for a clock that must not outlive the account. */
  generation: number | undefined;
  /** Null when the saved sign-ins could not be opened. */
  linked: LinkedFeedResult | null;
  tracker?: {
    res: TrackerReadResult;
    /** The linked account's key was refused, and the account now waits for a new sign-in. */
    refused: boolean;
  };
}

export interface FiledAccount {
  id: string;
  /** Whether anything the person can see is different now. */
  changed: boolean;
  /** Whether its alerts may go out. */
  notify: boolean;
}

export interface AccountReadsDeps {
  store: Store;
  config: RuntimeConfig;
  provider: () => LinkedAccountsProvider | undefined;
  /** Whether Health problems become cards. */
  healthAlertsOn: () => boolean;
  /** Called once an account's answer is stored. */
  onFiled: (filed: FiledAccount) => void;
}

/**
 * Reads every connected account on its own line. Each is asked by one read at a time, has its own time
 * limit, and is filed as soon as it answers, so a slow or failing account never holds up another one,
 * and nothing from T3 waits for any of them.
 */
export class AccountReads {
  private readonly visits = new Map<string, Visit>();
  /** What each tracker's stored items are worth: read just now, kept because its last read failed, or being read again. */
  private readonly trackerItems = new Map<Tracker, 'read' | 'kept' | 'reading'>();
  /** The day each tracker last answered or failed. On a later day, what is stored may be a night old. */
  private readonly heardOn = new Map<Tracker, string>();
  /** Accounts whose saved sign-in could not be opened on their last visit. */
  private readonly unopened = new Set<string>();
  /** Whether each account's service answered at all on its last read. */
  private readonly reached = new Map<string, boolean>();
  /** When the timer may read an account again whose limit is shared with others. */
  private readonly restUntil = new Map<string, number>();
  private memories: Memories;
  private closing = false;

  constructor(private readonly deps: AccountReadsDeps) {
    this.memories = readMemories(deps.store);
  }

  /**
   * Starts a read of every account that is not being read now. Settles once each of them, also the ones
   * already under way, has filed what it found. An account whose last read has not ended yet is left
   * alone, so two never run at once, and so is one whose service asked for a pause. A read the timer
   * starts also leaves an account the rest its own reader asks for.
   */
  async start({ notify, timed = false }: { notify: boolean; timed?: boolean }): Promise<void> {
    if (this.closing) return;
    await Promise.all(this.ids().map((id) => {
      const visit = this.visits.get(id);
      if (!visit) return this.rests(id, timed) ? undefined : this.begin(id, notify);
      visit.notify ||= notify;
      return visit.filed;
    }));
  }

  /** Reads one account now, as after a connect, a Disconnect or a change made there. What an earlier read still brings is dropped. */
  async restart(id: string): Promise<void> {
    if (this.closing || !this.ids().includes(id) || this.rests(id, false)) return;
    const earlier = this.visits.get(id);
    earlier?.controller.abort(new DOMException('A newer read replaces this one', 'AbortError'));
    await this.begin(id, earlier?.notify ?? false, earlier?.running);
  }

  /** Whether this Health row is an account's own, which only its read replaces. */
  ownsHealthRow(id: string): boolean {
    if (id === COLLECTION_CHECK) return Boolean(this.deps.provider());
    const owner = /^(?:linked|connector):(.+)$/.exec(id)?.[1];
    return owner !== undefined && this.ids().includes(owner) && (id.startsWith('linked:') || isTracker(owner));
  }

  halt(): void {
    this.closing = true;
    for (const visit of this.visits.values()) visit.controller.abort(new DOMException('Closing', 'AbortError'));
  }

  async close(): Promise<void> {
    this.halt();
    await Promise.all([...this.visits.values()].map((visit) => visit.filed));
  }

  /**
   * Brings every triage card in line with the stored tracker items as of today: one open card a
   * workspace for the overdue and due-today items assigned to the operator. A tracker that could not be
   * read keeps the items stored from its last read, and the cards holding them wait for its answer.
   * Until a tracker has answered or failed today, its items join no card of today, as what it stored may
   * be a night old. `changed` is an item the person just changed, so no card waits to hear about it.
   */
  alignTriageCards(nowIso: string, today: string, changed?: string): void {
    const { store, config } = this.deps;
    store.redateTrackerItems(today);
    const fingerprint = (workspace: string) => fingerprintAsk(`tracker:${workspace}`, 'tracker_triage', today);
    const heard = (source: Tracker) => this.heardOn.get(source) === today;
    const onTodaysCard = ({ id, workspace }: TrackerItem) => {
      const ids = store.getCardByFingerprint(fingerprint(workspace))?.metadata.trackerItemIds;
      return Array.isArray(ids) && ids.includes(id);
    };
    const byWorkspace = new Map<string, TrackerItem[]>();
    for (const item of store.listTrackerItems()) {
      if (item.ownerBucket !== 'me' || !(item.isOverdue || item.isDueToday)) continue;
      if (!heard(item.source) && !onTodaysCard(item)) continue;
      byWorkspace.set(item.workspace, [...(byWorkspace.get(item.workspace) ?? []), item]);
    }
    const cards = [...byWorkspace].map(([workspace, list]) => {
      const { trackerItemIds, ...content } = trackerTriageContent(list, nowIso);
      return {
        ...content,
        fingerprint: fingerprint(workspace),
        kind: 'tracker_triage' as const,
        workspace,
        basePriority: content.priority,
        status: 'open' as const,
        recommendedDefault: null,
        askMessageId: null,
        reversibleDefault: false,
        threadId: null,
        threadTitle: null,
        threadLink: null,
        sourceRef: `tracker:${workspace}`,
        buriedTurns: 0,
        askCreatedAt: nowIso,
        snoozedUntil: null,
        resolvedAt: null,
        resolutionNote: null,
        appliedRuleIds: [],
        metadata: { trackerItemIds },
      };
    });

    // A tracker that could not be read, or has not answered yet, keeps its own cards as they are,
    // workspace by workspace. That says nothing about the other tracker's items, so a card holding
    // only those still closes.
    const failed = new Map<string, Set<Tracker>>();
    for (const source of TRACKERS) {
      if (this.trackerItems.get(source) === 'read' && heard(source)) continue;
      const owners = config.workspaces.filter((w) => w.trackerSources.includes(source)).map((w) => w.id);
      for (const workspace of owners.length > 0 ? owners : [classifyWorkspace(config, source, 'tracker')]) {
        failed.set(workspace, (failed.get(workspace) ?? new Set<Tracker>()).add(source));
      }
    }
    store.resolveStaleTrackerCards(
      new Set(cards.map((card) => card.fingerprint)),
      failed,
      new Map(cards.map((card) => [card.workspace, new Set(card.metadata.trackerItemIds)])),
      changed
    );
    // Today's cards keep the state the operator gave them and take their content from the store.
    this.fileCards(cards);
  }

  private ids(): string[] {
    return [...new Set([...(this.deps.provider()?.connectorIds() ?? []), ...TRACKERS])];
  }

  /** Whether an account is left alone now. A pause its service asked for is over once another account is connected. */
  private rests(id: string, timed: boolean): boolean {
    const pause = this.memories[id]?.pause;
    const left = pause && pause.account === accountName(this.deps.provider()?.generation(id)) ? pause.until - Date.now() : 0;
    const asked = left > 0 && left <= LONGEST_WAIT_MS;
    if (asked && isTracker(id)) {
      // Such a pause can outlast a restart or midnight. What is stored is then all there is to go by.
      if (!this.trackerItems.has(id)) this.trackerItems.set(id, 'kept');
      this.heardOn.set(id, getTodayPkt());
    }
    return asked || (timed && Date.now() < (this.restUntil.get(id) ?? 0));
  }

  /** Starts a visit. One that replaces another waits first until that one's read, `earlier`, has ended. */
  private begin(id: string, notify: boolean, earlier: Promise<unknown> | null = null): Promise<void> {
    const visit: Visit = { controller: new AbortController(), notify, running: earlier, filed: Promise.resolve() };
    this.visits.set(id, visit);
    if (isTracker(id)) this.trackerItems.set(id, 'reading');
    const free = () => {
      if (this.visits.get(id) === visit) this.visits.delete(id);
    };
    visit.filed = (async () => {
      try {
        await this.visit(id, visit);
      } catch (err) {
        console.warn(`[accounts] ${id} was read but could not be filed:`, err);
      }
      const newer = this.visits.get(id);
      if (newer && newer !== visit) return newer.filed;
      // The next read of this account waits until this one has really stopped. One that already has
      // is seen as stopped here, before anyone waiting on `filed` goes on.
      if (!visit.running || (await settledNow(visit.running))) free();
      else void within(visit.running, LINE_FREE_MS).then(free);
    })();
    return visit.filed;
  }

  private async visit(id: string, visit: Visit): Promise<void> {
    const provider = this.deps.provider();
    const { signal } = visit.controller;
    let generation: number | undefined;
    // A newer read, a Disconnect or another account since this read started: nothing it says counts.
    const current = () =>
      !this.closing && this.visits.get(id) === visit && (generation === undefined || provider?.generation(id) === generation);

    if (visit.running) {
      await within(visit.running, LINE_FREE_MS, signal);
      if (!current()) return;
      visit.running = null;
    }
    let linked: LinkedFeedResult | null = null;
    let access: LinkedTrackerAccess | null = null;
    if (provider) {
      try {
        const renewed = await provider.refreshExpired(id);
        generation = provider.generation(id);
        if (!renewed && !(isTracker(id) && readTrackerFileKey(this.deps.config, id))) {
          if (current()) this.file(id, visit, failedRead(id, { generation, linked: null }, 'could not be reached', false));
          return;
        }
        if (isTracker(id)) access = provider.trackerAccess()[id];
        linked = await provider.collect(this.deps.config, { only: id, signal, onRead: (ended) => { visit.running = ended; } });
      } catch (err) {
        if (!current()) return;
        console.warn(`[accounts] the sign-in for ${id} could not be opened:`, (err as Error).message);
      }
    }
    if (!current() || linked?.changedConnectorIds.has(id)) return;
    if (!isTracker(id)) return this.file(id, visit, { generation, linked });
    // Without the saved sign-ins nobody knows whether this tracker has a key, so nothing about it changes.
    if (provider && !linked && !readTrackerFileKey(this.deps.config, id) && !trackerDisconnected(this.deps.config, id)) {
      return this.file(id, visit, { generation, linked });
    }

    let { res, linkedKey } = await this.askTracker(id, visit, access);
    if (!current()) return;
    let refused = false;
    if (res.refused && linkedKey && provider) {
      // A sign-in can run out during a read. A renewed one gets one more try before anyone is asked.
      const renewal = await provider.renew(id);
      if (!current()) return;
      if (renewal === 'later') res = { items: [], error: 'could not be reached', reached: true };
      else if (renewal === 'new') {
        access = provider.trackerAccess()[id];
        ({ res, linkedKey } = await this.askTracker(id, visit, access));
        if (!current()) return;
      }
      // A linked account whose key is refused waits for a new sign-in, as the other linked accounts do,
      // so the dead key is not sent again on every read.
      if (res.refused && linkedKey) {
        try {
          refused = provider.reportRefused(id, access?.generation);
        } catch {
          // The alert waits for the next read.
        }
      }
    }
    this.restUntil.set(id, Date.now() + (res.restMs ?? 0));
    this.file(id, visit, { generation, linked, tracker: { res, refused } });
  }

  /** One read of a tracker, and whether it went out with the linked account's key. */
  private async askTracker(
    id: Tracker, visit: Visit, access: LinkedTrackerAccess | null
  ): Promise<{ res: TrackerReadResult; linkedKey: boolean }> {
    // Decided with the keys the read starts with. A Disconnect during the read changes what the
    // settings file says, not which key this read sent.
    let linkedKey = false;
    try {
      linkedKey = linkedTrackerKeyInUse(this.deps.config, id, access);
    } catch {
      // Taken as a key from the settings file, which has its own alert.
    }
    const collect = id === 'linear' ? collectLinearTrackers : collectPlaneTrackers;
    const read = timedRead(TRACKER_LIMIT_MS[id], (stop) => collect(this.deps.config, access, stop), visit.controller.signal);
    visit.running = read.ended;
    try {
      return { res: await read.answer, linkedKey };
    } catch (err) {
      const error = (err as Error).name === 'TimeoutError' ? 'did not answer in time' : `could not be read: ${(err as Error).message}`;
      return { res: { items: [], error }, linkedKey };
    }
  }

  /** Stores what one account sent, all of it or nothing, and says so. */
  private file(id: string, visit: Visit, found: Found): void {
    const { store } = this.deps;
    const before = store.linkedAccountState(id);
    const nowIso = new Date().toISOString();
    try {
      this.memories = store.transaction(() => this.store(id, found, nowIso));
      // Only now does a reader move on. A failure before this leaves it where it was.
      found.linked?.afterStored?.();
    } catch (err) {
      // One answer the store cannot take is that account's failure, and nobody else's.
      console.warn(`[accounts] what ${id} sent could not be stored:`, err);
      const nothing = failedRead(id, found, 'sent something that could not be stored', true);
      this.memories = store.transaction(() => this.store(id, nothing, nowIso));
    }
    this.deps.onFiled({ id, changed: store.linkedAccountState(id) !== before, notify: visit.notify });
  }

  /** Everything `file` stores. Returns what to remember once this is committed. */
  private store(id: string, { generation, linked, tracker }: Found, nowIso: string): Memories {
    const { store } = this.deps;
    const memories: Memories = { ...this.memories, [id]: { ...this.memories[id] } };
    const memory = memories[id];
    const account = accountName(generation);
    const nowMs = Date.parse(nowIso);
    const alerts: NewCard[] = [...(linked?.alertCards ?? [])];
    const waiting = new Set(linked?.signInConnectorIds);
    let rows: HealthCheck[] = [...(linked?.health ?? [])];
    if (tracker && isTracker(id)) {
      const { res } = tracker;
      // A tracker nobody set up, or one the person disconnected, is a choice and no fault.
      const off = Boolean(res.disconnected) || /not configured/i.test(res.error ?? '');
      const { lasting, settles } = this.judge(id, memory, off || tracker.refused ? null : trackerReport(res), account, nowMs, res.account);
      this.fileTrackerItems(id, res, off, settles, nowIso);
      if (tracker.refused) {
        // Its one sign-in card is the linked account's, so the tracker's own Health stays quiet.
        const summary = refusedSummary(id);
        rows.push(linkedHealthCheck(id, 'broken', summary, nowIso));
        alerts.push(signInAlertCard(id, summary, fallbackWorkspaceId(this.deps.config), nowIso));
        waiting.add(id);
      } else if (!off) {
        rows.push(trackerHealth(id, res, lasting, nowIso));
      }
    } else if (linked) {
      const report = linked.reads.get(id) ?? null;
      const { lasting, settles } = this.judge(id, memory, report, account, nowMs);
      if (lasting) rows = rows.map((row) => ({ ...row, state: 'broken', summary: `${row.summary} ${LASTING}` }));
      this.fileLinkedItems(id, linked, settles && Boolean(report?.unnamedOnly));
    } else if (isTracker(id)) {
      this.trackerItemsAre(id, 'kept', getTodayPkt(), nowIso);
    }
    for (const row of rows) {
      if (row.state !== 'broken' || alerts.some((alert) => alert.metadata.checkId === row.id)) continue;
      const name = connectorName(id);
      alerts.push(connectorAlert(
        row, { title: `Check ${name}`, ask: `Check ${name}`, sender: name, next: `Check the connection to ${name} in Settings, Connectors.` },
        fallbackWorkspaceId(this.deps.config), nowIso
      ));
    }
    // Without its sign-in nothing is known about the linked account, so its row stays as it is.
    store.putHealthChecks([...(linked ? [linkedCheckId(id)] : []), ...(tracker ? [`connector:${id}`] : [])], rows);
    this.fileCollectionRow(id, linked, nowIso);
    this.fileAlerts(id, rows, alerts, linked ? waiting : null, memory);
    if (Object.keys(memory).length === 0) delete memories[id];
    const text = JSON.stringify(memories);
    if (text !== JSON.stringify(this.memories)) store.setMeta(MEMORY_KEY, text);
    return memories;
  }

  /**
   * Moves on what is remembered about an account with how this read went, or forgets it when there is
   * none to go by. `lasting` says that none of its reads was whole for too long by now. `settles` says
   * that what this read does not list is gone there: always after a whole read, and in the end also
   * when items without a name are all that is wrong, so one that is done never stays open for good.
   */
  private judge(
    id: string, memory: Memory, report: ReadReport | null, account: string | null, nowMs: number, rowsAccount = account ?? undefined
  ): { lasting: boolean; settles: boolean } {
    delete memory.pause;
    if (report) this.reached.set(id, report.reached);
    else this.reached.delete(id);
    if (!report || report.whole) {
      delete memory.failing;
      delete memory.incomplete;
      return { lasting: false, settles: true };
    }
    // When nobody answers, it is this device that has no network, and no account's fault.
    const answers = [...this.reached.values()];
    const offline = answers.length > 1 && !answers.includes(true);
    memory.failing = tick(offline ? undefined : memory.failing, account, nowMs);
    const lasting = lasts(memory.failing, nowMs);
    if (report.waitMs !== undefined) {
      memory.pause = { until: nowMs + report.waitMs, account };
      memory.failing.lastSeen = memory.pause.until;
    }
    // A read that failed leaves this clock as it was, so failing now and then cannot hold items open longer.
    if (!report.unnamedOnly) return { lasting, settles: false };
    memory.incomplete = tick(memory.incomplete, rowsAccount ?? null, nowMs);
    return { lasting, settles: lasts(memory.incomplete, nowMs) };
  }

  private fileCollectionRow(id: string, linked: LinkedFeedResult | null, nowIso: string): void {
    if (!this.deps.provider()) return;
    if (linked) this.unopened.delete(id);
    else this.unopened.add(id);
    this.deps.store.putHealthChecks([COLLECTION_CHECK], this.unopened.size === 0 ? [] : [{
      id: COLLECTION_CHECK, category: 'connector', name: 'Linked accounts', state: 'degraded',
      summary: 'Could not read linked accounts. Existing cards stay open.', detail: null,
      repairHint: 'Check your connections in Settings.', lastCheckedAt: nowIso, lastSuccessAt: null,
    }]);
  }

  /** An account's cards and conversations, and the end of those its service no longer lists. */
  private fileLinkedItems(id: string, linked: LinkedFeedResult, settles: boolean): void {
    const { store } = this.deps;
    const settled = settles ? new Set([...linked.settledConnectorIds, id]) : linked.settledConnectorIds;
    // Cards an earlier version kept under ids without the site become these items' cards first.
    store.adoptLegacyLinkedCards(linked.legacyFingerprints);
    const comms = linked.comms ?? [];
    const listed = new Set(comms.map((item) => item.id));
    const scanned = linked.scanned?.get(id);
    for (const item of store.listWaitingLinkedComms(id)) {
      if (listed.has(item.id)) continue;
      if (!settled.has(id) && !scanned?.includes(item.conversationKey ?? '') && !scanned?.includes(item.id)) continue;
      const card = store.getCardByFingerprint(item.id);
      if (card && (card.status === 'open' || card.status === 'snoozed')) {
        store.updateCardStatus(card.id, 'done', { resolutionNote: 'cleared_at_source' });
      }
      store.updateCommsState(item.id, 'waiting');
    }
    for (const item of comms) store.upsertCommsItem(item);
    // An archived message, or a reply sent during this read, stays closed on the next one.
    this.fileCards(linked.cards.filter((card) => typeof card.metadata.commsId !== 'string' ||
      store.getCommsById(card.metadata.commsId)?.state === 'needs_reply'));
    store.resolveStaleLinkedItems(linked.seenFingerprints, settled, linked.settledScopes);
  }

  /**
   * Stores a tracker's items and brings the triage cards in line with them, so no screen in between
   * shows an item under its new workspace while a card still has it under the old one.
   */
  private fileTrackerItems(source: Tracker, res: TrackerReadResult, off: boolean, settles: boolean, nowIso: string): void {
    const { store } = this.deps;
    const today = getTodayPkt();
    // A tracker the person disconnected takes its items with it, so its cards close below. A read
    // that failed keeps what it had.
    if (res.disconnected) store.replaceTrackerItems(source, []);
    else if (!res.error) {
      const account = res.account ?? null;
      const keep = new Set(res.skippedIds);
      // What a read with gaps may have missed stays as this same account's last read left it.
      if (!settles) {
        for (const row of store.listTrackerRowAccounts(source)) {
          if (row.account === account && (res.mayMiss?.(row.id) ?? true)) keep.add(row.id);
        }
      }
      for (const item of res.items) keep.delete(item.id);
      store.replaceTrackerItems(source, res.items, [...keep], today, account);
    }
    this.trackerItemsAre(source, res.error && !off ? 'kept' : 'read', today, nowIso);
  }

  private trackerItemsAre(source: Tracker, worth: 'read' | 'kept', today: string, nowIso: string): void {
    this.trackerItems.set(source, worth);
    this.heardOn.set(source, today);
    this.alignTriageCards(nowIso, today);
  }

  /** Raises what needs the person, and takes back what this read shows is over. */
  private fileAlerts(id: string, rows: HealthCheck[], alerts: NewCard[], waiting: ReadonlySet<string> | null, memory: Memory): void {
    const { store, config } = this.deps;
    if (this.deps.healthAlertsOn()) {
      this.fileCards(immediateHealthCards(config, rows, alerts));
      if (rows.some((row) => row.state === 'ok')) resolveRecoveredHealth(store);
    }
    // A tracker's own alert is over once it was read whole, is off, or its linked account waits for a
    // new sign-in, which has a card of its own. The note lets it open again if the tracker breaks later.
    if (isTracker(id) && !memory.failing) this.closeAlert(`auto-health:connector:${id}`);
    if (!waiting) return;
    // A linked account's card asks for a new sign-in, or says that it cannot be read.
    const card = store.getCardById(`auto-health:${linkedCheckId(id)}`);
    if (card && (card.kind === 'auth_grant' ? !waiting.has(id) : !memory.failing)) this.closeAlert(card.id);
  }

  private closeAlert(cardId: string): void {
    const card = this.deps.store.getCardById(cardId);
    if (card && (card.status === 'open' || card.status === 'snoozed')) {
      this.deps.store.updateCardStatus(cardId, 'done', { resolutionNote: 'recovered_automatically' });
    }
  }

  private fileCards(cards: (NewCard & { id?: string })[]): void {
    const { store } = this.deps;
    const rules = store.listRules();
    for (const card of cards) {
      const { priority, score, status, appliedRuleIds } = evaluateCardWithRules(card, rules);
      store.upsertCard({
        ...card, priority, score, status, appliedRuleIds,
        resolutionNote: status === 'hidden' ? 'suppressed_by_rule' : card.resolutionNote,
      });
    }
  }
}

/** The account a read was for, as it is remembered. */
const accountName = (generation: number | undefined): string | null => (generation === undefined ? null : String(generation));

function trackerReport({ error, cutShort, unnamed = 0, reached, waitMs }: TrackerReadResult): ReadReport {
  const complete = !error && !cutShort;
  return { whole: complete && unnamed === 0, unnamedOnly: complete && unnamed > 0, reached: reached ?? !error, waitMs };
}

function trackerHealth(source: Tracker, res: TrackerReadResult, lasting: boolean, nowIso: string): HealthCheck {
  const name = connectorName(source);
  const count = res.items.length;
  const said = res.error
    ? `${name} ${res.error}. Its ${TRACKER_ITEM[source]}s stay as they were.`
    : readSummary(name, `${count} open ${TRACKER_ITEM[source]}${count === 1 ? '' : 's'}.`, res);
  const odd = Boolean(res.error || res.cutShort || res.unnamed || res.skippedIds?.length);
  const state = res.refused || lasting ? 'broken' : odd ? 'degraded' : 'ok';
  return {
    id: `connector:${source}`, category: 'connector', name: `${name} Tracker`, state,
    summary: lasting && !res.refused ? `${said} ${LASTING}` : said, detail: null,
    repairHint: state === 'ok' ? null : `Check the connection to ${name} in Settings, Connectors.`,
    lastCheckedAt: nowIso, lastSuccessAt: state === 'ok' ? nowIso : null,
  };
}

/** What is filed for an account when its read brought nothing. */
function failedRead(id: string, found: Found, error: string, reached: boolean): Found {
  const linked = failedFeed(id, error, reached);
  if (!isTracker(id)) return { ...found, linked };
  // A tracker has a row of its own for this. Its linked account has nothing to say.
  return { ...found, linked: found.linked ?? { ...linked, health: [] }, tracker: { res: { items: [], error, reached }, refused: false } };
}

function readMemories(store: Store): Memories {
  try {
    const parsed: unknown = JSON.parse(store.getMeta(MEMORY_KEY) ?? '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Memories) : {};
  } catch {
    return {};
  }
}

/** Whether `promise` has settled by now, without waiting for it. */
function settledNow(promise: Promise<unknown>): Promise<boolean> {
  return Promise.race([
    promise.then(() => true, () => true),
    new Promise<boolean>((resolve) => setImmediate(() => resolve(false))),
  ]);
}

/** Settles with `promise`, or after `limitMs` at the latest, or as soon as `signal` fires. */
function within(promise: Promise<unknown>, limitMs: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, limitMs);
    timer.unref?.();
    if (signal?.aborted) return done();
    signal?.addEventListener('abort', done, { once: true });
    promise.then(done, done);
  });
}
