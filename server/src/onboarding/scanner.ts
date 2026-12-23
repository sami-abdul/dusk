import crypto from 'node:crypto';
import os from 'node:os';
import { applyClusterOverrides, machineClusterId, type ScanMachine, type ScanMachineState } from '@dusk/shared/types';
import { checkLocalHistory, runT3Sql, SETTLED_THREAD_SQL } from '../collectors/t3.js';
import { isExcludedThreadTitle, isMetaThreadTitle, t3ProfileOnDisk } from '../config.js';
import type { ProviderCatalogEntry } from '../services/provider-catalog.js';
import { resolveProviderHomePath } from '../services/provider-catalog.js';
import { chooseSmartDefault, MaintenancePlanner, rankPlans } from '../services/maintenance-plans.js';
import type { InboxCard, RuntimeConfig, SubscriptionStatus } from '../types.js';
import type { MachineThreadList } from '../t3-host/aggregator.js';
import type { T3ProviderLimits } from '../t3-host/provider-limits.js';
import type {
  ScanPreviewResult,
  WorkspaceCluster,
  WorkspaceClusterOverride,
} from './types.js';

type SqlRunner = <T>(query: string, maxRows?: number) => Promise<{ rows: T[]; error: string | null }>;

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

const machineName = (machine: MachineThreadList) => machine.label.trim() || 'A paired machine';

/** A note that names the machines in these states that brought no threads, or none when there are none. */
const noteOn = (states: readonly ScanMachineState[], words: (names: string, one: boolean) => string) =>
  (machines: readonly MachineThreadList[]): string[] => {
    const names = machines.filter((m) => states.includes(m.state) && m.threads.length === 0).map(machineName);
    return names.length ? [words(names.join(', '), names.length === 1)] : [];
  };
const waitingNote = noteOn(['sending', 'offline'], (names, one) =>
  `${names} ${one ? 'has' : 'have'} not sent ${one ? 'its' : 'their'} threads yet. Scan again to include them.`);
const pairAgainNote = noteOn(['signed_out'], (names, one) =>
  `${names} must be paired again in Connections to include ${one ? 'its' : 'their'} threads.`);
const offNote = noteOn(['off'], (names, one) =>
  `${names} ${one ? 'is' : 'are'} turned off in Connections. Turn ${one ? 'it' : 'them'} on to include ${one ? 'its' : 'their'} threads.`);
/** The machines whose threads wait for the person, with what to do about each. */
const awayNotes = (machines: readonly MachineThreadList[]) => [...offNote(machines), ...pairAgainNote(machines)];

/** Changes with every machine that is paired or removed, and with the name and the state of each. */
const keyOf = (machines: readonly MachineThreadList[]) =>
  machines.map((m) => [m.environmentId, m.state, m.label].join(' ')).sort().join('\n');

// The browser applies the same rule, so it lives in @dusk/shared.
export { applyClusterOverrides };

function sortClusters(clusters: WorkspaceCluster[]): WorkspaceCluster[] {
  return clusters.sort((a, b) => b.threadCount - a.threadCount || a.label.localeCompare(b.label));
}

// The plan rules live with the automation service's planner, so setup and runtime agree.
export { buildMaintenanceCandidates, chooseSmartDefault } from '../services/maintenance-plans.js';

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
  machines: ScanMachine[];
  maintenance: ScanPreviewResult['maintenance'];
  notes: string[];
  /** The machines as this scan found them, by `keyOf`. */
  found: string;
  /** No paired machine has sent its threads yet, so this scan is not reused. */
  connecting?: boolean;
}
type ThreadScan = Omit<BaseScan, 'scannedAt' | 'maintenance'>;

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
  /** This device's T3 providers with their health and quota, read over its paired session. */
  t3Limits?: () => Promise<readonly T3ProviderLimits[] | null>;
  /** The planner the automation service uses. Built from the fields above when not given. */
  planner?: MaintenancePlanner;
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
  private readonly planner: MaintenancePlanner;

  constructor(private readonly deps: OnboardingScannerDeps) {
    this.planner =
      deps.planner ??
      new MaintenancePlanner({
        getCatalog: deps.getCatalog,
        t3Limits: deps.t3Limits,
        listSubscriptions: () => deps.store.listSubscriptions(),
        canRun:
          deps.canRunMaintenance ??
          ((id: string) => Boolean(resolveProviderHomePath(deps.config, id)?.binaryPath)),
      });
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
    // A scan answers only for the machines paired, with the name and the state each had. A read after a
    // pairing, a change in Connections or a list that arrived never joins or reuses one from before.
    const machines = keyOf(this.deps.machineThreads?.() ?? []);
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
          // sending its list never are, and the older answer either replaces goes too, so no read reuses them.
          if (seq === this.started) {
            const final = result.source === 'live' && !result.connecting && !result.machines.some((m) => m.state === 'sending');
            this.cache = final ? { at: this.now().getTime(), machines: result.found, scan: result } : null;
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
      machines: structuredClone(scan.machines),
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

  private async scanThreads(): Promise<ThreadScan> {
    // The inbox leaves this device's threads out while it is turned off in Connections, and so does the scan.
    if (this.deps.machineThreads?.().some((m) => m.thisDevice && m.state === 'off')) return this.withoutReader();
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
    // The reader reads this device. Every other paired machine adds its live list, one workspace each.
    await this.deps.machinesSettled?.();
    const paired = this.deps.machineThreads?.() ?? [];
    const others = paired.filter((m) => !m.thisDevice);
    const machineClusters = this.machineClusters(others);
    filtered += machineClusters.filtered;
    for (const cluster of machineClusters.clusters) {
      // A machine named like a project on this device stays its own workspace, named so the two differ.
      const plain = clusterIdFor(cluster.label);
      const own = clusters.has(plain)
        ? { ...cluster, label: `${cluster.label} machine`, suggestedLabel: `${cluster.suggestedLabel} machine` }
        : cluster;
      clusters.set(own.id, { ...own, projects: new Set<string>() });
    }
    const names = machineClusters.machines.filter((m) => m.threads > 0).map((m) => m.name);
    if (names.length) notes.push(`Includes the threads of ${names.join(', ')}, one workspace per machine.`);
    // A paired machine that brought no threads: say why, as the scan without the reader does.
    notes.push(...waitingNote(others), ...awayNotes(others));
    const list = sortClusters(
      [...clusters.values()].map(({ projects, ...cluster }) => ({ ...cluster, projectCount: projects.size }))
    );

    const subagents = count('agent');
    const settled = count('settled');
    const archived = count('archived');
    const fromMachines = machineClusters.clusters.reduce((sum, c) => sum + c.threadCount, 0);
    const ownThreads = Math.max(kept.length, active - filtered + machineClusters.filtered);
    const device = paired.find((m) => m.thisDevice);
    return {
      source: 'live',
      found: keyOf(paired),
      t3Connected: true,
      machines: [
        {
          id: device?.environmentId ?? this.deps.config.t3EnvironmentId, name: device?.label.trim() || os.hostname() || 'This device',
          thisDevice: true, threads: ownThreads, state: 'read',
        },
        ...machineClusters.machines,
      ],
      totals: {
        userThreads: ownThreads + fromMachines,
        buriedAsks: list.reduce((sum, c) => sum + c.buriedAskCount, 0),
        excluded: { subagents, settled, archived, filtered, total: subagents + settled + archived + filtered },
      },
      clusters: list,
      notes,
    };
  }

  /** What the scan shows when the reader cannot answer: the paired machines' lists, or the sample only when none is paired. */
  private async withoutReader(): Promise<ThreadScan> {
    await this.deps.machinesSettled?.();
    const paired = this.deps.machineThreads?.() ?? [];
    return { ...(paired.length ? this.pairedThreads(paired) : this.syntheticThreads()), found: keyOf(paired) };
  }

  /**
   * The paired machines' live thread lists, when T3's database cannot be read here. The lists carry
   * no T3 project, so each machine is one suggested workspace. They hold only threads a person
   * started that are not archived or settled, so those counts stay at zero, and buried asks are not
   * counted. Once any machine is paired the sample never shows. With no list yet and a machine that is
   * connecting or offline, however long it takes, its threads are on the way: the scan says so and is read again. A
   * list that arrived is the live result, and it names the machines still to send theirs, so one
   * machine that stays offline never hides another's threads. A connected machine with no threads is
   * a real, empty T3.
   */
  private pairedThreads(paired: readonly MachineThreadList[]): Omit<ThreadScan, 'found'> {
    // A machine that is turned off in Connections, or that no longer takes its pairing, is still paired,
    // so it never brings the sample back. Its threads wait for the person, and the scan says so.
    const away = awayNotes(paired);
    const { clusters, filtered, machines } = this.machineClusters(paired);
    const on = paired.filter((machine) => machine.threads.length > 0 || (machine.state !== 'off' && machine.state !== 'signed_out'));
    if (!on.length) {
      return {
        source: 'live',
        t3Connected: false,
        totals: { userThreads: 0, buriedAsks: 0, excluded: { subagents: 0, settled: 0, archived: 0, filtered: 0, total: 0 } },
        clusters: [],
        machines,
        notes: away,
      };
    }
    if (on.every((machine) => machine.threads.length === 0)) {
      if (on.some((machine) => machine.state !== 'read')) {
        return {
          source: 'live',
          t3Connected: on.some((machine) => machine.state === 'read'),
          connecting: true,
          totals: { userThreads: 0, buriedAsks: 0, excluded: { subagents: 0, settled: 0, archived: 0, filtered: 0, total: 0 } },
          clusters: [],
          machines,
          notes: ['T3 is paired and still sending its threads.', ...away],
        };
      }
      return {
        source: 'live',
        t3Connected: true,
        totals: { userThreads: 0, buriedAsks: 0, excluded: { subagents: 0, settled: 0, archived: 0, filtered: 0, total: 0 } },
        clusters: [],
        machines,
        notes: ['T3 is connected and has no threads yet. Workspaces appear here once you start threads in T3.', ...away],
      };
    }
    const list = sortClusters(clusters);
    return {
      source: 'live',
      t3Connected: true,
      totals: {
        userThreads: list.reduce((sum, cluster) => sum + cluster.threadCount, 0),
        buriedAsks: 0,
        excluded: { subagents: 0, settled: 0, archived: 0, filtered, total: filtered },
      },
      clusters: list,
      machines,
      notes: [
        'Read from the live thread lists of paired machines, one workspace per machine. Buried asks are not counted here.',
        ...waitingNote(on),
        ...away,
      ],
    };
  }

  /**
   * One workspace per machine from paired machines' live lists, how many threads were filtered out, and
   * each machine with the threads that count.
   */
  private machineClusters(lists: readonly MachineThreadList[]): { clusters: WorkspaceCluster[]; filtered: number; machines: ScanMachine[] } {
    let filtered = 0;
    const clusters = new Map<string, WorkspaceCluster>();
    const machines: ScanMachine[] = [];
    for (const list of lists) {
      const threads = list.threads.filter(({ title }) =>
        !isExcludedThreadTitle(this.deps.config, title) && !isMetaThreadTitle(this.deps.config, title)).length;
      filtered += list.threads.length - threads;
      machines.push({
        id: list.environmentId, name: machineName(list), thisDevice: Boolean(list.thisDevice), threads, state: list.state,
      });
      // A machine without threads has no workspace, and never names the one of another machine.
      if (!threads) continue;
      const label = list.label.trim() || UNSORTED_LABEL;
      // Its own ID in every scan, with or without the history reader, so a saved choice stays with it.
      const id = machineClusterId(clusterIdFor(label));
      const cluster = clusters.get(id) ?? {
        id, label, suggestedLabel: label, threadCount: 0, buriedAskCount: 0, projectCount: 0, mergedFrom: [],
      };
      clusters.set(id, cluster);
      cluster.threadCount += threads;
    }
    machines.sort((a, b) => Number(b.thisDevice) - Number(a.thisDevice) || a.name.localeCompare(b.name));
    return { clusters: [...clusters.values()], filtered, machines };
  }

  private syntheticThreads(): Omit<ThreadScan, 'found'> {
    const clusters = syntheticClusters();
    const excluded = { subagents: 31, settled: 5, archived: 2, filtered: 0 };
    return {
      source: 'synthetic',
      t3Connected: false,
      machines: [],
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
    // Read before the plans: if the folder is replaced meanwhile, the consent names the old profile
    // and finishing setup records nothing, never the other way round.
    const profile = t3ProfileOnDisk(this.deps.config);
    const { candidates, notes } = await this.planner.candidates();
    let current: { provider: string; model: string; effort: string | null } | null = null;
    try {
      current = this.deps.currentMaintenance?.() ?? null;
    } catch {
      current = null;
    }
    const { smartDefault, reason } = chooseSmartDefault(candidates, current);
    // Listed in the order tidying would try them.
    return { candidates: rankPlans(candidates), smartDefault, reason, profile, notes };
  }
}
