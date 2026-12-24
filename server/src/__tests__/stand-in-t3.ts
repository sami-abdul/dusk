import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect, createServer as createTcpServer, type AddressInfo, type Socket } from 'node:net';
import path from 'node:path';
import { vi } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import * as address from '../t3-host/address.js';
import type { ShellThread } from '../t3-host/types.js';

/*
 * A stand-in for T3's server and its `t3` command. What it allows, refuses and answers is what T3
 * 0.1.17 and 0.1.18 were seen to do on two linked machines:
 * - A pairing code works once. A wrong, spent or old one gets the same 401.
 * - A session may do what was asked for as far as the code allows. What the code lacks is left out
 *   without a word, and T3 still answers 200.
 * - A code T3 makes for a linked machine allows at most what the asking session may do.
 * - A session's token says in plain sight which session it is. No session may end itself over T3's
 *   interface, and T3 has no way to end one on a linked machine.
 * - The `t3` command makes codes and sessions in T3's own data, so the server knows them at once. It
 *   ends any session of its own T3, also while that T3 is closed.
 */

export const date = '2026-01-01T00:00:00.000Z';
export const ask = { id: 'ask-id', role: 'assistant' as const, updatedAt: date, text: 'NEEDS YOU\nNeeds operator: Pick a colour\nDefault: wait' };
export const row: ShellThread = { id: 'same-thread', title: 'Build a layout', status: 'completed', providerInstanceId: 'provider',
  modelSelection: { model: 'model-1' }, updatedAt: date, latestVisibleMessage: ask, createdBy: 'user' };
export const catalog = { instanceId: 'provider', driver: 'test', enabled: true, status: 'ready', models: [{ slug: 'model-1', name: 'First' }] };

export interface Session { token: string; scopes: string[]; expiresAt: number; sessionId: string }
export const session = (scopes = ['orchestration:read', 'orchestration:operate']): Session => {
  const sessionId = randomUUID(), expiresAt = Date.now() + 60_000;
  const claims = { v: 1, kind: 'session', sid: sessionId, sub: 'one-time-token', scopes, method: 'bearer-access-token', iat: Date.now(), exp: expiresAt };
  return { token: Buffer.from(JSON.stringify(claims)).toString('base64url') + '.' + randomUUID(), scopes, expiresAt, sessionId };
};

/** What a pairing code made in T3 allows. */
export const T3_SCOPES = ['orchestration:read', 'orchestration:operate', 'terminal:operate', 'relay:read', 'access:read', 'access:write', 'relay:write'];

/** What a stand-in asks of the one it links to. */
interface Peer { id: string; state: { label: string }; up(): boolean; makeCode(scopes?: string[]): string }

/** A machine a T3 links to, as `peerLinks.list` and `t3 environment list` report it. */
export interface Link {
  environmentId: string;
  label: string;
  status: string;
  access?: string;
  urls: string[];
  /** The stand-in that machine is, which T3 asks for a pairing code. Without one, nothing answers there. */
  peer?: Peer;
  /** Why that machine gives no code although it answers: its T3 is too old, says no, or cannot be reached from this T3. */
  refuses?: 'version' | 'refused' | 'unreachable';
  [field: string]: unknown;
}

const wire = ({ peer: _peer, refuses: _refuses, ...link }: Link) => link;
const failure = (reason: string) => ({ _tag: 'Failure', cause: [{ _tag: 'Fail', error: { _tag: 'PeerLinkError', reason, message: 'refused' } }] });
const NOT_ALLOWED = { _tag: 'Failure', cause: [{ _tag: 'Fail', error: { _tag: 'EnvironmentAuthorizationError' } }] };

export type StandIn = Awaited<ReturnType<typeof standInT3>>;

export async function standInT3(id: string, cleanup: (() => void | Promise<void>)[]) {
  /** Every code and session this T3 knows, and each secret it ever gave out. */
  const codes = new Map<string, string[]>();
  const sessions = [session()];
  const secrets: string[] = [sessions[0].token];
  const tickets = new Map<string, Session>();
  let links: Link[] = [];
  /** T3's data, where the `t3` command leaves its codes and sessions. Set once the command is installed. */
  let data: string | null = null;
  let up = true;
  const saveLinks = () => { if (data) writeFileSync(path.join(data, 'links'), JSON.stringify(links.map(wire)) + '\n'); };

  const state = { lastMessage: ask, messages: null as object[] | null, reads: 0, reject: false, sockets: 0, acks: 0,
    pings: 0, answerHeartbeat: true, sent: [] as Record<string, unknown>[],
    /** What a full read says about the thread and its runs, when a test sets them. */
    thread: null as object | null, runs: [] as object[],
    /** Fields the thread list's first snapshot sets on the thread, when a test sets them. */
    shell: null as object | null,
    /** Runs while T3 answers a full read, before the answer goes out. */
    beforeRead: null as (() => void) | null,
    /** What the descriptor advertises, when a test sets it. */
    capabilities: null as Record<string, unknown> | null,
    /** The name the descriptor gives this T3. */
    label: id,
    /** How long the thread list's first snapshot waits before it goes out. */
    shellDelayMs: 0,
    /** Ends each new connection at once and answers everything else, as behind a proxy that passes no sockets. */
    hangsUp: false,
    /** The machines this T3 links to. */
    get links() { return links; },
    set links(value: Link[]) { links = value; saveLinks(); },
    /** Linking machines is turned off in this T3. */
    linksOff: false,
    /** Holds every linked-machine answer until it settles, when a test sets it. */
    linksGate: null as Promise<void> | null,
    /** How long T3 waits for a linked machine that does not answer. */
    unreachableMs: 20,
    /** Permissions this T3 hands out to nobody, whatever the code allows. */
    withheld: [] as string[],
    /** The most a code of this T3 allows, when a test sets it. T3's "Read only" codes allow reading alone. */
    codesAllow: null as string[] | null,
    /** How long a session it gives lasts, in seconds. */
    sessionSeconds: 60,
    /** Holds its answer to a pairing code, with the session made, until it settles, when a test sets it. */
    tradeGate: null as Promise<void> | null,
    /** How long it takes to say whether a session is good. */
    sessionDelayMs: 0,
    /** Takes every web request and answers none, as T3 does while it hangs. */
    hangs: false,
    /** What this T3 says about its own T3 Connect address, when it has T3 Connect. */
    connect: null as Record<string, unknown> | null,
    /** Where this T3 says it can be reached on its networks. */
    endpoints: [{ kind: 'tailnet', httpBaseUrl: 'https://workstation.example.ts.net' }],
    /** The machines it was asked for a pairing code of, and the codes it was handed, right or wrong. */
    pairClientAsked: [] as string[], codesTried: [] as string[],
    /** Every HTTP path it was asked for, and every RPC request's tag, in order. */
    paths: [] as string[], calls: [] as string[] };

  /** Permissions that a code or a session of the `t3` command carries, null when there is none or it ended. */
  const fromCommand = (kind: 'code' | 'session', value: string | undefined) => {
    const number = /^(?:code|cli-token)-(\d+)$/.exec(value ?? '')?.[1];
    if (!data || !number) return null;
    try { return readFileSync(path.join(data, kind + '-' + number), 'utf8').trim().split(' ').filter(Boolean); } catch { return null; }
  };
  const makeCode = (scopes = T3_SCOPES) => {
    const code = 'code-' + randomUUID();
    codes.set(code, scopes.filter((scope) => !state.codesAllow || state.codesAllow.includes(scope)));
    secrets.push(code);
    return code;
  };
  /** What a code allows. It works no more once it is spent. */
  const allowedBy = (code: string) => codes.get(code) ?? fromCommand('code', code);
  const spend = (code: string) => {
    codes.delete(code);
    if (data && fromCommand('code', code)) rmSync(path.join(data, code), { force: true });
  };
  /** The sessions that work: those it gave that neither it nor its command ended. */
  const live = () => sessions.filter((s) => !data || !existsSync(path.join(data, 'ended-' + s.sessionId)));
  const sessionOf = (authorization: string | undefined): Session | undefined => {
    const token = authorization?.replace(/^Bearer /, '');
    const own = live().find((s) => s.token === token);
    const scopes = own ? null : fromCommand('session', token);
    return own ?? (token && scopes?.length ? { token, scopes, expiresAt: Date.now() + 60_000, sessionId: token.replace('token-', '') } : undefined);
  };

  const server = createServer(async (req, res) => {
    const respond = (body: unknown, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const refuse = (reason: string) => respond({ _tag: 'EnvironmentAuthInvalidError', code: 'auth_invalid', reason }, 401);
    state.paths.push(req.url!.split('?')[0]);
    if (state.hangs) return;
    if (req.url === '/.well-known/t3/environment') return respond({
      environmentId: id, label: state.label, platform: { machine: 'desktop' }, orchestrationProtocolVersion: 2,
      ...(state.capabilities ? { capabilities: state.capabilities } : {}),
    });
    if (req.url === '/oauth/token') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const params = new URLSearchParams(body);
      const code = params.get('subject_token') ?? '';
      const requested = (params.get('scope') ?? '').split(' ');
      state.codesTried.push(code);
      const allowed = allowedBy(code);
      if (!allowed || requested.some((scope) => state.withheld.includes(scope))) return refuse('invalid_credential');
      const granted = requested.filter((scope) => allowed.includes(scope));
      // T3 keeps a code that allows nothing of what was asked.
      if (!granted.length) return respond({ _tag: 'EnvironmentRequestInvalidError', code: 'invalid_request', reason: 'scope_not_granted' }, 400);
      spend(code);
      const given = { ...session(granted), expiresAt: Date.now() + state.sessionSeconds * 1000 };
      sessions.push(given);
      secrets.push(given.token);
      await state.tradeGate;
      return respond({ access_token: given.token, issued_token_type: 'urn:ietf:params:oauth:token-type:access_token',
        token_type: 'Bearer', expires_in: state.sessionSeconds, scope: granted.join(' ') });
    }
    const asking = state.reject ? undefined : sessionOf(req.headers.authorization);
    if (!asking) return refuse('invalid_credential');
    if (req.url === '/api/auth/session') {
      if (state.sessionDelayMs) await new Promise((resolve) => setTimeout(resolve, state.sessionDelayMs));
      return respond({ authenticated: true, scopes: asking.scopes, permissions: asking.scopes, sessionMethod: 'bearer-access-token',
        sessionId: asking.sessionId, expiresAt: new Date(asking.expiresAt).toISOString() });
    }
    if (req.url === '/api/auth/websocket-ticket/rpc' && req.method === 'POST') {
      const ticket = randomUUID();
      tickets.set(ticket, asking);
      return respond({ ticket, expiresAt: new Date(Date.now() + 60000).toISOString() });
    }
    if (req.url === '/api/connect/link-state') {
      if (!asking.scopes.includes('relay:read')) {
        return respond({ _tag: 'EnvironmentScopeRequiredError', code: 'insufficient_scope', requiredScope: 'relay:read' }, 403);
      }
      return respond(state.connect ?? { linked: false, cloudUserId: null, relayUrl: null, tunnelHostname: null });
    }
    respond({ _tag: 'NotFound' }, 404);
  });

  const ws = new WebSocketServer({ server, path: '/ws' });
  /** The connection that streams the thread list, and its open streams. Others ask one thing and close. */
  let socket: WebSocket;
  const streams = new Map<string, string>();
  function update(tag: string, ...values: object[]) {
    socket.send(JSON.stringify({ _tag: 'Chunk', requestId: streams.get(tag), values }));
  }

  /** T3's answer to a request about its links, as the asking session may see them. */
  async function aboutLinks(tag: string, payload: { environmentId?: string }, asking: Session): Promise<object | null> {
    // An older T3 does not know the method, and its answer closes the whole connection.
    if (!state.capabilities?.peerLinks) return null;
    const success = (value: object) => ({ _tag: 'Success', value });
    if (tag === 'peerLinks.names') return success({ links: links.map(({ environmentId, label }) => ({ environmentId, label })) });
    if (tag === 'peerLinks.list') return asking.scopes.includes('access:read') ? success({ links: links.map(wire) }) : NOT_ALLOWED;
    if (tag !== 'peerLinks.pairClient') return null;
    if (!asking.scopes.includes('access:write')) return NOT_ALLOWED;
    const wanted = payload.environmentId ?? '';
    state.pairClientAsked.push(wanted);
    if (state.linksOff) return failure('disabled');
    const link = links.find((l) => l.environmentId === wanted);
    if (!link) return failure('unknown_link');
    if (link.status === 'expired') return failure('expired');
    const { environmentId, label, urls } = link;
    const unsupported = (reason: string) => success({ type: 'unsupported', environmentId, label, urls, reason });
    if (link.access !== 'full-access') return unsupported('link_access');
    if (!link.peer?.up()) {
      await new Promise((resolve) => setTimeout(resolve, state.unreachableMs));
      return unsupported('unreachable');
    }
    if (link.refuses) return unsupported(link.refuses);
    const credential = link.peer.makeCode(asking.scopes.filter((scope) => T3_SCOPES.includes(scope)));
    return success({ type: 'credential', environmentId, label, urls, credential, expiresAt: new Date(Date.now() + 180_000).toISOString() });
  }

  ws.on('connection', (client, req) => {
    const params = new URL(req.url!, 'http://localhost').searchParams;
    const asking = tickets.get(params.get('wsTicket')!);
    tickets.delete(params.get('wsTicket')!);
    if (state.hangsUp || !asking || params.get('clientSurface') !== 'web' || params.get('orchestrationProtocol') !== '2') return client.terminate();
    state.sockets++;
    client.on('message', (raw) => {
      const frame = JSON.parse(raw.toString());
      if (frame._tag === 'Ack') { state.acks++; return; }
      if (frame._tag === 'Ping') {
        state.pings++;
        if (state.answerHeartbeat) client.send(JSON.stringify({ _tag: 'Pong' }));
        return;
      }
      if (frame._tag !== 'Request') return;
      state.calls.push(frame.tag);
      const exit = (exit: object) => client.send(JSON.stringify({ _tag: 'Exit', requestId: frame.id, exit }));
      if (frame.tag.startsWith('peerLinks.')) {
        const answer = async () => {
          const said = await aboutLinks(frame.tag, frame.payload, asking);
          if (said) exit(said);
          else client.send(JSON.stringify({ _tag: 'Defect', defect: 'Unknown request tag' }));
        };
        // A held answer goes out as T3 had it when the read came in.
        if (!state.linksGate) return void answer();
        const gate = state.linksGate;
        const asked = { capabilities: state.capabilities, links: state.links };
        state.linksGate = null;
        void gate.then(async () => {
          const now = { capabilities: state.capabilities, links: state.links };
          Object.assign(state, asked);
          const sent = answer();
          Object.assign(state, now);
          await sent;
        });
        return;
      }
      const config = { environment: { environmentId: id }, providers: [{ ...catalog, token: secrets[0] }], directEndpoints: state.endpoints };
      if (frame.tag === 'orchestration.subscribeShell') {
        if (socket !== client) streams.clear();
        socket = client;
      }
      streams.set(frame.tag, frame.id);
      if (frame.tag === 'orchestration.subscribeShell') {
        const send = () => update(frame.tag, { kind: 'snapshot', snapshot: { threads: [{ ...row, latestVisibleMessage: null, ...state.shell }] } });
        if (state.shellDelayMs) return void setTimeout(send, state.shellDelayMs);
        return send();
      }
      if (frame.tag === 'subscribeServerConfig') return update(frame.tag, { type: 'snapshot', config });
      if (frame.tag === 'orchestration.subscribeThread') return update(frame.tag,
        { kind: 'snapshot', projection: { messages: [ask], runs: [{ id: 'queued-1', status: 'queued' }] } });
      if (frame.tag === 'orchestration.dispatchCommand') {
        // T3 takes a command only from a session that may operate its threads.
        if (!asking.scopes.includes('orchestration:operate')) return exit(NOT_ALLOWED);
        state.sent.push(frame.payload);
      }
      if (frame.tag === 'orchestration.getThreadProjection') {
        state.reads++;
        state.beforeRead?.();
      }
      exit({ _tag: 'Success', value: frame.tag === 'server.getConfig' ? config :
        frame.tag === 'orchestration.getThreadProjection'
          ? { messages: state.messages ?? [state.lastMessage], runtimeRequests: [], runs: state.runs,
            ...(state.thread ? { thread: state.thread } : {}) } : { sequence: 42 } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  /** Stops this T3: its port no longer answers. */
  const close = async () => {
    up = false;
    for (const client of ws.clients) client.terminate();
    ws.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  cleanup.push(close);
  return {
    id, state, port, origin: 'http://127.0.0.1:' + port, update, close, makeCode, secrets, up: () => up, drop: () => socket.terminate(),
    /** A new pairing code, as a person makes one in T3. */
    get code() { return makeCode(); },
    /** The session this T3 gave last. Before any, one it already knows. */
    get auth() { return sessions[sessions.length - 1]; },
    /** One more session of this T3, such as that of a route paired on its own. */
    signIn(scopes: string[]) {
      const given = session(scopes);
      sessions.unshift(given);
      secrets.push(given.token);
      return given;
    },
    /** Ends every session, as removing the clients in T3 does. */
    endSessions() {
      sessions.length = 0;
      sessions.push(session());
      for (const client of ws.clients) client.terminate();
    },
    /** Links to another stand-in at these addresses, with full access unless a test says otherwise. */
    linkTo(peer: Peer, urls: string[], more: Partial<Link> = {}) {
      state.links = [...links, { environmentId: peer.id, label: peer.state.label, status: 'reachable', access: 'full-access',
        linkedAt: date, expiresAt: '2027-01-01T00:00:00.000Z', lastReachedAt: date, lastError: null, urls, peer, ...more }];
    },
    /** Shares T3's data with the `t3` command that `installCommand` writes. */
    useData(folder: string) {
      data = folder;
      mkdirSync(folder, { recursive: true });
      saveLinks();
    },
    /** Whether a session still works. */
    knows: (given: Pick<Session, 'token'>) => live().some((s) => s.token === given.token),
    /** The permissions of each session the command made that nobody ended. */
    openSessions: () => (data && existsSync(data) ? readdirSync(data) : []).filter((name) => name.startsWith('session-'))
      .map((name) => readFileSync(path.join(data!, name), 'utf8').trim().split(' ').filter(Boolean)).filter((scopes) => scopes.length),
  };
}

/**
 * Writes a `t3` command for a stand-in's T3 at `file`. It makes codes, makes and ends sessions and
 * lists the linked machines, in the words and shapes of the real one, and notes how it was called.
 * It uses the shell's own commands alone, for a computer with nothing else on its PATH.
 */
export function installCommand(host: StandIn, file: string, args: string) {
  const data = path.join(path.dirname(args), 't3-stand-in');
  host.useData(data);
  writeFileSync(file, `#!/bin/sh
printf '%s\\n' "$@" >> '${args}'
did="$1 $2 $3"; ended="$4"; scopes=; json=
while [ $# -gt 0 ]; do
  if [ "$1" = --scope ]; then scopes="$scopes $2"; json="$json,\\"$2\\""; fi
  shift
done
case "$did" in
  'auth pairing create')
    printf '%s' "$scopes" > '${data}'/code-$$
    printf '{"id":"link-%s","credential":"code-%s","label":"Dusk"}' $$ $$ ;;
  'auth session issue')
    printf '%s' "$scopes" > '${data}'/session-$$
    printf '{"sessionId":"cli-%s","token":"cli-token-%s","method":"bearer-access-token","scopes":[%s],' $$ $$ "\${json#,}"
    printf '"subject":"cli-issued-session","client":{"label":"Dusk","deviceType":"bot"},"expiresAt":"2099-01-01T00:00:00.000Z"}' ;;
  'auth session revoke')
    case "$ended" in cli-*) : > '${data}'/session-"\${ended#cli-}" ;; *) : > '${data}'/ended-"$ended" ;; esac
    printf 'Revoked session %s.\n' "$ended" ;;
  'environment list --json') IFS= read -r links < '${data}'/links; printf '%s' "$links" ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
}

/**
 * A history reader that reads T3's tables and finds no rows: it answers the server's check with the
 * check's row, and any other query as the real reader answers an empty one.
 */
export const WORKING_READER = `#!/bin/sh
for last; do :; done
case "$last" in
  *"'ok' AS reader"*) printf '[{"reader":"ok","threads":0,"messages":0,"runs":0,"json":1}]' ;;
  *) printf '[]'; exit 1 ;;
esac
`;

/**
 * The networks between machines: each address leads to a stand-in, in place of DNS, Tailscale and
 * T3's relay, and no test reaches past them. An address that nothing was set for refuses. One that is
 * shut holds everything back and says nothing, as a route that is cut does.
 */
export function networks(cleanup: (() => void | Promise<void>)[]) {
  const doors = new Map<string, { port: number; held: (() => void)[] | null; tried: number }>();
  const usual = address.socketOptions;
  vi.spyOn(address, 'socketOptions').mockImplementation((to) => {
    if (to.kind === 'local') return usual(to);
    const door = doors.get(to.origin);
    if (door) door.tried++;
    return { ...usual({ ...to, insecure: true }), createConnection: () => connect(door?.port ?? 1, '127.0.0.1') };
  });
  return {
    /** Lets an address lead to a stand-in, or to another one than before. */
    async lead(origin: string, host: { port: number }) {
      const door = { port: 0, held: null as (() => void)[] | null, tried: 0 };
      const open = new Set<Socket>();
      const pass = (news: () => void) => { if (door.held) door.held.push(news); else news(); };
      const server = createTcpServer((near) => {
        const far = connect(host.port, '127.0.0.1');
        for (const [from, to] of [[near, far], [far, near]]) {
          open.add(from);
          from.on('data', (bytes) => pass(() => { to.write(bytes); }));
          from.on('error', () => undefined);
          from.on('close', () => { open.delete(from); pass(() => { to.destroy(); }); });
        }
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      door.port = (server.address() as AddressInfo).port;
      doors.set(origin, door);
      cleanup.push(async () => {
        for (const one of open) one.destroy();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      });
    },
    shut(origin: string) { doors.get(origin)!.held ??= []; },
    open(origin: string) {
      const door = doors.get(origin)!;
      const news = door.held ?? [];
      door.held = null;
      for (const one of news) one();
    },
    /** How often a connection to the address was asked for. */
    tried: (origin: string) => doors.get(origin)?.tried ?? 0,
  };
}
