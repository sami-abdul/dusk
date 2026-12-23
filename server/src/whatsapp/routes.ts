import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { SyncEngine } from '../sync.js';
import type { WhatsAppIntake } from './intake.js';

const selectionSchema = z.object({
  allChats: z.boolean(),
  chatIds: z.array(z.string().min(1).max(200)).max(5000),
}).strict();

export interface WhatsAppRouteDeps {
  whatsapp: WhatsAppIntake;
  sync: Pick<SyncEngine, 'syncInBackground' | 'announce'>;
}

/** WhatsApp on the Mac. Every route sits behind the server's sign-in hook, like the rest of `/api`. */
export function registerWhatsAppRoutes(app: FastifyInstance, { whatsapp, sync }: WhatsAppRouteDeps): void {
  const refresh = () => sync.syncInBackground('after a WhatsApp change');

  app.get('/api/whatsapp', async (_req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return whatsapp.status();
  });

  app.post('/api/whatsapp/connect', async () => whatsapp.connect());

  app.get('/api/whatsapp/chats', async (_req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return whatsapp.chats();
  });

  app.put('/api/whatsapp/selection', async (req) => {
    const status = whatsapp.setSelection(selectionSchema.parse(req.body));
    sync.announce();
    refresh();
    return status;
  });

  app.post('/api/whatsapp/disconnect', async () => {
    const status = whatsapp.disconnect();
    sync.announce();
    return status;
  });
}
