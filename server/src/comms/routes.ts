import { commsItemIdOf } from '@dusk/shared/comms-people';
import type { FastifyInstance } from 'fastify';
import { isHidden } from '../contexts/service.js';
import type { CommsItemResponse } from '../types.js';
import { aboutPerson, type AboutDeps } from './about.js';

/** Comms as people. Every route sits behind the server's sign-in hook, like the rest of `/api`. */
export function registerCommsPeopleRoutes(app: FastifyInstance, comms: AboutDeps): void {
  const { store, people, hiddenGroups } = comms;

  // The snapshot carries the conversations that wait and the newest others. This has the rest.
  app.get('/api/comms/items/:id', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const { id } = req.params as { id: string };
    // First, because it files what is stored under the groups as they are now.
    const hidden = hiddenGroups();
    const item = store.getCommsById(commsItemIdOf(id));
    if (!item || isHidden(item, hidden)) {
      return reply.code(404).send({ error: 'This conversation is no longer in Comms.' });
    }
    return { item, person: people.personOf(item.id, hidden) } satisfies CommsItemResponse;
  });

  app.get('/api/comms/people/:id/about', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const about = aboutPerson((req.params as { id: string }).id, comms);
    return about ?? reply.code(404).send({ error: 'This person is no longer in Comms.' });
  });
}
