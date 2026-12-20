import { ventureVisibilityUpdateSchema } from '@dusk/shared/schemas';
import type { FastifyInstance } from 'fastify';
import type { SyncEngine } from '../sync.js';
import { UnknownVentureError, type VentureVisibilityService } from './service.js';

export const BACKGROUND_SYNC_NOTE = 'Hidden ventures keep syncing and running in the background.';

export interface VentureVisibilityRouteDeps {
  visibility: VentureVisibilityService;
  /** Its snapshot carries the state, with the counts of paired machines added. */
  sync: Pick<SyncEngine, 'buildSnapshot' | 'emitSnapshot'>;
}

export function registerVentureVisibilityRoutes(
  app: FastifyInstance,
  { visibility, sync }: VentureVisibilityRouteDeps
): void {
  app.get('/api/settings/ventures', async (_req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return { ...sync.buildSnapshot().ventureVisibility, backgroundSyncNote: BACKGROUND_SYNC_NOTE };
  });

  app.patch('/api/settings/ventures', async (req, reply) => {
    try {
      visibility.update(ventureVisibilityUpdateSchema.parse(req.body));
    } catch (err) {
      if (err instanceof UnknownVentureError) return reply.code(400).send({ error: err.message });
      throw err;
    }
    // Every open tab gets it, so they all change at once.
    const snapshot = sync.emitSnapshot();
    return { ok: true, ...snapshot.ventureVisibility, backgroundSyncNote: BACKGROUND_SYNC_NOTE, snapshot };
  });
}
