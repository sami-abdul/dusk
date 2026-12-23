import type { FastifyInstance } from 'fastify';

/** The routes that answer without a sign-in. Adding one here is a decision, never a side effect. */
export const OPEN = [
  'GET /api/health', 'HEAD /api/health', 'POST /api/auth/session', 'POST /api/onboarding/mobile-pair-redeem',
  // A browser opens these two by itself while signing in to a tool, and each asks for its own proof.
  'GET /api/connectors/:id/sign-in/open', 'GET /api/connectors/:id/sign-in/return',
];

/** Every API route the server registers, read from the server itself so a new one is covered too. */
export function apiRoutes(app: Pick<FastifyInstance, 'printRoutes'>): Array<{ method: string; url: string }> {
  const parents: string[] = [];
  const routes: Array<{ method: string; url: string }> = [];
  for (const line of app.printRoutes({ commonPrefix: false }).split('\n')) {
    const match = /^((?:│ {3}| {4})*)(?:├── |└── )(.*?)(?: \(([A-Z, ]+)\))?$/.exec(line);
    if (!match) continue;
    const depth = match[1].length / 4;
    const url = (depth ? parents[depth - 1] : '') + match[2];
    parents[depth] = url;
    if (!url.startsWith('/api/')) continue;
    for (const method of match[3]?.split(', ') ?? []) routes.push({ method, url });
  }
  return routes;
}
