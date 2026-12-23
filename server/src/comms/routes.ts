import { commsItemIdOf } from '@dusk/shared/comms-people';
import type { FastifyInstance } from 'fastify';
import type { ContextService } from '../contexts/service.js';
import type { Store } from '../db.js';
import type { CommsItemResponse, RuntimeConfig } from '../types.js';
import { aboutPerson } from './about.js';
import { LinkedWork, type ThreadsTitled } from './linked-work.js';
import type { CommsPeople } from './people.js';

export interface CommsPeopleRouteDeps {
  store: Store;
  people: CommsPeople;
  contexts: ContextService;
  config: Pick<RuntimeConfig, 'operatorNames'>;
  threadsTitled: ThreadsTitled;
}

/** Comms as people. Every route sits behind the server's sign-in hook, like the rest of `/api`. */
export function registerCommsPeopleRoutes(
  app: FastifyInstance, { store, people, contexts, config, threadsTitled }: CommsPeopleRouteDeps
): void {
  const linkedWork = new LinkedWork(store, threadsTitled);
  const isHidden = (workspace: string) => contexts.getState().hiddenWorkspaceIds.includes(workspace);

  // The snapshot carries the conversations that wait and the newest others. This has the rest.
  app.get('/api/comms/items/:id', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const { id } = req.params as { id: string };
    const item = store.getCommsById(commsItemIdOf(id));
    if (!item || isHidden(item.workspace)) {
      return reply.code(404).send({ error: 'This conversation is no longer in Comms.' });
    }
    return { item, person: people.personOf(item.id) } satisfies CommsItemResponse;
  });

  app.get('/api/comms/people/:id/about', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const person = people.personOf((req.params as { id: string }).id);
    const about = person && !isHidden(person.workspace) ? aboutPerson(person.id, { store, people, linkedWork, config }) : null;
    return about ?? reply.code(404).send({ error: 'This person is no longer in Comms.' });
  });
}
