import { workstreamContextUpdateSchema } from '@dusk/shared/schemas';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { askerStillIn, SIGNED_OUT_UNSAVED } from '../access/asker.js';
import type { ContextService } from '../contexts/service.js';
import type { TrackerSnapshot, WorkstreamContext, WorkstreamSource, WorkstreamsUpdatedEvent } from '../types.js';
import { createTrackerWorkstreamsService, type SourceSnapshot, type TrackerDependencies } from './service.js';
import { forBoard } from './sources.js';

type Dependencies = TrackerDependencies & {
  contexts: Pick<ContextService, 'assignWorkstream' | 'placeWorkstreams'>;
  /** Sends `workstreams_updated` to every open live stream. */
  broadcast?: (event: WorkstreamsUpdatedEvent) => void;
  /** Whether a client has a live stream open. The trackers are read on schedule only then. */
  listening?: () => boolean;
  /** How often the server reads the trackers on its own. Zero or unset leaves it to requests. */
  refreshMs?: number;
};

export function registerTrackerWorkstreamsRoutes(
  app: FastifyInstance,
  { contexts, broadcast, listening, refreshMs, ...deps }: Dependencies,
) {
  // Set while the server reads the trackers on its own schedule. `due` marks the retry set for the
  // moment a failed source's wait ends.
  let scheduled: ((due?: boolean) => void) | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const tracker = createTrackerWorkstreamsService({
    isWatched: listening, ...deps,
    // A source that failed with nothing cached is read again soon, not at the next scheduled read.
    // Each such failure sets the wait anew, as its tracker asked, so the retry moves with it: a retry
    // set for an earlier failure would cut a later Retry-After short.
    retrySoon: (delayMs) => {
      if (!scheduled) return;
      clearTimeout(retry);
      retry = setTimeout(() => { retry = undefined; scheduled?.(true); }, delayMs);
      retry.unref?.();
    },
  });
  const url = '/api/workstreams/tracker';
  /** Reads the trackers. A read that leaves no source waiting out a cold failure drops the early retry. */
  async function read(force = false): Promise<SourceSnapshot> {
    const snapshot = await tracker.get(force);
    if (!tracker.coolingDown()) {
      clearTimeout(retry);
      retry = undefined;
    }
    return snapshot;
  }

  // Contexts are added after the read, so a new choice shows without asking the trackers again.
  async function respond(reply: FastifyReply, pending: Promise<SourceSnapshot>): Promise<TrackerSnapshot> {
    reply.header('Cache-Control', 'private, no-store');
    const snapshot = await pending;
    return { ...snapshot, workstreams: contexts.placeWorkstreams(forBoard(snapshot.workstreams)) };
  }
  /** Reads the trackers now and tells open windows, as after a Disconnect of `disconnected`. */
  const refreshNow = async (disconnected?: WorkstreamSource): Promise<void> => {
    let syncedAt: string | null = null;
    // Windows take the disconnected account's rows off now, not after a read that may wait on another.
    if (disconnected) broadcast?.({ changed: [], syncedAt: null, disconnected: [disconnected] });
    try {
      syncedAt = (await tracker.reload()).syncedAt;
    } finally {
      // Windows read again even when the read failed, so the old account's rows never stay.
      broadcast?.({ changed: [], syncedAt, reload: true, ...(disconnected ? { disconnected: [disconnected] } : {}) });
    }
  };
  app.get(url, (_req, reply) => respond(reply, read()));
  app.post(url + '/refresh', (_req, reply) => respond(reply, read(true)));

  app.patch(url + '/:workstreamId/context', async (req, reply): Promise<WorkstreamContext> => {
    const { workstreamId } = req.params as { workstreamId: string };
    const { contextId } = workstreamContextUpdateSchema.parse(req.body);
    const snapshot = await tracker.latest();
    if (!askerStillIn()) return reply.code(409).send({ error: SIGNED_OUT_UNSAVED });
    const row = snapshot.workstreams.find(({ id }) => id === workstreamId);
    if (!row) return reply.code(404).send({ error: 'This workstream is no longer listed. Refresh and try again.' });
    contexts.assignWorkstream(workstreamId, contextId);
    const [placed] = contexts.placeWorkstreams([row]);
    const saved = { id: placed.id, contextId: placed.contextId, contextLabel: placed.contextLabel };
    // Other open windows move the row too, without asking the trackers again.
    broadcast?.({ changed: [saved], syncedAt: snapshot.syncedAt });
    return saved;
  });

  app.addHook('onClose', async () => tracker.stop());

  // The server decides when the board is read again, so open windows only fetch what it holds.
  if (refreshMs && refreshMs > 0) {
    let running = false;
    /** The trackers that waited for the person when the windows last heard of it. */
    let told = '';
    scheduled = (due = false) => {
      if (running || !listening?.()) return;
      // A tracker that failed with nothing cached asked to be left alone for a while. The schedule
      // waits for the retry set for when that wait ends, so a Retry-After is never cut short.
      if (!due && tracker.coolingDown()) return;
      running = true;
      read(true)
        .then(({ syncedAt, signedOut = [] }) => {
          // One that begins to wait leaves the read time as it was, so windows are asked to read again.
          const waits = signedOut.join();
          broadcast?.({ changed: [], syncedAt, ...(waits === told ? {} : { reload: true }) });
          told = waits;
        })
        .catch((err) => app.log.warn({ err }, 'scheduled tracker read failed'))
        .finally(() => { running = false; });
    };
    const timer = setInterval(scheduled, refreshMs);
    timer.unref();
    app.addHook('onClose', async () => {
      scheduled = undefined;
      clearInterval(timer);
      clearTimeout(retry);
    });
  }
  return { refreshNow, held: tracker.held, asked: tracker.asked, logins: tracker.logins, whole: tracker.whole, read: () => read() };
}
