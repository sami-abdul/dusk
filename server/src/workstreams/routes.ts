import { workstreamContextUpdateSchema } from '@dusk/shared/schemas';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { ContextService } from '../contexts/service.js';
import type { TrackerSnapshot, WorkstreamContext } from '../types.js';
import { createTrackerWorkstreamsService, type SourceSnapshot, type TrackerDependencies } from './service.js';

type Dependencies = TrackerDependencies & { contexts: Pick<ContextService, 'assignWorkstream' | 'placeWorkstreams'> };

export function registerTrackerWorkstreamsRoutes(app: FastifyInstance, { contexts, ...deps }: Dependencies) {
  const tracker = createTrackerWorkstreamsService(deps);
  const url = '/api/workstreams/tracker';

  // Contexts are added after the read, so a new choice shows without asking the trackers again.
  async function respond(reply: FastifyReply, read: Promise<SourceSnapshot>): Promise<TrackerSnapshot> {
    reply.header('Cache-Control', 'private, no-store');
    const snapshot = await read;
    return { ...snapshot, workstreams: contexts.placeWorkstreams(snapshot.workstreams) };
  }
  app.get(url, (_req, reply) => respond(reply, tracker.get()));
  app.post(url + '/refresh', (_req, reply) => respond(reply, tracker.get(true)));

  app.patch(url + '/:workstreamId/context', async (req, reply): Promise<WorkstreamContext> => {
    const { workstreamId } = req.params as { workstreamId: string };
    const { contextId } = workstreamContextUpdateSchema.parse(req.body);
    const row = (await tracker.latest()).workstreams.find(({ id }) => id === workstreamId);
    if (!row) return reply.code(404).send({ error: 'This workstream is no longer listed. Refresh and try again.' });
    contexts.assignWorkstream(workstreamId, contextId);
    const [placed] = contexts.placeWorkstreams([row]);
    return { id: placed.id, contextId: placed.contextId, contextLabel: placed.contextLabel };
  });
}
