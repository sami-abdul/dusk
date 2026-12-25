import { workMessageChangeSchema, workPersonChangeSchema, workReminderMakeSchema } from '@dusk/shared/schemas';
import type { FastifyInstance } from 'fastify';
import type { WorkMessages } from './service.js';

const url = '/api/workstreams';

/**
 * What was said about the tasks and the builds of a workstream. What is gone answers 404 and what cannot be done 409, in
 * words for the person. Nothing here sends a message.
 */
export function registerWorkMessagesRoutes(app: FastifyInstance, messages: WorkMessages): void {
  const idOf = (req: { params: unknown }) => (req.params as { id: string }).id;

  app.get(`${url}/:id/messages`, async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return messages.answer(idOf(req));
  });
  app.patch(`${url}/messages/:id`, async (req) => {
    messages.change(idOf(req), workMessageChangeSchema.parse(req.body));
    return { ok: true };
  });
  app.patch(`${url}/people/:id`, async (req) => {
    messages.changePerson(idOf(req), workPersonChangeSchema.parse(req.body));
    return { ok: true };
  });
  app.post(`${url}/:id/reminders`, async (req) => messages.remind(idOf(req), workReminderMakeSchema.parse(req.body)));
}
