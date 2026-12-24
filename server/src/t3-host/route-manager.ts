import type { MachineConnection } from '@dusk/shared/types';
import { AuthError, HostError, routeOrder, type Environment, type Health, type Route, type RouteKind } from './types.js';

type Probe = (route: Route, signal: AbortSignal) => Promise<unknown>;

/** The order routes are tried in: the one the operator prefers, then Tailscale, LAN and T3 Connect. */
const ranked = (host: Environment): readonly RouteKind[] => host.preferredRoute ? [host.preferredRoute, ...routeOrder] : routeOrder;

/**
 * What stands behind the route in use: the ones that answer too and take over when it stops, and the
 * better one it switches to, which is one that answers before one that does not. `known` are the kinds
 * of address the machine has. One that never answered is no route yet.
 */
export function standby(host: Environment, known: ReadonlySet<RouteKind>): Pick<MachineConnection, 'reserve' | 'better'> {
  if (!host.activeRoute) return {};
  const order = [...new Set(ranked(host))];
  const health = (kind: RouteKind) => host.routes.find((r) => r.kind === kind)?.health;
  const reserve = order.filter((kind) => kind !== host.activeRoute && health(kind) === 'healthy');
  const ahead = order.slice(0, order.indexOf(host.activeRoute)).filter((kind) => known.has(kind) && health(kind) !== 'unauthorized');
  const better = ahead.find((kind) => reserve.includes(kind)) ?? ahead[0];
  return { ...(reserve.length ? { reserve } : {}), ...(better ? { better } : {}) };
}

export function selectRoute(host: Environment, now = Date.now(), manual = false): RouteKind | null {
  if (!host.enabled) return null;
  const current = host.routes.find((r) => r.kind === host.activeRoute && r.health === 'healthy');
  for (const kind of ranked(host)) {
    const route = host.routes.find((r) => r.kind === kind);
    if (route?.health !== 'healthy') continue;
    if (!current || manual || route === current || (route.successes >= 3 && now - host.switchedAt >= 15_000)) {
      return kind;
    }
  }
  return current?.kind ?? null;
}

/** Shortened in tests alone. */
export const ROUTE_BOUNDS = {
  /** How long the route in use may take to answer while it is watched: the first time, then once more. */
  answerMs: [2_000, 1_500],
  /** T3 Connect in reserve is checked this often at most, because each check goes through T3's relay. */
  reserveMs: 60_000,
  /** How long the first route that answers waits for a better one still being asked. */
  betterMs: 400,
  /** The least time between two checks of every route that a lost connection starts. */
  recheckMs: 5_000,
};

export class RouteManager {
  /**
   * The open connection on a route, if there is one: how many bytes it has brought so far, and whether it
   * still waits for the machine's first thread list.
   */
  connection: (route: Route) => { heard: number; loading: boolean } | undefined = () => undefined;
  private checking?: { force: boolean; done: Promise<void> };
  private pending = new Map<Route, AbortController>();
  private watching = false;
  private recheckedAt = -Infinity;
  private recheckLater?: NodeJS.Timeout;

  /**
   * `probe` checks a route with the machine's session. `look` only asks whether the machine answers
   * there, and needs no session.
   */
  constructor(readonly host: Environment, private readonly probe: Probe,
    private readonly changed: () => void, private readonly timeoutMs = 3500, private readonly look: Probe = probe) {}

  select(manual = false) {
    const best = selectRoute(this.host, Date.now(), manual);
    if (this.host.activeRoute !== best) {
      this.host.activeRoute = best;
      this.host.switchedAt = Date.now();
    }
    this.changed();
  }

  /** The route's connection ended. Another that answered last time takes over at once, and all are checked again. */
  drop(route: Route, unauthorized = false) {
    const news = route.health === 'healthy';
    this.pending.get(route)?.abort();
    this.pending.delete(route);
    this.record(route, unauthorized ? 'unauthorized' : 'offline', null);
    this.select();
    if (news && this.others(route).length) this.recheck();
  }

  /**
   * Checks every route after a lost connection. A T3 that says it is well and refuses each socket
   * would otherwise be asked without a pause, one route after the other.
   */
  private recheck() {
    if (this.recheckLater) return;
    const wait = this.recheckedAt + ROUTE_BOUNDS.recheckMs - performance.now();
    if (wait > 0) {
      this.recheckLater = setTimeout(() => { this.recheckLater = undefined; this.recheck(); }, wait).unref();
      return;
    }
    this.recheckedAt = performance.now();
    void this.refresh(true);
  }

  private others(route: Route) {
    return this.host.routes.filter((r) => r !== route && r.origin && r.health !== 'unauthorized');
  }

  private record(route: Route, health: Health, latencyMs: number | null) {
    route.successes = health === 'healthy' ? Math.min(3, route.successes + 1) : 0;
    route.health = health;
    route.latencyMs = latencyMs;
    route.checkedAt = new Date().toISOString();
    if (health === 'healthy') route.lastSuccessAt = route.checkedAt;
  }

  /** Runs a check for at most `ms`, whether or not it heeds its signal. */
  private async within(check: Probe, route: Route, ms: number, controller = new AbortController()) {
    const timer = setTimeout(() => controller.abort(), ms);
    try {
      await Promise.race([
        check(route, controller.signal),
        new Promise<never>((_, reject) => controller.signal.addEventListener('abort', () => reject(new Error('Timed out')), { once: true })),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Tells whether the connection on a route brought anything from now on. A long message fills a slow line
   * and leaves no room for a check, so a check that got no answer says nothing about the route then. A
   * connection that opened meanwhile counts too. It counts its bytes from nothing, so any other number is news.
   */
  private listen(route: Route): () => boolean {
    const before = this.connection(route)?.heard;
    return () => {
      const now = this.connection(route)?.heard;
      return now !== undefined && now !== before;
    };
  }

  private async check(route: Route) {
    const controller = new AbortController();
    this.pending.set(route, controller);
    const start = performance.now();
    const alive = this.listen(route);
    try {
      await this.within(this.probe, route, this.timeoutMs, controller);
      if (this.pending.get(route) !== controller) return;
      this.record(route, 'healthy', Math.round(performance.now() - start));
      this.pending.delete(route);
      if (!this.host.activeRoute) this.takeFirst(route);
    } catch (error) {
      if (this.pending.get(route) !== controller) return;
      // The connection brought something, so T3 is there, whatever a relay on the way answers. One that
      // waits for its first list ends by its own limit, so there no answer says nothing either. A T3 that
      // refuses the pairing counts all the same.
      const holds = alive() || (this.connection(route)?.loading && !(error instanceof HostError));
      if (holds && !(error instanceof AuthError)) return;
      this.record(route, error instanceof AuthError ? 'unauthorized' : 'offline', null);
      if (this.host.activeRoute === route.kind) this.select();
    } finally {
      if (this.pending.get(route) === controller) this.pending.delete(route);
    }
  }

  /** Checks one route now, such as a new one. A check of it that runs already counts no more. */
  async ask(route: Route) {
    await this.check(route);
    if (this.host.enabled) this.select();
  }

  /** With no route in use, one that hangs does not hold back one that answers. */
  private takeFirst(route: Route) {
    const order = ranked(this.host);
    const better = [...this.pending.keys()].some((r) => order.indexOf(r.kind) < order.indexOf(route.kind));
    if (!better) return this.select();
    setTimeout(() => { if (this.host.enabled && !this.host.activeRoute) this.select(); }, ROUTE_BOUNDS.betterMs).unref();
  }

  /** T3 Connect waits its turn while another route is in use, unless the operator prefers it. */
  private resting(route: Route) {
    return route.kind === 't3_connect' && this.host.activeRoute !== null && this.host.activeRoute !== route.kind &&
      this.host.preferredRoute !== route.kind && Date.now() - Date.parse(route.checkedAt ?? '') < ROUTE_BOUNDS.reserveMs;
  }

  /** Checks every route that is due, or all of them with `force`. */
  refresh(force = false): Promise<void> {
    if (!this.host.enabled) return Promise.resolve();
    if (this.checking && (this.checking.force || !force)) return this.checking.done;
    const pass = { force, done: Promise.resolve() };
    this.checking = pass;
    pass.done = Promise.all(this.host.routes.filter((r) => force || !this.resting(r)).map((r) => this.check(r)))
      .then(() => { if (this.host.enabled) this.select(); })
      .finally(() => { if (this.checking === pass) this.checking = undefined; });
    return pass.done;
  }

  /**
   * Looks whether the route in use still answers, while another could take over. After two misses in
   * a row the others are checked, and the first that answers takes over. When none does, the route in
   * use stays, because a busy T3 answers slowly everywhere and its connection may still hold.
   */
  async watch(): Promise<void> {
    const { host } = this;
    const route = host.routes.find((r) => r.kind === host.activeRoute);
    if (this.watching || !host.enabled || !route?.origin) return;
    const others = this.others(route);
    // T3 Connect in use with nothing better in sight is left to its own connection's heartbeat.
    if (!others.length || (route.kind === 't3_connect' && !others.some((r) => r.health === 'healthy'))) return;
    this.watching = true;
    const alive = this.listen(route);
    try {
      for (const ms of ROUTE_BOUNDS.answerMs) {
        try {
          await this.within(this.look, route, ms);
          return;
        } catch {
          // Asked once more, then the others are.
        }
      }
      const stuck = () => host.enabled && host.activeRoute === route.kind && host.routes.includes(route) && !alive();
      if (!stuck()) return;
      // Only one that answers now may take over, not one that did a while ago.
      for (const other of others) other.health = 'unknown';
      await Promise.all(others.map(async (other) => {
        await this.check(other);
        if (other.health === 'healthy' && stuck()) this.drop(route);
      }));
    } finally {
      this.watching = false;
    }
  }

  stop() {
    clearTimeout(this.recheckLater);
    this.recheckLater = undefined;
    for (const controller of this.pending.values()) controller.abort();
    this.pending.clear();
  }
}
