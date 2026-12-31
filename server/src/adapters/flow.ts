import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { constants } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { Worker } from 'node:worker_threads';
import { BRAND } from '@dusk/shared/brand';
import type { FlowReading, FlowState, HealthCheck } from '../types.js';
import { createGuardedOpen, isRefusal } from './guarded-open.js';

const EVERY_MS = 30_000;
export const FLOW_FILE_WAITING = 'The file is not answering. Flow is still waiting for it.';
const LIMIT = 20 * 1024 * 1024;
const TOO_BIG = 'The file is larger than 20 MB.';

type Checked = string | { made: string } | { reading: FlowReading; body: string };

/** Transfer the bytes without copying them. The worker also makes the response text once per revision. */
function check(bytes: Uint8Array<ArrayBuffer>, rev?: string): Promise<Checked> {
  return new Promise((resolve, reject) => {
    const source = import.meta.url.endsWith('.ts');
    const worker = new Worker(new URL(source ? '../flow/worker.ts' : '../flow/worker.js', import.meta.url), {
      execArgv: source ? ['--import', pathToFileURL(createRequire(import.meta.url).resolve('tsx/esm')).href] : [],
      workerData: { bytes, rev }, transferList: [bytes.buffer],
    });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', () => reject(new Error('Flow stopped before it finished reading.')));
  });
}

function written(made: string) {
  if (made.length === 10) return 'on ' + made;
  return 'on ' + new Date(made).toLocaleString('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short',
  });
}

export class FlowFile {
  private timer?: NodeJS.Timeout;
  private slow?: NodeJS.Timeout;
  private repeat = false;
  private retryChange = false;
  private closed = false;
  private reading?: Promise<void>;
  private requested?: Promise<string | undefined>;
  private problem?: string;
  private key?: string;
  private good?: { reading: FlowReading; body: string };
  private made?: string;
  private readonly guarded;
  health?: HealthCheck;
  /** A slow folder can have a health warning before the first reading has finished. */
  hasRead = false;

  constructor(path: string, private readonly changed: () => void,
    openFile = () => open(path, constants.O_RDONLY | constants.O_NONBLOCK), private readonly platform = process.platform) {
    this.guarded = createGuardedOpen(async () => {
      // The answer to a Mac prompt can arrive after the check returned "asking".
      const opening = openFile();
      this.reading = opening.then(file => {
        this.slow = setTimeout(() => this.report(FLOW_FILE_WAITING, 'waiting'), 10_000);
        return this.read(file);
      }).catch(error => this.failure(error)).finally(() => {
        clearTimeout(this.slow);
        this.reading = undefined;
        this.next();
      });
      // Only the open belongs to the Mac permission guard.
      await opening;
    });
  }

  get list() { return this.good?.reading.list; }
  get body() { return this.good?.body; }
  get state(): FlowState | undefined {
    return this.good && { made: this.made!, rev: this.good.reading.rev, answers: [] };
  }

  async start(repeat = true): Promise<void> {
    this.repeat = repeat;
    await this.poll();
  }

  /** Undefined means the list is current. A previous read may have opened a file since replaced. */
  latest(): Promise<string | undefined> {
    if (!this.requested) {
      let timer: NodeJS.Timeout;
      const timeout = new Promise<string>(resolve => {
        timer = setTimeout(() => resolve(FLOW_FILE_WAITING), 2000);
      });
      // Keep sharing the timeout until the stuck read finishes, even across retries.
      const check = this.recheck().finally(() => {
        clearTimeout(timer);
        this.requested = undefined;
      });
      this.requested = Promise.race([check, timeout]);
    }
    return this.requested;
  }

  private async recheck() {
    if (this.reading) await this.reading;
    if (!this.closed) await this.poll();
    return !this.closed && this.health?.state === 'ok' ? undefined : this.problem ?? FLOW_FILE_WAITING;
  }

  private next() {
    clearTimeout(this.timer);
    if (this.repeat && !this.closed) this.timer = setTimeout(() => void this.poll(), EVERY_MS);
  }

  private async poll() {
    if (this.reading) return;
    if (this.retryChange) void this.notify();
    const result = await this.guarded();
    if (result === 'asking') this.report(this.platform === 'darwin'
      ? `macOS is asking whether ${BRAND.name} may read this folder.` : 'Waiting for the folder to open.', 'waiting');
    if (result !== 'asking' && this.reading) await this.reading;
    else this.next();
  }

  close() {
    this.closed = true;
    clearTimeout(this.slow);
    clearTimeout(this.timer);
  }

  private async read(file: FileHandle) {
    try {
      if (this.closed) return;
      const stat = await file.stat({ bigint: true });
      if (!stat.isFile()) return this.report('Choose a file instead of a folder or another kind of device.');
      const key = [stat.dev, stat.ino, stat.size, stat.mtimeNs].join(':');
      if (key === this.key) return;
      if (stat.size > LIMIT) return this.report(TOO_BIG);
      // Bound the read even if a writer grows the file after stat.
      const bytes = new Uint8Array(Number(stat.size) + 1);
      let end = 0;
      while (end < bytes.length) {
        const { bytesRead } = await file.read(bytes, end, bytes.length - end);
        if (!bytesRead) break;
        end += bytesRead;
      }
      if (end !== Number(stat.size)) return this.report('The file changed while Flow read it.');
      const result = await check(bytes.subarray(0, end), this.good?.reading.rev);
      if (typeof result === 'string') {
        this.report(result);
        this.key = key;
        return;
      }
      this.key = key;
      const before = this.state;
      if ('reading' in result) {
        this.good = result;
        this.made = result.reading.list.made;
      } else this.made = result.made;
      this.report(undefined, before?.rev !== this.state?.rev || before?.made !== this.made ? 'revised' : undefined);
    } finally {
      await file.close();
    }
  }

  private failure(error: unknown) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') this.report('There is no file at this location.');
    else if (isRefusal(error)) this.report(this.platform === 'darwin' && code === 'EPERM'
      ? `macOS did not let ${BRAND.name} read this folder.` : 'Flow does not have permission to read this file.');
    else this.report('Flow could not read the file. Check the file and its permissions.');
  }

  private report(problem?: string, change?: 'revised' | 'waiting') {
    if (this.closed) return;
    if (change !== 'waiting') this.hasRead = true;
    this.problem = problem;
    if (problem) this.key = undefined;
    const summary = problem
      ? problem + (this.made ? ` Flow still shows the list written ${written(this.made)}.` : '')
      : `Read the list written ${written(this.made!)}.`;
    if (change !== 'revised' && this.health?.summary === summary) return;
    const now = new Date().toISOString();
    this.health = {
      id: 'flow', category: 'host', name: 'Flow', state: problem ? 'degraded' : 'ok', summary,
      detail: null, repairHint: null, lastCheckedAt: now, lastSuccessAt: problem ? this.health?.lastSuccessAt ?? null : now,
    };
    void this.notify();
  }

  // Saving the names can fail even when the file was fine. Retry without needing a new revision.
  private async notify() {
    this.retryChange = false;
    try {
      await this.changed();
    } catch {
      this.retryChange = true;
    }
  }
}
