/**
 * Opens a file that macOS may hold for as long as its own question about it is on the screen.
 *
 * The open runs off the main thread, so everything else goes on, and only one is out at a time:
 * every check shares it. After the user answered with Don't Allow, the checks leave the file alone
 * for a while, because each new open can bring the question back.
 */

/** How long a check waits for the open before it says that macOS is asking. */
const ASKING_AFTER_MS = 1500;
/** macOS refuses at once by itself. A refusal this late came from the user. */
const ANSWERED_AFTER_MS = 1000;
const PAUSE_MS = 30_000;
const LONGEST_PAUSE_MS = 3_600_000;

export type Opened = 'open' | 'asking' | { error: unknown };

export function isRefusal(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === 'EPERM' || code === 'EACCES';
}

/** `now` is for a check the user asked for with a press: it opens the file also during the pause. */
export function createGuardedOpen(open: () => Promise<void>): (now?: boolean) => Promise<Opened> {
  let out: { since: number; result: Promise<Opened> } | null = null;
  let refused: { error: unknown; pause: number; until: number } | null = null;

  function start(): NonNullable<typeof out> {
    const since = Date.now();
    const result = open().then(
      (): Opened => {
        refused = null;
        return 'open';
      },
      (error: unknown): Opened => {
        if (isRefusal(error) && Date.now() - since >= ANSWERED_AFTER_MS) {
          const pause = Math.min(refused ? refused.pause * 2 : PAUSE_MS, LONGEST_PAUSE_MS);
          refused = { error, pause, until: Date.now() + pause };
        }
        return { error };
      }
    ).finally(() => {
      out = null;
    });
    out = { since, result };
    return out;
  }

  return (now = false) => {
    if (now) refused = null;
    if (!out && refused && Date.now() < refused.until) return Promise.resolve({ error: refused.error });
    const { since, result } = out ?? start();
    return new Promise((resolve) => {
      const late = setTimeout(() => resolve('asking'), Math.max(since + ASKING_AFTER_MS - Date.now(), 0));
      void result.then((opened) => {
        clearTimeout(late);
        resolve(opened);
      });
    });
  };
}
