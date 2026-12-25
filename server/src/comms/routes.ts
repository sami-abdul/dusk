import { commsDisplayName, commsItemIdOf, namesNobody } from '@dusk/shared/comms-people';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { isHidden } from '../contexts/service.js';
import type { SyncEngine } from '../sync.js';
import type { CommsItemResponse, MyNameResponse } from '../types.js';
import { aboutPerson, type AboutDeps } from './about.js';
import type { WhoIsMe } from './me.js';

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

const myNameRequest = z.object({
  name: z.string().trim().min(1).max(300).refine((name) => !namesNobody(commsDisplayName(name))),
  mine: z.boolean().nullable(),
});

/** "This is me" and "This is not me" on a name in Comms, and with `mine: null` the way back. It counts in every conversation. */
export function registerMyNamesRoute(app: FastifyInstance, me: WhoIsMe, sync: SyncEngine, onChanged?: () => void): void {
  app.put('/api/comms/my-names', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const { name, mine } = myNameRequest.parse(req.body);
    const before = me.say(name, mine);
    onChanged?.();
    return { before, snapshot: sync.emitSnapshot() } satisfies MyNameResponse;
  });
}
