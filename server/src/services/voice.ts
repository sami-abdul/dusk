import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isFile } from '../adapters/files.js';

const ALLOWED_EXTS = new Set(['webm', 'ogg', 'wav', 'm4a', 'mp3', 'mp4']);
const MAX_CONCURRENT_JOBS = 1;
const DEFAULT_IDLE_SHUTDOWN_MS = 15 * 60_000;
const WORKER_READY_TIMEOUT_MS = 120_000;
const WORKER_JOB_TIMEOUT_MS = 60_000;
/** What the worker loads. */
const PACKAGES = ['faster_whisper', 'av', 'ctranslate2', 'numpy', 'onnxruntime'];

export class VoiceBusyError extends Error {
  constructor() {
    super('Voice transcription is already running; try again in a few seconds');
    this.name = 'VoiceBusyError';
  }
}

/** This host has no dictation worker. Dictation is optional, so this is not a fault. */
export class VoiceUnavailableError extends Error {
  constructor() {
    super('Voice is not set up on this host');
    this.name = 'VoiceUnavailableError';
  }
}

interface PendingJob {
  id: string;
  resolve: (value: { text: string; durationSeconds: number; model: string }) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export interface VoiceServiceOptions {
  pythonBin?: string;
  scriptPath?: string;
  idleShutdownMs?: number;
  readyTimeoutMs?: number;
  jobTimeoutMs?: number;
}

export class VoiceService {
  private readonly voiceDir: string;
  private readonly pythonBin: string;
  private readonly scriptPath: string;
  private readonly tmpRoot: string;
  private readonly idleShutdownMs: number;
  private readonly readyTimeoutMs: number;
  private readonly jobTimeoutMs: number;
  private activeJobs = 0;
  private closed = false;

  private worker: ChildProcessWithoutNullStreams | null = null;
  private workerReady = false;
  private readyPromise: Promise<void> | null = null;
  private stdoutBuffer = '';
  private pendingJob: PendingJob | null = null;
  private idleTimer: NodeJS.Timeout | null = null;

  constructor(repoRoot: string, opts?: VoiceServiceOptions) {
    this.voiceDir = path.join(repoRoot, 'voice');
    this.pythonBin = opts?.pythonBin ?? path.join(this.voiceDir, '.venv', 'bin', 'python');
    this.scriptPath = opts?.scriptPath ?? path.join(this.voiceDir, 'transcribe.py');
    this.tmpRoot = path.join(repoRoot, 'data', 'tmp');
    this.idleShutdownMs = opts?.idleShutdownMs ?? DEFAULT_IDLE_SHUTDOWN_MS;
    this.readyTimeoutMs = opts?.readyTimeoutMs ?? WORKER_READY_TIMEOUT_MS;
    this.jobTimeoutMs = opts?.jobTimeoutMs ?? WORKER_JOB_TIMEOUT_MS;
  }

  /**
   * `uv` makes the folder with its Python first and then puts in one package after the other. The set-up
   * keeps a file named `preparing` there until the speech model has arrived and worked once.
   */
  private isSetUp(): boolean {
    const venv = path.dirname(path.dirname(this.pythonBin));
    const lib = path.join(venv, 'lib');
    try {
      return !fs.existsSync(path.join(venv, 'preparing')) &&
        fs.readdirSync(lib).some((python) => PACKAGES.every((name) => fs.existsSync(path.join(lib, python, 'site-packages', name))));
    } catch {
      return false;
    }
  }

  getStatus(): { available: boolean; model: string; warm: boolean } {
    return {
      available: isFile(this.pythonBin) && isFile(this.scriptPath) && this.isSetUp(),
      model: process.env.COMMAND_INBOX_WHISPER_MODEL ?? 'base.en',
      warm: Boolean(this.worker && this.workerReady && !this.worker.killed),
    };
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private scheduleIdleShutdown(): void {
    this.clearIdleTimer();
    if (this.idleShutdownMs <= 0 || !this.worker) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.activeJobs === 0 && !this.pendingJob) {
        this.terminateWorker(true);
      } else if (this.worker && this.workerReady) {
        this.scheduleIdleShutdown();
      }
    }, this.idleShutdownMs);
    this.idleTimer.unref?.();
  }

  private terminateWorker(graceful = false): void {
    this.clearIdleTimer();
    const proc = this.worker;
    this.worker = null;
    this.workerReady = false;
    this.readyPromise = null;
    this.stdoutBuffer = '';

    if (this.pendingJob) {
      const pending = this.pendingJob;
      this.pendingJob = null;
      clearTimeout(pending.timer);
      pending.reject(new Error('Voice worker terminated before completing job'));
    }

    if (!proc) return;
    let killTimer: NodeJS.Timeout | null = null;
    proc.once('exit', () => {
      if (killTimer) clearTimeout(killTimer);
    });

    if (graceful) {
      try {
        proc.stdin.write(`${JSON.stringify({ cmd: 'shutdown' })}\n`);
        proc.stdin.end();
      } catch {
        // ignore broken pipe
      }
    }
    try {
      if (!graceful) proc.kill('SIGTERM');
    } catch {
      // already dead
    }
    killTimer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
    }, 2000);
    killTimer.unref?.();
  }

  close(): void {
    this.closed = true;
    this.terminateWorker(false);
  }

  private ensureWorker(): Promise<void> {
    if (this.closed) {
      return Promise.reject(new Error('Voice service is shut down'));
    }
    if (this.worker && this.workerReady && !this.worker.killed) {
      return Promise.resolve();
    }
    if (this.readyPromise) {
      return this.readyPromise;
    }

    const proc = spawn(this.pythonBin, [this.scriptPath, '--worker'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONUNBUFFERED: '1' },
    });
    this.worker = proc;
    this.workerReady = false;
    this.stdoutBuffer = '';

    let stderrTail = '';
    proc.stderr.on('data', (chunk) => {
      stderrTail = `${stderrTail}${String(chunk)}`.slice(-1000);
    });
    proc.stdin.on('error', () => {
      // Prevent uncaught EPIPE if worker exits mid-write
    });

    const readyPromise = new Promise<void>((resolve, reject) => {
      let settled = false;
      const finishReady = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(readyTimer);
        if (err) {
          if (this.worker === proc) {
            this.terminateWorker(false);
          }
          reject(err);
        } else if (this.closed || this.worker !== proc) {
          reject(new Error('Voice worker terminated before becoming ready'));
        } else {
          this.workerReady = true;
          resolve();
        }
      };

      const readyTimer = setTimeout(() => {
        finishReady(new Error('Voice worker timed out loading Whisper model'));
      }, this.readyTimeoutMs);
      readyTimer.unref?.();

      const handleLine = (rawLine: string) => {
        const line = rawLine.trim();
        if (!line) return;
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(line) as Record<string, unknown>;
        } catch {
          return;
        }

        if (!settled) {
          if (parsed.ready === true) {
            finishReady();
          } else if (parsed.ready === false) {
            finishReady(new Error(String(parsed.error ?? 'Voice worker failed to initialize')));
          }
          return;
        }

        const pending = this.pendingJob;
        if (!pending) return;
        if (parsed.id !== pending.id) {
          return;
        }
        this.pendingJob = null;
        clearTimeout(pending.timer);
        if (typeof parsed.error === 'string' && parsed.error) {
          pending.reject(new Error(parsed.error));
          return;
        }
        pending.resolve({
          text: typeof parsed.text === 'string' ? parsed.text : '',
          durationSeconds:
            typeof parsed.duration_seconds === 'number' ? parsed.duration_seconds : 0,
          model: typeof parsed.model === 'string' ? parsed.model : this.getStatus().model,
        });
      };

      proc.stdout.on('data', (chunk) => {
        if (this.worker !== proc) return;
        this.stdoutBuffer += String(chunk);
        if (this.stdoutBuffer.length > 2 * 1024 * 1024) {
          this.terminateWorker(false);
          return;
        }
        let nl = this.stdoutBuffer.indexOf('\n');
        while (nl !== -1) {
          const line = this.stdoutBuffer.slice(0, nl);
          this.stdoutBuffer = this.stdoutBuffer.slice(nl + 1);
          handleLine(line);
          nl = this.stdoutBuffer.indexOf('\n');
        }
      });

      proc.on('error', (err) => {
        finishReady(err);
        if (this.worker === proc) {
          this.terminateWorker(false);
        }
      });

      proc.on('close', (code) => {
        if (!settled) {
          finishReady(
            new Error(
              `Voice worker exited before ready (code ${code ?? 'null'})${stderrTail ? `: ${stderrTail.trim()}` : ''}`
            )
          );
        }
        if (this.worker === proc) {
          this.worker = null;
          this.workerReady = false;
          this.readyPromise = null;
          this.clearIdleTimer();
          if (this.pendingJob) {
            const pending = this.pendingJob;
            this.pendingJob = null;
            clearTimeout(pending.timer);
            pending.reject(
              new Error(
                `Voice worker exited unexpectedly (code ${code ?? 'null'})${stderrTail ? `: ${stderrTail.trim()}` : ''}`
              )
            );
          }
        }
      });
    });

    this.readyPromise = readyPromise;
    return readyPromise;
  }

  private async runWorkerJob(
    audioPath: string
  ): Promise<{ text: string; durationSeconds: number; model: string }> {
    await this.ensureWorker();
    const proc = this.worker;
    if (!proc || !this.workerReady) {
      throw new Error('Voice worker is not ready');
    }

    this.clearIdleTimer();
    const jobId = crypto.randomUUID().slice(0, 12);

    try {
      const result = await new Promise<{ text: string; durationSeconds: number; model: string }>(
        (resolve, reject) => {
          const timer = setTimeout(() => {
            if (this.pendingJob?.id === jobId) {
              this.pendingJob = null;
            }
            // Kill stuck worker so the next transcription starts fresh
            this.terminateWorker(false);
            reject(new Error('Voice transcription timed out'));
          }, this.jobTimeoutMs);
          timer.unref?.();

          this.pendingJob = { id: jobId, resolve, reject, timer };
          try {
            proc.stdin.write(`${JSON.stringify({ id: jobId, audio_path: audioPath })}\n`);
          } catch (err) {
            this.pendingJob = null;
            clearTimeout(timer);
            this.terminateWorker(false);
            reject(err as Error);
          }
        }
      );
      return result;
    } finally {
      if (this.worker && this.workerReady) {
        this.scheduleIdleShutdown();
      }
    }
  }

  async transcribeBuffer(
    audioBuffer: Buffer,
    ext = 'webm'
  ): Promise<{ text: string; durationSeconds: number; model: string }> {
    if (!this.getStatus().available) {
      throw new VoiceUnavailableError();
    }
    const safeExt = ALLOWED_EXTS.has(ext) ? ext : 'webm';
    if (this.activeJobs >= MAX_CONCURRENT_JOBS) {
      throw new VoiceBusyError();
    }

    this.activeJobs++;
    this.clearIdleTimer();
    let jobDir: string | null = null;
    try {
      fs.mkdirSync(this.tmpRoot, { recursive: true, mode: 0o700 });
      try {
        fs.chmodSync(this.tmpRoot, 0o700);
      } catch {
        // ignore on platforms without POSIX chmod
      }
      jobDir = fs.mkdtempSync(path.join(this.tmpRoot, 'voice-'));
      const audioPath = path.join(jobDir, `input.${safeExt}`);
      fs.writeFileSync(audioPath, audioBuffer, { mode: 0o600 });
      return await this.runWorkerJob(audioPath);
    } finally {
      this.activeJobs = Math.max(0, this.activeJobs - 1);
      if (this.activeJobs === 0 && !this.pendingJob && this.worker && this.workerReady) {
        this.scheduleIdleShutdown();
      }
      if (jobDir) {
        try {
          fs.rmSync(jobDir, { recursive: true, force: true });
        } catch {
          // ignore cleanup error
        }
      }
    }
  }
}
