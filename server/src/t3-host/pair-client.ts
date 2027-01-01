import WebSocket from 'ws';
import { z } from 'zod';
import { endT3Session, issueT3Session, type AskingSession } from '../adapters/t3-links.js';
import type { RuntimeConfig } from '../types.js';
import { socketOptions, type Target } from './address.js';
import { rpcMessages, socketUrl } from './transport.js';
import { HostError, MACHINE_SCOPES, pairingCredential, type AuthSession } from './types.js';

/*
 * Asks this device's T3 for a pairing code of a machine it links to, so the user types none. T3 cuts
 * the code to what the asking session may do, so that session may read, reply, pair clients and read
 * T3 Connect's state. It is made by the `t3` command, kept in memory alone, and ended in T3 as soon
 * as nobody waits on it.
 */

const ASKING_SCOPES = [...MACHINE_SCOPES, 'access:write'];
/** Presses that overlap share a session this young, so ten machines do not start ten commands. */
const SHARE_MS = 30_000;

/**
 * Why T3 gave no code, in T3's own words. `old_here` is a T3 on this device that does not know the
 * question, and `failed` a reason this app does not know.
 */
const REFUSALS = ['unreachable', 'link_access', 'version', 'refused', 'unknown_link', 'expired', 'disabled'] as const;
export type Refusal = (typeof REFUSALS)[number] | 'old_here' | 'failed';

export class LinkRefused extends HostError {
  constructor(readonly refusal: Refusal) { super('T3 could not pair that machine.', 409); }
}
const refusal = (reason: string): Refusal => REFUSALS.find((r) => r === reason) ?? 'failed';

const frame = z.object({
  _tag: z.string(), requestId: z.string().optional(),
  exit: z.object({ _tag: z.string(), value: z.unknown(), cause: z.unknown() }).optional(),
});

/** One request over a socket of its own, closed as soon as T3 answers. A refusal is the error T3 gave. */
export async function callOnce(
  to: Target, session: AuthSession, environmentId: string, tag: string, payload: object, signal: AbortSignal,
): Promise<{ value: unknown } | { failure: unknown }> {
  const url = await socketUrl(to, session, signal, environmentId);
  const gone = () => new HostError('T3 on this device did not answer. Try again.', 502);
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, {
      handshakeTimeout: 6000, maxPayload: 1024 * 1024, perMessageDeflate: false, followRedirects: false, ...socketOptions(to),
    });
    const end = () => {
      signal.removeEventListener('abort', onAbort);
      socket.terminate();
    };
    const fail = (error: Error) => { end(); reject(error); };
    const onAbort = () => fail(new HostError('T3 on this device did not answer in time. Try again.', 504));
    signal.addEventListener('abort', onAbort, { once: true });
    socket.on('error', () => fail(gone()));
    socket.on('close', () => fail(gone()));
    socket.on('open', () => socket.send(JSON.stringify({ _tag: 'Request', id: '1', tag, payload, headers: [] })));
    socket.on('message', (data) => {
      let messages: unknown[];
      try { messages = rpcMessages(data.toString()); } catch { return; }
      for (const message of messages) {
        const parsed = frame.safeParse(message);
        if (!parsed.success) continue;
        const { _tag, requestId, exit } = parsed.data;
        if (_tag === 'Ping') { socket.send(JSON.stringify({ _tag: 'Pong' })); continue; }
        if (_tag === 'Defect') return fail(gone());
        if (_tag !== 'Exit' || requestId !== '1') continue;
        end();
        return resolve(exit?._tag === 'Success' ? { value: exit.value } : { failure: exit?.cause });
      }
    });
  });
}

const answer = z.discriminatedUnion('type', [
  z.object({ type: z.literal('credential'), environmentId: z.string(), urls: z.array(z.string().max(2048)).max(32), credential: pairingCredential }),
  z.object({ type: z.literal('unsupported'), reason: z.string().max(40) }),
]);
/** T3 names why it refused in the error of the first failure in the list. For a question it does not know, a defect is there. */
const failures = z.array(z.object({ error: z.object({ reason: z.string().max(40) }).optional(), defect: z.unknown() })).min(1);

/** What T3 answered to `peerLinks.pairClient`: a pairing code and the machine's addresses, or why not. */
export function readPairClient(raw: { value: unknown } | { failure: unknown }, environmentId: string): { credential: string; urls: string[] } {
  if ('failure' in raw) {
    const first = failures.safeParse(raw.failure).data?.[0];
    throw new LinkRefused(String(first?.defect).startsWith('Unknown request tag') ? 'old_here' : refusal(first?.error?.reason ?? ''));
  }
  const parsed = answer.safeParse(raw.value);
  if (!parsed.success) throw new LinkRefused('failed');
  if (parsed.data.type === 'unsupported') throw new LinkRefused(refusal(parsed.data.reason));
  if (parsed.data.environmentId !== environmentId) throw new LinkRefused('failed');
  return { credential: parsed.data.credential, urls: parsed.data.urls };
}

interface Asking {
  at: number;
  users: number;
  session: Promise<AskingSession>;
}

/** Asks for codes on one session at a time, and ends it when the last press that uses it has its answer. */
export class LinkAsker {
  private asking?: Asking;
  private ending = new Set<Promise<unknown>>();
  /** Questions not answered yet. Each leaves its session only once it is, or was cut off. */
  private asked = new Set<Promise<void>>();

  constructor(private readonly config: RuntimeConfig, private readonly closing: AbortSignal) {}

  /** A pairing code for a machine that this device's T3, reached at `local`, links to. */
  code(local: { target: Target; environmentId: string }, id: string, signal: AbortSignal) {
    const answer = this.ask(local, id, signal);
    const settled: Promise<void> = answer.then(() => undefined, () => undefined).finally(() => { this.asked.delete(settled); });
    this.asked.add(settled);
    return answer;
  }

  private async ask(local: { target: Target; environmentId: string }, id: string, signal: AbortSignal) {
    const asking = this.join();
    try {
      const session = await asking.session;
      return readPairClient(await callOnce(local.target, session, local.environmentId, 'peerLinks.pairClient', { environmentId: id }, signal), id);
    } finally {
      this.leave(asking);
    }
  }

  private join(): Asking {
    if (!this.asking || Date.now() - this.asking.at > SHARE_MS) {
      this.asking = { at: Date.now(), users: 0, session: this.issue() };
    }
    this.asking.users++;
    return this.asking;
  }

  private async issue(): Promise<AskingSession> {
    const session = await issueT3Session(this.config, ASKING_SCOPES, this.closing).catch(() => null);
    if (!session) {
      throw new HostError('T3 on this device could not be asked. Try again, or update T3 here.', 409);
    }
    return session;
  }

  private leave(asking: Asking) {
    if (--asking.users) return;
    if (this.asking === asking) this.asking = undefined;
    const end = asking.session.then(({ sessionId }) => endT3Session(this.config, sessionId), () => undefined)
      .finally(() => this.ending.delete(end));
    this.ending.add(end);
  }

  /** Waits until every question is answered or cut off, and every session made here is ended in T3. */
  async ended() {
    await Promise.all(this.asked);
    await Promise.all(this.ending);
  }
}
