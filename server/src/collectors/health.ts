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
}

const EXCLUDED_VAULT_SOURCES = new Set(['granola', 'trello', 'slack', 'linear']);

function readLastLineTail(filePath: string, maxBytes = 65536): string | null {
  let fd: number | null = null;
  try {
    const stat = fs.statSync(filePath);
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
  } catch {
    return null;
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
        defaultAction: 'wait',
        reversible: false,
        deadlinePkt: null,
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

  // 1. Fleet health (host units, timers, t3 tasks, updater)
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
          state: 'broken',
          summary: staleSummary,
          detail: null,
          repairHint: `Check systemctl --user status fleet-health timer on ${hostName}.`,
          lastCheckedAt: now,
          lastSuccessAt: checkedAt,
        });
        alertCards.push(
          makeBrokenAlertCard(config, {
            id: 'wattson:stale',
            title: `Fleet health monitor is stale on ${hostName}`,
            summary: staleSummary,
            body: `${staleSummary}\n\nVerify the fleet-health timer so host and subscription alerts stay current.`,
            ask: `Check why fleet-health stopped updating on ${hostName}`,
            sender: 'Fleet Health',
            channel: 'Out-of-Band Monitor',
            checkedAt: now,
            score: 114,
          })
        );
      }
      for (const chk of data.checks ?? []) {
        const mappedState: HealthCheck['state'] =
          chk.state === 'ok'
            ? 'ok'
            : chk.state === 'broken'
              ? 'broken'
              : chk.state === 'note' || chk.state === 'warn'
                ? 'degraded'
                : 'unknown';
        const category: HealthCheck['category'] = chk.name.startsWith('t3.')
          ? 't3'
          : chk.name.includes('updater') || chk.name.includes('git')
            ? 'connector'
            : 'host';
        const checkId = `wattson:${chk.name}`;
        health.push({
          id: checkId,
          category,
          name: `Host: ${chk.name}`,
          state: mappedState,
          summary: chk.line,
          detail: chk.items && chk.items.length > 0 ? chk.items.join(', ') : null,
          repairHint:
            chk.name === 't3.accounts'
              ? 'Re-sign the affected subscription slot or reassign scheduled tasks to a healthy account.'
              : chk.name === 'units'
                ? `Inspect failed systemd user units on ${hostName} with systemctl --user --failed.`
                : chk.name === 'routing'
                  ? 'Review routing conditions and quota slots under Health & Subscriptions.'
                  : null,
          lastCheckedAt: checkedAt,
          lastSuccessAt: mappedState === 'ok' ? checkedAt : null,
        });

        if (mappedState === 'broken') {
          const title =
            chk.name === 't3.accounts'
              ? 'Subscription account cannot serve scheduled T3 tasks'
              : chk.name === 'units'
                ? `Systemd user units failed on ${hostName}`
                : chk.name === 'routing'
                  ? 'Subscription routing condition needs attention'
                  : `Host health check broken: ${chk.name}`;
          const ask =
            chk.name === 't3.accounts'
              ? 'Renew or reassign tasks running on the blocked subscription slot'
              : chk.name === 'units'
                ? `Inspect and restart failed user units on ${hostName}`
                : `Inspect ${chk.name} in Health & Subscriptions`;
          alertCards.push(
            makeBrokenAlertCard(config, {
              id: checkId,
              title,
              summary: chk.line,
              body: `Detected out-of-band by fleet-health at ${checkedAt}.\n\n${chk.line}\n\nOpen Health & Subscriptions to inspect and resolve.`,
              ask,
              sender: 'Fleet Health',
              channel: 'Out-of-Band Monitor',
              checkedAt,
              score: chk.name === 't3.accounts' ? 115 : 110,
            })
          );
        }
      }
    }
  } catch (err) {
    failedSourcePrefixes.push('health:wattson:');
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

  // 2. t3-watch status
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
        ? 'broken'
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
          state === 'broken'
            ? 'Restart t3-watch.service with systemctl --user restart t3-watch.service'
            : failingCount > 0
              ? 'Open t3-watch page to inspect failing external checks.'
              : null,
        lastCheckedAt: now,
        lastSuccessAt: state === 'ok' ? now : null,
      });
      if (state === 'broken') {
        alertCards.push(
          makeBrokenAlertCard(config, {
            id: 'watch:t3-watch',
            title: 'Out-of-band t3-watch monitor is down',
            summary: line || 't3-watch is not running',
            body: `t3-watch status reported: "${line || 'not running'}".`,
            ask: 'Inspect and restart t3-watch.service',
            sender: 't3-watch Monitor',
            channel: 'Out-of-Band Monitor',
            checkedAt: now,
          })
        );
      }
    }
  } catch (err) {
    const errMsg = (err as Error).message;
    health.push({
      id: 'watch:t3-watch',
      category: 'watch',
      name: 't3-watch Monitor',
      state: 'broken',
      summary: `t3-watch status failed: ${errMsg}`,
      detail: null,
      repairHint: 'Check systemctl --user status t3-watch.service',
      lastCheckedAt: now,
      lastSuccessAt: null,
    });
    alertCards.push(
      makeBrokenAlertCard(config, {
        id: 'watch:t3-watch',
        title: 'Out-of-band t3-watch monitor failed health probe',
        summary: errMsg,
        body: `t3-watch probe failed at ${now}: ${errMsg}`,
        ask: 'Check systemctl --user status t3-watch.service',
        sender: 't3-watch Monitor',
        channel: 'Out-of-Band Monitor',
        checkedAt: now,
      })
    );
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

      for (const [key, val] of Object.entries(raw.sources ?? {})) {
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
        const id = `vault-connector:${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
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
    }
  } catch (err) {
    failedSourcePrefixes.push('health:vault-connector:');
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

  // 6. Subscriptions & Usage (tail-read readings.jsonl + routing.json)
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

  try {
    const lastLine = readLastLineTail(readingsPath);
    if (lastLine) {
      const parsed = JSON.parse(lastLine) as WattsonUsageLine;
      const updatedAt = parsed.at ?? now;
      for (const acc of parsed.accounts ?? []) {
        seenProviders.add(acc.provider_id);
        const stats = providerRuns24h.get(acc.provider_id) ?? { runs: 0, failed: 0 };
        const state: SubscriptionStatus['state'] = acc.can_serve
          ? 'can_serve'
          : acc.state.includes('signed') || acc.state.includes('auth')
            ? 'signed_out'
            : 'limited';
        const orderIdx = orderList.indexOf(acc.name);
        subscriptions.push({
          id: `sub_${acc.name}`,
          name: acc.name,
          provider: acc.provider,
          providerId: acc.provider_id,
          state,
          canServe: Boolean(acc.can_serve),
          fiveHourPct: acc.five_hour,
          sevenDayPct: acc.seven_day,
          fiveHourResetsAt: acc.five_hour_resets,
          sevenDayResetsAt: acc.seven_day_resets,
          runs24h: stats.runs,
          failedRuns24h: stats.failed,
          routingOrder: orderIdx >= 0 ? orderIdx + 1 : null,
          isLastResort: lastResort.has(acc.name),
          updatedAt,
        });
      }
    }
  } catch (err) {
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
    subscriptions.push({
      id: `sub_${providerId}`,
      name: providerId.replace(/^antigravity_/, 'antigravity:'),
      provider,
      providerId,
      state: 'can_serve',
      canServe: true,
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

  return { health, subscriptions, alertCards, failedSourcePrefixes };
}
