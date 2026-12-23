import { commsItemIdOf } from '@dusk/shared/comms-people';
import type { FastifyInstance } from 'fastify';
import type { CommsItemResponse } from '../types.js';
import { aboutPerson } from './about.js';
import type { CommsAccess } from './summaries.js';

/** Comms as people. Every route sits behind the server's sign-in hook, like the rest of `/api`. */
export function registerCommsPeopleRoutes(app: FastifyInstance, comms: CommsAccess): void {
  const { store, people, hiddenWorkspaces } = comms;
  const isHidden = (workspace: string) => hiddenWorkspaces().includes(workspace);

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
    const about = person && !isHidden(person.workspace) ? aboutPerson(person.id, comms) : null;
    return about ?? reply.code(404).send({ error: 'This person is no longer in Comms.' });
  });
}
