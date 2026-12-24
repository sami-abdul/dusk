import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { SyncEngine } from '../sync.js';
import type { WhatsAppIntake } from './intake.js';

const selectionSchema = z.object({
  allChats: z.boolean(),
  chatIds: z.array(z.string().min(1).max(200)).max(50_000),
}).strict();
/** Room for that many IDs, which the usual limit of 1 MB is not. */
const SELECTION_BODY_LIMIT = 4 * 1024 * 1024;

/** `now=1`: the user pressed for this check. */
const checkSchema = z.object({ now: z.literal('1').optional() });

export interface WhatsAppRouteDeps {
  whatsapp: WhatsAppIntake;
  sync: Pick<SyncEngine, 'syncInBackground' | 'announce'>;
}

/** WhatsApp on the Mac. Every route sits behind the server's sign-in hook, like the rest of `/api`. */
export function registerWhatsAppRoutes(app: FastifyInstance, { whatsapp, sync }: WhatsAppRouteDeps): void {
  const refresh = () => sync.syncInBackground('after a WhatsApp change');

  app.get('/api/whatsapp', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return whatsapp.status(checkSchema.parse(req.query).now === '1');
  });

  app.post('/api/whatsapp/connect', async () => {
    const status = await whatsapp.connect();
    sync.announce();
    return status;
  });

  app.get('/api/whatsapp/chats', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return whatsapp.chats(checkSchema.parse(req.query).now === '1');
  });

  app.put('/api/whatsapp/selection', { bodyLimit: SELECTION_BODY_LIMIT }, async (req) => {
    const status = await whatsapp.setSelection(selectionSchema.parse(req.body));
    sync.announce();
    refresh();
    return status;
  });

  app.post('/api/whatsapp/disconnect', async () => {
    const status = await whatsapp.disconnect();
    sync.announce();
    return status;
  });
}
