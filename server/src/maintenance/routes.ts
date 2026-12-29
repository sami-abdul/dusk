import {
  maintenanceAskedSchema, maintenanceNewSchema, maintenanceSaySchema, maintenanceStopSchema, maintenanceUndoSchema, rememberedNewSchema, rememberedTextSchema,
} from '@dusk/shared/schemas';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { MaintenanceChat, RememberedAnswer } from '../types.js';
import type { MaintenanceAgent, NotTaken } from './agent.js';
import type { Remembered } from './remembered.js';

/** The chats with the maintenance agent, and what the person said about their work. */
export function registerMaintenanceRoutes(app: FastifyInstance, { agent, remembered }: { agent: MaintenanceAgent; remembered: Remembered }): void {
  const answer = (reply: FastifyReply, chat: MaintenanceChat | NotTaken) => ('refused' in chat ? reply.code(chat.gone ? 410 : 409).send({ error: chat.refused }) : chat);

  app.get('/api/maintenance', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return agent.chat(maintenanceAskedSchema.parse(req.query).asked);
  });
  app.get('/api/maintenance/chats', async (_req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return agent.previous();
  });
  app.post('/api/maintenance/say', async (req, reply) => answer(reply, agent.say(maintenanceSaySchema.parse(req.body))));
  app.post('/api/maintenance/stop', async (req) => agent.stop(maintenanceStopSchema.parse(req.body).answer));
  app.post('/api/maintenance/undo', async (req) => agent.undo(maintenanceUndoSchema.parse(req.body)));
  app.post('/api/maintenance/new', async (req) => agent.new(maintenanceNewSchema.parse(req.body).chat));
  app.post('/api/maintenance/open', async (req, reply) => answer(reply, agent.open(maintenanceNewSchema.parse(req.body).chat)));
  app.post('/api/maintenance/delete', async (req) => agent.delete(maintenanceNewSchema.parse(req.body).chat));
  app.post('/api/maintenance/bring-back', async (req, reply) => answer(reply, agent.bringBack(maintenanceNewSchema.parse(req.body).chat)));

  const sentences = (): RememberedAnswer => ({ sentences: remembered.all() });
  app.get('/api/maintenance/remembered', async (_req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return sentences();
  });
  app.post('/api/maintenance/remembered', async (req) => {
    remembered.add(rememberedNewSchema.parse(req.body));
    return sentences();
  });
  app.put('/api/maintenance/remembered/:id', async (req) => {
    remembered.change((req.params as { id: string }).id, rememberedTextSchema.parse(req.body).text);
    return sentences();
  });
  app.delete('/api/maintenance/remembered/:id', async (req) => {
    remembered.remove((req.params as { id: string }).id);
    return sentences();
  });
}
