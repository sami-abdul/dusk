import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isExcludedThreadTitle } from '../config.js';
import type { RuntimeConfig } from '../types.js';

export const BINARY_MEDIA_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
};

export const TEXT_ARTIFACT_MIME: Record<string, string> = {
  '.csv': 'text/csv; charset=utf-8',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

export const UPLOAD_ALLOWED_EXTS = new Set<string>([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.pdf',
  '.csv',
  '.tsv',
  '.txt',
  '.md',
  '.html',
]);

const DENIED_SEGMENTS = new Set([
  '.git',
  '.ssh',
  '.secrets',
  '.gnupg',
  '.aws',
  '.kube',
  'secrets',
  'credentials',
  'node_modules',
]);

const DENIED_BASENAME_RE =
  /^(?:\.env(?:\..+)?|workspaces\.json|vapid\.json|.*\.(?:sqlite|sqlite-wal|sqlite-shm|db|pem|key|p12|pfx))$/i;

export const MAX_BINARY_MEDIA_BYTES = 25 * 1024 * 1024;
export const MAX_TEXT_ARTIFACT_BYTES = 2 * 1024 * 1024;
export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;

export interface SafeMediaResult {
  ok: true;
  realPath: string;
  ext: string;
  mime: string;
  size: number;
  isSvg: boolean;
}

export interface SafeMediaError {
  ok: false;
  status: 400 | 403 | 404 | 413;
  error: string;
}

function normalizeCandidatePath(rawInput: string): string | null {
  let raw = rawInput.trim();
  if (!raw || raw.includes('\0')) return null;
  if (raw.startsWith('file://')) {
    try {
      const parsed = new URL(raw);
      raw = decodeURIComponent(parsed.pathname);
    } catch {
      return null;
    }
  }
  if (!path.isAbsolute(raw)) return null;
  return raw;
}

export function resolveSafeMediaPath(
  rawPath: string,
  config: RuntimeConfig,
  extraAllowedRoots: string[],
  mode: 'binary' | 'text'
): SafeMediaResult | SafeMediaError {
  const candidate = normalizeCandidatePath(rawPath);
  if (!candidate) {
    return { ok: false, status: 400, error: 'Absolute file path is required' };
  }

  let realPath: string;
  try {
    realPath = fs.realpathSync(candidate);
  } catch {
    return { ok: false, status: 404, error: 'File not found' };
  }

  // Block sensitive path segments and filenames anywhere in the resolved path
  const segments = realPath.split(path.sep).filter(Boolean);
  for (const seg of segments) {
    const lowSeg = seg.toLowerCase();
    if (DENIED_SEGMENTS.has(lowSeg) || lowSeg === '.env' || lowSeg.startsWith('.env.')) {
      return { ok: false, status: 403, error: 'Path is blocked by security policy' };
    }
  }
  const base = path.basename(realPath);
  if (DENIED_BASENAME_RE.test(base)) {
    return { ok: false, status: 403, error: 'File is blocked by security policy' };
  }

  // Enforce thread/project exclusion patterns at the filesystem layer too
  if (isExcludedThreadTitle(config, realPath)) {
    return { ok: false, status: 403, error: 'Path is excluded by policy' };
  }

  // Verify realPath lives inside one of the allowlisted roots
  const rawRoots = [...(config.mediaRoots ?? []), ...extraAllowedRoots].filter(Boolean);
  let insideAllowedRoot = false;
  for (const r of rawRoots) {
    try {
      const realRoot = fs.realpathSync(r);
      if (realPath === realRoot || realPath.startsWith(realRoot + path.sep)) {
        insideAllowedRoot = true;
        break;
      }
    } catch {
      // root does not exist on this host; skip
    }
  }
  if (!insideAllowedRoot) {
    return { ok: false, status: 403, error: 'Path is outside allowed media roots' };
  }

  const ext = path.extname(realPath).toLowerCase();
  const mimeMap = mode === 'binary' ? BINARY_MEDIA_MIME : TEXT_ARTIFACT_MIME;
  const mime = mimeMap[ext];
  if (!mime) {
    return { ok: false, status: 403, error: `Unsupported file type: ${ext || '(none)'}` };
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(realPath);
  } catch {
    return { ok: false, status: 404, error: 'File not found' };
  }
  if (!stat.isFile()) {
    return { ok: false, status: 400, error: 'Target is not a regular file' };
  }

  const maxBytes = mode === 'binary' ? MAX_BINARY_MEDIA_BYTES : MAX_TEXT_ARTIFACT_BYTES;
  if (stat.size > maxBytes) {
    return { ok: false, status: 413, error: 'File exceeds maximum allowed size' };
  }

  return {
    ok: true,
    realPath,
    ext,
    mime,
    size: stat.size,
    isSvg: ext === '.svg',
  };
}

export function isPathInsideUploadsDir(candidatePath: string, uploadsDir: string): boolean {
  if (!candidatePath || !path.isAbsolute(candidatePath) || candidatePath.includes('\0')) {
    return false;
  }
  try {
    const realUploads = fs.realpathSync(uploadsDir);
    const realFile = fs.realpathSync(candidatePath);
    if (!realFile.startsWith(realUploads + path.sep)) return false;
    return fs.statSync(realFile).isFile();
  } catch {
    return false;
  }
}

export function pruneExpiredUploads(uploadsDir: string, maxAgeDays = 14): number {
  let removed = 0;
  try {
    if (!fs.existsSync(uploadsDir)) return 0;
    const cutoffMs = Date.now() - maxAgeDays * 24 * 3600 * 1000;
    for (const entry of fs.readdirSync(uploadsDir)) {
      const full = path.join(uploadsDir, entry);
      try {
        const st = fs.statSync(full);
        if (st.isFile() && st.mtimeMs < cutoffMs) {
          fs.unlinkSync(full);
          removed++;
        }
      } catch {
        // ignore individual file errors
      }
    }
  } catch {
    // ignore directory read errors
  }
  return removed;
}

export function saveUploadedFile(
  uploadsDir: string,
  originalName: string,
  buffer: Buffer
):
  | { ok: true; path: string; name: string; mime: string; size: number; isImage: boolean }
  | { ok: false; status: 400 | 413; error: string } {
  if (buffer.length === 0) {
    return { ok: false, status: 400, error: 'Uploaded file is empty' };
  }
  if (buffer.length > MAX_UPLOAD_BYTES) {
    return { ok: false, status: 413, error: 'Uploaded file exceeds 15 MB limit' };
  }

  const rawBase = path.basename(originalName || 'attachment.bin');
  const ext = path.extname(rawBase).toLowerCase();
  if (!UPLOAD_ALLOWED_EXTS.has(ext)) {
    return { ok: false, status: 400, error: `File extension ${ext || '(none)'} is not allowed` };
  }

  const stem = rawBase
    .slice(0, rawBase.length - ext.length)
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'file';

  const now = new Date();
  const stamp = now.toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const rand = crypto.randomBytes(4).toString('hex');
  const storedName = `${stamp}-${rand}-${stem}${ext}`;

  fs.mkdirSync(uploadsDir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(uploadsDir, 0o700);
  } catch {
    // ignore
  }
  const fullPath = path.join(uploadsDir, storedName);
  fs.writeFileSync(fullPath, buffer, { mode: 0o600 });

  pruneExpiredUploads(uploadsDir, 14);

  const mime = BINARY_MEDIA_MIME[ext] ?? TEXT_ARTIFACT_MIME[ext] ?? 'application/octet-stream';
  const isImage = mime.startsWith('image/');
  return {
    ok: true,
    path: fullPath,
    name: `${stem}${ext}`,
    mime,
    size: buffer.length,
    isImage,
  };
}
