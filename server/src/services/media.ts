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

// Strictly visual/tabular/doc artifacts only (never .json or config files)
export const TEXT_ARTIFACT_MIME: Record<string, string> = {
  '.csv': 'text/csv; charset=utf-8',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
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
  '.claude',
  'secrets',
  'credentials',
  'private',
  'node_modules',
]);

const DENIED_BASENAME_RE =
  /(?:^\.env(?:\..+)?$|credential|secret|token|service[-_]?account|settings\.local|id_rsa|id_ed25519|workspaces\.json|vapid\.json|keychain|\.(?:sqlite|sqlite-wal|sqlite-shm|db|pem|key|p12|pfx|env)$)/i;

export const MAX_BINARY_MEDIA_BYTES = 25 * 1024 * 1024;
export const MAX_TEXT_ARTIFACT_BYTES = 2 * 1024 * 1024;
export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
export const UPLOAD_RETENTION_DAYS = 14;
export const UPLOAD_RETENTION_MS = UPLOAD_RETENTION_DAYS * 24 * 3600 * 1000;

export interface OpenedSafeMedia {
  ok: true;
  fd: number;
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

function checkResolvedPathPolicy(
  realPath: string,
  config: RuntimeConfig,
  allowedRealRoots: string[]
): { ok: true; matchedRoot: string } | SafeMediaError {
  // Verify containment inside an allowlisted real root FIRST so relative segments can be inspected
  let matchedRoot: string | null = null;
  for (const realRoot of allowedRealRoots) {
    if (realPath === realRoot || realPath.startsWith(realRoot + path.sep)) {
      matchedRoot = realRoot;
      break;
    }
  }
  if (!matchedRoot) {
    return { ok: false, status: 403, error: 'Path is outside allowed media roots' };
  }

  // Block any hidden dot-segment or sensitive directory inside the allowed root
  const relPath = path.relative(matchedRoot, realPath);
  const relSegments = relPath.split(path.sep).filter(Boolean);
  for (const seg of relSegments) {
    const lowSeg = seg.toLowerCase();
    if (seg.startsWith('.') || DENIED_SEGMENTS.has(lowSeg)) {
      return { ok: false, status: 403, error: 'Path is blocked by security policy' };
    }
  }

  const base = path.basename(realPath);
  if (DENIED_BASENAME_RE.test(base)) {
    return { ok: false, status: 403, error: 'File is blocked by security policy' };
  }

  // Enforce exclusion patterns against both the full path AND every individual path segment
  // so anchored patterns like ^ProjectName$ match directory or file segments accurately.
  if (isExcludedThreadTitle(config, realPath)) {
    return { ok: false, status: 403, error: 'Path is excluded by policy' };
  }
  const allSegments = realPath.split(path.sep).filter(Boolean);
  for (const seg of allSegments) {
    const stem = path.basename(seg, path.extname(seg));
    if (isExcludedThreadTitle(config, seg) || (stem && isExcludedThreadTitle(config, stem))) {
      return { ok: false, status: 403, error: 'Path is excluded by policy' };
    }
  }

  return { ok: true, matchedRoot };
}

/**
 * Extract a possible T3 thread UUID from flat attachment filenames (e.g. `<uuid>-<imgId>.png`)
 * so callers can verify thread-level exclusion policies against T3.
 */
export function extractAttachmentThreadIdCandidate(realPath: string): string | null {
  const base = path.basename(realPath);
  const uuidPrefix = base.match(
    /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[-_.]|$)/i
  );
  return uuidPrefix ? uuidPrefix[1] : null;
}

/**
 * TOCTOU-safe open: resolves realpath, validates root containment and security rules, opens the
 * descriptor with O_NOFOLLOW, fstats the descriptor, and re-verifies the opened fd path on Linux.
 * Caller is responsible for closing `fd` (or passing it to a stream with `autoClose: true`).
 */
export function openSafeMediaFile(
  rawPath: string,
  config: RuntimeConfig,
  extraAllowedRoots: string[],
  mode: 'binary' | 'text'
): OpenedSafeMedia | SafeMediaError {
  const candidate = normalizeCandidatePath(rawPath);
  if (!candidate) {
    return { ok: false, status: 400, error: 'Absolute file path is required' };
  }

  const allowedRealRoots: string[] = [];
  for (const r of [...(config.mediaRoots ?? []), ...extraAllowedRoots]) {
    if (!r) continue;
    try {
      allowedRealRoots.push(fs.realpathSync(r));
    } catch {
      // root does not exist on this host; skip
    }
  }

  let realPath: string;
  try {
    realPath = fs.realpathSync(candidate);
  } catch {
    return { ok: false, status: 404, error: 'File not found' };
  }

  const preCheck = checkResolvedPathPolicy(realPath, config, allowedRealRoots);
  if (!preCheck.ok) return preCheck;

  const ext = path.extname(realPath).toLowerCase();
  const mimeMap = mode === 'binary' ? BINARY_MEDIA_MIME : TEXT_ARTIFACT_MIME;
  const mime = mimeMap[ext];
  if (!mime) {
    return { ok: false, status: 403, error: `Unsupported file type: ${ext || '(none)'}` };
  }

  const openFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
  let fd: number;
  try {
    fd = fs.openSync(realPath, openFlags);
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ELOOP') {
      return { ok: false, status: 403, error: 'Symlink swap rejected' };
    }
    return { ok: false, status: 404, error: 'File not found' };
  }

  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) {
      fs.closeSync(fd);
      return { ok: false, status: 400, error: 'Target is not a regular file' };
    }
    const maxBytes = mode === 'binary' ? MAX_BINARY_MEDIA_BYTES : MAX_TEXT_ARTIFACT_BYTES;
    if (stat.size > maxBytes) {
      fs.closeSync(fd);
      return { ok: false, status: 413, error: 'File exceeds maximum allowed size' };
    }

    // Re-verify opened descriptor path via /proc/self/fd on Linux to close TOCTOU rename races
    let verifiedPath = realPath;
    if (process.platform === 'linux') {
      try {
        verifiedPath = fs.readlinkSync(`/proc/self/fd/${fd}`);
      } catch {
        // fallback to realPath if /proc is unavailable
      }
      if (verifiedPath.endsWith(' (deleted)')) {
        fs.closeSync(fd);
        return { ok: false, status: 404, error: 'File was removed' };
      }
      const postCheck = checkResolvedPathPolicy(verifiedPath, config, allowedRealRoots);
      if (!postCheck.ok) {
        fs.closeSync(fd);
        return postCheck;
      }
    }

    // Reject expired uploads on access even if no newer upload has triggered cleanup yet
    let realUploadsRoot: string | null = null;
    if (extraAllowedRoots.length > 0) {
      try {
        realUploadsRoot = fs.realpathSync(extraAllowedRoots[0]);
      } catch {
        realUploadsRoot = null;
      }
    }
    if (
      realUploadsRoot &&
      verifiedPath.startsWith(realUploadsRoot + path.sep) &&
      stat.mtimeMs < Date.now() - UPLOAD_RETENTION_MS
    ) {
      fs.closeSync(fd);
      try {
        fs.unlinkSync(verifiedPath);
      } catch {
        // ignore
      }
      return { ok: false, status: 404, error: 'Uploaded file has expired' };
    }

    return {
      ok: true,
      fd,
      realPath: verifiedPath,
      ext,
      mime,
      size: stat.size,
      isSvg: ext === '.svg',
    };
  } catch {
    try {
      fs.closeSync(fd);
    } catch {
      // ignore
    }
    return { ok: false, status: 404, error: 'Unable to read file' };
  }
}

/**
 * Validate and return the canonical path of an uploaded file inside `uploadsDir`.
 * Rejects any path outside `uploadsDir`, symlink escapes, or non-regular files.
 */
export function resolveUploadedAttachmentPath(
  candidatePath: string,
  uploadsDir: string
): string | null {
  if (!candidatePath || !path.isAbsolute(candidatePath) || candidatePath.includes('\0')) {
    return null;
  }
  try {
    const realUploads = fs.realpathSync(uploadsDir);
    const realFile = fs.realpathSync(candidatePath);
    if (!realFile.startsWith(realUploads + path.sep)) return null;
    // Must be a direct file inside uploadsDir (no nested subdirectories or dotfiles)
    const rel = path.relative(realUploads, realFile);
    if (!rel || rel.includes(path.sep) || rel.startsWith('.')) return null;
    const ext = path.extname(realFile).toLowerCase();
    if (!UPLOAD_ALLOWED_EXTS.has(ext)) return null;
    const st = fs.statSync(realFile);
    if (!st.isFile()) return null;
    if (st.mtimeMs < Date.now() - UPLOAD_RETENTION_MS) {
      try {
        fs.unlinkSync(realFile);
      } catch {
        // ignore
      }
      return null;
    }
    return realFile;
  } catch {
    return null;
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
  | { ok: true; path: string; name: string; ext: string; mime: string; size: number; isImage: boolean; isBinary: boolean }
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

  const stem =
    rawBase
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

  const isBinary = Boolean(BINARY_MEDIA_MIME[ext]);
  const mime = BINARY_MEDIA_MIME[ext] ?? TEXT_ARTIFACT_MIME[ext] ?? 'application/octet-stream';
  const isImage = mime.startsWith('image/');
  return {
    ok: true,
    path: fs.realpathSync(fullPath),
    name: `${stem}${ext}`,
    ext,
    mime,
    size: buffer.length,
    isImage,
    isBinary,
  };
}
