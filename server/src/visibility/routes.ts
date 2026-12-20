import { ventureVisibilityUpdateSchema } from '@dusk/shared/schemas';
import type { FastifyInstance } from 'fastify';
import type { DashboardSnapshot } from '../types.js';
import { UnknownVentureError, type VentureVisibilityService } from './service.js';

export const BACKGROUND_SYNC_NOTE = 'Hidden ventures keep syncing and running in the background.';

export interface VentureVisibilityRouteDeps {
  visibility: VentureVisibilityService;
  /** Sends the current snapshot to every open tab and returns it. */
  emitSnapshot: () => DashboardSnapshot;
}

export function registerVentureVisibilityRoutes(
  app: FastifyInstance,
  { visibility, emitSnapshot }: VentureVisibilityRouteDeps
): void {
  app.get('/api/settings/ventures', async (_req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return { ...visibility.getState(), backgroundSyncNote: BACKGROUND_SYNC_NOTE };
  });

  app.patch('/api/settings/ventures', async (req, reply) => {
    try {
      visibility.update(ventureVisibilityUpdateSchema.parse(req.body));
    } catch (err) {
      if (err instanceof UnknownVentureError) return reply.code(400).send({ error: err.message });
      throw err;
    }
    const snapshot = emitSnapshot();
    return { ok: true, ...snapshot.ventureVisibility, backgroundSyncNote: BACKGROUND_SYNC_NOTE, snapshot };
  });
}
