import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import type { FastifyInstance, FastifyRequest } from 'fastify';

const pack = promisify(gzip);

/** A shorter answer fits one network packet either way. */
const LEAST_LETTERS = 1_400;

/** A phone that comes in through Tailscale also arrives over the loopback, with the header its proxy adds. */
function isOnThisComputer(req: FastifyRequest): boolean {
  return req.headers['x-forwarded-for'] === undefined && /^(?:::1|(?:::ffff:)?127\..*)$/.test(req.socket.remoteAddress ?? '');
}

/**
 * Sends long text answers compressed to another device. This computer reads them sooner as they are.
 * Files come with compressed copies from the build, and are passed on as they are.
 */
export function compressAnswers(app: FastifyInstance): void {
  app.addHook('onSend', async (req, reply, payload) => {
    let answer = payload;
    if (typeof payload === 'string' && payload.length >= LEAST_LETTERS && !reply.hasHeader('content-encoding')
      && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? '')) && !isOnThisComputer(req)) {
      reply.header('Content-Encoding', 'gzip');
      answer = await pack(payload, { level: 5 });
    }
    if (reply.hasHeader('content-encoding')) {
      reply.header('Vary', [reply.getHeader('vary'), 'Accept-Encoding'].filter(Boolean).join(', '));
    }
    return answer;
  });
}
