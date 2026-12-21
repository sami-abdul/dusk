import crypto from 'node:crypto';
import { applyClusterOverrides } from '@dusk/shared/types';
import { checkLocalHistory, runT3Sql, SETTLED_THREAD_SQL } from '../collectors/t3.js';
import { isExcludedThreadTitle, isMetaThreadTitle } from '../config.js';
import type { ProviderCatalogEntry } from '../services/provider-catalog.js';
import { resolveProviderHomePath } from '../services/provider-catalog.js';
import type { InboxCard, RuntimeConfig, SubscriptionStatus } from '../types.js';
import type { MachineThreadList } from '../t3-host/aggregator.js';
import type {
  MaintenanceModelCandidate,
  MaintenanceModelConfig,
  ScanPreviewResult,
  WorkspaceCluster,
  WorkspaceClusterOverride,
} from './types.js';

type SqlRunner = <T>(query: string, maxRows?: number) => Promise<{ rows: T[]; error: string | null }>;

/** Drivers the maintenance runner can call (see services/automation-llm.ts). */
const MAINTENANCE_DRIVERS = new Set(['claudeAgent', 'claude', 'codex']);
const HEALTHY_HEADROOM_PCT = 25;
const MAX_ROWS = 1000;
const BURIED_WINDOW_DAYS = 30;

const WRITE_KEYWORDS =
  /\b(INSERT|UPDATE|DELETE|DROP|ALTER|ATTACH|DETACH|PRAGMA|CREATE|VACUUM|REINDEX|ANALYZE|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b|\bREPLACE\s+INTO\b/i;

/**
 * Refuses any statement that could write. The scan only reads T3, and this guard holds that
 * line even if a later edit builds a query from new parts.
 */
export function assertReadOnlySql(query: string): void {
  const withoutLiterals = query.replace(/'(?:[^']|'')*'/g, "''");
  if (!/^\s*(SELECT|WITH)\b/i.test(withoutLiterals) || WRITE_KEYWORDS.test(withoutLiterals) || withoutLiterals.includes(';')) {
    throw new Error('Onboarding scans run read-only SELECT statements only.');
  }
}

/** A stable cluster id from a project name, so saved renames and merges survive a rescan. */
export function clusterIdFor(name: string): string {
  const normalized = name.normalize('NFKC').trim().toLowerCase();
  const slug = normalized
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
  if (slug) return `ws:${slug}`;
  return `ws:h-${crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 12)}`;
}

const UNSORTED_LABEL = 'Unsorted';

// The browser applies the same rule, so it lives in @dusk/shared.
export { applyClusterOverrides };

function sortClusters(clusters: WorkspaceCluster[]): WorkspaceCluster[] {
  return clusters.sort((a, b) => b.threadCount - a.threadCount || a.label.localeCompare(b.label));
}

function pickModel(models: ProviderCatalogEntry['models']): ProviderCatalogEntry['models'][number] | undefined {
  const text = (m: { id: string; label: string }) => `${m.id} ${m.label}`;
  return (
    models.find((m) => /haiku|mini|flash|lite|small|nano|fast/i.test(text(m))) ??
    models.find((m) => /sonnet|medium/i.test(text(m))) ??
    models[0]
  );
}

/** Maintenance is a small, frequent job: the lightest model at low effort is the sensible default. */
export function buildMaintenanceCandidates(
  providers: readonly ProviderCatalogEntry[],
  subscriptions: readonly SubscriptionStatus[],
  canRun: (providerInstanceId: string, driver: string) => boolean
): MaintenanceModelCandidate[] {
  const subs = new Map(subscriptions.map((s) => [s.providerId, s]));
  const out: MaintenanceModelCandidate[] = [];
  for (const entry of providers) {
    if (!entry.enabled || entry.status === 'signed_out' || !entry.models.length) continue;
    if (!MAINTENANCE_DRIVERS.has(entry.driver) || !canRun(entry.providerInstanceId, entry.driver)) continue;
    const sub = subs.get(entry.providerInstanceId);
    const used = [sub?.fiveHourPct, sub?.sevenDayPct].filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const headroomPct = used.length ? Math.max(0, Math.min(100, Math.round(100 - Math.max(...used)))) : null;
    const exhausted = sub?.quotaExhausted === true || headroomPct === 0;
    const healthy =
      entry.status === 'ok' &&
      (sub ? sub.canServe : true) &&
      !exhausted &&
      (headroomPct === null || headroomPct >= HEALTHY_HEADROOM_PCT);
    const model = pickModel(entry.models)!;
    const effortOption =
      model.options.find((o) => /effort|reasoning|thinking|thought/i.test(`${o.id} ${o.label}`)) ?? null;
    const values = effortOption?.values ?? [];
    const recommendedEffort =
      values.find((v) => v.value === 'low')?.value ??
      values.find((v) => v.value === 'medium')?.value ??
      effortOption?.defaultValue ??
      null;
    out.push({
      providerInstanceId: entry.providerInstanceId,
      displayName: entry.displayName,
      shortBadge: entry.shortBadge,
      accentColor: entry.accentColor,
      driver: entry.driver,
      status: entry.status,
      quota: {
        headroomPct,
        fiveHourUsedPct: sub?.fiveHourPct ?? null,
        sevenDayUsedPct: sub?.sevenDayPct ?? null,
        exhausted,
        healthy,
      },
      models: entry.models.map((m) => ({ id: m.id, label: m.label })),
      recommendedModel: model.id,
      effortOptionId: effortOption?.id ?? null,
      effortChoices: values.map((v) => ({ value: v.value, label: v.label })),
      recommendedEffort,
    });
  }
  return out;
}

export function chooseSmartDefault(
  candidates: readonly MaintenanceModelCandidate[],
  current?: { provider: string; model: string; effort: string | null } | null
): { smartDefault: MaintenanceModelConfig; reason: string } {
  if (current?.provider && current.model) {
    const existing = candidates.find((c) => c.providerInstanceId === current.provider);
    if (existing && existing.models.some((m) => m.id === current.model)) {
      return {
        smartDefault: {
          rulesOnly: false,
          providerInstanceId: current.provider,
          model: current.model,
          effort: current.effort,
        },
        reason: 'Keeps the maintenance model you already use.',
      };
    }
  }
  const healthy = candidates
    .map((candidate, index) => ({ candidate, index }))
    .filter(({ candidate }) => candidate.quota.healthy)
    .sort(
      (a, b) =>
        (b.candidate.quota.headroomPct ?? -1) - (a.candidate.quota.headroomPct ?? -1) || a.index - b.index
    );
  const best = healthy[0]?.candidate;
  if (!best) {
    return {
      smartDefault: { rulesOnly: true },
      reason: candidates.length
        ? 'No subscription has healthy quota right now, so maintenance runs on rules and spends no tokens.'
        : 'No subscription on this host can run maintenance, so it runs on rules and spends no tokens.',
    };
  }
  return {
    smartDefault: {
      rulesOnly: false,
      providerInstanceId: best.providerInstanceId,
      model: best.recommendedModel,
      effort: best.recommendedEffort,
    },
    reason:
      best.quota.headroomPct === null
        ? `${best.displayName} is signed in and serving.`
        : `${best.displayName} has the most quota left (${best.quota.headroomPct}%).`,
  };
}

/** A sample for a host without T3, built from generic engineering examples. */
export function syntheticClusters(): WorkspaceCluster[] {
  const make = (label: string, threadCount: number, buriedAskCount: number): WorkspaceCluster => ({
    id: clusterIdFor(label),
    label,
    suggestedLabel: label,
    threadCount,
    buriedAskCount,
    projectCount: 1,
    mergedFrom: [],
  });
  return [make('Payments API', 6, 2), make('Mobile Checkout', 5, 1), make('Design System', 4, 1)];
}

interface BucketRow {
  bucket: string;
  n: number;
}

interface ThreadRow {
  thread_id: string;
  project_id: string | null;
  title: string | null;
  project_title: string | null;
  last_ask_at?: string | null;
  last_assistant_at?: string | null;
  last_user_at?: string | null;
}

interface BaseScan {
  source: 'live' | 'synthetic';
  scannedAt: string;
  t3Connected: boolean;
  totals: ScanPreviewResult['totals'];
  clusters: WorkspaceCluster[];
  maintenance: ScanPreviewResult['maintenance'];
  notes: string[];
  /** A paired machine was still sending its threads, so this scan is not reused. */
  connecting?: boolean;
}

export interface OnboardingScannerDeps {
  config: RuntimeConfig;
  store: {
    listCards(status?: 'open'): InboxCard[];
    listSubscriptions(): SubscriptionStatus[];
    getMeta(key: string): string | null;
  };
  /** The provider catalog the composer uses. */
  getCatalog: () => Promise<ProviderCatalogEntry[]>;
  /** The automation settings in force, so an existing choice is kept as the default. */
  currentMaintenance?: () => { provider: string; model: string; effort: string | null } | null;
  runSql?: SqlRunner;
  /**
   * Whether the history reader passes its check now. Only then are its answers trusted; otherwise the
   * paired machines' lists are read. By default the real reader is checked, or with `runSql` given, trusted.
   */
  readerReads?: () => Promise<boolean>;
  /**
   * Paired machines' live thread lists, this device's own T3 among them when it is paired over RPC.
   * Read when `t3-history` cannot answer, so a host without it still previews its real threads.
   */
  machineThreads?: () => readonly MachineThreadList[];
  /**
   * Waits a little for machines still connecting, such as one paired a moment ago, so their first
   * thread list counts. Resolves early once none is connecting.
   */
  machinesSettled?: () => Promise<void>;
  canRunMaintenance?: (providerInstanceId: string, driver: string) => boolean;
  now?: () => Date;
  cacheTtlMs?: number;
}

/**
 * Previews what Dusk would import from T3 without importing anything. Every T3 query is a SELECT
 * through `t3-history sql`, and the inbox store is only read. Without `t3-history`, it reads the
 * paired machines' thread lists already in memory.
 */
export class OnboardingScanner {
  private cache: { at: number; machines: string; scan: BaseScan } | null = null;
  /** The newest scan started, which a call that accepts a cached answer joins. */
  private inFlight: { seq: number; machines: string; scan: Promise<BaseScan> } | null = null;
  private started = 0;
  private readonly runSql: SqlRunner;
  private readonly readerReads: () => Promise<boolean>;
  private readonly now: () => Date;
  private readonly ttl: number;

  constructor(private readonly deps: OnboardingScannerDeps) {
    const sql: SqlRunner = deps.runSql ?? ((query, maxRows) => runT3Sql(deps.config, query, maxRows));
    this.runSql = async <T>(query: string, maxRows?: number) => {
      assertReadOnlySql(query);
      return sql<T>(query, maxRows);
    };
    this.readerReads = deps.readerReads ?? (deps.runSql ? async () => true : () => checkLocalHistory(deps.config));
    this.now = deps.now ?? (() => new Date());
    this.ttl = deps.cacheTtlMs ?? 20_000;
  }

  async preview(options: { overrides?: readonly WorkspaceClusterOverride[]; refresh?: boolean } = {}): Promise<ScanPreviewResult> {
    const nowMs = this.now().getTime();
    // A scan answers only for the machines paired, and on or off, when it started. A read after a
    // pairing or a change in Connections never joins or reuses one from before.
    const machines = (this.deps.machineThreads?.() ?? []).map((m) => m.environmentId + (m.off ? ' off' : '')).sort().join('\n');
    let scan: BaseScan;
    let cached = false;
    if (!options.refresh && this.cache?.machines === machines && nowMs - this.cache.at < this.ttl) {
      scan = this.cache.scan;
      cached = true;
    } else {
      // A refresh reads again even while a scan runs: that scan may have started before a machine
      // was paired, and would answer with the sample.
      if (options.refresh || this.inFlight?.machines !== machines) {
        const seq = ++this.started;
        const running = this.scan().then((result) => {
          // Only the newest live scan is kept. The sample and a scan taken while a paired machine was
          // connecting never are, and the older answer either replaces goes too, so no read reuses them.
          if (seq === this.started) {
            this.cache = result.connecting || result.source === 'synthetic' ? null : { at: this.now().getTime(), machines, scan: result };
          }
          return result;
        }).finally(() => {
          if (this.inFlight?.seq === seq) this.inFlight = null;
        });
        this.inFlight = { seq, machines, scan: running };
      }
      scan = await this.inFlight!.scan;
    }
    return {
      source: scan.source === 'synthetic' ? 'synthetic' : cached ? 'cached' : 'live',
      readOnly: true,
      scannedAt: scan.scannedAt,
      t3Connected: scan.t3Connected,
      totals: structuredClone(scan.totals),
      clusters: applyClusterOverrides(scan.clusters, options.overrides ?? []),
      maintenance: structuredClone(scan.maintenance),
      notes: [...scan.notes],
      ...(scan.connecting ? { connecting: true } : {}),
    };
  }

  private async scan(): Promise<BaseScan> {
    const scannedAt = this.now().toISOString();
    const [threads, { notes: maintenanceNotes, ...maintenance }] = await Promise.all([
      this.scanThreads(),
      this.scanMaintenance(),
    ]);
    return { scannedAt, ...threads, maintenance, notes: [...threads.notes, ...maintenanceNotes] };
  }

  private async scanThreads(): Promise<Omit<BaseScan, 'scannedAt' | 'maintenance'>> {
    // A reader that fails its check may still answer, with no rows or wrong ones: it is not read.
    if (!(await this.readerReads())) return this.withoutReader();
    const buckets = await this.runSql<BucketRow>(
      `SELECT bucket, COUNT(*) AS n FROM (
        SELECT CASE
          WHEN t.archived_at IS NOT NULL THEN 'archived'
          WHEN t.thread_id LIKE 'thread:subagent:%'
            OR t.thread_id LIKE 'thread:delegated-task:%'
            OR t.thread_id LIKE 'thread:project:%'
            OR json_extract(t.payload_json, '$.parentThreadId') IS NOT NULL
            OR json_extract(t.payload_json, '$.lineage.parentThreadId') IS NOT NULL
            OR COALESCE(json_extract(t.payload_json, '$.createdBy'), '') != 'user' THEN 'agent'
          WHEN ${SETTLED_THREAD_SQL} THEN 'settled'
          ELSE 'active'
        END AS bucket
        FROM orchestration_v2_projection_threads t
        WHERE t.deleted_at IS NULL
      ) GROUP BY bucket`,
      10
    );
    if (buckets.error) return this.withoutReader();

    const count = (bucket: string) => Number(buckets.rows.find((r) => r.bucket === bucket)?.n ?? 0);
    const notes: string[] = [];
    const since = new Date(this.now().getTime() - BURIED_WINDOW_DAYS * 86_400_000).toISOString();
    const eligible = `t.deleted_at IS NULL
        AND t.archived_at IS NULL
        AND json_extract(t.payload_json, '$.createdBy') = 'user'
        AND json_extract(t.payload_json, '$.parentThreadId') IS NULL
        AND json_extract(t.payload_json, '$.lineage.parentThreadId') IS NULL
        AND t.thread_id NOT LIKE 'thread:project:%'
        AND t.thread_id NOT LIKE 'thread:delegated-task:%'
        AND t.thread_id NOT LIKE 'thread:subagent:%'
        AND NOT ${SETTLED_THREAD_SQL}`;
    const lastMessage = (role: string, extra = '') =>
      `(SELECT MAX(m.created_at) FROM orchestration_v2_projection_messages m
          WHERE m.thread_id = t.thread_id AND m.role = '${role}' AND m.created_at >= '${since}'${extra})`;
    let rows = await this.runSql<ThreadRow>(
      `SELECT t.thread_id, t.project_id, t.title, p.title AS project_title,
        ${lastMessage('assistant', " AND (m.payload_json LIKE '%NEEDS YOU%' OR m.payload_json LIKE '%FAILED%')")} AS last_ask_at,
        ${lastMessage('assistant')} AS last_assistant_at,
        ${lastMessage('user')} AS last_user_at
      FROM orchestration_v2_projection_threads t
      LEFT JOIN projection_projects p ON p.project_id = t.project_id
      WHERE ${eligible}
      ORDER BY t.updated_at DESC
      LIMIT ${MAX_ROWS}`,
      MAX_ROWS
    );
    let estimatedBuried = true;
    if (rows.error) {
      // Older T3 builds lack a column the estimate reads. Group threads without it.
      estimatedBuried = false;
      rows = await this.runSql<ThreadRow>(
        `SELECT t.thread_id, t.project_id, t.title, p.title AS project_title
        FROM orchestration_v2_projection_threads t
        LEFT JOIN projection_projects p ON p.project_id = t.project_id
        WHERE ${eligible}
        ORDER BY t.updated_at DESC
        LIMIT ${MAX_ROWS}`,
        MAX_ROWS
      );
      if (rows.error) return this.withoutReader();
    }

    let filtered = 0;
    const kept: ThreadRow[] = [];
    for (const row of rows.rows) {
      const title = row.title ?? '';
      if (isExcludedThreadTitle(this.deps.config, title) || isMetaThreadTitle(this.deps.config, title)) filtered++;
      else kept.push(row);
    }
    const active = count('active');
    if (rows.rows.length >= MAX_ROWS && active > MAX_ROWS) {
      notes.push(`Grouped the ${MAX_ROWS.toLocaleString('en-US')} most recent threads.`);
    }

    // After the first sync the inbox already knows which asks sit buried under later turns.
    const buriedByThread = new Map<string, number>();
    if (this.deps.store.getMeta('last_synced_at')) {
      for (const card of this.deps.store.listCards('open')) {
        if (card.threadId && card.buriedTurns > 0) {
          buriedByThread.set(card.threadId, (buriedByThread.get(card.threadId) ?? 0) + 1);
        }
      }
    } else if (estimatedBuried) {
      for (const row of kept) {
        const ask = row.last_ask_at;
        if (ask && row.last_assistant_at && row.last_assistant_at > ask && (!row.last_user_at || row.last_user_at < ask)) {
          buriedByThread.set(row.thread_id, 1);
        }
      }
    } else {
      notes.push('This T3 build does not expose message history, so buried asks are not counted.');
    }

    const clusters = new Map<string, WorkspaceCluster & { projects: Set<string> }>();
    for (const row of kept) {
      const name = row.project_title?.trim() || UNSORTED_LABEL;
      const id = clusterIdFor(name);
      let cluster = clusters.get(id);
      if (!cluster) {
        cluster = {
          id,
          label: name,
          suggestedLabel: name,
          threadCount: 0,
          buriedAskCount: 0,
          projectCount: 0,
          mergedFrom: [],
          projects: new Set<string>(),
        };
        clusters.set(id, cluster);
      }
      cluster.threadCount++;
      cluster.buriedAskCount += buriedByThread.get(row.thread_id) ?? 0;
      // A thread whose project no longer exists counts toward no project.
      if (row.project_id && row.project_title) cluster.projects.add(row.project_id);
    }
    const list = sortClusters(
      [...clusters.values()].map(({ projects, ...cluster }) => ({ ...cluster, projectCount: projects.size }))
    );

    const subagents = count('agent');
    const settled = count('settled');
    const archived = count('archived');
    const userThreads = Math.max(kept.length, active - filtered);
    return {
      source: 'live',
      t3Connected: true,
      totals: {
        userThreads,
        buriedAsks: list.reduce((sum, c) => sum + c.buriedAskCount, 0),
        excluded: { subagents, settled, archived, filtered, total: subagents + settled + archived + filtered },
      },
      clusters: list,
      notes,
    };
  }

  /**
   * The paired machines' live thread lists, when T3's database cannot be read here. The lists carry
   * no T3 project, so each machine is one suggested workspace. They hold only threads a person
   * started that are not archived or settled, so those counts stay at zero, and buried asks are not
   * counted. Once any machine is paired the sample never shows. With no list yet and a machine not
   * online, however long it takes, its threads are on the way: the scan says so and is read again. A
   * list that arrived is the live result, and it names the machines still to send theirs, so one
   * machine that stays offline never hides another's threads. A connected machine with no threads is
   * a real, empty T3. Null only when no machine is paired.
   */
  /** What the scan shows when the reader cannot answer: the paired machines' lists, or the sample only when none is paired. */
  private async withoutReader(): Promise<Omit<BaseScan, 'scannedAt' | 'maintenance'>> {
    return (await this.pairedThreads()) ?? this.syntheticThreads();
  }

  private async pairedThreads(): Promise<Omit<BaseScan, 'scannedAt' | 'maintenance'> | null> {
    await this.deps.machinesSettled?.();
    const paired = this.deps.machineThreads?.() ?? [];
    if (!paired.length) return null;
    // A machine turned off in Connections is still paired, so it never brings the sample back. Its
    // threads are not read, and the scan says it is off.
    const off = paired.filter((machine) => machine.off).map((machine) => machine.label.trim() || 'A paired machine');
    const offNotes = off.length
      ? [`${off.join(', ')} ${off.length === 1 ? 'is' : 'are'} turned off in Connections. Turn ${off.length === 1 ? 'it' : 'them'} on to include ${off.length === 1 ? 'its' : 'their'} threads.`]
      : [];
    const machines = paired.filter((machine) => !machine.off);
    if (!machines.length) {
      return {
        source: 'live',
        t3Connected: false,
        totals: { userThreads: 0, buriedAsks: 0, excluded: { subagents: 0, settled: 0, archived: 0, filtered: 0, total: 0 } },
        clusters: [],
        notes: offNotes,
      };
    }
    const lists = machines.filter((list) => list.threads.length > 0);
    const waiting = machines.filter((machine) => !machine.connected && machine.threads.length === 0);
    if (!lists.length) {
      if (waiting.length) {
        return {
          source: 'live',
          t3Connected: machines.some((machine) => machine.connected),
          connecting: true,
          totals: { userThreads: 0, buriedAsks: 0, excluded: { subagents: 0, settled: 0, archived: 0, filtered: 0, total: 0 } },
          clusters: [],
          notes: ['T3 is paired and still sending its threads.', ...offNotes],
        };
      }
      return {
        source: 'live',
        t3Connected: true,
        totals: { userThreads: 0, buriedAsks: 0, excluded: { subagents: 0, settled: 0, archived: 0, filtered: 0, total: 0 } },
        clusters: [],
        notes: ['T3 is connected and has no threads yet. Workspaces appear here once you start threads in T3.', ...offNotes],
      };
    }
    let filtered = 0;
    const clusters = new Map<string, WorkspaceCluster>();
    for (const list of lists) {
      const label = list.label.trim() || UNSORTED_LABEL;
      const id = clusterIdFor(label);
      const cluster = clusters.get(id) ?? {
        id, label, suggestedLabel: label, threadCount: 0, buriedAskCount: 0, projectCount: 0, mergedFrom: [],
      };
      clusters.set(id, cluster);
      for (const thread of list.threads) {
        if (isExcludedThreadTitle(this.deps.config, thread.title) || isMetaThreadTitle(this.deps.config, thread.title)) filtered++;
        else cluster.threadCount++;
      }
    }
    const list = sortClusters([...clusters.values()].filter((cluster) => cluster.threadCount > 0));
    const names = waiting.map((machine) => machine.label.trim() || 'A paired machine');
    return {
      source: 'live',
      t3Connected: true,
      totals: {
        userThreads: list.reduce((sum, cluster) => sum + cluster.threadCount, 0),
        buriedAsks: 0,
        excluded: { subagents: 0, settled: 0, archived: 0, filtered, total: filtered },
      },
      clusters: list,
      notes: [
        'Read from the live thread lists of paired machines, one workspace per machine. Buried asks are not counted here.',
        ...(names.length
          ? [`${names.join(', ')} ${names.length === 1 ? 'has' : 'have'} not sent ${names.length === 1 ? 'its' : 'their'} threads yet. Scan again to include them.`]
          : []),
        ...offNotes,
      ],
    };
  }

  private syntheticThreads(): Omit<BaseScan, 'scannedAt' | 'maintenance'> {
    const clusters = syntheticClusters();
    const excluded = { subagents: 31, settled: 5, archived: 2, filtered: 0 };
    return {
      source: 'synthetic',
      t3Connected: false,
      totals: {
        userThreads: clusters.reduce((sum, c) => sum + c.threadCount, 0),
        buriedAsks: clusters.reduce((sum, c) => sum + c.buriedAskCount, 0),
        excluded: { ...excluded, total: excluded.subagents + excluded.settled + excluded.archived },
      },
      clusters,
      notes: ['T3 is not connected on this host, so this preview shows a sample.'],
    };
  }

  private async scanMaintenance(): Promise<ScanPreviewResult['maintenance'] & { notes: string[] }> {
    const notes: string[] = [];
    let providers: ProviderCatalogEntry[] = [];
    try {
      providers = await this.deps.getCatalog();
    } catch {
      notes.push('Could not read the T3 model list, so only rules-only maintenance is offered.');
    }
    let subscriptions: SubscriptionStatus[] = [];
    try {
      subscriptions = this.deps.store.listSubscriptions();
    } catch {
      // Quota is a hint. Without it, candidates show no headroom.
    }
    const canRun =
      this.deps.canRunMaintenance ??
      ((id: string) => {
        try {
          return Boolean(resolveProviderHomePath(this.deps.config, id)?.binaryPath);
        } catch {
          return false;
        }
      });
    const candidates = buildMaintenanceCandidates(providers, subscriptions, canRun);
    let current: { provider: string; model: string; effort: string | null } | null = null;
    try {
      current = this.deps.currentMaintenance?.() ?? null;
    } catch {
      current = null;
    }
    const { smartDefault, reason } = chooseSmartDefault(candidates, current);
    return { candidates, smartDefault, reason, notes };
  }
}
