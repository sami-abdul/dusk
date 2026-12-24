import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  collectT3RuntimeRequests,
  computeQuestionsHash,
  normalizeRuntimeQuestions,
} from '../collectors/t3-runtime-requests.js';
import { loadConfig } from '../config.js';
import { createApp } from '../index.js';
import {
  getProviderCatalog,
  ProviderCatalogService,
  unwrapModelManifest,
} from '../services/provider-catalog.js';
import {
  parseMcpRpcResponse,
  T3McpClient,
  type T3McpHttpResponse,
  type T3McpTransport,
} from '../services/t3-mcp.js';
import type { RuntimeConfig } from '../types.js';

vi.mock('../collectors/health.js', () => ({
  collectHealthAndUsage: async () => ({ health: [], subscriptions: [], alertCards: [], failedSourcePrefixes: [] }),
  isActionableHealthIssue: () => false,
  isTrackerAuthError: () => false,
}));
vi.mock('../collectors/trackers.js', () => ({
  getTodayPkt: () => '2026-01-01',
  collectLinearTrackers: async () => ({ items: [], error: null }),
  collectPlaneTrackers: async () => ({ items: [], error: null }),
}));
vi.mock('../services/push.js', () => ({
  PushService: class {
    getPublicKey() {
      return null;
    }
    async notifyForCard() {
      return false;
    }
  },
  isValidPushEndpoint: () => true,
}));

const fixtureCli = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const file = name => path.join(__dirname, name);
const args = process.argv.slice(2);
if (args[0] === 'sql') {
  if (fs.existsSync(file('history-error'))) process.exit(2);
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file('projection.sqlite'), { readOnly: true });
  const rows = db.prepare(args.at(-1)).all();
  db.close();
  process.stdout.write(JSON.stringify(rows.slice(0, Number(args[args.indexOf('--max-rows') + 1]))));
  if (rows.length === 0) process.exitCode = 1;
} else {
  const input = args.at(-1) === '-' ? fs.readFileSync(0, 'utf8') : '';
  fs.appendFileSync(file('calls'), JSON.stringify({ args, input }) + '\\n');
  process.stdout.write(JSON.stringify({ threadId: 'new-thread', messageId: 'msg-echo' }));
}
`;

const LIVE_ANTIGRAVITY_MODELS = [
  {
    id: 'gemini-4-neon',
    label: 'Gemini Neon',
    options: [{ id: 'thought_level', values: ['low', 'medium', 'high', 'xhigh'], default: 'high' }],
  },
  {
    id: 'gemini-4-carbon',
    label: 'Gemini Carbon',
    options: [{ id: 'thought_level', values: ['low', 'medium', 'high'], default: 'high' }],
  },
  { id: 'gemini-helium', label: 'Gemini Helium' },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini Hydrogen',
    options: [{ id: 'thought_level', values: ['low', 'medium', 'high', 'xhigh'], default: 'high' }],
  },
  { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)' },
  { id: 'gemini-pro-orchestrator', label: 'Orchestrator (Carbon)' },
  {
    id: 'claude-opus-5-5',
    label: 'Claude Opus 5.5',
    options: [{ id: 'thought_level', values: ['low', 'medium', 'high'], default: 'medium' }],
  },
  {
    id: 'claude-sonnet-5-5',
    label: 'Claude Sonnet 5.5',
    options: [{ id: 'thought_level', values: ['low', 'medium', 'high'], default: 'medium' }],
  },
];

function createMockMcpTransport(handlers: {
  url?: string | null;
  requireBearer?: boolean;
  sse?: boolean;
  onToolCall: (
    name: string,
    args: Record<string, unknown>,
    callIndex: number
  ) => { ok: true; data: unknown } | { ok: false; error: string; httpStatus?: number };
}): {
  transport: T3McpTransport;
  toolCalls: { name: string; args: Record<string, unknown> }[];
  revokedSessions: string[];
  issuedCount: () => number;
} {
  const toolCalls: { name: string; args: Record<string, unknown> }[] = [];
  const revokedSessions: string[] = [];
  let issued = 0;
  let sessionCounter = 0;
  let activeSessionId: string | null = null;
  const expectedToken = 'synthetic-mcp-bearer-token';

  const makeResponse = (
    status: number,
    payload: unknown,
    extraHeaders: Record<string, string> = {}
  ): T3McpHttpResponse => {
    const jsonText = JSON.stringify(payload);
    if (handlers.sse && status === 200) {
      return {
        status,
        headers: { 'content-type': 'text/event-stream', ...extraHeaders },
        body: `event: message\ndata: ${jsonText}\n\n`,
      };
    }
    return {
      status,
      headers: { 'content-type': 'application/json', ...extraHeaders },
      body: jsonText,
    };
  };

  const transport: T3McpTransport = {
    async resolveMcpUrl() {
      return handlers.url === undefined ? 'http://127.0.0.1:41999/mcp' : handlers.url;
    },
    async issueSessionToken() {
      issued += 1;
      return {
        token: expectedToken,
        sessionId: `sess-synth-${issued}`,
        expiresAtMs: Date.now() + 3600_000,
      };
    },
    async revokeSession(_cfg, sessionId) {
      revokedSessions.push(sessionId);
    },
    async postJson(_url, headers, body) {
      if (handlers.requireBearer && headers.Authorization !== `Bearer ${expectedToken}`) {
        return makeResponse(401, { error: 'invalid_mcp_credential', message: 'Credential required' });
      }
      const rpc = JSON.parse(body) as {
        id?: number;
        method?: string;
        params?: { name?: string; arguments?: Record<string, unknown> };
      };
      if (rpc.method === 'initialize') {
        sessionCounter += 1;
        activeSessionId = `mcp-sess-${sessionCounter}`;
        return makeResponse(
          200,
          {
            jsonrpc: '2.0',
            id: rpc.id,
            result: { protocolVersion: '2025-06-18', capabilities: { tools: {} } },
          },
          { 'mcp-session-id': activeSessionId, 'mcp-protocol-version': '2025-06-18' }
        );
      }
      if (rpc.method === 'notifications/initialized') {
        return { status: 202, headers: {}, body: '' };
      }
      if (rpc.method === 'tools/call') {
        if (activeSessionId && headers['mcp-session-id'] !== activeSessionId) {
          return makeResponse(404, { error: 'session_not_found' });
        }
        const name = String(rpc.params?.name ?? '');
        const args = (rpc.params?.arguments ?? {}) as Record<string, unknown>;
        toolCalls.push({ name, args });
        const result = handlers.onToolCall(name, args, toolCalls.length);
        if (!result.ok) {
          if (result.httpStatus) {
            return makeResponse(result.httpStatus, { error: result.error });
          }
          return makeResponse(200, {
            jsonrpc: '2.0',
            id: rpc.id,
            result: { isError: true, content: [{ type: 'text', text: result.error }] },
          });
        }
        return makeResponse(200, {
          jsonrpc: '2.0',
          id: rpc.id,
          result: { content: [{ type: 'text', text: JSON.stringify(result.data) }] },
        });
      }
      return makeResponse(400, { error: 'unknown_method' });
    },
  };

  return { transport, toolCalls, revokedSessions, issuedCount: () => issued };
}

describe('Slice 4: Live T3 provider catalog & native pending user-input support', () => {
  const now = new Date().toISOString();
  const earlier = new Date(Date.now() - 60_000).toISOString();
  let dir: string;
  let config: RuntimeConfig;
  let projection: DatabaseSync;
  let server: Awaited<ReturnType<typeof createApp>> | undefined;

  const file = (name: string) => path.join(dir, name);
  const writeJson = (name: string, data: unknown) => {
    fs.writeFileSync(file(name), JSON.stringify(data));
  };

  function seedThread(id: string, title = 'Workspace Alpha', payload: Record<string, unknown> = {}) {
    projection
      .prepare(
        `INSERT OR REPLACE INTO orchestration_v2_projection_threads
         VALUES (?, 'project-alpha', ?, 'antigravity_primary', 'antigravity', ?, ?, NULL, NULL)`
      )
      .run(id, title, now, JSON.stringify({ createdBy: 'user', ...payload }));
  }

  function seedTurnItem(
    turnItemId: string,
    threadId: string,
    type: string,
    status: string,
    payload: Record<string, unknown>
  ) {
    projection
      .prepare('INSERT OR REPLACE INTO orchestration_v2_projection_turn_items VALUES (?, ?, ?, ?, ?, ?)')
      .run(turnItemId, threadId, type, status, earlier, JSON.stringify(payload));
  }

  beforeEach(() => {
    // T3 keeps its data in a folder named userdata under its home, the only layout the t3 command can
    // be pointed at. This test's folder is that home, so the command takes no extra flag.
    dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-slice4-')), 'userdata');
    fs.mkdirSync(dir);
    vi.stubEnv('T3CODE_HOME', path.dirname(dir));
    vi.stubEnv('COMMAND_INBOX_CONFIG', file('config.json'));
    writeJson('config.json', { t3EnvironmentId: 'env-test', t3DataDir: dir });
    fs.writeFileSync(file('t3.cjs'), fixtureCli, { mode: 0o700 });
    config = {
      ...loadConfig(),
      apiToken: null,
      t3EnvironmentId: 'env-test',
      t3DataDir: dir,
      t3HistoryBin: file('t3.cjs'),
      t3CliBin: file('t3.cjs'),
      vaultDir: dir,
      wattsonDir: dir,
      excludeThreadTitlePatterns: ['^Restricted Thread$'],
      metaThreadTitlePatterns: ['^Meta$'],
      workspaces: [
        {
          id: 'ws-alpha',
          label: 'Workspace Alpha',
          threadTitlePatterns: ['Workspace Alpha'],
          commsFilePatterns: [],
          trackerSources: [],
        },
      ],
    };
    projection = new DatabaseSync(file('projection.sqlite'));
    projection.exec(`
      CREATE TABLE orchestration_v2_projection_threads (
        thread_id TEXT PRIMARY KEY, project_id TEXT, title TEXT, provider_instance_id TEXT, default_provider TEXT,
        updated_at TEXT, payload_json TEXT, archived_at TEXT, deleted_at TEXT
      );
      CREATE TABLE orchestration_v2_projection_turn_items (
        turn_item_id TEXT PRIMARY KEY, thread_id TEXT, type TEXT, status TEXT, updated_at TEXT, payload_json TEXT
      );
      CREATE TABLE orchestration_v2_projection_messages (
        message_id TEXT, thread_id TEXT, role TEXT, created_at TEXT, payload_json TEXT
      );
      CREATE TABLE projection_projects (
        project_id TEXT, title TEXT, default_model_selection_json TEXT, deleted_at TEXT, archived_at TEXT
      );
      INSERT INTO projection_projects VALUES ('project-alpha', 'Workspace Alpha', NULL, NULL, NULL);
      CREATE TABLE orchestration_v2_projection_subagents (
        thread_id TEXT, subagent_id TEXT, payload_json TEXT, status TEXT, updated_at TEXT
      );
      CREATE TABLE orchestration_v2_projection_runs (provider_instance_id TEXT, provider TEXT, status TEXT, requested_at TEXT);
    `);
    seedThread('thread-native-1', 'Workspace Alpha');
    seedThread('thread-excluded-1', 'Restricted Thread');
  });

  afterEach(async () => {
    await server?.app.close();
    server = undefined;
    projection.close();
    fs.rmSync(path.dirname(dir), { recursive: true, force: true });
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  describe('T3McpClient & live orchestrator_capabilities catalog', () => {
    it('parses both JSON and SSE MCP responses and handles 401 bearer issuance + close revocation', async () => {
      const sseEnvelope = parseMcpRpcResponse(
        'event: message\ndata: {"jsonrpc":"2.0","id":7,"result":{"content":[{"type":"text","text":"{\\"ok\\":true}"}]}}\n\n',
        'text/event-stream',
        7
      );
      expect(sseEnvelope?.id).toBe(7);

      const mock = createMockMcpTransport({
        url: 'http://127.0.0.1:41999/mcp',
        requireBearer: true,
        sse: true,
        onToolCall: (name) => {
          expect(name).toBe('orchestrator_capabilities');
          return { ok: true, data: { providers: [] } };
        },
      });
      const client = new T3McpClient(config, mock.transport);
      const res = await client.callTool<{ providers: unknown[] }>('orchestrator_capabilities', {});
      expect(res).toEqual({ ok: true, data: { providers: [] } });
      expect(mock.issuedCount()).toBe(1);
      await client.close();
      expect(mock.revokedSessions).toEqual(['sess-synth-1']);
    });

    it('loads live 8 Antigravity models & thought_level options from orchestrator_capabilities and overrides stale model-manifest.json', async () => {
      writeJson('settings.json', {
        providerInstances: {
          antigravity_primary: {
            driver: 'antigravity',
            displayName: 'Antigravity Alpha',
            accentColor: '#1F7A8C',
            enabled: true,
          },
          antigravity_disabled: {
            driver: 'antigravity',
            displayName: 'Antigravity Off',
            enabled: false,
          },
          codex_primary: {
            driver: 'codex',
            displayName: 'Codex Primary',
            enabled: true,
          },
        },
      });
      // Stale manifest with outdated Antigravity models wrapped in { fetchedAtMs, manifest: ... }
      writeJson('model-manifest.json', {
        fetchedAtMs: 1700000000000,
        manifest: {
          currentModels: {
            antigravity: ['gemini-3.8-flash', 'gemini-4-argon'],
            codex: ['gpt-6.3-astra'],
          },
          providers: {
            antigravity: {
              defaults: { chat: 'gemini-3.8-flash' },
              models: [
                { slug: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', status: 'current' },
                { slug: 'gemini-4-argon', name: 'Gemini 4 Argon', status: 'current' },
              ],
            },
            codex: {
              models: [{ slug: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', status: 'current' }],
            },
          },
        },
      });

      const mock = createMockMcpTransport({
        onToolCall: (name) => {
          if (name === 'orchestrator_capabilities') {
            return {
              ok: true,
              data: {
                providers: [
                  {
                    providerInstanceId: 'antigravity_primary',
                    driverKind: 'antigravity',
                    displayName: 'Antigravity Alpha',
                    models: LIVE_ANTIGRAVITY_MODELS,
                    constraints: [],
                  },
                  {
                    providerInstanceId: 'antigravity_disabled',
                    driverKind: 'antigravity',
                    displayName: 'Antigravity Off',
                    models: [],
                    constraints: ['Provider instance is disabled.'],
                  },
                  {
                    providerInstanceId: 'codex_primary',
                    driverKind: 'codex',
                    displayName: 'Codex Primary',
                    models: [
                      {
                        id: 'gpt-6.3-astra',
                        options: [
                          {
                            id: 'reasoningEffort',
                            values: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'],
                            default: 'low',
                          },
                          { id: 'serviceTier', values: ['default', 'priority'], default: 'default' },
                        ],
                      },
                    ],
                    constraints: [],
                  },
                ],
              },
            };
          }
          return { ok: false, error: 'unexpected tool' };
        },
      });

      server = await createApp({
        dbPath: ':memory:',
        disableTimer: true,
        configOverride: config,
        uploadsDir: dir,
        mcpTransport: mock.transport,
        catalogTtlMs: 30_000,
      });

      // A new install asks T3 nothing until the operator finishes setup: no command runs and no session opens.
      expect((await server.app.inject({ method: 'GET', url: '/api/providers/catalog' })).statusCode).toBe(200);
      expect(mock.toolCalls).toEqual([]);
      expect(mock.issuedCount()).toBe(0);
      const version = (await server.app.inject({ method: 'GET', url: '/api/onboarding/state' })).json().state.version;
      const done = await server.app.inject({ method: 'POST', url: '/api/onboarding/complete', payload: { expectedVersion: version } });
      expect(done.statusCode).toBe(200);

      const res = await server.app.inject({ method: 'GET', url: '/api/providers/catalog' });
      expect(res.statusCode).toBe(200);
      const body = res.json() as {
        ok: boolean;
        providers: {
          providerInstanceId: string;
          enabled: boolean;
          models: { id: string; label: string; options: { id: string; defaultValue: string; values: { value: string; label: string }[] }[] }[];
        }[];
      };
      expect(body.ok).toBe(true);

      const ag = body.providers.find((p) => p.providerInstanceId === 'antigravity_primary');
      expect(ag).toBeDefined();
      expect(ag!.enabled).toBe(true);
      expect(ag!.models.map((m) => m.id)).toEqual([
        'gemini-4-neon',
        'gemini-4-carbon',
        'gemini-helium',
        'gemini-4-hydrogen',
        'gemini-pro-orchestrator-neon',
        'gemini-pro-orchestrator',
        'claude-opus-5-5',
        'claude-sonnet-5-5',
      ]);
      // Stale manifest models MUST NOT appear when live capabilities succeeded
      expect(ag!.models.map((m) => m.id)).not.toContain('gemini-3.8-flash');
      expect(ag!.models.map((m) => m.id)).not.toContain('gemini-4-argon');

      // Check per-model thought_level options including Extra label for xhigh and optionless models
      const neon = ag!.models.find((m) => m.id === 'gemini-4-neon')!;
      expect(neon.label).toBe('Gemini Neon');
      expect(neon.options).toEqual([
        {
          id: 'thought_level',
          label: 'Thinking Level',
          defaultValue: 'high',
          values: [
            { value: 'low', label: 'Low' },
            { value: 'medium', label: 'Medium' },
            { value: 'high', label: 'High' },
            { value: 'xhigh', label: 'Extra' },
          ],
        },
      ]);
      const carbon = ag!.models.find((m) => m.id === 'gemini-4-carbon')!;
      expect(carbon.options[0].values.map((v) => v.value)).toEqual(['low', 'medium', 'high']);
      const helium = ag!.models.find((m) => m.id === 'gemini-helium')!;
      expect(helium.options).toEqual([]);

      // Codex model label enriched from manifest while filtering out non-effort options like serviceTier
      const codex = body.providers.find((p) => p.providerInstanceId === 'codex_primary')!;
      expect(codex.models[0].label).toBe('GPT-6.3 Astra');
      expect(codex.models[0].options.map((o) => o.id)).toEqual(['reasoningEffort']);
      expect(codex.models[0].options[0].values.map((v) => v.value)).toContain('persistent');

      // Second GET within TTL uses cache without calling MCP again
      await server.app.inject({ method: 'GET', url: '/api/providers/catalog' });
      expect(mock.toolCalls).toHaveLength(1);

      // Live model validation accepts gemini-4-neon + thought_level=xhigh and rejects retired gemini-3.8-flash
      const okCfg = await server.app.inject({
        method: 'POST',
        url: '/api/threads/thread-native-1/configure',
        payload: {
          provider: 'antigravity_primary',
          model: 'gemini-4-neon',
          options: { thought_level: 'xhigh' },
          skipSync: true,
        },
      });
      expect(okCfg.statusCode).toBe(200);
      // Recent activity names the plan, the model and its effort as the plan list does.
      expect(server.store.listRecentAudit(1)[0]).toMatchObject({ summary: 'Model set for a thread', detail: 'Antigravity Alpha, Gemini Neon, Extra' });

      const retiredCfg = await server.app.inject({
        method: 'POST',
        url: '/api/threads/thread-native-1/configure',
        payload: {
          provider: 'antigravity_primary',
          model: 'gemini-3.8-flash',
          skipSync: true,
        },
      });
      expect(retiredCfg.statusCode).toBe(400);
    });

    it('unwraps { fetchedAtMs, manifest } fallback cleanly when t3 mcp url is unavailable and drops retired statuses', async () => {
      const wrapped = {
        fetchedAtMs: 1766000000000,
        manifest: {
          currentModels: {
            antigravity: ['gemini-4-neon', 'gemini-3.7-legacy'],
          },
          providers: {
            antigravity: {
              defaults: { chat: 'gemini-4-neon' },
              models: [
                { slug: 'gemini-4-neon', name: 'Gemini Neon', status: 'current' },
                { slug: 'gemini-3.7-legacy', name: 'Gemini Legacy', status: 'retired' },
              ],
            },
          },
        },
      };
      expect(unwrapModelManifest(wrapped)).toEqual(wrapped.manifest);

      writeJson('settings.json', {
        providerInstances: {
          antigravity_primary: { driver: 'antigravity', displayName: 'Slot Alpha', enabled: true },
        },
      });
      writeJson('model-manifest.json', wrapped);

      // Direct fallback read
      const syncCatalog = getProviderCatalog(config, { listSubscriptions: () => [] });
      expect(syncCatalog[0].models.map((m) => m.id)).toEqual(['gemini-4-neon']);

      // Live service falls back gracefully when MCP URL is unavailable
      const unavailableMock = createMockMcpTransport({
        url: null,
        onToolCall: () => ({ ok: false, error: 'should not be called' }),
      });
      const service = new ProviderCatalogService(config, new T3McpClient(config, unavailableMock.transport), 5_000);
      const res = await service.getCatalog({ listSubscriptions: () => [] });
      expect(res.source).toBe('fallback');
      expect(res.providers[0].models.map((m) => [m.id, m.label])).toEqual([['gemini-4-neon', 'Gemini Neon']]);
      expect(unavailableMock.toolCalls).toHaveLength(0);
    });
  });

  describe('POST /api/threads/:threadId/requests/:requestId/respond', () => {
    const sampleQuestions = [
      {
        id: 'env_choice',
        header: 'Deploy target',
        question: 'Which environment should receive this build?',
        multiSelect: false,
        options: [
          { label: 'Staging', description: 'Deploy to staging first' },
          { label: 'Production', description: 'Promote directly to prod' },
        ],
      },
    ];
    const sampleHash = computeQuestionsHash(normalizeRuntimeQuestions(sampleQuestions));

    it('collects payload $.requestId and questionsHash, submits via t3_pending_request, and closes only when T3 marks it resolved', async () => {
      const requestId = 'runtime-req:abc%3A123';
      seedTurnItem('turn-item:ti-1', 'thread-native-1', 'user_input_request', 'pending', {
        requestId,
        questions: sampleQuestions,
      });

      const collected = await collectT3RuntimeRequests(config);
      expect(collected.error).toBeNull();
      expect(collected.cards).toHaveLength(1);
      expect(collected.cards[0].metadata.t3RuntimeRequest).toMatchObject({
        turnItemId: 'turn-item:ti-1',
        requestId,
        type: 'user_input_request',
        questionsHash: sampleHash,
      });

      let stillPendingInT3 = true;
      const mock = createMockMcpTransport({
        onToolCall: (name, args) => {
          expect(name).toBe('t3_pending_request');
          if (args.action === 'read') {
            return { ok: true, data: { requestId, type: 'user_input_request', questions: sampleQuestions } };
          }
          if (args.action === 'respond') {
            return { ok: true, data: { ok: true } };
          }
          if (args.action === 'list') {
            return { ok: true, data: { requestIds: stillPendingInT3 ? [requestId] : [] } };
          }
          return { ok: false, error: 'unexpected action' };
        },
      });

      server = await createApp({
        dbPath: ':memory:',
        disableTimer: true,
        configOverride: config,
        uploadsDir: dir,
        mcpTransport: mock.transport,
      });
      const initialSnap = await server.sync.syncNow(false);
      const card = initialSnap.cards.find((c) => c.fingerprint === 't3-request:turn-item:ti-1')!;
      expect(card.status).toBe('open');

      const encodedReq = encodeURIComponent(requestId);
      // 1. Submit while T3 still reports requestId pending -> card MUST stay open!
      const firstResp = await server.app.inject({
        method: 'POST',
        url: `/api/threads/thread-native-1/requests/${encodedReq}/respond`,
        payload: {
          answers: { env_choice: 'Staging' },
          expectedQuestionsHash: sampleHash,
          clientRequestId: 'req-id-1',
        },
      });
      expect(firstResp.statusCode).toBe(200);
      expect(firstResp.json()).toMatchObject({ ok: true, resolved: false, stillPending: true });
      expect(server.store.getCardById(card.id)?.status).toBe('open');
      expect(mock.toolCalls.map((c) => c.args.action)).toEqual(['read', 'respond', 'list']);
      expect(mock.toolCalls[1].args).toEqual({
        action: 'respond',
        threadId: 'thread-native-1',
        requestId,
        answers: { env_choice: 'Staging' },
      });

      // 2. Duplicate clientRequestId is rejected with 409 without dispatching again
      const dupResp = await server.app.inject({
        method: 'POST',
        url: `/api/threads/thread-native-1/requests/${encodedReq}/respond`,
        payload: {
          answers: { env_choice: 'Staging' },
          expectedQuestionsHash: sampleHash,
          clientRequestId: 'req-id-1',
        },
      });
      expect(dupResp.statusCode).toBe(409);
      expect(mock.toolCalls).toHaveLength(3);

      // 3. Once T3 marks it resolved (absent from list), card closes cleanly
      stillPendingInT3 = false;
      const secondResp = await server.app.inject({
        method: 'POST',
        url: `/api/threads/thread-native-1/requests/${encodedReq}/respond`,
        payload: {
          answers: { env_choice: 'Staging' },
          expectedQuestionsHash: sampleHash,
          clientRequestId: 'req-id-2',
        },
      });
      expect(secondResp.statusCode).toBe(200);
      expect(secondResp.json()).toMatchObject({ ok: true, resolved: true, stillPending: false });
      expect(server.store.getCardById(card.id)).toMatchObject({
        status: 'done',
        resolutionNote: 't3_request_completed',
      });
      expect(server.store.listRecentAudit().map(({ targetId, summary, detail }) => [targetId, summary, detail])).toEqual([
        [card.id, `Answered: ${card.title}`, null],
        [card.id, `Answered: ${card.title}`, 'T3 still shows the question.'],
      ]);
    });

    async function pendingFixture(onToolCall: Parameters<typeof createMockMcpTransport>[0]['onToolCall']) {
      seedTurnItem('turn-test', 'thread-native-1', 'user_input_request', 'pending', {
        requestId: 'request-test', questions: sampleQuestions,
      });
      const mock = createMockMcpTransport({ onToolCall });
      const start = () => createApp({
        dbPath: file('pending.sqlite'), disableTimer: true, configOverride: config, uploadsDir: dir, mcpTransport: mock.transport,
      });
      server = await start();
      const restart = async () => {
        await server!.app.close();
        server = await start();
      };
      const snapshot = await server.sync.syncNow(false);
      const card = snapshot.cards.find((c) => c.fingerprint === 't3-request:turn-test')!;
      const post = (clientRequestId?: string, expectedQuestionsHash = sampleHash) => server!.app.inject({
        method: 'POST', url: '/api/threads/thread-native-1/requests/request-test/respond',
        payload: { answers: { env_choice: 'Staging' }, expectedQuestionsHash, clientRequestId },
      });
      return { card, post, restart, store: server.store, toolCalls: mock.toolCalls };
    }

    it('requires the exact requestId on read even with identical questions', async () => {
      const ids = [undefined, 'other'];
      const { post, toolCalls, card, store } = await pendingFixture(() => ({
        ok: true, data: { request: { requestId: ids.shift(), questions: sampleQuestions } },
      }));
      expect((await post()).statusCode).toBe(409);
      expect((await post()).statusCode).toBe(409);
      expect(toolCalls.map((c) => c.args.action)).toEqual(['read', 'read']);
      expect(store.getCardById(card.id)?.status).toBe('open');
    });

    it('checks every explicit read threadId before reserving an answer or closing the card', async () => {
      const wrong = { threadId: 'thread-other' };
      const right = { threadId: 'thread-native-1' };
      const conflicts = [
        wrong, { request: wrong }, { payload: wrong }, { data: wrong },
        { ...right, request: { payload: { data: wrong } } }, { ...wrong, request: right },
      ];
      let envelope: object = {};
      const { post, toolCalls, card, store } = await pendingFixture((_, args) => ({
        ok: true, data: args.action === 'read'
          ? { requestId: args.requestId, questions: sampleQuestions, ...envelope }
          : args.action === 'respond' ? { responded: true } : { requestIds: [] },
      }));
      for (envelope of conflicts) {
        const response = await post('same-answer');
        expect(response.statusCode).toBe(409);
        expect(response.json()).toMatchObject({ staleQuestions: true, error: expect.stringMatching(/different thread/i) });
        expect(store.getCardById(card.id)?.status).toBe('open');
      }
      expect(toolCalls.map((c) => c.args.action)).toEqual(conflicts.map(() => 'read'));
      envelope = { ...right, request: right };
      expect((await post('same-answer')).json()).toMatchObject({ resolved: true });
      expect(toolCalls.slice(-3).map((c) => c.args.action)).toEqual(['read', 'respond', 'list']);
    });

    it.each([{ ok: false }, { responded: false }, { isError: true }, { error: 'Request already closed' }, {}])(
      'rejects a negative or empty tool acknowledgement %j before listing or closing', async (response) => {
        const { post, toolCalls, store, card } = await pendingFixture((_, args) => ({
          ok: true, data: args.action === 'read' ? { requestId: args.requestId, questions: sampleQuestions } : response,
        }));
        expect((await post('client')).statusCode).toBe(502);
        expect(toolCalls.map((c) => c.args.action)).toEqual(['read', 'respond']);
        expect(store.getCardById(card.id)?.status).toBe('open');
      }
    );

    it('keeps a replacement question open when an older answer completes under the same ID', async () => {
      const next = [{ ...sampleQuestions[0], question: 'Choose a new target' }];
      const nextHash = computeQuestionsHash(normalizeRuntimeQuestions(next));
      let replaced = false;
      const { post, store, card } = await pendingFixture((_, args) => {
        if (args.action === 'read') return {
          ok: true, data: { requestId: args.requestId, questions: replaced ? next : sampleQuestions },
        };
        if (args.action === 'respond' && !replaced) {
          replaced = true;
          store.updateCardMetadata(card.id, {
            ...card.metadata,
            t3RuntimeRequest: { ...card.metadata.t3RuntimeRequest as object, questions: next, questionsHash: nextHash },
          });
        }
        return { ok: true, data: args.action === 'respond' ? { responded: true } : { requestIds: [] } };
      });
      const first = await post('same-token');
      expect(first.json()).toMatchObject({ resolved: false, stillPending: true });
      expect(store.getCardById(card.id)?.status).toBe('open');
      seedTurnItem('turn-test', 'thread-native-1', 'user_input_request', 'pending', {
        requestId: 'request-test', questions: next,
      });
      expect((await post('same-token', nextHash)).json().resolved).toBe(true);
      expect(store.getCardById(card.id)?.status).toBe('done');
    });

    it.each(['503', 'timeout'])('does not replay an answer after a post-dispatch %s', async (failure) => {
      const { post, restart, toolCalls, store, card } = await pendingFixture((_, args) => {
        if (args.action === 'read') return { ok: true, data: { requestId: args.requestId, questions: sampleQuestions } };
        if (failure === 'timeout') throw new Error('Connection timed out');
        return { ok: false, error: 'Connection dropped', httpStatus: 503 };
      });
      const first = await post('client');
      expect(first.statusCode).toBe(503);
      expect(first.json().dispatchFailedBeforeDelivery).not.toBe(true);
      expect((await post('client')).statusCode).toBe(409);
      expect(store.getCardById(card.id)?.status).toBe('open');
      // Ordinary draft receipt churn must not evict an unanswered delivery check.
      const otherKeys = Array.from({ length: 4100 }, (_, i) => `other-draft-${i}`);
      expect(store.recordT3ConfirmReceipts(otherKeys, 'uncertain')).toBe(true);
      await restart();
      for (const id of ['client', 'new-token', undefined]) expect((await post(id)).statusCode).toBe(409);
      expect(toolCalls.map((c) => c.args.action)).toEqual(['read', 'respond']);
    });

    it('fails before dispatch if the answer reservation cannot be read or saved', async () => {
      const { post, toolCalls, store } = await pendingFixture((_, args) => ({
        ok: true, data: { requestId: args.requestId, questions: sampleQuestions },
      }));
      vi.spyOn(store, 'getT3ConfirmReceiptInfo').mockImplementationOnce(() => { throw new Error('Offline'); });
      expect((await post()).statusCode).toBe(503);
      vi.spyOn(store, 'recordT3ConfirmReceipts').mockReturnValueOnce(false);
      expect((await post()).statusCode).toBe(503);
      expect(toolCalls.map((c) => c.args.action)).toEqual(['read']);
    });

    it('rejects stale expectedQuestionsHash with 409 Conflict and never submits answers to replaced questions', async () => {
      const requestId = 'runtime-req-stale-1';
      const replacedQuestions = [
        {
          id: 'env_choice',
          header: 'Deploy target',
          question: 'Confirm irreversible production wipe?',
          multiSelect: false,
          options: [{ label: 'Yes', description: 'Wipe database' }],
        },
      ];
      seedTurnItem('turn-item-stale', 'thread-native-1', 'user_input_request', 'pending', {
        requestId,
        questions: sampleQuestions,
      });

      const mock = createMockMcpTransport({
        onToolCall: (_name, args) => {
          if (args.action === 'read') {
            return { ok: true, data: { requestId, questions: replacedQuestions } };
          }
          return { ok: true, data: { ok: true } };
        },
      });

      server = await createApp({
        dbPath: ':memory:',
        disableTimer: true,
        configOverride: config,
        uploadsDir: dir,
        mcpTransport: mock.transport,
      });
      await server.sync.syncNow(false);

      const res = await server.app.inject({
        method: 'POST',
        url: `/api/threads/thread-native-1/requests/${encodeURIComponent(requestId)}/respond`,
        payload: {
          answers: { env_choice: 'Staging' },
          expectedQuestionsHash: sampleHash,
        },
      });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ staleQuestions: true });
      // Must ONLY have called `read`, NEVER `respond`!
      expect(mock.toolCalls.map((c) => c.args.action)).toEqual(['read']);
    });

    it('blocks approval_request and secret_request with Open in T3 guidance and never invokes t3_pending_request respond', async () => {
      seedTurnItem('ti-approval', 'thread-native-1', 'approval_request', 'waiting', {
        requestId: 'runtime-approval-1',
        prompt: 'Allow running database migration?',
        requestKind: 'command',
      });
      seedTurnItem('ti-secret', 'thread-native-1', 'secret_request', 'waiting', {
        label: 'Cloud SSO login',
        reason: 'Complete sign-in in T3',
      });

      const mock = createMockMcpTransport({
        onToolCall: () => ({ ok: false, error: 'MCP must not be called for approvals or secrets' }),
      });

      server = await createApp({
        dbPath: ':memory:',
        disableTimer: true,
        configOverride: config,
        uploadsDir: dir,
        mcpTransport: mock.transport,
      });
      await server.sync.syncNow(false);

      const approvalRes = await server.app.inject({
        method: 'POST',
        url: '/api/threads/thread-native-1/requests/runtime-approval-1/respond',
        payload: {
          answers: { approve: 'yes' },
          expectedQuestionsHash: sampleHash,
        },
      });
      expect(approvalRes.statusCode).toBe(400);
      expect(approvalRes.json()).toMatchObject({
        requiresT3Action: true,
        requestType: 'approval_request',
        threadLink: 't3-thread://v2/env-test/thread-native-1',
      });

      const secretRes = await server.app.inject({
        method: 'POST',
        url: '/api/threads/thread-native-1/requests/ti-secret/respond',
        payload: {
          answers: { token: 'synthetic-value' },
          expectedQuestionsHash: sampleHash,
        },
      });
      expect(secretRes.statusCode).toBe(400);
      expect(secretRes.json()).toMatchObject({
        requiresT3Action: true,
        requestType: 'secret_request',
        threadLink: 't3-thread://v2/env-test/thread-native-1',
      });

      expect(mock.toolCalls).toHaveLength(0);
    });

    it('enforces checkThreadExclusionStatus: 403 for excluded threads and 503 during T3 history outages', async () => {
      const mock = createMockMcpTransport({
        onToolCall: () => ({ ok: false, error: 'MCP must not be called when policy blocks' }),
      });
      server = await createApp({
        dbPath: ':memory:',
        disableTimer: true,
        configOverride: config,
        uploadsDir: dir,
        mcpTransport: mock.transport,
      });

      const excludedRes = await server.app.inject({
        method: 'POST',
        url: '/api/threads/thread-excluded-1/requests/req-1/respond',
        payload: {
          answers: { q1: 'A' },
          expectedQuestionsHash: sampleHash,
        },
      });
      expect(excludedRes.statusCode).toBe(403);

      // Simulate T3 history outage -> MUST return 503 (never 403 or blind submit)
      fs.writeFileSync(file('history-error'), '');
      const outageRes = await server.app.inject({
        method: 'POST',
        url: '/api/threads/thread-native-1/requests/req-1/respond',
        payload: {
          answers: { q1: 'A' },
          expectedQuestionsHash: sampleHash,
        },
      });
      expect(outageRes.statusCode).toBe(503);
      expect(outageRes.json()).toMatchObject({ dispatchFailedBeforeDelivery: true });
      expect(mock.toolCalls).toHaveLength(0);
    });
  });
});
