import type { FastifyInstance, FastifyReply } from 'fastify';
import { createTrackerWorkstreamsService, type TrackerDependencies } from './service.js';

export function registerTrackerWorkstreamsRoutes(app: FastifyInstance, deps: TrackerDependencies) {
  const get = createTrackerWorkstreamsService(deps);
  function respond(reply: FastifyReply, refresh: boolean) {
    reply.header('Cache-Control', 'private, no-store');
    return get(refresh);
  }
  app.get('/api/workstreams/tracker', (_req, reply) => respond(reply, false));
  app.post('/api/workstreams/tracker/refresh', (_req, reply) => respond(reply, true));
}
