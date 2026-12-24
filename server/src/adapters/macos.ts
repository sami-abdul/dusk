import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { FULL_DISK_ACCESS_SETTINGS_URL, type FullDiskAccessHelp } from '@dusk/shared/whatsapp';

/**
 * What macOS says about itself and about the program that reads for Dusk.
 *
 * macOS gives a permission to the program it holds responsible for a read: the app whose window Dusk
 * was started in, or the Node.js program itself when launchd runs Dusk. Naming any other program
 * sends the user to a switch that changes nothing.
 */

export interface MacOsOptions {
  /** Runs a system command and gives its output. Replaced in tests. */
  run?: (file: string, args: string[]) => Promise<string>;
  env?: NodeJS.ProcessEnv;
  pid?: number;
  execPath?: string;
  exists?: (file: string) => boolean;
}

export interface MacOs {
  /** The program to give Full Disk Access to, and what this version of macOS asks on the way. */
  fullDiskAccess(): Promise<FullDiskAccessHelp>;
}

/** Bundle IDs and `TERM_PROGRAM` values of terminals, for when no parent process leads to the app. */
const TERMINALS: Record<string, string> = {
  'com.apple.Terminal': '/System/Applications/Utilities/Terminal.app',
  Apple_Terminal: '/System/Applications/Utilities/Terminal.app',
  'com.googlecode.iterm2': '/Applications/iTerm.app',
  'iTerm.app': '/Applications/iTerm.app',
  'com.microsoft.VSCode': '/Applications/Visual Studio Code.app',
  vscode: '/Applications/Visual Studio Code.app',
  'dev.warp.Warp-Stable': '/Applications/Warp.app',
  WarpTerminal: '/Applications/Warp.app',
  'com.mitchellh.ghostty': '/Applications/Ghostty.app',
  ghostty: '/Applications/Ghostty.app',
};

/** The program macOS lists for everything started over SSH. */
const SSH_PROGRAM = '/usr/libexec/sshd-keygen-wrapper';

type Program = Pick<FullDiskAccessHelp, 'name' | 'path' | 'kind'>;

const app = (file: string): Program => ({ name: path.basename(file).replace(/\.app$/i, ''), path: file, kind: 'app' });
const program = (file: string): Program => ({ name: path.basename(file), path: file, kind: 'program' });

/** The first `.app` in a path: a helper inside an app counts as that app. */
const outermostApp = (file: string): string | null => /^\/.*?\.app(?=\/|$)/i.exec(file)?.[0] ?? null;

/** `ps` lines of a process ID, its parent's ID and the program's path, which may hold spaces. */
function parseProcesses(output: string): Map<number, { parent: number; file: string }> {
  const processes = new Map<number, { parent: number; file: string }>();
  for (const line of output.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    if (match) processes.set(Number(match[1]), { parent: Number(match[2]), file: match[3] });
  }
  return processes;
}

/** The parent that launchd started, or this process when launchd started it. */
function topProcess(output: string, pid: number): { pid: number; file: string } | null {
  const processes = parseProcesses(output);
  const seen = new Set<number>();
  let at = pid;
  for (;;) {
    const found = processes.get(at);
    if (!found || seen.has(at)) return null;
    if (found.parent <= 1) return { pid: at, file: found.file };
    seen.add(at);
    at = found.parent;
  }
}

/** Whether `version`, such as `27.3.1`, is at least `major.minor`. */
function atLeast(version: string, major: number, minor: number): boolean {
  const [a, b = 0] = version.split('.').map(Number);
  return a > major || (a === major && b >= minor);
}

export function createMacOs(options: MacOsOptions = {}): MacOs {
  const run = options.run ?? (async (file: string, args: string[]) => {
    const { stdout } = await promisify(execFile)(file, args, {
      timeout: 3000,
      maxBuffer: 8 * 1024 * 1024,
      // Without this an older program can be told that it runs on macOS 10.16.
      env: { ...process.env, SYSTEM_VERSION_COMPAT: '0' },
    });
    return stdout;
  });
  const env = options.env ?? process.env;
  const pid = options.pid ?? process.pid;
  const execPath = options.execPath ?? process.execPath;
  const exists = options.exists ?? fs.existsSync;

  async function version(): Promise<string | null> {
    const said = (await run('/usr/bin/sw_vers', ['-productVersion'])).trim();
    return /^\d+(\.\d+)*$/.test(said) ? said : null;
  }

  function fromEnvironment(): Program | null {
    const known = TERMINALS[env.__CFBundleIdentifier?.trim() ?? ''] ?? TERMINALS[env.TERM_PROGRAM?.trim() ?? ''];
    if (!known) return null;
    const own = env.HOME ? path.join(env.HOME, known) : known;
    return app(!exists(known) && exists(own) ? own : known);
  }

  /** The file behind a link such as `/opt/homebrew/bin/node`: macOS lists and checks that one. */
  function node(): Program {
    try {
      return program(fs.realpathSync(execPath));
    } catch {
      return program(execPath);
    }
  }

  async function responsible(): Promise<Program> {
    const top = topProcess(await run('/bin/ps', ['-axww', '-o', 'pid=,ppid=,comm=']), pid);
    const inside = top && outermostApp(top.file);
    if (inside) return app(inside);
    if (top && /^sshd/.test(path.basename(top.file))) return program(SSH_PROGRAM);
    // tmux and iTerm keep a process of their own between the terminal and Dusk.
    const terminal = fromEnvironment();
    if (terminal) return terminal;
    return top && top.pid !== pid && path.isAbsolute(top.file) ? program(top.file) : node();
  }

  // Neither changes while Dusk runs. A command that failed is asked again the next time.
  let known: { version?: string | null; program?: Program } = {};

  return {
    async fullDiskAccess() {
      const [runs, reads] = await Promise.all([
        known.version ?? version().catch(() => null),
        known.program ?? responsible().catch(() => null),
      ]);
      known = { version: runs, program: reads ?? undefined };
      const given = reads ?? fromEnvironment() ?? node();
      return {
        ...given,
        settingsUrl: FULL_DISK_ACCESS_SETTINGS_URL,
        confirms: runs === null || atLeast(runs, 27, 3),
        unlisted: given.kind === 'program' && runs !== null && atLeast(runs, 26, 1) && !atLeast(runs, 26, 3),
      };
    },
  };
}
