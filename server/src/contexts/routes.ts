import { contextVisibilityUpdateSchema } from '@dusk/shared/schemas';
import type { FastifyInstance } from 'fastify';
import type { SyncEngine } from '../sync.js';
import type { ContextService } from './service.js';

export const BACKGROUND_SYNC_NOTE = 'Hidden groups stay up to date.';

export interface ContextRouteDeps {
  contexts: ContextService;
  /** Its snapshot carries the state, with the counts of paired machines added. */
  sync: Pick<SyncEngine, 'buildSnapshot' | 'emitSnapshot'> & { reconcileBroughtDrafts?: () => unknown };
  /** The list of workstreams shows which groups are hidden too. */
  changed?: () => void;
}

export function registerContextRoutes(app: FastifyInstance, { contexts, sync, changed }: ContextRouteDeps): void {
  app.get('/api/settings/contexts', async (_req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return { ...sync.buildSnapshot().contextVisibility, backgroundSyncNote: BACKGROUND_SYNC_NOTE };
  });

  app.patch('/api/settings/contexts', async (req) => {
    contexts.update(contextVisibilityUpdateSchema.parse(req.body));
    sync.reconcileBroughtDrafts?.();
    // Every open tab gets it, so they all change at once.
    const snapshot = sync.emitSnapshot();
    changed?.();
    return { ok: true, ...snapshot.contextVisibility, backgroundSyncNote: BACKGROUND_SYNC_NOTE, snapshot };
  });
}
