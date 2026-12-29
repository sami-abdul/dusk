import { BRAND } from '@dusk/shared/brand';
import { insideT3LeavingSchema, insideT3WindowSchema } from '@dusk/shared/schemas';
import type { InsideT3State } from '@dusk/shared/types';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { isHere } from '../access/where-from.js';
import type { InsideT3 } from './index.js';

/** Behind the server's sign-in and origin checks, like the rest of `/api`. All but the first are for this computer alone. */
export function registerInsideT3Routes(app: FastifyInstance, inside: InsideT3): void {
  const onlyHere = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!isHere(req)) return reply.code(403).send({ error: `Do this on the computer that ${BRAND.name} runs on.` });
  };

  app.get('/api/inside-t3', async (req): Promise<InsideT3State> =>
    isHere(req) ? inside.state() : { here: false, listing: await inside.listing() });

  // The answer comes at once, and the page asks how far it is.
  app.post('/api/inside-t3', { preHandler: onlyHere }, async (_req, reply) => {
    void inside.setUp();
    return reply.code(202).send(await inside.state());
  });

  app.post('/api/inside-t3/leaving', { preHandler: onlyHere }, async (req) => {
    await inside.leave(insideT3LeavingSchema.parse(req.body).leaving);
    return inside.state();
  });

  app.delete('/api/inside-t3', { preHandler: onlyHere }, async () => {
    if (inside.isLeaving()) await inside.takeAwaySoon();
    return inside.state();
  });

  app.post('/api/inside-t3/window', { preHandler: onlyHere }, async (req, reply) => {
    // It can fetch a build, and nobody waits for that.
    void inside.heard(insideT3WindowSchema.parse(req.body)).catch(() => {});
    return reply.code(204).send();
  });
}
