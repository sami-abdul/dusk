import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const ALLOWED_EXTS = new Set(['webm', 'ogg', 'wav', 'm4a', 'mp3', 'mp4']);
const MAX_CONCURRENT_JOBS = 1;
const MAX_WAV_BYTES = 10 * 1024 * 1024;
const MAX_DURATION_SEC = 120;

export class VoiceBusyError extends Error {
  constructor() {
    super('Voice transcription is already running; try again in a few seconds');
    this.name = 'VoiceBusyError';
  }
}

export class VoiceService {
  private readonly voiceDir: string;
  private readonly pythonBin: string;
  private readonly scriptPath: string;
  private readonly ffmpegBin: string;
  private readonly tmpRoot: string;
  private activeJobs = 0;

  constructor(repoRoot: string) {
    this.voiceDir = path.join(repoRoot, 'voice');
    this.pythonBin = path.join(this.voiceDir, '.venv', 'bin', 'python');
    this.scriptPath = path.join(this.voiceDir, 'transcribe.py');
    const localFfmpeg = path.join(os.homedir(), '.local', 'bin', 'ffmpeg');
    this.ffmpegBin = fs.existsSync(localFfmpeg) ? localFfmpeg : 'ffmpeg';
    this.tmpRoot = path.join(repoRoot, 'data', 'tmp');
  }

  getStatus(): { available: boolean; model: string } {
    return {
      available: fs.existsSync(this.pythonBin) && fs.existsSync(this.scriptPath),
      model: process.env.COMMAND_INBOX_WHISPER_MODEL ?? 'base.en',
    };
  }

  async transcribeBuffer(
    audioBuffer: Buffer,
    ext = 'webm'
  ): Promise<{ text: string; durationSeconds: number; model: string }> {
    if (!this.getStatus().available) {
      throw new Error('Local faster-whisper environment is not installed yet');
    }
    const safeExt = ALLOWED_EXTS.has(ext) ? ext : 'webm';
    if (this.activeJobs >= MAX_CONCURRENT_JOBS) {
      throw new VoiceBusyError();
    }

    this.activeJobs++;
    fs.mkdirSync(this.tmpRoot, { recursive: true, mode: 0o700 });
    try {
      fs.chmodSync(this.tmpRoot, 0o700);
    } catch {
      // ignore on platforms without POSIX chmod
    }
    const jobDir = fs.mkdtempSync(path.join(this.tmpRoot, 'voice-'));
    const rawPath = path.join(jobDir, `in.${safeExt}`);
    const wavPath = path.join(jobDir, 'in.wav');

    try {
      fs.writeFileSync(rawPath, audioBuffer, { mode: 0o600 });
      // Hardened ffmpeg invocation: file-only protocol, audio-only, bounded duration & output size
      await execFileAsync(
        this.ffmpegBin,
        [
          '-y',
          '-nostdin',
          '-protocol_whitelist',
          'file',
          '-vn',
          '-sn',
          '-dn',
          '-t',
          String(MAX_DURATION_SEC),
          '-i',
          rawPath,
          '-ar',
          '16000',
          '-ac',
          '1',
          '-f',
          'wav',
          '-fs',
          String(MAX_WAV_BYTES),
          wavPath,
        ],
        { timeout: 20000 }
      );
      const { stdout } = await execFileAsync(this.pythonBin, [this.scriptPath, wavPath], {
        timeout: 60000,
        maxBuffer: 2 * 1024 * 1024,
      });
      const parsed = JSON.parse(stdout.trim()) as {
        text?: string;
        duration_seconds?: number;
        model?: string;
        error?: string;
      };
      if (parsed.error) throw new Error(parsed.error);
      return {
        text: parsed.text ?? '',
        durationSeconds: parsed.duration_seconds ?? 0,
        model: parsed.model ?? this.getStatus().model,
      };
    } finally {
      this.activeJobs = Math.max(0, this.activeJobs - 1);
      try {
        fs.rmSync(jobDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup error
      }
    }
  }
}
