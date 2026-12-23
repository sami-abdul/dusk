import { commsItemIdOf } from '@dusk/shared/comms-people';
import type { FastifyInstance } from 'fastify';
import type { ContextService } from '../contexts/service.js';
import type { Store } from '../db.js';
import type { CommsItemResponse } from '../types.js';
import type { CommsPeople } from './people.js';

export interface CommsPeopleRouteDeps {
  store: Store;
  people: CommsPeople;
  contexts: ContextService;
}

/** Comms as people. Every route sits behind the server's sign-in hook, like the rest of `/api`. */
export function registerCommsPeopleRoutes(app: FastifyInstance, { store, people, contexts }: CommsPeopleRouteDeps): void {
  // The snapshot carries the conversations that wait and the newest others. This has the rest.
  app.get('/api/comms/items/:id', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const { id } = req.params as { id: string };
    const item = store.getCommsById(commsItemIdOf(id));
    if (!item || contexts.getState().hiddenWorkspaceIds.includes(item.workspace)) {
      return reply.code(404).send({ error: 'This conversation is no longer in Comms.' });
    }
    return { item, person: people.personOf(item.id) } satisfies CommsItemResponse;
  });
}
