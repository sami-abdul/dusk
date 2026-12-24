import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { answerFor, askerStillIn, SIGNED_OUT } from '../access/asker.js';
import { configureT3Thread, dispatchToT3Thread, settleT3Thread, startT3Thread } from '../actions/t3-dispatch.js';
import { mutateLinearIssue, mutatePlaneIssue } from '../collectors/trackers.js';
import { loadConfig } from '../config.js';
import { T3McpClient } from '../services/t3-mcp.js';

let dir = '';
/** Whether the browser that asked is let in. */
let isIn = true;
const signOut = () => { isIn = false; };
const forBrowser = <T>(run: () => Promise<T>) =>
  new Promise<T>((resolve, reject) => answerFor(() => isIn, () => void run().then(resolve, reject)));

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asker-'));
  isIn = true;
});
afterEach(() => {
  vi.unstubAllGlobals();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('Whatever is sent for a browser asks again right before whether it is still let in', () => {
  it('carries the question through everything the answer waits for, and goes on where nobody asked', async () => {
    const seen = forBrowser(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return askerStillIn();
    });
    signOut();
    expect(await seen).toBe(false);
    expect(askerStillIn()).toBe(true);
  });

  it('runs no `t3` command', async () => {
    const [cli, ran] = [path.join(dir, 't3'), path.join(dir, 'ran')];
    fs.writeFileSync(cli, `#!/bin/sh\n[ "$2" = configure ] || cat > /dev/null\necho "$2" >> '${ran}'; echo '{"threadId":"thread-new-1"}'\n`, { mode: 0o700 });
    const config = { ...loadConfig(), t3CliBin: cli, t3DataDir: path.join(dir, 'userdata'), t3BoundEnvironmentId: undefined };
    const all = async () => [
      await dispatchToT3Thread(config, 'thread-1', 'Yes'),
      await startT3Thread(config, { projectId: 'project-1', message: 'Begin' }),
      await configureT3Thread(config, 'thread-1', 'claudeAgent', 'model-1'),
    ];
    for (const result of await forBrowser(all)) expect(result.ok).toBe(true);
    expect(fs.readFileSync(ran, 'utf8')).toBe('send\nstart\nconfigure\n');
    signOut();
    const [send, begin, configure] = await forBrowser(all);
    // Another way is not tried then, and the same answer can come from somebody else.
    expect(send).toMatchObject({ ok: false, stderr: SIGNED_OUT, failedBeforeDelivery: true, refused: true });
    expect(begin).toMatchObject({ ok: false, stderr: SIGNED_OUT, failedBeforeDelivery: true });
    expect(configure).toMatchObject({ ok: false, stderr: SIGNED_OUT });
    expect(fs.readFileSync(ran, 'utf8')).toBe('send\nstart\nconfigure\n');
  });

  it('answers no question and settles no thread through T3\'s tools, and still reads', async () => {
    const called: string[] = [];
    const client = () => new T3McpClient({ t3CliBin: 't3', t3DataDir: path.join(dir, 'userdata') }, {
      resolveMcpUrl: async () => 'https://t3.example.test/mcp',
      // The last wait before the call.
      issueSessionToken: async () => { signOut(); return { token: 'token-1' }; },
      postJson: async (_url, _headers, text) => {
        const { id, method, params } = JSON.parse(text);
        if (method === 'tools/call') called.push(params.arguments.action);
        return { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id, result: { ok: true } }) };
      },
    });
    const ask = { threadId: 'thread-1', requestId: 'request-1' };
    expect(await forBrowser(() => client().callTool('t3_pending_request', { ...ask, action: 'read' }))).toMatchObject({ ok: true });
    isIn = true;
    expect(await forBrowser(() => client().callTool('t3_pending_request', { ...ask, action: 'respond', answers: { q: 'Yes' } })))
      .toEqual({ ok: false, error: SIGNED_OUT, rejected: true });
    isIn = true;
    expect(await forBrowser(() => settleT3Thread(client(), 'thread-1'))).toMatchObject({ ok: false });
    expect(called).toEqual(['read']);
  });

  it('changes nothing in a tracker', async () => {
    const keys = { linearEnvFile: path.join(dir, 'linear.env'), planeEnvFile: path.join(dir, 'plane.env') };
    fs.writeFileSync(keys.linearEnvFile, 'LINEAR_API_KEY=made-up\n');
    fs.writeFileSync(keys.planeEnvFile, 'PLANE_API_KEY=made-up\n');
    const config = {
      ...loadConfig(), ...keys, linearEnvVar: 'LINEAR_API_KEY', planeBaseUrl: 'https://plane.example.test', planeWorkspaceSlug: 'studio',
    };
    // Both look a state up first, and the browser is signed out while they do.
    const http = vi.fn(async (_url: string, _init?: RequestInit) => {
      signOut();
      return Response.json({
        data: { issue: { team: { states: { nodes: [{ id: 'done', type: 'completed' }] } } } }, results: [{ id: 'done', group: 'completed' }],
      });
    });
    vi.stubGlobal('fetch', http);
    expect(await forBrowser(() => mutateLinearIssue(config, 'linear:1', { close: true }))).toEqual({ ok: false, detail: SIGNED_OUT });
    isIn = true;
    expect(await forBrowser(() => mutatePlaneIssue(config, 'plane:project:1', { close: true }))).toEqual({ ok: false, detail: SIGNED_OUT });
    expect(http).toHaveBeenCalledTimes(2);
  });
});
