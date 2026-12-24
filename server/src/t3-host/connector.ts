import { BRAND } from '@dusk/shared/brand';
import type { LinkedEnvironmentStatus, MachineConnection } from '@dusk/shared/types';
import { tailscaleAddresses, tailscaleBin } from '../adapters/tailscale.js';
import { T3_COMMAND_MISSING, t3InstallState, t3NotAnsweringMessage, t3Run, withoutT3 } from '../adapters/t3-install.js';
import { t3ProfileProblem, t3ProfileState } from '../config.js';
import { clientName } from '../this-computer.js';
import type { RuntimeConfig } from '../types.js';
import { discoverLocal, localCredentialProblem, type Linked, type T3HostAdapter } from './adapter.js';
import { usableTargets, type Target } from './address.js';
import { LinkAsker, LinkRefused, type Refusal } from './pair-client.js';
import { standby } from './route-manager.js';
import { describe, exchange, verifySession } from './transport.js';
import { AuthError, HostError, MACHINE_SCOPES, routeOrder, type AuthSession, type Descriptor, type RouteKind } from './types.js';

/*
 * One press connects a machine: this device through its own `t3` command, and a machine its T3 links
 * to through T3's link. A press runs here and not in the request, so a reload, a second window and
 * Connections all show how it stands, and what went wrong stays until something changes. T3 lets a
 * connection live for a month, so in its last days the same way gets a machine the next one.
 */

/** What a machine's row says, and what puts it right. */
export const SAY = {
  asleep: 'Asleep, offline, or T3 is closed there. Check it, then try again.',
  asleepOnTailscale: 'Asleep, offline, or T3 or Tailscale is off there. Check it, then try again.',
  tailscaleOff: 'Tailscale is off on this device. Turn it on to connect again.',
  tailscaleMissing: 'Tailscale is not on this device. Install it from tailscale.com to connect again.',
  readOnly: 'It can be read, but not answered.',
  standard: 'It can be read, but not answered. In its T3, create a pairing link with Standard permissions.',
  ended: 'Its T3 ended this connection.',
  off: 'Turned off in Connections.',
  history: 'Its threads show, but cannot be answered yet. Open T3, then try again.',
  narrow: 'T3 links to it with limited access. In T3, link it again with full access, or pair it with a link.',
  address: `T3 has no address for it that ${BRAND.name} can use. Turn on Tailscale on both machines, then pair it with a link.`,
  expired: 'The link to it in T3 has ended. Link it again there, or pair it with a link.',
  local: 'Needs T3 open on this device.',
  code: 'T3 did not accept its own code. Try again.',
  silent: 'It did not answer. Try again.',
  failed: 'It could not be connected. Try again.',
  absent: 'No T3 Code here.',
  unopened: 'T3 Code is here, but it has not been opened yet.',
} as const;

/** What no press puts right. The person makes a pairing link in T3 instead. */
const NEEDS_LINK: ReadonlySet<string> = new Set([SAY.address, SAY.standard]);

const refused = (reason: string, fix: MachineConnection['fix'] = NEEDS_LINK.has(reason) ? 'link' : 'press'): Failure =>
  ({ state: 'refused', reason, fix });
const REFUSED: Record<Exclude<Refusal, 'unreachable'>, Failure> = {
  link_access: refused(SAY.narrow, 'link'),
  version: refused('Its T3 is too old for this. Update T3 on that machine, then try again.'),
  refused: refused('Its T3 refused. On that machine, check Settings, Sharing & access in T3, then try again.'),
  // Nothing here puts it right, and T3 lists it again once it is linked, so setup does not wait for it.
  unknown_link: refused('T3 on this device no longer links to it. Link it again in T3 to connect it.', null),
  expired: refused(SAY.expired, 'link'),
  disabled: refused('Linking machines is turned off in T3 on this device. Turn it on there, or pair with a link.', 'link'),
  old_here: refused('T3 on this device is too old for this. Update T3 here, or pair it with a link.', 'link'),
  failed: refused(SAY.failed),
};

/** T3 on this device is what pairs a linked machine, so none can be paired while it is closed. */
const NEEDS_HERE: Failure = { state: 'asleep', reason: SAY.local, fix: 'press' };

/** Reads something about this device once for all machines of one answer, which are worked out in one go. */
function oncePerAnswer<T>(read: () => T): () => T {
  let held: { value: T } | undefined;
  return () => {
    if (!held) {
      held = { value: read() };
      queueMicrotask(() => { held = undefined; });
    }
    return held.value;
  };
}
/** Whether Tailscale runs on this device. */
export const onTailscale = oncePerAnswer(() => tailscaleAddresses().size > 0);
/** Whether Tailscale is there to be turned on. It is looked for on the disk. */
export const hasTailscale = oncePerAnswer(() => tailscaleBin() !== null);
/** Whether Tailscale is the one way to a machine. */
const byTailscale = (kinds: ReadonlySet<RouteKind>) => kinds.size === 1 && kinds.has('tailscale');

/** Nothing answers for a machine. When Tailscale is the one way there, that may be why, and is when it does not run here. */
function asleep(kinds: ReadonlySet<RouteKind>, name: string, paired: boolean): Failure {
  const reason = !byTailscale(kinds) ? SAY.asleep : onTailscale() ? SAY.asleepOnTailscale : withoutTailscale(name, paired);
  return { state: 'asleep', reason, fix: 'press' };
}

/** What to do about Tailscale on this device to reach a machine. */
function withoutTailscale(name: string, paired: boolean): string {
  const missing = !hasTailscale();
  // Health says one cause of several machines once, so this names none.
  if (paired) return missing ? SAY.tailscaleMissing : SAY.tailscaleOff;
  const first = missing ? `To connect ${name}, install Tailscale from tailscale.com and sign in with the same account as on ${name}.`
    : `Turn on Tailscale once to connect ${name}.`;
  // T3 here does not know whether it is on there. The machine says so itself once it is connected.
  return `${first} After that, T3 Connect works too, if it is on there.`;
}

type Failure = Pick<MachineConnection, 'state' | 'reason' | 'fix'>;

/** Whether a press failed because the machine did not answer. For everything else somebody gave a reason. */
const unanswered = (error: unknown) =>
  !(error instanceof HostError) || (error instanceof LinkRefused && error.refusal === 'unreachable');

/** What goes the way of T3's link: a press or a renewal. */
interface Run {
  /** Ends it when the machine is disconnected or paired another way meanwhile. It then stores nothing. */
  cut: AbortController;
}

interface Attempt extends Run {
  label: string;
  /** When it ended, while it is one that failed. */
  endedAt: number;
  /** Null while the press runs. */
  failure: Failure | null;
  /** The machine did not answer. For any other failure somebody gave a reason. */
  unanswered: boolean;
  /** Which run of T3 on this device it failed in. */
  hereRun: string;
  /** What T3 may say about the machine for this failure to hold. Other news makes it old. */
  news: Set<string>;
  /** Tailscale ran on this device when its last try began. */
  onTailscale: boolean;
  /** Started without a press from the person, so it never takes back a disconnect. */
  automatic: boolean;
  /** The press handed that machine its code and holds no session for it yet, so the T3 there may have let this app in. */
  traded: boolean;
  done: Promise<void>;
}

export interface ConnectorDeps {
  config: RuntimeConfig;
  closing: AbortSignal;
  machine(id: string): T3HostAdapter | undefined;
  /** The machine as this device's T3 links to it. */
  link(id: string): Linked | undefined;
  /** Connects this device, as setup has always done. `automatic` marks a connect made without a press. */
  connectHere(automatic?: AbortSignal): Promise<unknown>;
  /** Stores a machine that was reached at `to` and gave this app a session. */
  store(to: Target, info: Descriptor, session: AuthSession, operator?: boolean): T3HostAdapter;
  /** A press began or ended, or T3's links may have changed. */
  changed(id: string, links: boolean): void;
  /** Whether Tailscale had not had the time to find its machines yet at that time, or now. */
  settling(at?: number): boolean;
}

/** Shortened in tests alone. */
export const PRESS_BOUNDS = {
  /** How long a failure is shown when nothing else about the machine changes. On this device it is until T3 runs anew. */
  keepMs: 10 * 60_000,
  /** T3 waits ten seconds for a machine that sleeps, and its command may take several to start. */
  askMs: 45_000,
  /** How long a press waits before it tries again a machine that Tailscale may not have found yet. */
  againMs: 2_000,
  /** How long a T3 has to answer at an address. */
  reachMs: 5_000,
  /** How long an address that answers waits for a better one. */
  betterMs: 800,
  /** How long a press waits for a machine it paired to come online. The machine then says itself how it stands. */
  onlineMs: 10_000,
  /** How many presses run at a time, so a long list of machines does not ask T3 for all of them at once. */
  atOnce: 10,
};

/** When a machine that is connected gets its next session. */
const RENEWAL = {
  /** How long T3 lets each live. */
  eachMs: 30 * 86_400_000,
  /** Once the one it has ends sooner than this. */
  lastMs: 7 * 86_400_000,
  /** The least time between two tries. */
  soonMs: 3_600_000,
  /** The same after one that handed its code over, because T3 there lists the session of each, also when nobody uses it. */
  againMs: 86_400_000,
};

const connecting: MachineConnection = { state: 'connecting', route: null, reason: null, fix: null };
const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms).unref(); });

export class Connector {
  private attempts = new Map<string, Attempt>();
  /** The renewals that run, and when each machine may be tried again. A machine's row says nothing of them. */
  private renewals = new Map<string, Run>();
  private renewAgain = new Map<string, number>();
  private running = 0;
  /** Presses that wait for one that runs to end. */
  private queue: (() => void)[] = [];
  private readonly asker: LinkAsker;
  private readonly hereRun = oncePerAnswer(() => t3Run(this.deps.config));
  private hereCheck?: { at: number; done: Promise<{ connection: MachineConnection; opening: boolean }> };
  /** T3 on this device did not answer when it was last asked, before this device was connected. */
  private hereSilent = false;
  /** The name T3 gave this device when it was last asked. */
  hereName: string | null = null;

  constructor(private readonly deps: ConnectorDeps) {
    this.asker = new LinkAsker(deps.config, deps.closing);
  }

  /** This device keeps one key, because T3 may give it an ID only later. */
  private key(id: string) {
    return id === this.deps.config.t3EnvironmentId ? '' : id;
  }

  private limit(ms: number, run?: Run) {
    return AbortSignal.any([this.deps.closing, AbortSignal.timeout(ms), ...run ? [run.cut.signal] : []]);
  }

  /** What T3 says about a machine, with the status it gives or another one. */
  private news(id: string, status?: LinkedEnvironmentStatus) {
    const link = this.deps.link(id);
    return link ? JSON.stringify([status ?? link.status, link.narrow, link.targets.map((to) => to.origin)]) : '';
  }

  /** What T3 may say about a machine for this failure to hold. */
  private holdsWith(id: string, { state }: Failure, error: unknown): Set<string> {
    const said = new Set([this.news(id)]);
    // T3 finding that a machine answers is no news of one that refused, whatever T3 knew when it was pressed.
    if (state === 'refused' && !unanswered(error) && this.deps.link(id)?.status !== 'expired') {
      for (const status of ['reachable', 'unknown'] as const) said.add(this.news(id, status));
    }
    // T3's list still names a machine it no longer links to until it is read again.
    if (error instanceof LinkRefused && error.refusal === 'unknown_link') said.add('');
    return said;
  }

  /** The routes to a machine, as far as this app or this device's T3 knows them. */
  private kinds(id: string): ReadonlySet<RouteKind> {
    return this.deps.machine(id)?.kinds ?? new Set(this.deps.link(id)?.targets.map((to) => to.kind));
  }

  /** Whether it says nothing that a machine did not answer at that time, or now: Tailscale leads there and had just come on here. */
  private tooSoon(id: string, at?: number): boolean {
    return this.deps.settling(at) && this.kinds(id).has('tailscale');
  }

  /** Whether that is so for a try of this press, also because Tailscale came on or went off here since it began. */
  private inVain(id: string, attempt: Attempt, at?: number): boolean {
    return this.tooSoon(id, at) || (attempt.onTailscale !== onTailscale() && this.kinds(id).has('tailscale'));
  }

  /** Whether T3 on this device is closed, as far as this app knows. */
  private get hereClosed(): boolean {
    const here = this.deps.machine(this.deps.config.t3EnvironmentId);
    return here ? here.status === 'degraded' || here.status === 'compatibility' : this.hereSilent;
  }

  /** Whether the last press on this device was refused, so that another one may not connect it either. */
  get hereRefused(): boolean {
    return this.attempt(this.deps.config.t3EnvironmentId)?.failure?.state === 'refused';
  }

  /** The press on a machine that runs or failed, unless what it said is old by now. */
  private attempt(id: string): Attempt | undefined {
    const key = this.key(id);
    const attempt = this.attempts.get(key);
    if (!attempt?.failure) return attempt;
    const news = this.news(id);
    const { failure, endedAt } = attempt;
    // This device has no news but another run of T3, so for it no time makes a failure old. A page that connects it by itself
    // takes it for ready again only then, and does not press again and again.
    const old = (key !== '' && Date.now() - endedAt > PRESS_BOUNDS.keepMs) || (failure === NEEDS_HERE && !this.hereClosed)
      || attempt.hereRun !== this.hereRun() || (attempt.unanswered && this.inVain(id, attempt, endedAt));
    if (old || !attempt.news.has(news)) {
      this.attempts.delete(key);
      return undefined;
    }
    // T3 has dropped the machine from its list, so listing it again is news.
    if (!news) attempt.news = new Set(['']);
    return attempt;
  }

  /**
   * Forgets a press on a machine that was paired another way or disconnected. One that runs is cut off
   * and stores nothing, and so is a renewal. True when the T3 there may have let this app in for the press already.
   */
  forget(id: string): boolean {
    const key = this.key(id);
    const attempt = this.attempts.get(key);
    this.attempts.delete(key);
    this.renewals.get(key)?.cut.abort();
    if (!attempt || attempt.failure) return false;
    attempt.cut.abort();
    return attempt.traded;
  }

  /**
   * Connects a machine, or puts right one that can only be read or whose connection ended. A second
   * press while one runs joins it, and a press on a connected machine does nothing.
   */
  connect(id: string, label = id, automatic = false): Promise<void> {
    const key = this.key(id);
    const running = this.attempts.get(key);
    if (running && !running.failure) {
      if (!running.automatic || automatic) return running.done;
      // A person's press supersedes an automatic connect so it carries operator rights.
      running.cut.abort();
      this.attempts.delete(key);
    }
    // A renewal gives a machine no more than it had. A press may.
    this.renewals.get(key)?.cut.abort();
    const attempt: Attempt = {
      label: this.deps.machine(id)?.host.name ?? this.deps.link(id)?.label ?? label,
      endedAt: 0, failure: null, unanswered: false, hereRun: '', news: new Set(), onTailscale: false,
      automatic, cut: new AbortController(), traded: false, done: Promise.resolve(),
    };
    this.attempts.set(key, attempt);
    let superseded = false;
    attempt.done = this.press(id, key === '', attempt).then(() => {
      if (this.attempts.get(key) === attempt) this.attempts.delete(key);
    }, (error: unknown) => {
      if (this.attempts.get(key) !== attempt) { superseded = true; return; }
      attempt.failure = this.explain(id, key === '', error);
      attempt.endedAt = Date.now();
      attempt.unanswered = unanswered(error);
      attempt.hereRun = this.hereRun();
      attempt.news = this.holdsWith(id, attempt.failure, error);
    }).finally(() => { if (!superseded) this.deps.changed(id, true); });
    this.deps.changed(id, false);
    return attempt.done;
  }

  private async inTurn(run: () => Promise<void>) {
    if (this.running < PRESS_BOUNDS.atOnce) this.running++;
    else await new Promise<void>((resolve) => { this.queue.push(resolve); });
    try {
      await run();
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.running--;
    }
  }

  /**
   * Runs a press when its turn comes. While Tailscale still looks for its machines here, one that does not answer is tried
   * again, after those that wait for their turn. Not once it was handed a code, because its T3 may have let this app in.
   */
  private async press(id: string, here: boolean, attempt: Attempt): Promise<void> {
    for (;;) {
      try {
        return await this.inTurn(() => {
          attempt.onTailscale = onTailscale();
          return this.run(id, here, attempt);
        });
      } catch (error) {
        const over = attempt.cut.signal.aborted || this.deps.closing.aborted || attempt.traded;
        if (over || !unanswered(error) || !this.inVain(id, attempt)) throw error;
      }
      await pause(PRESS_BOUNDS.againMs);
      attempt.cut.signal.throwIfAborted();
    }
  }

  private async run(id: string, here: boolean, attempt: Attempt) {
    const paired = this.deps.machine(id);
    if (paired) {
      if (!paired.host.enabled) throw new HostError(SAY.off, 409);
      if (paired.status !== 'online') {
        await paired.retry();
        await this.online(paired, attempt);
      }
      // Its session works. A thread list that is still on its way would start over with another pairing.
      if (paired.canReply && (paired.status === 'online' || paired.loading)) return;
      // Its session works no more or may only read, so it is paired again. Else it does not answer at all.
      if (!here && paired.status !== 'online' && paired.status !== 'sign_in') throw new LinkRefused('unreachable');
    }
    // Disconnected while it was looked at, so it is not paired again.
    attempt.cut.signal.throwIfAborted();
    const machine = here ? await this.connectHere(attempt) : await this.connectLinked(id, attempt);
    if (!machine) return;
    await this.online(machine, attempt);
    if (machine.status === 'online' && !machine.canReply) throw new HostError(SAY.standard, 409);
  }

  private async connectHere(attempt: Attempt) {
    await this.deps.connectHere(attempt.automatic ? attempt.cut.signal : undefined);
    // T3 may have named itself on the way, so the ID is read only now.
    return this.deps.machine(this.deps.config.t3EnvironmentId);
  }

  /** What T3 here gives for a machine it links to: a code made for this one use, and where it may go, the best address first. */
  private async code(id: string, run: Run) {
    const { config } = this.deps;
    const problem = localCredentialProblem(config);
    if (problem) throw problem;
    const local = await discoverLocal(config, this.limit(PRESS_BOUNDS.reachMs, run)).catch((error: unknown) => {
      // Another profile's T3 says so itself. Anything else is a T3 that does not run here.
      throw error instanceof HostError && error.status === 409 ? error : new HostError(SAY.local, 503);
    });
    const { credential, urls } = await this.asker.code(
      { target: local.target, environmentId: local.info.environmentId }, id, this.limit(PRESS_BOUNDS.askMs, run));
    const targets = usableTargets([...urls, ...this.deps.link(id)?.targets.map((to) => to.origin) ?? []], config.allowInsecureLan)
      .sort((a, b) => routeOrder.indexOf(a.kind) - routeOrder.indexOf(b.kind) || Number(b.origin.startsWith('https:')) - Number(a.origin.startsWith('https:')));
    return { credential, targets };
  }

  /** Pairs a machine through T3's link: a code made for this press alone, used once, where T3 said the machine is. */
  private async connectLinked(id: string, attempt: Attempt) {
    const { credential, targets } = await this.code(id, attempt);
    if (!targets.length) throw new HostError(SAY.address, 409);
    const reached = await this.reach(targets, id);
    if (!reached.length) throw new LinkRefused('unreachable');
    let last: unknown;
    for (const { to, info } of reached) {
      attempt.cut.signal.throwIfAborted();
      try {
        attempt.traded = true;
        const session = await exchange(to, credential, this.limit(PRESS_BOUNDS.reachMs + 3_000, attempt), MACHINE_SCOPES);
        attempt.cut.signal.throwIfAborted();
        const machine = this.deps.store(to, info, session, !attempt.automatic);
        attempt.traded = false;
        machine.offer('link', targets);
        return machine;
      } catch (error) {
        // T3 answered and said no. Only a connection that broke may be tried at the next address.
        if (error instanceof HostError) throw error;
        last = error;
      }
    }
    throw last;
  }

  /**
   * Whether one press could connect this machine now, nothing else is about to, and the last try is long enough ago. T3
   * here says itself whether it reaches that machine: what its list says of that may be old.
   */
  private mayRenew(id: string): boolean {
    const attempt = this.attempts.get(id);
    // The person who disconnected this device wants its T3 left alone.
    const here = this.deps.machine(this.deps.config.t3EnvironmentId)?.status === 'online';
    return here && this.again(id, false) === 'press' && this.deps.link(id)?.status !== 'expired'
      && (!attempt || attempt.failure !== null) && !this.renewals.has(id) && Date.now() >= (this.renewAgain.get(id) ?? 0);
  }

  /**
   * Gets a machine that is connected its next session in the last days of the one it has, so that nobody has to press
   * again each month. It goes the way of a press, through T3's link, and to an address that T3 here gives. The one in use
   * may be another, which the machine named itself, and what a machine says of itself is no proof: one that came with a
   * pasted link can say that it is another. What the person decided stands. The next session may do what this one may, and
   * no more. T3 there must still take this one right before it is handed the code, and once more after, because one that
   * was ended there comes back with a press alone. This one stays in use until T3 there takes the next, and until what is
   * being sent has its answer. A try that fails leaves the connection as it is and says nothing on the screen, and another
   * follows later.
   */
  async renew(machine: T3HostAdapter): Promise<void> {
    const { id } = machine.host;
    const inUse = machine.endingWithin(RENEWAL.lastMs);
    if (!inUse || !this.mayRenew(id)) return;
    const { session } = inUse;
    const run: Run = { cut: new AbortController() };
    let step: 'code' | 'check' | 'trade' = 'code', waitMs = RENEWAL.soonMs;
    this.renewals.set(id, run);
    try {
      const { credential, targets } = await this.code(id, run);
      step = 'check';
      const own = targets.filter(({ origin }) => origin === inUse.to.origin);
      const [reached] = await this.reach(own.length ? own : targets, id);
      if (!reached) throw new LinkRefused('unreachable');
      const { to } = reached;
      const allows = (one: AuthSession) => verifySession(to, one, this.limit(PRESS_BOUNDS.reachMs, run));
      const now = await allows(session);
      const rights = MACHINE_SCOPES.filter((scope) => now.includes(scope));
      step = 'trade';
      // From here on T3 there may list one more, whatever becomes of this try.
      const earlier = machine.noteEntry(clientName(), Date.now() + RENEWAL.eachMs);
      waitMs = RENEWAL.againMs;
      const next = await exchange(to, credential, this.limit(PRESS_BOUNDS.reachMs + 3_000, run), rights);
      step = 'check';
      const given = await allows(next);
      const same = given.every((scope) => now.includes(scope)) && rights.every((scope) => given.includes(scope));
      if (!same || next.expiresAt <= session.expiresAt) throw new HostError('T3 gave another session than it was asked for.', 502);
      await allows(session);
      // A reply that is on its way would lose its answer. The session in use is asked about last, so nothing comes in between.
      // It holds this up for three minutes at most, because each of the few questions it asks T3 has a limit of its own.
      while (machine.sending) {
        await pause(500);
        await allows(session);
      }
      run.cut.signal.throwIfAborted();
      machine.renew({ ...next, scopes: given }, earlier);
    } catch {
      // The machine goes on with the session it has. The log says how far this one came, and not for which machine.
      if (!run.cut.signal.aborted && !this.deps.closing.aborted) {
        console.warn(`[machines] a connection was not renewed. It stopped at: ${step}`);
      }
    } finally {
      this.renewals.delete(id);
      this.renewAgain.set(id, Date.now() + waitMs);
    }
  }

  /**
   * The addresses that answer as this machine, best first. All are asked at once. One that answers
   * waits only a moment for the better ones.
   */
  private async reach(targets: readonly Target[], id: string) {
    const found: ({ to: Target; info: Descriptor } | null | undefined)[] = targets.map(() => undefined);
    const signal = this.limit(PRESS_BOUNDS.reachMs);
    const asked = targets.map((to, i) => describe(to, signal, id).then((info) => { found[i] = { to, info }; }, () => { found[i] = null; }));
    await Promise.any(asked.map((done, i) => done.then(() => { if (!found[i]) throw new Error('No answer'); }))).catch(() => undefined);
    const better = asked.slice(0, Math.max(0, found.findIndex(Boolean)));
    if (better.length) await Promise.race([Promise.all(better), pause(PRESS_BOUNDS.betterMs)]);
    return found.filter((f) => f !== null && f !== undefined);
  }

  private async online(machine: T3HostAdapter, press: Attempt) {
    const over = this.limit(PRESS_BOUNDS.onlineMs, press);
    while (this.state(machine) === 'connecting' && !over.aborted) await pause(100);
  }

  /** Why a press failed, in words the person can act on. */
  private explain(id: string, here: boolean, error: unknown): Failure {
    if (error instanceof LinkRefused) return error.refusal === 'unreachable' ? this.silent(id) : REFUSED[error.refusal];
    if (here) {
      const problem = this.hereProblem();
      if (problem) return problem;
      const message = error instanceof HostError ? error.message : SAY.failed;
      return error instanceof HostError && [404, 503].includes(error.status) ? { state: 'asleep', reason: message, fix: 'press' } : refused(message);
    }
    if (error instanceof AuthError) return refused(SAY.code);
    if (error instanceof HostError && error.message === SAY.local) return NEEDS_HERE;
    if (error instanceof HostError) return refused(error.message);
    return this.silent(id);
  }

  /** Nothing answered a press. A machine that can be read all the same does not sleep, so it is not said to. */
  private silent(id: string): Failure {
    const machine = this.deps.machine(id);
    if (machine?.status === 'online') return refused(SAY.silent);
    return asleep(this.kinds(id), machine?.host.name ?? this.deps.link(id)?.label ?? id, Boolean(machine));
  }

  /** Whether one press can pair this machine: this device always, another only when this device's T3 links to it. */
  private again(id: string, here: boolean): 'press' | 'link' {
    const link = this.deps.link(id);
    return here || (link && !link.narrow && !localCredentialProblem(this.deps.config)) ? 'press' : 'link';
  }

  private state(machine: T3HostAdapter): MachineConnection['state'] {
    const { status, host } = machine;
    if (status === 'disabled') return 'off';
    if (status === 'online') return machine.canReply ? 'connected' : 'read_only';
    if (status === 'compatibility') return 'history';
    if (status === 'sign_in') return 'refused';
    // A route answers, so its connection is on its way.
    return status === 'connecting' || host.activeRoute ? 'connecting' : 'asleep';
  }

  /** How a paired machine stands. */
  paired(machine: T3HostAdapter): MachineConnection {
    const { id, activeRoute: route } = machine.host;
    const inUse = { route, ...standby(machine.host, machine.kinds) };
    const here = this.key(id) === '';
    const state = this.state(machine);
    if (state === 'off') return { state, route: null, reason: SAY.off, fix: null };
    let attempt = this.attempt(id);
    // A press that found it asleep says nothing about it once it answers, nor one that was refused once it sleeps.
    if (attempt?.failure && (state === 'connected' ||
        (state === 'asleep' && !here && attempt.failure.state === 'refused') ||
        (state === 'read_only' && attempt.failure.state === 'asleep' && attempt.failure !== NEEDS_HERE))) {
      this.attempts.delete(this.key(id));
      attempt = undefined;
    }
    if (state === 'connected') return { state, ...inUse, reason: null, fix: null };
    if (state === 'connecting' || (attempt && !attempt.failure)) return connecting;
    if (state === 'read_only') {
      const fix = attempt?.failure?.fix ?? this.again(id, here);
      return { state, ...inUse, reason: attempt?.failure?.reason ?? (fix === 'link' ? SAY.standard : SAY.readOnly), fix };
    }
    if (state === 'history') {
      const { reason, fix } = attempt?.failure ?? this.hereProblem() ?? { reason: SAY.history, fix: 'press' as const };
      return { state, route: null, reason, fix };
    }
    // A pairing link still connects a machine that T3 here no longer links to.
    if (attempt?.failure) return { route: null, ...attempt.failure, fix: attempt.failure.fix ?? (here ? null : this.again(id, here)) };
    if (state === 'refused') return { state, route: null, reason: SAY.ended, fix: this.again(id, here) };
    if (here) return { route: null, ...(this.hereProblem() ?? { state: 'asleep', reason: t3NotAnsweringMessage(t3InstallState(this.deps.config)), fix: 'press' }) };
    if (this.tooSoon(id)) return connecting;
    return { route: null, ...asleep(machine.kinds, machine.host.name, true) };
  }

  /** How a machine this device's T3 links to stands before it is connected. */
  linked(link: Linked): MachineConnection {
    const attempt = this.attempt(link.environmentId);
    if (attempt) return attempt.failure ? { route: null, ...attempt.failure } : connecting;
    if (link.narrow) return { route: null, ...REFUSED.link_access };
    if (link.status === 'expired') return { route: null, ...REFUSED.expired };
    if (link.unusable) return { route: null, ...refused(SAY.address, 'link') };
    const fix = this.again(link.environmentId, false);
    if (fix === 'press' && this.hereClosed) return { route: null, ...NEEDS_HERE };
    if (link.status === 'unreachable') return { route: null, ...asleep(new Set(link.targets.map((to) => to.kind)), link.label, false) };
    return { state: 'ready', route: null, reason: null, fix };
  }

  /** A machine only another machine's T3 links to, or that the scan found: it takes a link from its own T3. */
  elsewhere(): MachineConnection {
    return { state: 'ready', route: null, reason: null, fix: 'link' };
  }

  /** What keeps this device from being connected whatever T3 answers, or null. */
  private hereProblem(): Failure | null {
    const { config } = this.deps;
    const profile = t3ProfileProblem(config);
    if (profile) return t3ProfileState(config) === 'unreadable' ? { state: 'asleep', reason: profile, fix: 'press' } : refused(profile, null);
    const problem = localCredentialProblem(config);
    if (!problem) return null;
    const install = t3InstallState(config);
    if (install !== 'ready') return { state: 'asleep', reason: t3NotAnsweringMessage(install), fix: 'press' };
    // Only a link reaches a T3 folder its command cannot be pointed at.
    return refused(problem.message, problem.status === 400 ? 'link' : 'press');
  }

  /** How this device stands while it is not connected: what a press would meet. T3 is asked at most every other second. */
  async here(): Promise<{ connection: MachineConnection; opening: boolean }> {
    const attempt = this.attempt(this.deps.config.t3EnvironmentId);
    if (attempt && !attempt.failure) return { connection: connecting, opening: false };
    // A T3 that was never here is missing to nobody. Its files say it, so T3 is not asked.
    if (withoutT3(this.deps.config)) {
      this.hereSilent = false;
      return {
        connection: { state: 'absent', route: null, reason: t3InstallState(this.deps.config) === 'not_opened' ? SAY.unopened : SAY.absent, fix: null },
        opening: false,
      };
    }
    if (!this.hereCheck || Date.now() - this.hereCheck.at > 2_000) this.hereCheck = { at: Date.now(), done: this.lookHere() };
    const now = await this.hereCheck.done;
    this.hereSilent = now.connection.state === 'asleep';
    // T3 was closed when the press failed, and is open now.
    return attempt?.failure && !(attempt.failure.state === 'asleep' && now.connection.state === 'ready')
      ? { connection: { route: null, ...attempt.failure }, opening: false }
      : now;
  }

  private async lookHere(): Promise<{ connection: MachineConnection; opening: boolean }> {
    const problem = this.hereProblem();
    if (problem) return { connection: { route: null, ...problem }, opening: problem.reason === T3_COMMAND_MISSING };
    try {
      this.hereName = (await discoverLocal(this.deps.config, this.limit(3_000))).info.label;
      return { connection: { state: 'ready', route: null, reason: null, fix: 'press' }, opening: false };
    } catch {
      const install = t3InstallState(this.deps.config);
      return { connection: { state: 'asleep', route: null, reason: t3NotAnsweringMessage(install), fix: 'press' }, opening: install === 'ready' };
    }
  }

  /** Presses on machines that T3 lists no longer, such as one removed there while its row was on screen. */
  leftovers(shown: (id: string) => boolean): { environmentId: string; label: string; connection: MachineConnection }[] {
    return [...this.attempts.keys()].flatMap((id) => {
      const attempt = id && !shown(id) ? this.attempt(id) : undefined;
      return attempt ? [{
        environmentId: id, label: attempt.label, connection: attempt.failure ? { route: null, ...attempt.failure } : connecting,
      }] : [];
    });
  }

  /** Waits until T3 lists no session that a press made. */
  async ended() {
    await this.asker.ended();
  }
}
