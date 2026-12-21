import { AuthError, routeOrder, type Environment, type Health, type Route, type RouteKind } from './types.js';

type Probe = (route: Route, signal: AbortSignal) => Promise<void>;

export function selectRoute(host: Environment, now = Date.now(), manual = false): RouteKind | null {
  if (!host.enabled) return null;
  const current = host.routes.find((r) => r.kind === host.activeRoute && r.health === 'healthy');
  const order = host.preferredRoute ? [host.preferredRoute, ...routeOrder] : routeOrder;
  for (const kind of order) {
    const route = host.routes.find((r) => r.kind === kind);
    if (route?.health !== 'healthy') continue;
    if (!current || manual || route === current || (route.successes >= 3 && now - host.switchedAt >= 15_000)) {
      return kind;
    }
  }
  return current?.kind ?? null;
}

export class RouteManager {
  private checking?: Promise<void>;
  private pending = new Map<Route, AbortController>();

  constructor(readonly host: Environment, private readonly probe: Probe,
    private readonly changed: () => void, private readonly timeoutMs = 3500) {}

  select(manual = false) {
    const best = selectRoute(this.host, Date.now(), manual);
    if (this.host.activeRoute !== best) {
      this.host.activeRoute = best;
      this.host.switchedAt = Date.now();
    }
    this.changed();
  }

  drop(route: Route, unauthorized = false) {
    this.pending.get(route)?.abort();
    this.pending.delete(route);
    this.record(route, unauthorized ? 'unauthorized' : 'offline', null);
    this.select();
  }

  private record(route: Route, health: Health, latencyMs: number | null) {
    route.successes = health === 'healthy' ? Math.min(3, route.successes + 1) : 0;
    route.health = health;
    route.latencyMs = latencyMs;
    route.checkedAt = new Date().toISOString();
    if (health === 'healthy') route.lastSuccessAt = route.checkedAt;
  }

  private async check(route: Route) {
    const controller = new AbortController();
    this.pending.set(route, controller);
    const start = performance.now();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      await Promise.race([
        this.probe(route, controller.signal),
        new Promise<never>((_, reject) => controller.signal.addEventListener('abort', () => reject(new Error('Timed out')), { once: true })),
      ]);
      if (this.pending.get(route) !== controller) return;
      this.record(route, 'healthy', Math.round(performance.now() - start));
    } catch (error) {
      if (this.pending.get(route) !== controller) return;
      this.record(route, error instanceof AuthError ? 'unauthorized' : 'offline', null);
      if (this.host.activeRoute === route.kind) this.select();
    } finally {
      clearTimeout(timer);
      if (this.pending.get(route) === controller) this.pending.delete(route);
    }
  }

  refresh() {
    if (!this.host.enabled) return Promise.resolve();
    return this.checking ??= Promise.all(this.host.routes.map((r) => this.check(r)))
      .then(() => { if (this.host.enabled) this.select(); })
      .finally(() => { this.checking = undefined; });
  }

  stop() {
    for (const controller of this.pending.values()) controller.abort();
    this.pending.clear();
  }
}
