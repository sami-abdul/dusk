import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import type { RuntimeConfig } from '../types.js';

export interface Build { version: string; n: number }
/** What `--look` says of this computer. */
export interface Look {
  listing: string;
  path: string;
  ours: boolean;
  openApps: number;
  apps: { app: string; name: string; version: string | null; open: boolean }[];
  runs: string | null;
  inPlace: { version: string; n: number | null; key: string | null; address: string | null } | null;
  fetched: Build[];
  /** The one that waits unpacked, on the disk. */
  prepared: Build | null;
  newest: Build[];
  unfit: { version: string; why: string }[];
}
/** One line of the command. */
export interface Said {
  look?: Look;
  getting?: string;
  done?: number | boolean;
  of?: number;
  stop?: { why: string; words: string };
}

export type RunCommand = (args: readonly string[], hear?: (said: Said) => void) => Promise<Said>;

/** Runs `scripts/inside-t3.sh` as Settings does, and gives back its last word. One that was stopped has none. */
export function commandOf(root: string, config: Pick<RuntimeConfig, 'host' | 'port' | 'tailscaleUrl' | 't3DataDir'>): { run: RunCommand; close: () => Promise<void> } {
  const running = new Map<ChildProcess, Promise<unknown>>();
  let closed = false;
  const run: RunCommand = (args, hear) => {
    if (closed) return Promise.resolve({});
    // The Node.js that runs this one. A login service may know none by its name.
    const child = spawn(process.execPath, [
      '--disable-warning=ExperimentalWarning', path.join(root, 'scripts', 'lib', 'inside-t3.mjs'), '--for-page',
      ...(config.t3DataDir ? ['--t3', config.t3DataDir] : []), ...args,
    ], {
      stdio: ['ignore', 'pipe', 'ignore'],
      env: {
        ...process.env, NODE_USE_ENV_PROXY: '1',
        COMMAND_INBOX_HOST: config.host, COMMAND_INBOX_PORT: String(config.port), COMMAND_INBOX_TAILSCALE_URL: config.tailscaleUrl,
      },
    });
    const ended = new Promise<Said>((resolve) => {
      let last: Said = {};
      readline.createInterface({ input: child.stdout }).on('line', (line) => {
        try {
          last = JSON.parse(line) as Said;
          hear?.(last);
        } catch {
          // Not for this server.
        }
      }).on('close', () => resolve(last));
      child.on('error', (err) => resolve({ stop: { why: 'other', words: `It could not be started: ${err.message}` } }));
    }).then((last) => (closed || last.look || last.done === true || last.stop ? last : { stop: { why: 'other', words: 'It ended in the middle. What was in place is as it was.' } }));
    running.set(child, ended);
    return ended.finally(() => running.delete(child));
  };
  return {
    run,
    // The folder holds a whole build at any moment, so the command may end anywhere.
    close: async () => {
      closed = true;
      for (const child of running.keys()) child.kill('SIGTERM');
      await Promise.all(running.values());
    },
  };
}
