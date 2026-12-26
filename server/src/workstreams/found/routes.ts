import {
  workBuildChangeSchema, workGroupChangeSchema, workGroupMakeSchema, workPlaceMoveSchema, workstreamChangeSchema, workstreamDismissSchema,
  workstreamMergeSchema, workstreamsUndoSchema,
} from '@dusk/shared/schemas';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { FoundWorkstreams } from './service.js';

const url = '/api/workstreams';
const moveAt = z.object({ workstream: z.string().min(1).optional() });
const landedAsk = z.object({ before: z.string().max(2100).refine((value) => {
  const [date, id, extra] = value.split('|');
  return z.string().datetime({ offset: true }).safeParse(date).success && extra === undefined && (id === undefined || id.startsWith('pull:'));
}, 'Say before which day they landed.') });

/**
 * What setup's workstreams step and the Workstreams page read and change. Each change answers with the
 * whole list. An ID that is gone answers 404, a text that another window changed 409, and a bad body 400, all in words
 * for the person.
 */
export function registerFoundWorkstreamsRoutes(app: FastifyInstance, found: FoundWorkstreams): void {
  const idOf = (req: { params: unknown }) => (req.params as { id: string }).id;
  const fresh = (reply: FastifyReply) => reply.header('Cache-Control', 'private, no-store');

  app.get(url, async (_req, reply) => {
    fresh(reply);
    return found.look();
  });
  app.get(`${url}/:id`, async (req, reply) => {
    fresh(reply);
    return found.detail(idOf(req));
  });
  app.get(`${url}/:id/builds`, async (req, reply) => {
    fresh(reply);
    return found.landed(idOf(req), landedAsk.parse(req.query).before);
  });
  app.get(`${url}/groups/:id`, async (req, reply) => {
    fresh(reply);
    return found.groupDetail(idOf(req));
  });
  app.post(`${url}/find`, async () => found.find());
  app.patch(`${url}/:id`, async (req) => found.change(idOf(req), workstreamChangeSchema.parse(req.body)));
  app.post(`${url}/:id/dismiss`, async (req) => found.dismiss(idOf(req), workstreamDismissSchema.parse(req.body)));
  app.post(`${url}/:id/restore`, async (req) => found.restore(idOf(req)));
  app.post(`${url}/:id/merge`, async (req) => found.merge(idOf(req), workstreamMergeSchema.parse(req.body).into));
  app.patch(`${url}/builds/:id`, async (req) => found.moveBuild(idOf(req), workBuildChangeSchema.parse(req.body), moveAt.parse(req.query).workstream));
  app.patch(`${url}/places/:id`, async (req) => found.move(idOf(req), workPlaceMoveSchema.parse(req.body)));
  app.post(`${url}/finished/:id/seen`, async (req) => found.looksGood(idOf(req)));
  app.post(`${url}/undo`, async (req) => found.undo(workstreamsUndoSchema.parse(req.body).undo));
  app.post(`${url}/groups`, async (req) => found.makeGroup(workGroupMakeSchema.parse(req.body).name));
  app.patch(`${url}/groups/:id`, async (req) => found.changeGroup(idOf(req), workGroupChangeSchema.parse(req.body)));
}
