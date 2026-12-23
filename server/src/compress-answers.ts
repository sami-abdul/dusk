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

/** Whether the browser takes gzip. A weight of zero says no. */
function takesGzip(req: FastifyRequest): boolean {
  const named = /\bgzip\b\s*(?:;\s*q=([\d.]+))?/i.exec(String(req.headers['accept-encoding'] ?? ''));
  return named !== null && Number(named[1] ?? 1) > 0;
}

/**
 * Sends long text answers compressed to another device. This computer reads them sooner as they are.
 * Files come with compressed copies from the build, and are passed on as they are.
 */
export function compressAnswers(app: FastifyInstance): void {
  app.addHook('onSend', async (req, reply, payload) => {
    let answer = payload;
    if (typeof payload === 'string' && payload.length >= LEAST_LETTERS && !reply.hasHeader('content-encoding')
      && takesGzip(req) && !isOnThisComputer(req)) {
      reply.header('Content-Encoding', 'gzip');
      answer = await pack(payload, { level: 5 });
    }
    // Also on an answer that goes as it is: another browser may get the same address compressed.
    reply.header('Vary', [reply.getHeader('vary'), 'Accept-Encoding'].filter(Boolean).join(', '));
    return answer;
  });
}
