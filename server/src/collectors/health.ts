import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { HealthCheck, InboxCard, RuntimeConfig, SubscriptionStatus } from '../types.js';
import { fingerprintAsk } from './t3.js';

const execFileAsync = promisify(execFile);

interface WattsonHealthFile {
  at?: string;
  host?: string;
  checks?: { name: string; state: string; line: string; items?: string[] }[];
}

interface WattsonUsageLine {
  at?: string;
  accounts?: {
    name: string;
    provider: string;
    provider_id: string;
    state: string;
    error?: string | null;
    can_serve: boolean;
    five_hour: number | null;
    seven_day: number | null;
    five_hour_resets: string | null;
    seven_day_resets: string | null;
  }[];
}

interface WattsonRoutingFile {
  order?: string[];
  last_resort?: string[];
}

export interface HealthAndUsageResult {
  health: HealthCheck[];
  subscriptions: SubscriptionStatus[];
  alertCards: Omit<InboxCard, 'id' | 'updatedAt'>[];
  failedSourcePrefixes: string[];
  /** Health check ID prefixes whose stored rows should be preserved because the source file was unreadable or empty. */
  preserveHealthPrefixes?: string[];
  /** True when usage readings were unreadable, corrupt, or empty without positive account evidence. */
  preserveSubscriptions?: boolean;
  /** Subscription IDs whose raw usage reading explicitly reported a quota-limited state (not unknown/error/empty). */
  verifiedLimitedSubIds?: Set<string>;
  /** Subscription IDs synthesized solely from runs.jsonl (no readings.jsonl entry). */
  syntheticRunsOnlySubIds?: Set<string>;
}

export function isActionableHealthIssue(check: Pick<HealthCheck, 'id' | 'category' | 'state'>): boolean {
  if (check.state !== 'broken') return false;
  if (check.category === 'connector') return true;
  if (check.id.startsWith('sub-auth:') || check.id === 'wattson:logins') return true;
  return false;
}

export function isTrackerAuthError(errorMsg: string | null | undefined): boolean {
  if (!errorMsg) return false;
  return /\b(?:http\s*(?:401|403)|status\s*(?:401|403)|unauthorized|forbidden|invalid\s+(?:api\s+)?(?:key|token)|(?:token|key|session)\s+expired|revoked|authentication\s+failed|bad\s+credentials)\b/i.test(
    errorMsg
  );
}

const EXCLUDED_VAULT_SOURCES = new Set(['granola', 'trello', 'slack', 'linear']);

function readLastLineTail(filePath: string, maxBytes = 65536): string | null {
  let fd: number | null = null;
  try {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(filePath);
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
    if (!stat.isFile() || stat.size === 0) return null;
    const readSize = Math.min(stat.size, maxBytes);
    const buf = Buffer.alloc(readSize);
    fd = fs.openSync(filePath, 'r');
    fs.readSync(fd, buf, 0, readSize, stat.size - readSize);
    const lines = buf
      .toString('utf8')
      .trim()
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0);
    return lines.length > 0 ? lines[lines.length - 1] : null;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

function makeBrokenAlertCard(
  config: RuntimeConfig,
  opts: {
    id: string;
    title: string;
    summary: string;
    body: string;
    ask: string;
    sender: string;
    channel: string;
    checkedAt: string;
    score?: number;
  }
): Omit<InboxCard, 'id' | 'updatedAt'> {
  return {
    fingerprint: fingerprintAsk('health', 'connector_alert', opts.id),
    kind: 'connector_alert',
    workspace: config.workspaces[1]?.id ?? config.workspaces[0]?.id ?? 'workspace-b',
    priority: 'urgent',
    basePriority: 'urgent',
    score: opts.score ?? 112,
    status: 'open',
    title: opts.title,
    summary: opts.summary,
    body: opts.body,
    recommendedDefault: null,
    defaultDeadlinePkt: null,
    reversibleDefault: false,
    items: [
      {
        ask: opts.ask,
        defaultAction: '',
        hasDefault: false,
        reversible: false,
        deadlinePkt: null,
        deadlineAt: null,
      },
    ],
    threadId: null,
    threadTitle: null,
    threadLink: null,
    sourceRef: `health:${opts.id}`,
    sender: opts.sender,
    channel: opts.channel,
    buriedTurns: 0,
    askCreatedAt: opts.checkedAt,
    snoozedUntil: null,
    resolvedAt: null,
    resolutionNote: null,
    appliedRuleIds: [],
    metadata: { checkId: opts.id },
  };
}

export async function collectHealthAndUsage(
  config: RuntimeConfig,
  providerRuns24h: Map<string, { runs: number; failed: number }>
): Promise<HealthAndUsageResult> {
  const now = new Date().toISOString();
  const hostName = os.hostname();
  const health: HealthCheck[] = [];
  const subscriptions: SubscriptionStatus[] = [];
  const alertCards: Omit<InboxCard, 'id' | 'updatedAt'>[] = [];
  const failedSourcePrefixes: string[] = [];
  const preserveHealthPrefixes: string[] = [];
  let preserveSubscriptions = false;
  const verifiedLimitedSubIds = new Set<string>();
  const syntheticRunsOnlySubIds = new Set<string>();

  // 0. Subscriptions & Usage FIRST so signed-out re-auth checks are authoritative
  //    (quota low / exhausted is managed by agents and NEVER triggers Health alerts or inbox cards).
  const readingsPath = path.join(config.wattsonDir, 'usage', 'readings.jsonl');
  const routingPath = path.join(config.wattsonDir, 'usage', 'routing.json');
  let routing: WattsonRoutingFile = {};
  try {
    if (fs.existsSync(routingPath)) {
      routing = JSON.parse(fs.readFileSync(routingPath, 'utf8')) as WattsonRoutingFile;
    }
  } catch (err) {
    console.warn('[usage] routing.json parse failed:', (err as Error).message);
  }
  const orderList = routing.order ?? [];
  const lastResort = new Set(routing.last_resort ?? []);
  const seenProviders = new Set<string>();
  const signedOutSubs: { name: string; provider: string; updatedAt: string }[] = [];

  try {
    const lastLine = readLastLineTail(readingsPath);
    if (!lastLine) {
      // Without a readable usage reading, preserve existing re-auth alerts and subscriptions until recovery is confirmed
      failedSourcePrefixes.push('health:sub-auth:');
      preserveHealthPrefixes.push('sub-auth:');
      preserveSubscriptions = true;
    } else {
      const parsed = JSON.parse(lastLine) as WattsonUsageLine;
      const accounts = Array.isArray(parsed?.accounts) ? parsed.accounts : [];
      if (accounts.length === 0) {
        // Valid JSON with an empty accounts list gives no positive evidence of restored logins
        failedSourcePrefixes.push('health:sub-auth:');
        preserveHealthPrefixes.push('sub-auth:');
        preserveSubscriptions = true;
      } else {
        const updatedAt = typeof parsed.at === 'string' && parsed.at ? parsed.at : now;
        for (const acc of accounts) {
          if (!acc || typeof acc !== 'object') continue;
          const accName = typeof acc.name === 'string' && acc.name ? acc.name : String(acc.provider_id ?? 'unknown');
          const accProvider = typeof acc.provider === 'string' && acc.provider ? acc.provider : 'other';
          const accProviderId =
            typeof acc.provider_id === 'string' && acc.provider_id ? acc.provider_id : accName;
          seenProviders.add(accProviderId);
          const stats = providerRuns24h.get(accProviderId) ?? { runs: 0, failed: 0 };
          const canServe = acc.can_serve === true;
          const lowAccState = typeof acc.state === 'string' ? acc.state.trim().toLowerCase() : '';
          const lowAccError = typeof acc.error === 'string' ? acc.error.trim().toLowerCase() : '';
          const stateAuthRe =
            /(?:signed[_ -]?out|unauth|reauth|expired|login|auth_?required|logged[_ -]?out)/i;
          // On usage errors with state="unknown", only hard sign-out codes (no_token, unauthorized,
          // invalid_grant) raise urgent sign-out alerts. Routine `token_expired` self-refreshes on
          // the next session and must not trigger quiet-hours urgent notifications.
          const hardErrorAuthRe =
            /(?:no[_ -]?token|unauth|invalid[_ -]?grant|signed[_ -]?out|reauth|login|auth_?required|logged[_ -]?out)/i;
          const needsReauth =
            !canServe && (stateAuthRe.test(lowAccState) || (Boolean(lowAccError) && hardErrorAuthRe.test(lowAccError)));
          const isExplicitLimited =
            !canServe &&
            !needsReauth &&
            /^(?:limited|cannot[_ -]?serve|rate[_ -]?(?:limited|exhausted)|quota[_ -]?(?:limited|exceeded|exhausted)|usage[_ -]?(?:limited|exceeded|exhausted)|exhausted|throttled|cooldown|capped|over[_ -]?limit|at[_ -]?limit|waiting[_ -]?reset|resetting)$/i.test(
              lowAccState
            );
          const state: SubscriptionStatus['state'] = canServe
            ? 'can_serve'
            : needsReauth
              ? 'signed_out'
              : isExplicitLimited ? 'limited' : 'unknown';
          if (isExplicitLimited) {
            verifiedLimitedSubIds.add(`sub_${accName}`);
          }
          const orderIdx = orderList.indexOf(accName);
          subscriptions.push({
            id: `sub_${accName}`,
            name: accName,
            provider: accProvider,
            providerId: accProviderId,
            state,
            canServe,
            quotaExhausted: isExplicitLimited &&
              /^(?:(?:usage|quota)[_ -]?(?:exceeded|exhausted)|exhausted|over[_ -]?limit|at[_ -]?limit)$/.test(lowAccState),
            fiveHourPct: typeof acc.five_hour === 'number' ? acc.five_hour : null,
            sevenDayPct: typeof acc.seven_day === 'number' ? acc.seven_day : null,
            fiveHourResetsAt: typeof acc.five_hour_resets === 'string' ? acc.five_hour_resets : null,
            sevenDayResetsAt: typeof acc.seven_day_resets === 'string' ? acc.seven_day_resets : null,
            runs24h: stats.runs,
            failedRuns24h: stats.failed,
            routingOrder: orderIdx >= 0 ? orderIdx + 1 : null,
            isLastResort: lastResort.has(accName),
            updatedAt,
          });
          if (state === 'signed_out') {
            signedOutSubs.push({ name: accName, provider: accProvider, updatedAt });
            const checkId = `sub-auth:${accName}`;
            health.push({
              id: checkId,
              category: 't3',
              name: `Subscription Auth: ${accName}`,
              state: 'broken',
              summary: `${accName} (${accProvider}) is signed out and needs re-authentication`,
              detail: `Reported state: ${acc.state ?? 'signed_out'}`,
              repairHint: `Re-authenticate ${accName} on ${hostName} so agents can use it again.`,
              lastCheckedAt: updatedAt,
              lastSuccessAt: null,
            });
            alertCards.push(
              makeBrokenAlertCard(config, {
                id: checkId,
                title: `Re-authenticate subscription: ${accName}`,
                summary: `${accName} (${accProvider}) is signed out and needs re-authentication.`,
                body: `Subscription **${accName}** (${accProvider}) reported state \`${acc.state ?? 'signed_out'}\` at ${updatedAt}.\n\nRe-authenticate this account so agents can resume serving from it.`,
                ask: `Re-authenticate ${accName} (${accProvider})`,
                sender: 'Subscription Auth',
                channel: 'Auth Monitor',
                checkedAt: updatedAt,
                score: 118,
              })
            );
          }
        }
      }
    }
  } catch (err) {
    failedSourcePrefixes.push('health:sub-auth:');
    preserveHealthPrefixes.push('sub-auth:');
    preserveSubscriptions = true;
    console.warn('[usage] readings.jsonl parse failed:', (err as Error).message);
  }

  for (const [providerId, stats] of providerRuns24h.entries()) {
    if (seenProviders.has(providerId)) continue;
    const provider = providerId.startsWith('antigravity')
      ? 'antigravity'
      : providerId.startsWith('codex')
        ? 'codex'
        : providerId.startsWith('claude')
          ? 'claude'
          : 'other';
    const syntheticId = `sub_${providerId}`;
    syntheticRunsOnlySubIds.add(syntheticId);
    subscriptions.push({
      id: syntheticId,
      name: providerId.replace(/^antigravity_/, 'antigravity:'),
      provider,
      providerId,
      // Providers observed only in runs.jsonl (omitted from readings.jsonl) must NEVER synthesize
      // can_serve, otherwise a partial reading clears an open signed-out alert.
      state: 'unknown',
      canServe: false,
      fiveHourPct: null,
      sevenDayPct: null,
      fiveHourResetsAt: null,
      sevenDayResetsAt: null,
      runs24h: stats.runs,
      failedRuns24h: stats.failed,
      routingOrder: null,
      isLastResort: false,
      updatedAt: now,
    });
  }

  // 1. Fleet health (host units, timers, t3 tasks, updater, logins)
  //    Only vault updater connector failures and login re-auth failures are actionable Health alerts;
  //    quota/routing/unit/scheduled-task notes stay informational ('degraded') because agents manage them.
  const healthPath = path.join(config.wattsonDir, 'health', 'latest.json');
  try {
    if (fs.existsSync(healthPath)) {
      const stat = fs.statSync(healthPath);
      const data = JSON.parse(fs.readFileSync(healthPath, 'utf8')) as WattsonHealthFile;
      const checkedAt = data.at ?? new Date(stat.mtimeMs).toISOString();
      const checkedMs = Number.isFinite(Date.parse(checkedAt)) ? Date.parse(checkedAt) : stat.mtimeMs;
      const ageMinutes = (Date.now() - checkedMs) / 60_000;
      if (ageMinutes > 45) {
        const staleSummary = `Fleet health snapshot has not updated for ${Math.round(ageMinutes)} minutes (last ${checkedAt}).`;
        health.push({
          id: 'wattson:stale',
          category: 'host',
          name: 'Host: fleet-health timer',
          state: 'degraded',
          summary: staleSummary,
          detail: null,
          repairHint: `Check systemctl --user status fleet-health timer on ${hostName}.`,
          lastCheckedAt: now,
          lastSuccessAt: checkedAt,
        });
      }
      if (!Array.isArray(data.checks) || data.checks.length === 0) {
        failedSourcePrefixes.push('health:wattson:');
        preserveHealthPrefixes.push('wattson:');
      }
      for (const chk of data.checks ?? []) {
        if (!chk || typeof chk !== 'object') continue;
        const chkName = typeof chk.name === 'string' && chk.name.trim() ? chk.name.trim() : 'unknown';
        const chkState = typeof chk.state === 'string' ? chk.state : 'unknown';
        const chkLine = typeof chk.line === 'string' && chk.line.trim() ? chk.line : `${chkName}: ${chkState}`;
        const isUpdaterConnector = chkName === 'updater';
        const isLoginAuthCheck = chkName === 'logins';
        const allowBrokenAlert =
          isUpdaterConnector || (isLoginAuthCheck && signedOutSubs.length === 0);

        const rawBroken = chkState === 'broken';
        const mappedState: HealthCheck['state'] =
          chkState === 'ok'
            ? 'ok'
            : rawBroken
              ? allowBrokenAlert
                ? 'broken'
                : 'degraded'
              : chkState === 'note' || chkState === 'warn'
                ? 'degraded'
                : 'unknown';
        const category: HealthCheck['category'] = isUpdaterConnector
          ? 'connector'
          : chkName.startsWith('t3.') || isLoginAuthCheck
            ? 't3'
            : 'host';
        const checkId = `wattson:${chkName}`;
        health.push({
          id: checkId,
          category,
          name: isUpdaterConnector
            ? 'Vault Updater Connector'
            : isLoginAuthCheck
              ? 'Subscription Logins'
              : `Host: ${chkName}`,
          state: mappedState,
          summary: chkLine,
          detail: Array.isArray(chk.items) && chk.items.length > 0 ? chk.items.map(String).join(', ') : null,
          repairHint: isLoginAuthCheck
            ? 'Re-authenticate expired provider login files on the host.'
            : isUpdaterConnector
              ? `Inspect vault updater connector logs on ${hostName}.`
              : null,
          lastCheckedAt: checkedAt,
          lastSuccessAt: mappedState === 'ok' ? checkedAt : null,
        });

        if (mappedState === 'broken') {
          if (isLoginAuthCheck && Array.isArray(chk.items) && chk.items.length > 0) {
            const brokenHints = chk.items.map((x) => String(x ?? '').toLowerCase());
            for (const sub of subscriptions) {
              if (
                brokenHints.some(
                  (h) =>
                    h.includes(sub.name.toLowerCase()) ||
                    h.includes(sub.providerId.toLowerCase())
                )
              ) {
                sub.state = 'signed_out';
                sub.canServe = false;
              }
            }
          }
          const title = isLoginAuthCheck
            ? 'Subscription login needs re-authentication'
            : 'Vault updater connector failed';
          const ask = isLoginAuthCheck
            ? 'Re-authenticate the expired subscription login on the host'
            : `Inspect and repair the vault updater connector on ${hostName}`;
          alertCards.push(
            makeBrokenAlertCard(config, {
              id: checkId,
              title,
              summary: chk.line,
              body: `Detected at ${checkedAt}.\n\n${chk.line}\n\nOpen Health to inspect and resolve.`,
              ask,
              sender: isLoginAuthCheck ? 'Subscription Auth' : 'Connector Monitor',
              channel: isLoginAuthCheck ? 'Auth Monitor' : 'Connector Monitor',
              checkedAt,
              score: isLoginAuthCheck ? 116 : 112,
            })
          );
        }
      }
    } else {
      failedSourcePrefixes.push('health:wattson:');
      preserveHealthPrefixes.push('wattson:');
    }
  } catch (err) {
    failedSourcePrefixes.push('health:wattson:');
    preserveHealthPrefixes.push('wattson:');
    health.push({
      id: 'wattson:reader',
      category: 'host',
      name: 'Fleet Health File',
      state: 'degraded',
      summary: `Could not read latest.json: ${(err as Error).message}`,
      detail: null,
      repairHint: `Check fleet health timer on ${hostName}.`,
      lastCheckedAt: now,
      lastSuccessAt: null,
    });
  }

  // 2. t3-watch status (informational watch monitor; does not emit connector_alert noise)
  try {
    if (fs.existsSync(config.t3WatchEntry)) {
      const { stdout } = await execFileAsync(
        process.execPath,
        [config.t3WatchEntry, 'status'],
        { timeout: 5000 }
      );
      const line = stdout.trim();
      const failingMatch = line.match(/(\d+)\s+failing/i);
      const failingCount = failingMatch ? Number(failingMatch[1]) : 0;
      const state: HealthCheck['state'] = !line.toLowerCase().startsWith('running')
        ? 'degraded'
        : failingCount > 0
          ? 'degraded'
          : 'ok';
      health.push({
        id: 'watch:t3-watch',
        category: 'watch',
        name: 't3-watch Monitor',
        state,
        summary: line || 'Running',
        detail: null,
        repairHint:
          state !== 'ok'
            ? 'Inspect t3-watch.service with systemctl --user status t3-watch.service'
            : null,
        lastCheckedAt: now,
        lastSuccessAt: state === 'ok' ? now : null,
      });
    }
  } catch (err) {
    const errMsg = (err as Error).message;
    health.push({
      id: 'watch:t3-watch',
      category: 'watch',
      name: 't3-watch Monitor',
      state: 'degraded',
      summary: `t3-watch status failed: ${errMsg}`,
      detail: null,
      repairHint: 'Check systemctl --user status t3-watch.service',
      lastCheckedAt: now,
      lastSuccessAt: null,
    });
  }

  // 3. Vault source connectors (source-sync-state.json)
  const syncStatePath = path.join(config.vaultDir, '_index', 'source-sync-state.json');
  try {
    if (fs.existsSync(syncStatePath)) {
      const raw = JSON.parse(fs.readFileSync(syncStatePath, 'utf8')) as {
        sources?: Record<string, Record<string, unknown>>;
      };
      const grouped = new Map<
        string,
        { state: HealthCheck['state']; summary: string; lastSuccess: string | null; lastAttempt: string | null }
      >();

      const sourceEntries = Object.entries(raw.sources ?? {});
      if (sourceEntries.length === 0) {
        failedSourcePrefixes.push('health:vault-connector:');
        preserveHealthPrefixes.push('vault-connector:');
      }
      for (const [key, val] of sourceEntries) {
        const prefix = key.split(':')[0];
        if (EXCLUDED_VAULT_SOURCES.has(prefix)) continue;
        if (val.active_scope === false) continue;
        if (String(val.retry_policy ?? '') === 'only_after_access_change') continue;
        const st = String(val.status ?? 'unknown');
        if (
          st.includes('retired') ||
          st.includes('excluded') ||
          st === 'not_run_by_schedule_sso_interactive'
        ) {
          continue;
        }
        const label =
          prefix === 'gmail'
            ? 'Email (Primary)'
            : prefix === 'zoho-mail'
              ? 'Email (Secondary)'
              : prefix === 'missive'
                ? 'Missive'
                : prefix === 'google-drive'
                  ? 'Google Drive'
                  : prefix === 'google-calendar'
                    ? 'Google Calendar'
                    : prefix === 'fathom'
                      ? 'Call Recordings'
                      : prefix === 'github'
                        ? 'GitHub'
                        : prefix === 'upwork'
                          ? 'Upwork'
                          : prefix === 'discord'
                            ? 'Discord Bot'
                            : prefix
                                .split('-')
                                .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
                                .join(' ');

        const lowSt = st.toLowerCase();
        const checkState: HealthCheck['state'] =
          lowSt.includes('failed') ||
          lowSt.includes('error') ||
          lowSt.includes('denied') ||
          lowSt.includes('expired') ||
          lowSt.includes('unauthorized') ||
          lowSt.includes('broken')
            ? 'broken'
            : lowSt.includes('stale') ||
                lowSt.includes('deferred') ||
                lowSt.includes('partial') ||
                lowSt.includes('timeout') ||
                lowSt.includes('warn')
              ? 'degraded'
              : lowSt === 'ok' ||
                  lowSt.includes('success') ||
                  lowSt.includes('synced') ||
                  lowSt.includes('complete') ||
                  lowSt.includes('current') ||
                  lowSt.includes('healthy') ||
                  lowSt.includes('no_new')
                ? 'ok'
                : 'unknown';

        const prev = grouped.get(label);
        const rank = { broken: 3, degraded: 2, unknown: 1, ok: 0 };
        if (!prev || rank[checkState] > rank[prev.state]) {
          grouped.set(label, {
            state: checkState,
            summary: `${label}: ${st.replace(/_/g, ' ')}`,
            lastSuccess: val.last_successful_ingestion
              ? String(val.last_successful_ingestion)
              : null,
            lastAttempt: val.last_attempt_at ? String(val.last_attempt_at) : now,
          });
        }
      }

      for (const [label, info] of grouped.entries()) {
        // Namespace vault-source check IDs so they never collide with direct tracker or bridge checks
        const id = `vault-connector:${label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;
        health.push({
          id,
          category: 'connector',
          name: label,
          state: info.state,
          summary: info.summary,
          detail: info.lastSuccess ? `Last good sync: ${info.lastSuccess}` : null,
          repairHint:
            info.state === 'broken'
              ? `Check ${label} credentials and updater logs on ${hostName}.`
              : null,
          lastCheckedAt: info.lastAttempt ?? now,
          lastSuccessAt: info.lastSuccess,
        });

        if (info.state === 'broken') {
          alertCards.push(
            makeBrokenAlertCard(config, {
              id,
              title: `Connector broken: ${label}`,
              summary: info.summary,
              body: `Connector ${label} reported status "${info.summary}".\nLast successful sync: ${info.lastSuccess ?? 'unknown'}.`,
              ask: `Repair ${label} connector or re-authenticate its token`,
              sender: label,
              channel: 'Connector Monitor',
              checkedAt: info.lastAttempt ?? now,
            })
          );
        }
      }
    } else {
      failedSourcePrefixes.push('health:vault-connector:');
      preserveHealthPrefixes.push('vault-connector:');
    }
  } catch (err) {
    failedSourcePrefixes.push('health:vault-connector:');
    preserveHealthPrefixes.push('vault-connector:');
    console.warn('[health] source-sync-state read failed:', (err as Error).message);
  }

  // 4. WhatsApp bridge freshness (newest meetings/*-whatsapp.md mtime)
  try {
    const meetingsDir = path.join(config.vaultDir, 'meetings');
    if (fs.existsSync(meetingsDir)) {
      const files = fs
        .readdirSync(meetingsDir)
        .filter((f) => f.endsWith('-whatsapp.md'))
        .map((f) => {
          try {
            const st = fs.statSync(path.join(meetingsDir, f));
            if (!st.isFile()) return null;
            return { mtimeMs: st.mtimeMs };
          } catch {
            return null;
          }
        })
        .filter((x): x is { mtimeMs: number } => x !== null)
        .sort((a, b) => b.mtimeMs - a.mtimeMs);
      if (files.length > 0) {
        const newest = files[0];
        const ageHours = (Date.now() - newest.mtimeMs) / (3600 * 1000);
        // Avoid false broken alerts on quiet days; mark degraded past 24h and broken past 72h
        const state: HealthCheck['state'] =
          ageHours > 72 ? 'broken' : ageHours > 24 ? 'degraded' : 'ok';
        const lastIso = new Date(newest.mtimeMs).toISOString();
        health.push({
          id: 'connector:whatsapp-bridge',
          category: 'connector',
          name: 'WhatsApp Bridge',
          state,
          summary:
            ageHours < 1
              ? `Synced ${Math.round(ageHours * 60)}m ago`
              : `Last message synced ${ageHours.toFixed(1)}h ago`,
          detail: null,
          repairHint:
            state !== 'ok'
              ? 'Check your local WhatsApp bridge service and verify vault git sync.'
              : null,
          lastCheckedAt: now,
          lastSuccessAt: lastIso,
        });
        if (state === 'broken') {
          alertCards.push(
            makeBrokenAlertCard(config, {
              id: 'connector:whatsapp-bridge',
              title: 'WhatsApp bridge has not synced in over 72 hours',
              summary: `Last message synced ${ageHours.toFixed(1)}h ago`,
              body: `No WhatsApp log file updated since ${lastIso}. Verify the desktop bridge and vault sync.`,
              ask: 'Verify local WhatsApp bridge and vault sync',
              sender: 'WhatsApp Bridge',
              channel: 'Connector Monitor',
              checkedAt: now,
            })
          );
        }
      }
    }
  } catch {
    failedSourcePrefixes.push('health:connector:whatsapp-bridge');
  }

  // 5. Local Host resources (uptime, RAM, load)
  const memTotalGb = os.totalmem() / 1024 ** 3;
  const memUsedGb = (os.totalmem() - os.freemem()) / 1024 ** 3;
  const load1 = os.loadavg()[0];
  health.push({
    id: 'host:local-resources',
    category: 'host',
    name: `Host: ${hostName}`,
    state: memUsedGb / memTotalGb > 0.92 ? 'degraded' : 'ok',
    summary: `RAM ${memUsedGb.toFixed(1)}/${memTotalGb.toFixed(0)} GiB · Load ${load1.toFixed(2)} · Up ${(os.uptime() / 3600).toFixed(0)}h`,
    detail: null,
    repairHint: null,
    lastCheckedAt: now,
    lastSuccessAt: now,
  });

  return {
    health,
    subscriptions,
    alertCards,
    failedSourcePrefixes,
    preserveHealthPrefixes,
    preserveSubscriptions,
    verifiedLimitedSubIds,
    syntheticRunsOnlySubIds,
  };
}
