import { isLimit, wasNotRead } from '@dusk/shared/alerts';
import { BRAND } from '@dusk/shared/brand';
import { isTrackerAuthError } from '@dusk/shared/sorting';
import type { HealthCheck } from '@dusk/shared/types';
import { fingerprintAsk } from '../collectors/t3.js';
import { readTrackerFileKey, trackerDisconnected } from '../collectors/tracker-credentials.js';
import { trackerTriageContent } from '../collectors/tracker-triage.js';
import {
  collectLinearTrackers, collectPlaneTrackers, getTodayPkt, linkedTrackerKeyInUse, trackerAccountNow,
  type LinkedTrackerAccess, type TrackerReadResult,
} from '../collectors/trackers.js';
import { classifyWorkspace } from '../config.js';
import { CLOSED_WHY, SignInsClosedError } from '../connectors/closed.js';
import { MAX_WAIT_MS } from '../connectors/sign-in/http.js';
import { CUT_SHORT_WORDS } from '../connectors/sign-in/words.js';
import { isHidden } from '../contexts/service.js';
import type { Store } from '../db.js';
import { alertCard, immediateHealthCards, resolveRecoveredHealth } from '../services/alert-cards.js';
import { evaluateCardWithRules } from '../services/preferences.js';
import { personToday } from '../person-time.js';
import type { InboxCard, RuntimeConfig, TrackerItem } from '../types.js';
import { connectorName, linkedCheckId, linkedHealthCheck, unreadHealthCheck, type NewCard } from './cards.js';
import { refusedSummary, type LinkedFeedResult, type ReadOutcome } from './feed.js';
import type { LinkedAccountsProvider } from './index.js';
import { timedRead } from './timed-read.js';

type Tracker = 'linear' | 'plane';
const TRACKERS = ['linear', 'plane'] as const satisfies readonly Tracker[];
/** The card that takes what is due in a workspace today, and the fingerprint it has or will get. */
type Taker = { card: InboxCard | null; fingerprint: string };
const isTracker = (id: string): id is Tracker => id === 'linear' || id === 'plane';

const TRACKER_TEXT = {
  linear: { name: 'Linear Tracker', items: 'open issues', repair: 'Verify Linear API key configuration in local runtime settings.' },
  plane: { name: 'Plane Tracker', items: 'open work items', repair: 'Verify Plane API key and workspace slug in local runtime settings.' },
} as const;
/** The longest one whole read of a tracker may take. Nothing waits for it. */
const TRACKER_LIMIT_MS = { linear: 3 * 60_000, plane: 10 * 60_000 } as const;

/** How long reads may go on failing, or coming back incomplete, before that counts as lasting. */
const PERSISTENT_MS = 15 * 60_000;
/** The same for a limit that was reached, which ends by itself. GitHub counts by the hour. */
const LIMIT_MS = 2 * 60 * 60_000;
/** What is said of a read that got no answer at all, as every read of a computer without a network does. */
const NO_ANSWER = /\b(?:timed out|did not answer|fetch error|read failed)\b|(?<!that )could not be read/;
/** A read that was given up but never ends frees its account for the next one after this. */
const LINE_FREE_MS = 10 * 60_000;
/** How long after a change to an item its tracker is read again, so several in a row are followed by one read. */
const AFTER_CHANGE_MS = 1500;
/** The one Health row for saved keys and sign-ins that cannot be opened, whichever tools they are for. */
const COLLECTION_CHECK = 'linked:collection';
const listNames = new Intl.ListFormat('en-GB', { type: 'conjunction' });

/** Since when an account's reads go on in one way, when they last did, and which account it is. */
interface Clock {
  since: number;
  lastSeen: number;
  account: string | null;
}
/** An account whose service wants to be left alone until then, since when, and what the read that heard so came to. */
interface Pause extends Pick<ReadOutcome, 'read' | 'words'> {
  since: number;
  until: number;
  account: string | null;
}
/** `failing` runs while reads fail in any way, `fault` only while what stops them is no limit. */
type Clocks = Record<string, { failing?: Clock; fault?: Clock; incomplete?: Clock; pause?: Pause }>;
const CLOCKS_KEY = 'account_reads_v1';

/**
 * Moves `prior` on. Another account, or a gap as long as the window, starts it again from now. The time
 * until `restedUntil`, in which the account was left alone on purpose, is no gap.
 */
function tick(prior: Clock | undefined, account: string | null, nowMs: number, restedUntil: number): Clock {
  const goesOn = prior && prior.account === account && nowMs >= prior.lastSeen &&
    nowMs - Math.max(prior.lastSeen, restedUntil) < PERSISTENT_MS;
  return { since: goesOn ? prior.since : nowMs, lastSeen: nowMs, account };
}
const lasts = (clock: Clock, nowMs: number, ms = PERSISTENT_MS) => nowMs - clock.since >= ms;
/** An account as a clock knows it. */
const clockAccount = (generation: number | undefined) => (generation === undefined ? null : String(generation));
/** Whether a time to wait for is still to come. One that is further off than any wait comes from a clock that was set back. */
function isAhead(until: number): boolean {
  const left = until - Date.now();
  return left > 0 && left <= MAX_WAIT_MS;
}

/** What the person changed at one tracker item, as the tracker accepted it. */
interface ItemChange {
  id: string;
  close?: boolean;
  dueDate?: string;
}

interface Visit {
  controller: AbortController;
  /** Whether what it files may alert. */
  notify: boolean;
  /** The read that is still running, also after its time was up. */
  running: Promise<unknown> | null;
  /** Whether it is asking the service now, so what it brings may be older than a change made since. */
  asking: boolean;
  /** Those changes. They go over what it brings, and one more read follows. */
  changes: ItemChange[];
  /** Settles once the visit has filed what it read, or the visit that replaced it has. */
  filed: Promise<void>;
}

/** How a visit begins. */
interface Beginning {
  notify: boolean;
  /** The read of the visit it replaces, which has to end first. */
  earlier?: Promise<unknown> | null;
  /** Puts its own read off. */
  afterMs?: number;
  /** The person wants to know, so it asks also while the service wants to be left alone. */
  pressed?: boolean;
}

/** What one visit found out, before any of it is stored. */
interface Found {
  /** The generation of the account it read, for a clock that must not outlive the account. */
  generation: number | undefined;
  /** Null when its key or sign-in could not be opened, or `failed` says that it could not be asked. */
  linked: LinkedFeedResult | null;
  failed?: boolean;
  /**
   * `linkedKey` when the read used the linked account's key, not the one in the settings file.
   * `account` is the one it asked, also when its answer names none.
   */
  tracker?: { res: TrackerReadResult; refused: boolean; linkedKey: boolean; account: string | null; changes: readonly ItemChange[] };
}

export interface FiledAccount extends ReadOutcome {
  id: string;
  /** Whether anything the person can see is different now. */
  changed: boolean;
  /** Whether its alerts may go out. */
  notify: boolean;
  /** The account's generation when the read began. None when it was not asked, or nobody could tell. */
  generation: number | undefined;
  /** The account's own Health row from this read. None when the read could not be made. */
  health: HealthCheck | undefined;
}

export interface AccountReadsDeps {
  store: Store;
  config: RuntimeConfig;
  provider: () => LinkedAccountsProvider | undefined;
  /** Whether Health problems become cards. */
  healthAlertsOn: () => boolean;
  hiddenGroups: () => ReadonlySet<string>;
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
  /** Whether the saved keys and sign-ins were closed when an account was last filed. */
  private wasClosed = false;
  /** Whether the service of each connected account answered at all on its last read. */
  private readonly reached = new Map<string, boolean>();
  /** Until when the timer leaves an account alone whose last read took many requests. */
  private readonly paced = new Map<string, { until: number; account: string | null }>();
  private clocks: Clocks;
  private closing = false;

  constructor(private readonly deps: AccountReadsDeps) {
    this.clocks = readClocks(deps.store);
  }

  /**
   * Starts a read of every account that is not being read now. Settles once each of them, also the ones
   * already under way, has filed what it found. An account whose last read has not ended yet is left
   * alone, so two never run at once. `timed`: the timer starts them, and no person or event.
   */
  async start({ notify, timed = false }: { notify: boolean; timed?: boolean }): Promise<void> {
    if (this.closing) return;
    await Promise.all(this.ids().map((id) => {
      const visit = this.visits.get(id);
      if (!visit) return timed && this.isPaced(id) ? undefined : this.begin(id, { notify });
      visit.notify ||= notify;
      return visit.filed;
    }));
  }

  /** Asks one account now, because the person wants to know, also when its last read failed a moment ago. */
  async lookAgain(id: string): Promise<void> {
    this.deps.provider()?.askAgain(id);
    await this.restart(id, { pressed: true });
  }

  /** Reads one account again, as after a connect or a Disconnect. What an earlier read still brings is dropped. */
  async restart(id: string, how: Pick<Beginning, 'afterMs' | 'pressed'> = {}): Promise<void> {
    if (this.closing || !this.ids().includes(id)) return;
    const earlier = this.visits.get(id);
    earlier?.controller.abort(new DOMException('A newer read replaces this one', 'AbortError'));
    await this.begin(id, { ...how, notify: earlier?.notify ?? false, earlier: earlier?.running });
  }

  /**
   * Shows a change its tracker accepted, and reads that tracker again a moment later. A read under way
   * goes on, or a person who works through a long list would stop every one of them.
   */
  itemChanged(source: Tracker, change: ItemChange): void {
    const { store } = this.deps;
    const today = getTodayPkt();
    store.transaction(() => {
      store.applyTrackerChange(change.id, change, today);
      this.alignTriageCards(new Date().toISOString(), today, change.id);
    });
    const visit = this.visits.get(source);
    if (visit?.asking) visit.changes.push(change);
    else void this.restart(source, { afterMs: AFTER_CHANGE_MS });
  }

  /**
   * The person chose another workspace for an account. All its messages go to that one, and a read
   * brings only the newest, so the ones already here move now. Returns whether any did.
   */
  reroute(id: string): boolean {
    const workspace = this.deps.provider()?.messageWorkspace(id, this.deps.config);
    return workspace ? this.deps.store.moveLinkedComms(id, workspace) : false;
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
   * be a night old. `changed` is an item the person just changed, so nothing waits to hear about it.
   * An item of a hidden group joins no card that the person closed, or that would come back for something
   * nobody sees. It joins once its group is shown. What the person put off waits on its own card until its
   * time comes, over days too, and joins the card of that day. What they closed today on a card besides
   * the one of today stays away until tomorrow.
   */
  alignTriageCards(nowIso: string, today: string, changed?: string): void {
    const { store, config } = this.deps;
    store.redateTrackerItems(today);
    const heard = (source: Tracker) => this.heardOn.get(source) === today;
    const hidden = this.deps.hiddenGroups();
    const isPutOff = ({ status, snoozedUntil }: InboxCard) => status === 'snoozed' && Date.parse(snoozedUntil ?? '') > Date.parse(nowIso);
    const isClosed = (card: InboxCard | null) =>
      card?.status === 'done' && !['all_due_items_cleared', 'superseded_duplicate'].includes(card.resolutionNote ?? '');
    const takers = new Map<string, Taker>();
    const taker = (workspace: string): Taker => {
      const found = takers.get(workspace) ?? this.takerOf(workspace, today, isPutOff);
      takers.set(workspace, found);
      return found;
    };
    const isOn = (card: InboxCard | null, { id, workspace }: TrackerItem) =>
      card?.workspace === workspace && Array.isArray(card.metadata.trackerItemIds) && card.metadata.trackerItemIds.includes(id);
    const onTodaysCard = (item: TrackerItem) => isOn(taker(item.workspace).card, item);
    const waits = (item: TrackerItem) =>
      (!heard(item.source) && item.id !== changed) || (isHidden(item, hidden) && isClosed(taker(item.workspace).card));
    const due = store.listTrackerItems().filter((item) => item.ownerBucket === 'me' && (item.isOverdue || item.isDueToday));
    const others = store.listTriageCards(today).filter((card) => card.id !== taker(card.workspace).card?.id);
    const stillOn = (card: InboxCard) => due.filter((item) => isOn(card, item) && !onTodaysCard(item) && item.id !== changed).map(({ id }) => id);
    const putOff = new Map(others.filter(isPutOff).map((card) => [card.id, stillOn(card)]));
    const closedToday = others.filter((card) => (isClosed(card) || card.status === 'hidden') && personToday(new Date(card.resolvedAt ?? 0)) === today);
    const away = new Set([...putOff.values(), ...closedToday.map(stillOn)].flat());
    const byWorkspace = new Map<string, TrackerItem[]>();
    for (const item of due) {
      if (away.has(item.id) || (waits(item) && !onTodaysCard(item))) continue;
      byWorkspace.set(item.workspace, [...(byWorkspace.get(item.workspace) ?? []), item]);
    }
    const cards = [...byWorkspace].map(([workspace, list]) => {
      const { trackerItemIds, ...content } = trackerTriageContent(list);
      return {
        ...content,
        fingerprint: taker(workspace).fingerprint,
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
      changed,
      putOff
    );
    // Today's cards keep the state the operator gave them and take their content from the store.
    this.fileCards(cards);
  }

  /** Finds the card of today that takes what is due in a workspace. One that is put off gets nothing more, so the next one does. */
  private takerOf(workspace: string, today: string, isPutOff: (card: InboxCard) => boolean): Taker {
    const cards: InboxCard[] = [];
    for (;;) {
      const name = cards.length === 0 ? today : `${today}/${cards.length + 1}`;
      const fingerprint = fingerprintAsk(`tracker:${workspace}`, 'tracker_triage', name);
      const next = this.deps.store.getCardByFingerprint(fingerprint);
      if (next) {
        cards.push(next);
        continue;
      }
      const card = cards.find(({ status }) => status === 'open') ?? cards.findLast((one) => !isPutOff(one)) ?? null;
      return { card, fingerprint: card?.fingerprint ?? fingerprint };
    }
  }

  private ids(): string[] {
    return [...new Set([...(this.deps.provider()?.connectorIds() ?? []), ...TRACKERS])];
  }

  /** Starts a visit. */
  private begin(id: string, { notify, earlier = null, afterMs = 0, pressed = false }: Beginning): Promise<void> {
    const visit: Visit = {
      controller: new AbortController(), notify, running: earlier, asking: false, changes: [], filed: Promise.resolve(),
    };
    this.visits.set(id, visit);
    if (isTracker(id)) this.trackerItems.set(id, 'reading');
    const free = () => {
      if (this.visits.get(id) === visit) this.visits.delete(id);
    };
    visit.filed = (async () => {
      try {
        if (afterMs > 0) await within(new Promise(() => {}), afterMs, visit.controller.signal);
        if (!visit.controller.signal.aborted) {
          const pause = pressed ? undefined : this.pauseOf(id);
          if (pause) this.rest(id, visit, pause);
          else await this.visit(id, visit);
        }
      } catch (err) {
        console.warn(`[accounts] ${id} was read but could not be filed:`, err);
      }
      visit.asking = false;
      const newer = this.visits.get(id);
      if (newer && newer !== visit) return newer.filed;
      if (visit.changes.length > 0 && !this.closing) {
        void this.begin(id, { notify: visit.notify, earlier: visit.running, afterMs: AFTER_CHANGE_MS });
        return;
      }
      // The next read of this account waits until this one has really stopped. One that already has
      // is seen as stopped here, before anyone waiting on `filed` goes on.
      if (!visit.running || (await settledNow(visit.running))) free();
      else void within(visit.running, LINE_FREE_MS).then(free);
    })();
    return visit.filed;
  }

  /** The account a read would ask now. The generation of a tracker says nothing about a key in its settings file. */
  private accountNow(id: string): string | null {
    const provider = this.deps.provider();
    return isTracker(id) ? trackerAccountNow(this.deps.config, id, provider?.trackerAccess()[id]) : clockAccount(provider?.generation(id));
  }

  /** Whether the timer leaves an account alone, as its last read took many requests. A new day needs its items at once. */
  private isPaced(id: string): boolean {
    const rest = this.paced.get(id);
    return rest !== undefined && isAhead(rest.until) && isTracker(id) && this.heardOn.get(id) === getTodayPkt() && rest.account === this.accountNow(id);
  }

  /** The pause the service of this account asked for, while it lasts. Another account has not been asked to wait. */
  private pauseOf(id: string): Pause | undefined {
    const pause = this.clocks[id]?.pause;
    return pause && isAhead(pause.until) && pause.account === this.accountNow(id) ? pause : undefined;
  }

  /** Until when an account was left alone on purpose, before the read that is being stored. */
  private restedUntil(id: string, clocks: Clocks[string]): number {
    return Math.max(clocks.pause?.until ?? 0, this.paced.get(id)?.until ?? 0);
  }

  /** Takes the place of a read during a pause. What is stored stands, and is what is known today, also after a restart. */
  private rest(id: string, { notify }: Visit, { read, words, since }: Pause): void {
    const { store } = this.deps;
    // Its answer shows for as long as a fault has to last that this computer has a network. After that nobody knows.
    this.reached.set(id, Date.now() - since < PERSISTENT_MS);
    const before = store.linkedAccountState(id);
    if (isTracker(id)) store.transaction(() => this.trackerItemsAre(id, 'kept', getTodayPkt(), new Date().toISOString()));
    const changed = store.linkedAccountState(id) !== before;
    this.deps.onFiled({ id, changed, notify, generation: this.deps.provider()?.generation(id), health: undefined, read, words });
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
    visit.asking = true;
    // Taken before anything can fail, so a read that did still says whose it was.
    generation = provider?.generation(id);
    let linked: LinkedFeedResult | null = null;
    let access: LinkedTrackerAccess | null = null;
    let failed = false;
    if (provider) {
      try {
        await provider.refreshExpired(id);
        if (isTracker(id)) access = provider.trackerAccess()[id];
        linked = await provider.collect(this.deps.config, { only: id, signal, onRead: (ended) => { visit.running = ended; } });
      } catch (err) {
        if (!current()) return;
        // Every tool meets the same closed file, round after round. One row in Health says so.
        if (!(err instanceof SignInsClosedError)) {
          console.warn(`[accounts] ${id} could not be read:`, err);
          failed = provider.linked(id);
        }
      }
    }
    if (!current() || linked?.changedConnectorIds.has(id)) return;
    // An account that was not asked has no last read. Once its key can be opened again, its row says that it is being read.
    const found = { generation: linked || failed ? generation : undefined, linked, failed };
    if (!isTracker(id)) return this.file(id, visit, found);
    // Nobody knows now whether this tracker has a key of its own, so nothing about it changes.
    if (provider && !linked && !readTrackerFileKey(this.deps.config, id) && !trackerDisconnected(this.deps.config, id)) {
      return this.file(id, visit, found);
    }

    // Whose key the read uses, decided with the keys it starts with. A Disconnect during the read
    // changes what the settings file says, not which key this read sent.
    let linkedKey = false;
    let account: string | null = null;
    try {
      linkedKey = linkedTrackerKeyInUse(this.deps.config, id, access);
      account = trackerAccountNow(this.deps.config, id, access);
    } catch {
      // Taken as a key from the settings file, which has its own alert.
    }
    const collect = id === 'linear' ? collectLinearTrackers : collectPlaneTrackers;
    const read = timedRead(TRACKER_LIMIT_MS[id], (stop) => collect(this.deps.config, access, stop), signal);
    visit.running = read.ended;
    let res: TrackerReadResult;
    try {
      res = await read.answer;
    } catch (err) {
      const reason = (err as Error).name === 'TimeoutError' ? 'did not answer in time' : `read failed: ${(err as Error).message}`;
      res = { items: [], error: `${connectorName(id)} ${reason}` };
    }
    if (!current()) return;
    // A tracker that refused a linked account's key waits for a new sign-in, as the other linked
    // accounts do, so the dead key is not sent again on every read.
    let refused = false;
    if (res.error && /\bHTTP 40[13]\b/.test(res.error) && linkedKey) {
      try {
        refused = provider?.reportRefused(id, access?.generation) ?? false;
      } catch {
        // The alert waits for the next read.
      }
    }
    this.file(id, visit, { generation, linked, failed, tracker: { res, refused, linkedKey, account, changes: visit.changes } });
  }

  /** Stores what one account sent, all of it or nothing, and says so. */
  private file(id: string, visit: Visit, found: Found): void {
    const { store } = this.deps;
    const before = store.linkedAccountState(id);
    const nowIso = new Date().toISOString();
    let rows: HealthCheck[];
    try {
      [this.clocks, rows] = store.transaction(() => this.store(id, found, nowIso));
      // Only now does a reader move on. A failure before this leaves it where it was.
      found.linked?.afterStored?.();
    } catch (err) {
      // One answer the store cannot take is that account's failure, and nobody else's.
      console.warn(`[accounts] what ${id} sent could not be stored:`, err);
      found = unstorable(id, found);
      [this.clocks, rows] = store.transaction(() => this.store(id, found, nowIso));
    }
    const health = rows.find((row) => row.id === (isTracker(id) ? `connector:${id}` : linkedCheckId(id)));
    this.paced.set(id, { until: Date.now() + (found.tracker?.res.restMs ?? 0), account: found.tracker?.account ?? null });
    const outcome = outcomeOf(id, found);
    if (outcome.read && found.generation !== undefined && found.tracker?.linkedKey !== false) {
      this.deps.provider()?.reportRead(id, found.generation);
    }
    this.deps.onFiled({ id, changed: store.linkedAccountState(id) !== before, notify: visit.notify, generation: found.generation, health, ...outcome });
  }

  /** Everything `file` stores. Returns the clocks as they are once this is committed, and the Health rows. */
  private store(id: string, brought: Found, nowIso: string): [Clocks, HealthCheck[]] {
    const { store } = this.deps;
    const { generation, linked, failed, tracker } = brought;
    const { waitMs, ...outcome } = outcomeOf(id, brought);
    const clocks: Clocks = { ...this.clocks, [id]: { ...this.clocks[id] } };
    const found: HealthCheck[] = linked ? [...linked.health] : failed ? [unreadHealthCheck(id, 'could not be read', nowIso)] : [];
    const alerts: NewCard[] = [...(linked?.alertCards ?? [])];
    const waiting = new Set(linked?.signInConnectorIds);
    if (tracker && isTracker(id)) {
      const kept = this.fileTrackerItems(id, tracker, clocks[id], nowIso);
      if (tracker.refused) {
        // Its one sign-in card is the linked account's, so the tracker's own Health stays quiet.
        const row = linkedHealthCheck(id, 'broken', refusedSummary(id), nowIso);
        found.push(row);
        alerts.push(alertCard(this.deps.config, row));
        waiting.add(id);
        this.doesNotFail(id, clocks[id], false);
      } else {
        const row = this.trackerHealth(id, tracker.res, kept, clocks[id], generation, nowIso);
        if (row) {
          found.push(row);
          if (row.state === 'broken') alerts.push(alertCard(this.deps.config, row));
        }
        // It answered, if only in part, or it was disconnected and there is nothing left to repair.
        if (!row || !tracker.res.error) this.closeAlert(`auto-health:connector:${id}`);
      }
    } else if (isTracker(id)) {
      this.trackerItemsAre(id, 'kept', getTodayPkt(), nowIso);
    }
    if (!tracker && (linked || failed)) {
      const at = found.findIndex(wasNotRead);
      if (at < 0) this.doesNotFail(id, clocks[id], outcome.read);
      else if (this.failsForLong(id, clocks[id], found[at].summary, generation, nowIso)) {
        found[at] = { ...found[at], state: 'broken', detail: outcome.words ?? null };
        alerts.push(alertCard(this.deps.config, found[at]));
      }
    }
    // A row that is not good keeps the time the account last answered, so its alert can say since when.
    const answered = new Map(store.listHealthChecks().map((check) => [check.id, check.lastSuccessAt]));
    const rows = found.map((row) => ({
      ...row, lastSuccessAt: row.lastSuccessAt ?? answered.get(row.id) ?? answered.get(`connector:${id}`) ?? null,
    }));
    // Without its key or sign-in nothing is known about the account, so its row stays as it is.
    store.putHealthChecks([...(linked || failed ? [linkedCheckId(id)] : []), ...(tracker ? [`connector:${id}`] : [])], rows);
    this.fileCollectionRow(nowIso);
    if (linked && !tracker) this.fileLinkedItems(id, linked, clocks[id], generation, nowIso);
    this.fileAlerts(id, rows, alerts, linked ? waiting : null);
    // Last, as the clocks above still measure from the pause before this read.
    if (waitMs) {
      const since = Date.now();
      clocks[id].pause = { since, until: since + waitMs, account: tracker?.account ?? clockAccount(generation), ...outcome };
    // A press that met another fault, or got no answer, says nothing about the wait that was asked for.
    } else if (outcome.read || waiting.has(id) || !this.pauseOf(id)) delete clocks[id].pause;
    if (Object.keys(clocks[id]).length === 0) delete clocks[id];
    const text = JSON.stringify(clocks);
    if (text !== JSON.stringify(this.clocks)) store.setMeta(CLOCKS_KEY, text);
    return [clocks, rows];
  }

  /** The saved keys and sign-ins that cannot be opened: one row and one card for every tool that is not read meanwhile. */
  private fileCollectionRow(nowIso: string): void {
    const { config, provider: providerNow, store } = this.deps;
    const provider = providerNow();
    if (!provider) return;
    const closed = provider.closed();
    if (closed && !this.wasClosed) console.warn('[accounts] the saved keys and sign-ins cannot be opened:', closed.error.cause ?? closed.error.reason);
    this.wasClosed = closed !== null;
    // A tracker with a key in its settings file is read with that one.
    const names = (closed?.ids ?? []).filter((id) => !isTracker(id) || !readTrackerFileKey(config, id)).map(connectorName);
    if (!closed || names.length === 0) {
      store.putHealthChecks([COLLECTION_CHECK], []);
      return this.closeAlert(`auto-health:${COLLECTION_CHECK}`);
    }
    const waiting = `${listNames.format(names)} ${names.length === 1 ? 'is' : 'are'} not read until that is put right.`;
    const row: HealthCheck = {
      id: COLLECTION_CHECK, category: 'connector', name: 'Saved keys and sign-ins', state: 'broken',
      summary: `${BRAND.name} cannot open your saved keys and sign-ins. ${CLOSED_WHY[closed.error.reason]} ${waiting}`,
      detail: waiting, repairHint: 'Open Settings, Connectors.', lastCheckedAt: nowIso, lastSuccessAt: null,
    };
    store.putHealthChecks([COLLECTION_CHECK], [row]);
    if (this.deps.healthAlertsOn()) this.fileCards([alertCard(config, row)]);
  }

  /** An account's cards and conversations, and the end of those its service no longer lists. */
  private fileLinkedItems(
    id: string, linked: LinkedFeedResult, clocks: Clocks[string], generation: number | undefined, nowIso: string
  ): void {
    const { store } = this.deps;
    // What is stored may still be in a workspace the account went to before. It moves before what this
    // read brought is stored, so a message that was settled there is found and stays settled.
    this.reroute(id);
    // Cards an earlier version kept under ids without the site become these items' cards first.
    store.adoptLegacyLinkedCards(linked.legacyFingerprints);
    const waiting = store.listWaitingLinkedComms(id);
    const scanned = linked.scanned?.get(id);
    // As with a tracker's rows, a list that nobody can settle holds the cards missing from it for a
    // while, or the card of something that is done would stay for good.
    let settled = linked.settledConnectorIds;
    if (settled.has(id)) delete clocks.incomplete;
    else if (linked.unsureConnectorIds.has(id)) {
      const nowMs = Date.parse(nowIso);
      clocks.incomplete = tick(clocks.incomplete, clockAccount(generation), nowMs, this.restedUntil(id, clocks));
      if (lasts(clocks.incomplete, nowMs)) settled = new Set([id]);
    }
    // A list that comes in parts cannot say what waits beyond this one, and nothing of an earlier
    // connection is asked for again. So what it did not reach is missing, as after a disconnect.
    else if (scanned && waiting.some((item) => item.linkedReply?.generation !== generation)) settled = new Set([id]);
    // Before the rows of its messages are settled, which closes a card as one that was answered.
    store.resolveStaleLinkedItems(linked.seenFingerprints, settled, linked.readFrom);
    const comms = linked.comms ?? [];
    const listed = new Set(comms.map((item) => item.id));
    for (const item of waiting) {
      if (listed.has(item.id)) continue;
      if (!linked.settledConnectorIds.has(id) && !scanned?.includes(item.conversationKey ?? '') && !scanned?.includes(item.id)) continue;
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
  }

  /**
   * Stores a tracker's items and brings the triage cards in line with them, so no screen in between
   * shows an item under its new workspace while a card still has it under the old one. Returns how many
   * stored rows were kept from an earlier read.
   */
  private fileTrackerItems(
    source: Tracker, { res, changes }: NonNullable<Found['tracker']>, clocks: Clocks[string], nowIso: string
  ): number {
    const { store } = this.deps;
    const today = getTodayPkt();
    let kept = 0;
    // A tracker the person disconnected takes its items with it, so its cards close below. A read
    // that failed keeps what it had. A Disconnect ends a run of incomplete answers; a failed read
    // leaves it as it was, so reads that fail now and then cannot hold rows open past the window.
    if (res.disconnected) {
      delete clocks.incomplete;
      store.replaceTrackerItems(source, []);
    } else if (!res.error) {
      const stored = store.listTrackerRowAccounts(source);
      const account = res.account ?? null;
      const read = new Set(res.items.map((item) => item.id));
      const keep = new Set(res.keepIds ?? []);
      for (const row of stored) if (!read.has(row.id) && res.keeps?.(row)) keep.add(row.id);
      if (!res.incomplete && !res.cutShort) delete clocks.incomplete;
      else {
        // An incomplete read cannot say which stored rows its odd items are, so it drops none of
        // the rows read with this same account. The next complete read settles them, closing the
        // issues that really closed. Should the answers stay incomplete past the window, the rows
        // settle anyway, so a closed issue never stays open for good.
        const nowMs = Date.parse(nowIso);
        clocks.incomplete = tick(clocks.incomplete, account, nowMs, this.restedUntil(source, clocks));
        if (!lasts(clocks.incomplete, nowMs)) {
          for (const row of stored) {
            if (row.account === account && !read.has(row.id) && !res.settled?.has(row.id)) keep.add(row.id);
          }
        }
      }
      const storedIds = new Set(stored.map((row) => row.id));
      kept = [...keep].filter((id) => storedIds.has(id) && !read.has(id)).length;
      store.replaceTrackerItems(source, res.items, [...keep], today, account);
      for (const change of changes) store.applyTrackerChange(change.id, change, today);
    }
    // A tracker nobody set up is not a tracker that failed.
    this.trackerItemsAre(source, res.error && !/not configured/i.test(res.error) ? 'kept' : 'read', today, nowIso);
    return kept;
  }

  private trackerItemsAre(source: Tracker, worth: 'read' | 'kept', today: string, nowIso: string): void {
    this.trackerItems.set(source, worth);
    this.heardOn.set(source, today);
    this.alignTriageCards(nowIso, today);
  }

  /** A tracker's Health row. None for a tracker nobody set up: that is a choice, not a fault. */
  private trackerHealth(
    source: Tracker, res: TrackerReadResult, kept: number, clocks: Clocks[string], generation: number | undefined, nowIso: string
  ): HealthCheck | null {
    const { name, items, repair } = TRACKER_TEXT[source];
    const row = (state: HealthCheck['state'], summary: string): HealthCheck => ({
      id: `connector:${source}`, category: 'connector', name, state, summary, detail: res.error ? res.why ?? null : null,
      repairHint: state === 'ok' ? null : res.repair ?? repair, lastCheckedAt: nowIso, lastSuccessAt: res.error ? null : nowIso,
    });
    if (!res.error) {
      this.doesNotFail(source, clocks, true);
      // Items that came incomplete keep their last good rows. Health says so, and turns ok on the next
      // complete read. That is not a failure, so it runs no clock toward a broken alert.
      if (kept > 0 || res.incomplete || res.cutShort || res.note) {
        const lacks = res.cutShort ? ['the list it sent may lack some'] : [];
        // Rows that stay only because the list was cut short did not come incomplete.
        if (res.incomplete || res.note || !res.cutShort) {
          lacks.unshift(kept > 0 ? `some it sent incomplete keep their last good rows until ${connectorName(source)} sends them whole`
            : 'some it sent incomplete were left out');
        }
        const why = res.unread ? ` (${res.unread})` : '';
        return row('degraded', `${connectorName(source)} read partial: ${res.items.length} ${items} synced, and ${lacks.join(', and ')}${why}`);
      }
      return row('ok', `${res.items.length} ${items} synced`);
    }
    if (/not configured/i.test(res.error)) {
      this.doesNotFail(source, clocks, false);
      return null;
    }
    const lasting = this.failsForLong(source, clocks, res.error, generation, nowIso);
    return row(isTrackerAuthError(res.error) || lasting ? 'broken' : 'degraded', res.error);
  }

  /** Moves on since when an account cannot be read, and says whether that is for long by now. */
  private failsForLong(id: string, clocks: Clocks[string], error: string, generation: number | undefined, nowIso: string): boolean {
    this.reached.set(id, !NO_ANSWER.test(error));
    // What a press meets during a wait says nothing about the time until the next read.
    if (!isLimit(error) && this.pauseOf(id)) return false;
    // When not one of several accounts gets an answer, this computer has no network, and no account is at fault.
    const offline = this.reached.size > 1 && ![...this.reached.values()].includes(true);
    const nowMs = Date.parse(nowIso);
    const goOn = (prior: Clock | undefined) => tick(offline ? undefined : prior, clockAccount(generation), nowMs, this.restedUntil(id, clocks));
    clocks.failing = goOn(clocks.failing);
    // The time a limit took says nothing about a fault that follows it.
    if (isLimit(error)) delete clocks.fault;
    else clocks.fault = goOn(clocks.fault);
    return lasts(clocks.failing, nowMs, LIMIT_MS) || (clocks.fault !== undefined && lasts(clocks.fault, nowMs));
  }

  /** Forgets since when an account cannot be read: it answered, or there is nothing to ask it. */
  private doesNotFail(id: string, clocks: Clocks[string], answered: boolean): void {
    delete clocks.failing;
    delete clocks.fault;
    if (answered) this.reached.set(id, true);
    else this.reached.delete(id);
  }

  /** Raises what needs the person, and takes back what this read shows is over. */
  private fileAlerts(id: string, rows: HealthCheck[], alerts: NewCard[], waiting: ReadonlySet<string> | null): void {
    const { store, config } = this.deps;
    // Nobody can be done with an alert, so it closes also while no new ones are raised.
    if (rows.some((row) => row.state === 'ok')) resolveRecoveredHealth(store);
    if (this.deps.healthAlertsOn()) {
      this.fileCards(immediateHealthCards(config, rows, alerts));
      // An older version filed a refused linked Linear or Plane key as the tracker's own alert. Once
      // the linked account's sign-in card stands for it, that alert closes, unless the tracker is
      // itself broken. The note lets it open again if the tracker breaks later.
      if (waiting?.has(id) && !rows.some((row) => row.id === `connector:${id}` && row.state !== 'ok')) {
        this.closeAlert(`auto-health:connector:${id}`);
      }
    }
    // The alert of an account closes once it is read again or disconnected. One that only does not answer
    // keeps an alert that says so, and closes one that asked for a sign-in, which was made since.
    const card = store.getCardById(`auto-health:${linkedCheckId(id)}`);
    if (card && waiting && !waiting.has(id) && (card.kind === 'auth_grant' || !rows.some(wasNotRead))) this.closeAlert(card.id);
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

/** What a read came to, for the tool's own row and for the next one. */
function outcomeOf(id: string, { linked, tracker }: Found): ReadOutcome {
  if (!tracker) return linked?.outcomes.get(id) ?? { read: false };
  const { error, why, note, cutShort, waitMs } = tracker.res;
  const leftOut = [note, cutShort && CUT_SHORT_WORDS].filter(Boolean).join(' ') || undefined;
  return { read: !error, words: error ? why : leftOut, waitMs };
}

/** The same account, as if it had not answered: an answer the store refused says nothing. */
function unstorable(id: string, found: Found): Found {
  const reason = 'sent something that could not be stored';
  const nothing = { items: [], error: `${connectorName(id)} ${reason}` };
  if (found.tracker) return { ...found, tracker: { ...found.tracker, res: nothing, refused: false, changes: [] } };
  return {
    ...found,
    linked: found.linked && {
      ...found.linked,
      cards: [], comms: [], scanned: undefined, alertCards: [], settledConnectorIds: new Set(), unsureConnectorIds: new Set(),
      seenFingerprints: new Set(), signInConnectorIds: new Set(), legacyFingerprints: new Map(), outcomes: new Map(), afterStored: undefined,
      health: [unreadHealthCheck(id, reason, new Date().toISOString())],
    },
  };
}

function readClocks(store: Store): Clocks {
  try {
    const parsed: unknown = JSON.parse(store.getMeta(CLOCKS_KEY) ?? '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Clocks) : {};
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
