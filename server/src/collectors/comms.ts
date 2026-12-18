import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { classifyWorkspace } from '../config.js';
import type { CommsItem, CommsMessage, RuntimeConfig } from '../types.js';

export type VaultCommsChannel = 'WhatsApp' | 'Missive' | 'Email' | 'Calls';

interface ParsedFrontmatter {
  internal: boolean;
  channel: VaultCommsChannel | null;
  contact: string;
  title: string;
  date: string;
  source: string;
}

function isOperatorSender(
  sender: string,
  operatorNames: string[],
  operatorEmail?: string
): boolean {
  const trimmed = sender.trim();
  if (!trimmed) return false;

  // If the sender contains an email address and operatorEmail is configured, verify the email
  // address directly so an external contact who shares a first name (e.g. alex@client.example)
  // is never misclassified as the operator. If operatorEmail is unset, check only an explicit
  // display name outside the email address (never the email local part).
  const emailMatch = trimmed.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  if (emailMatch && operatorEmail && operatorEmail.trim()) {
    return emailMatch[0].toLowerCase() === operatorEmail.trim().toLowerCase();
  }

  const displayName = trimmed
    .replace(/<[^>]*>/g, '')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '')
    .trim()
    .toLowerCase();
  if (!displayName) return false;
  const tokens = displayName.split(/\s+/).filter(Boolean);
  return operatorNames.some((name) => {
    const n = name.trim().toLowerCase();
    return n.length > 0 && (displayName === n || tokens.includes(n));
  });
}

export function extractSnapshotClock(filename: string): number {
  const isSnapshotFeed = /(?:missive|zoho|gmail|backlog|inbox)/i.test(filename);
  if (!isSnapshotFeed) return -1;
  const m = filename.match(/-([01]\d|2[0-3])(00|[0-5]\d[0-5]\d)\.md$/i);
  if (!m) return -1;
  const hh = m[1];
  const rest = m[2].length === 2 ? `${m[2]}00` : m[2];
  return Number(`${hh}${rest}`);
}

export function dedupeKeyForVaultFilename(filename: string): string {
  // Only collapse scheduled snapshot timestamps (-HH00 or -HHMMSS) on snapshot feeds
  // (Missive / Zoho / Gmail / inbox / backlog). Regular files keep their exact filename so
  // unrelated numbered notes (e.g. -2031.md vs -2045.md) never collide and existing IDs stay stable.
  const isSnapshotFeed = /(?:missive|zoho|gmail|backlog|inbox)/i.test(filename);
  if (isSnapshotFeed) {
    const stripped = filename.replace(
      /-(?:[01]\d|2[0-3])(?:00|[0-5]\d[0-5]\d)\.md$/i,
      ''
    );
    if (stripped !== filename) {
      return stripped.toLowerCase();
    }
  }
  return filename.toLowerCase();
}

function shouldSkipFilename(filename: string): boolean {
  const low = filename.toLowerCase();
  if (!low.endsWith('.md')) return true;
  if (low.includes('-drafts-')) return true;
  if (low.includes('-github-current-')) return true;
  if (low.includes('-audio-metadata-')) return true;
  return false;
}

function inferChannelFromFilenameOrFm(
  filename: string,
  fmRaw: string
): VaultCommsChannel | null {
  const low = filename.toLowerCase();
  const sourceMatch = fmRaw.match(/^source:\s*["']?([^"'\n]+)["']?/im);
  const channelMatch = fmRaw.match(/^channel:\s*["']?([^"'\n]+)["']?/im);
  const fmSource = (sourceMatch?.[1] ?? '').trim().toLowerCase();
  const fmChannel = (channelMatch?.[1] ?? '').trim().toLowerCase();

  if (low.endsWith('-whatsapp.md') || fmChannel === 'whatsapp' || fmSource.includes('whatsapp')) {
    return 'WhatsApp';
  }
  if (low.includes('missive') || fmChannel === 'missive' || fmSource.includes('missive')) {
    return 'Missive';
  }
  if (
    fmChannel === 'call-recording' ||
    fmChannel === 'call' ||
    /(?:fathom|transcript|-call-\d)/i.test(low)
  ) {
    return 'Calls';
  }
  if (
    fmSource === 'zoho-mail' ||
    fmSource === 'gmail' ||
    fmChannel === 'email' ||
    /(?:zoho|gmail|-email-)/i.test(low)
  ) {
    return 'Email';
  }
  return null;
}

function parseFrontmatter(content: string, filename: string): ParsedFrontmatter {
  const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const fm = fmMatch ? fmMatch[1] : '';
  const internal = /\binternal:\s*true\b/i.test(fm) || filename.toLowerCase().includes('-drafts-');
  const titleMatch = fm.match(/^title:\s*["']?([^"'\n]+)["']?/m);
  const sourceMatch = fm.match(/^source:\s*["']?([^"'\n]+)["']?/im);
  const h1Match = content.match(/^#\s+(.+)$/m);
  const dateMatch = filename.match(/^(\d{4}-\d{2}-\d{2})-(.+?)(?:-whatsapp)?\.md$/i);
  const rawSlug = (dateMatch ? dateMatch[2] : filename.replace(/\.md$/i, '')).replace(
    /-(?:[01]\d|2[0-3])(?:00|[0-5]\d[0-5]\d)$/,
    ''
  );
  const rawTitle = (titleMatch?.[1] ?? h1Match?.[1] ?? '').trim();

  const cleanedTitle = rawTitle
    .replace(/\s+on WhatsApp,\s+\d{1,2}\s+\w+\s+\d{4}.*$/i, '')
    .replace(/\s*[-—]\s*WhatsApp.*$/i, '')
    .replace(/\s+Missive\s+comments?\s+through.*$/i, ' (Missive)')
    .replace(/,\s*\d{1,2}\s+\w+\s+\d{4}\s*$/i, '')
    .trim();

  const fallbackName = rawSlug
    .replace(/-(?:missive|zoho|gmail|backlog|inbox|transcript|fathom|email)$/i, '')
    .split('-')
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(' ');

  const contact = cleanedTitle || fallbackName || filename.replace(/\.md$/i, '');

  return {
    internal,
    channel: inferChannelFromFilenameOrFm(filename, fm),
    contact,
    title: cleanedTitle || contact,
    date: dateMatch ? dateMatch[1] : new Date().toISOString().slice(0, 10),
    source: (sourceMatch?.[1] ?? '').trim().toLowerCase(),
  };
}

export interface ParsedMessageBlock {
  lastSender: string;
  lastLine: string;
  tailBlock: string;
  isOperatorLast: boolean;
  subjectOverride?: string;
  messages: CommsMessage[];
}

function parseWaTimestampToIso(rawTs: string): string | null {
  const m = rawTs.trim().match(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})(?::(\d{2}))?(?:\s+([+-]\d{2}:\d{2}))?$/);
  if (!m) return null;
  const isoCandidate = `${m[1]}T${m[2]}:${m[3] ?? '00'}${m[4] ?? '+05:00'}`;
  const ms = Date.parse(isoCandidate);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

const MAX_COMMS_MSG_CHARS = 2000;

function makeStableCommsMsgId(prefix: string, sender: string, sentAt: string | null, text: string): string {
  return `${prefix}_${crypto
    .createHash('sha1')
    .update(`${sender}|${sentAt ?? ''}|${text.slice(0, 96)}`)
    .digest('hex')
    .slice(0, 12)}`;
}

function formatEpochPkt(epochSec: number | undefined): string {
  if (!epochSec || !Number.isFinite(epochSec)) return '';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Karachi',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(epochSec * 1000));
  } catch {
    return '';
  }
}

export function decodeHtmlEntities(input: string): string {
  const named: Record<string, string> = {
    '&nbsp;': ' ',
    '&amp;': '&',
    '&lt;': '<',
    '&gt;': '>',
    '&quot;': '"',
    '&#39;': "'",
    '&apos;': "'",
    '&mdash;': '-',
    '&ndash;': '-',
    '&rsquo;': "'",
    '&lsquo;': "'",
    '&rdquo;': '"',
    '&ldquo;': '"',
    '&hellip;': '...',
  };
  return input
    .replace(/&(?:nbsp|amp|lt|gt|quot|#39|apos|mdash|ndash|rsquo|lsquo|rdquo|ldquo|hellip);/gi, (m) =>
      named[m.toLowerCase()] ?? m
    )
    .replace(/&#(\d{1,7});/g, (_m, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&#x([0-9a-f]{1,6});/gi, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    });
}

export function looksLikeHtml(text: string): boolean {
  return /<\/?(?:html|head|body|div|p|br|span|a|ul|ol|li|table|tr|td|th|h[1-6]|blockquote|style|script|strong|em|b|i|img|hr|section|article|font|meta|pre)\b[^>]*>/i.test(
    text
  );
}

export function stripHtmlToText(html: string, dropBlockquotes = true): string {
  let text = html;
  // Drop style and script blocks
  text = text.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
  text = text.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');

  // Strip quoted reply chains (iteratively remove innermost <blockquote> up to 6 levels safely)
  if (dropBlockquotes) {
    for (let pass = 0; pass < 6; pass++) {
      const next = text.replace(
        /<blockquote\b[^>]*>(?:(?!<blockquote\b)[\s\S])*?<\/blockquote>/gi,
        ''
      );
      if (next === text) break;
      text = next;
    }
  }

  // Convert structural tags to clean newlines / list prefixes
  text = text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|h[1-6]|tr|section|article|header|footer|ul|ol)>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<\/li>/gi, '');

  // Strip remaining HTML tags and decode entities
  text = text.replace(/<[^>]+>/g, '');
  text = decodeHtmlEntities(text);

  // Clean whitespace and collapse excessive blank lines
  const cleaned = text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  // If the entire message lived inside a blockquote (e.g. forwarded message), fall back to keeping it
  if (!cleaned && dropBlockquotes && /<blockquote\b/i.test(html)) {
    return stripHtmlToText(html, false);
  }
  return cleaned;
}

function parseMissiveBody(
  body: string,
  operatorNames: string[],
  operatorEmail?: string
): ParsedMessageBlock | null {
  const jsonFence = body.match(/(?:~~~|```)json\s*\n([\s\S]*?)\n(?:~~~|```)/);
  const proseIntro = body
    .replace(/(?:~~~|```)[\s\S]*?(?:~~~|```)/g, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'))
    .join('\n')
    .trim();

  if (jsonFence) {
    try {
      const payload = JSON.parse(jsonFence[1]) as {
        internal_comments?: {
          body?: string;
          created_at?: number;
          author?: { name?: string };
        }[];
        external_messages?: {
          preview?: string;
          body?: string;
          delivered_at?: number;
          from_field?: { name?: string; address?: string };
        }[];
      };

      const entries: { ts: number; sender: string; text: string }[] = [];
      for (const c of payload.internal_comments ?? []) {
        const text = String(c.body ?? '').replace(/\s+/g, ' ').trim();
        if (!text) continue;
        entries.push({
          ts: Number(c.created_at ?? 0),
          sender: c.author?.name?.trim() || 'Teammate',
          text,
        });
      }
      for (const m of payload.external_messages ?? []) {
        const rawText = String(m.preview ?? m.body ?? '');
        const text = (looksLikeHtml(rawText) ? stripHtmlToText(rawText) : rawText)
          .replace(/\s+/g, ' ')
          .trim();
        if (!text) continue;
        entries.push({
          ts: Number(m.delivered_at ?? 0),
          sender: m.from_field?.name?.trim() || m.from_field?.address?.trim() || 'Contact',
          text,
        });
      }

      entries.sort((a, b) => a.ts - b.ts);
      if (entries.length > 0) {
        const last = entries[entries.length - 1];
        const formatted = entries
          .slice(-10)
          .map((e) => {
            const hm = formatEpochPkt(e.ts);
            return `${hm ? `[${hm} PKT] ` : ''}${e.sender}: ${e.text}`;
          })
          .join('\n');
        const fullBlock = proseIntro ? `${proseIntro}\n\n${formatted}` : formatted;
        const structuredMessages: CommsMessage[] = entries.slice(-40).map((e) => {
          const sentAt = e.ts > 0 ? new Date(e.ts * 1000).toISOString() : null;
          const boundedText = e.text.slice(0, MAX_COMMS_MSG_CHARS);
          return {
            id: makeStableCommsMsgId('missive', e.sender, sentAt, boundedText),
            sender: e.sender,
            isOperator: isOperatorSender(e.sender, operatorNames, operatorEmail),
            sentAt,
            text: boundedText,
          };
        });
        return {
          lastSender: last.sender,
          lastLine: last.text.slice(0, 260),
          tailBlock: fullBlock.slice(0, 2400),
          isOperatorLast: isOperatorSender(last.sender, operatorNames, operatorEmail),
          messages: structuredMessages,
        };
      }
    } catch {
      // fall through to prose summary
    }
  }

  if (!proseIntro) return null;
  return {
    lastSender: 'Missive',
    lastLine: proseIntro.slice(0, 260),
    tailBlock: proseIntro.slice(0, 2400),
    isOperatorLast: false,
    messages: [
      {
        id: 'missive_0',
        sender: 'Missive',
        isOperator: false,
        sentAt: null,
        text: proseIntro.slice(0, 2400),
      },
    ],
  };
}

function parseEmailBody(
  body: string,
  operatorNames: string[],
  operatorEmail?: string
): ParsedMessageBlock | null {
  // Strip fenced blocks first so metadata extraction and plain-text prose only inspect
  // the unquoted top message, never quoted email chains or ordinary prose inside the body.
  const unfenced = body.replace(/(?:~~~|```)[\s\S]*?(?:~~~|```)/g, '');
  const quoteBoundary = unfenced.search(
    /^(?:On\s+.{8,140}\bwrote:\s*|-{3,}\s*Original Message\s*-{3,}|>)/im
  );
  const unquotedUnfenced = quoteBoundary > 0 ? unfenced.slice(0, quoteBoundary) : unfenced;
  const topSection = unquotedUnfenced.split(/\r?\n/).slice(0, 25).join('\n');

  let sender = '';
  let subject = '';
  // Require an explicit colon and take the first header match in the top metadata section
  const senderMatch = topSection.match(/^(?:-\s*)?(?:\*\*)?(?:Sender|From)(?:\*\*)?:\s*(.+)$/im);
  if (senderMatch) {
    sender = senderMatch[1].replace(/[`*]/g, '').trim();
  }
  const subjectMatch = topSection.match(/^(?:-\s*)?(?:\*\*)?Subject(?:\*\*)?:\s*(.+)$/im);
  if (subjectMatch) {
    subject = subjectMatch[1].replace(/[`*]/g, '').trim();
  }

  // Extract prose strictly from the unquoted section outside fenced blocks (skipping boilerplate metadata lines)
  const proseLines = unquotedUnfenced
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(
      (l) =>
        l.length > 0 &&
        !l.startsWith('#') &&
        !/^-\s*(?:Received|Sender|From|To|Cc|Subject|Message ID|Folder|Account|Source)\s*:/i.test(l)
    );
  const proseSummary = proseLines.join('\n').trim();

  // Extract cleaned text and structured metadata from the newest JSON fenced block (e.g. Zoho htmlContent)
  let decodedBody = '';
  const jsonBlocks = [...body.matchAll(/(?:~~~|```)json\s*\n([\s\S]*?)\n(?:~~~|```)/g)];
  for (let i = jsonBlocks.length - 1; i >= 0; i--) {
    try {
      const parsed = JSON.parse(jsonBlocks[i][1]) as Record<string, unknown>;
      const html =
        typeof parsed.htmlContent === 'string'
          ? parsed.htmlContent
          : typeof parsed.content === 'string'
            ? parsed.content
            : typeof parsed.body === 'string'
              ? parsed.body
              : '';
      if (html.trim()) {
        decodedBody = stripHtmlToText(html);
        if (typeof parsed.sender === 'string' && parsed.sender.trim()) {
          sender = parsed.sender.trim();
        } else if (typeof parsed.fromAddress === 'string' && parsed.fromAddress.trim()) {
          sender = parsed.fromAddress.trim();
        }
        if (typeof parsed.subject === 'string' && parsed.subject.trim()) {
          subject = parsed.subject.trim();
        }
        break;
      }
    } catch {
      // keep trying earlier block
    }
  }

  if (!decodedBody) {
    const rawBlockMatch = body.match(
      /##\s+Original(?:\s+text\/html)?\s+body\s*\n+(?:~~~|```)[^\n]*\n([\s\S]*?)\n(?:~~~|```)/i
    );
    if (rawBlockMatch) {
      const raw = rawBlockMatch[1];
      decodedBody = looksLikeHtml(raw) ? stripHtmlToText(raw) : raw.trim();
    }
  }

  // Strip common plain-text email quoted reply footers ("On Tue, ... wrote:")
  if (decodedBody) {
    const quoteCut = decodedBody.search(/\nOn\s+(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[^\n]{10,120}\bwrote:\s*$/im);
    if (quoteCut > 40) {
      decodedBody = decodedBody.slice(0, quoteCut).trim();
    }
  }

  const combined =
    proseSummary && decodedBody && !decodedBody.startsWith(proseSummary.slice(0, 60))
      ? `${proseSummary}\n\n---\n\n${decodedBody}`
      : decodedBody || proseSummary;

  if (!combined) return null;

  const firstMeaningfulLine =
    combined
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.length > 0 && l !== '---') ?? combined;

  const resolvedSender = sender || 'Email';
  const isOp = isOperatorSender(resolvedSender, operatorNames, operatorEmail);
  const receivedMatch = topSection.match(/^(?:-\s*)?(?:\*\*)?(?:Received|Date)(?:\*\*)?:\s*(.+)$/im);
  const parsedReceived =
    receivedMatch && Number.isFinite(Date.parse(receivedMatch[1].replace(/[`*]/g, '').trim()))
      ? new Date(Date.parse(receivedMatch[1].replace(/[`*]/g, '').trim())).toISOString()
      : null;
  return {
    lastSender: resolvedSender,
    lastLine: (subject ? `${subject} - ${firstMeaningfulLine}` : firstMeaningfulLine).slice(0, 260),
    tailBlock: combined.slice(0, 2600),
    isOperatorLast: isOp,
    subjectOverride: subject || undefined,
    messages: [
      {
        id: makeStableCommsMsgId('email', resolvedSender, parsedReceived, combined),
        sender: resolvedSender,
        isOperator: isOp,
        sentAt: parsedReceived,
        text: combined.slice(0, MAX_COMMS_MSG_CHARS),
      },
    ],
  };
}

function parseCallBody(body: string): ParsedMessageBlock | null {
  // Remove leading # heading
  let cleaned = body.replace(/^#\s+.+\r?\n+/, '').trim();
  // Cut before raw ASR transcript sections so Comms stays scannable
  const rawIdx = cleaned.search(/^##\s+(?:(?:full|raw|complete|verbatim)\s+)?transcript\b/im);
  if (rawIdx > 40) {
    cleaned = cleaned.slice(0, rawIdx).trim();
  }
  if (!cleaned) return null;

  // Prefer first numbered summary point or opening paragraph for preview
  const bulletMatch = cleaned.match(/^\s*(?:1\.|[-*])\s+\*\*(.+?)\*\*\s*(.*)$/m);
  const firstPara =
    cleaned
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 12 && !l.startsWith('#')) ?? cleaned;
  const previewLine = bulletMatch
    ? `${bulletMatch[1]} ${bulletMatch[2]}`.replace(/\s+/g, ' ').trim()
    : firstPara.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();

  return {
    lastSender: 'Call summary',
    lastLine: previewLine.slice(0, 260),
    tailBlock: cleaned.slice(0, 2600),
    isOperatorLast: false,
    messages: [
      {
        id: makeStableCommsMsgId('call', 'Call summary', null, cleaned),
        sender: 'Call summary',
        isOperator: false,
        sentAt: null,
        text: cleaned.slice(0, MAX_COMMS_MSG_CHARS),
      },
    ],
  };
}

export function extractLastMessages(
  content: string,
  channel: string,
  operatorNames: string[],
  operatorEmail?: string
): ParsedMessageBlock | null {
  const body = content.replace(/^---\r?\n[\s\S]*?\r?\n---\s*/, '').trim();
  if (!body) return null;

  if (channel === 'Missive') {
    return parseMissiveBody(body, operatorNames, operatorEmail);
  }
  if (channel === 'Email') {
    return parseEmailBody(body, operatorNames, operatorEmail);
  }
  if (channel === 'Calls') {
    return parseCallBody(body);
  }

  // WhatsApp / generic bridge transcript: strip markdown fences and bridge boilerplate lines
  const rawLines = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(
      (l) =>
        l.length > 0 &&
        !l.startsWith('#') &&
        !/^(`{3,}|~{3,})/.test(l) &&
        !l.startsWith('Filed by the WhatsApp bridge')
    );
  if (rawLines.length === 0) return null;

  // Parse timestamped bridge lines: [2026-12-17 22:47:55 +03:00] [id HEX] Sender Name: text
  const messages: { id: string; time: string; sentAt: string | null; sender: string; text: string }[] = [];
  for (const line of rawLines) {
    const waMatch = line.match(
      /^\[(\d{4}-\d{2}-\d{2}\s+(\d{2}:\d{2})(?::\d{2})?(?:\s+[+-]\d{2}:\d{2})?)\]\s*(?:\[id\s+([^\]]+)\]\s*)?([^:]{1,64}):\s*(.+)$/
    );
    if (waMatch) {
      messages.push({
        id: waMatch[3]?.trim() || `wa_${messages.length}`,
        time: waMatch[2],
        sentAt: parseWaTimestampToIso(waMatch[1]),
        sender: waMatch[4].trim(),
        text: waMatch[5].trim(),
      });
      continue;
    }
    const simpleMatch =
      line.match(/^\*\*([^*]+)\*\*(?:\s*\([^)]*\))?:\s*(.+)$/) ??
      line.match(/^\[([^\]]+)\]\s*([^:]{1,64}):\s*(.+)$/) ??
      line.match(/^-\s*`?([\d:]+)`?\s*\*\*([^*]+)\*\*:\s*(.+)$/);
    if (simpleMatch) {
      if (simpleMatch.length === 3) {
        messages.push({
          id: `wa_${messages.length}`,
          time: '',
          sentAt: null,
          sender: simpleMatch[1].trim(),
          text: simpleMatch[2].trim(),
        });
      } else {
        messages.push({
          id: `wa_${messages.length}`,
          time: simpleMatch[1].trim(),
          sentAt: parseWaTimestampToIso(simpleMatch[1]),
          sender: simpleMatch[2].trim(),
          text: simpleMatch[3].trim(),
        });
      }
      continue;
    }
    // Continuation line of previous message
    if (messages.length > 0) {
      messages[messages.length - 1].text += `\n${line}`;
    } else {
      messages.push({ id: 'wa_0', time: '', sentAt: null, sender: 'Contact', text: line });
    }
  }

  if (messages.length === 0) return null;
  const recent = messages.slice(-12);
  const last = recent[recent.length - 1];
  const tailBlock = recent
    .map((m) => `${m.time ? `[${m.time}] ` : ''}${m.sender}: ${m.text}`)
    .join('\n')
    .slice(0, 2400);

  const structured: CommsMessage[] = messages.slice(-40).map((m) => {
    const boundedText = m.text.slice(0, MAX_COMMS_MSG_CHARS);
    return {
      id: m.id.startsWith('wa_') ? makeStableCommsMsgId('wa', m.sender, m.sentAt, boundedText) : m.id,
      sender: m.sender,
      isOperator: isOperatorSender(m.sender, operatorNames, operatorEmail),
      sentAt: m.sentAt,
      text: boundedText,
    };
  });

  return {
    lastSender: last.sender,
    lastLine: last.text.replace(/\s+/g, ' ').trim().slice(0, 260),
    tailBlock,
    isOperatorLast: isOperatorSender(last.sender, operatorNames, operatorEmail),
    messages: structured,
  };
}

export interface VaultCommsResult {
  items: CommsItem[];
  scannedOk: boolean;
}

export function collectVaultComms(config: RuntimeConfig): VaultCommsResult {
  const meetingsDir = path.join(config.vaultDir, 'meetings');
  if (!fs.existsSync(meetingsDir)) return { items: [], scannedOk: false };

  const cutoffMs = Date.now() - 7 * 24 * 3600 * 1000;
  const items: CommsItem[] = [];

  try {
    const candidates = fs
      .readdirSync(meetingsDir)
      .filter((f) => !shouldSkipFilename(f))
      .map((f) => {
        const full = path.join(meetingsDir, f);
        try {
          const st = fs.statSync(full);
          if (!st.isFile() || st.mtimeMs < cutoffMs) return null;
          return {
            f,
            full,
            mtimeMs: st.mtimeMs,
            dedupeKey: dedupeKeyForVaultFilename(f),
            snapshotClock: extractSnapshotClock(f),
          };
        } catch {
          return null;
        }
      })
      .filter(
        (
          e
        ): e is {
          f: string;
          full: string;
          mtimeMs: number;
          dedupeKey: string;
          snapshotClock: number;
        } => e !== null
      );

    // Group candidates by logical dedupe key, ordering each group newest-snapshot-first
    // (highest filename clock first, then mtime) so if the newest snapshot is empty or mid-write,
    // we fall back cleanly to the previous valid snapshot for the same conversation.
    const groupsByKey = new Map<string, (typeof candidates)[number][]>();
    for (const c of candidates) {
      const arr = groupsByKey.get(c.dedupeKey) ?? [];
      arr.push(c);
      groupsByKey.set(c.dedupeKey, arr);
    }
    const orderedGroups = Array.from(groupsByKey.values())
      .map((group) =>
        group.sort(
          (a, b) =>
            b.snapshotClock - a.snapshotClock ||
            b.mtimeMs - a.mtimeMs ||
            b.f.localeCompare(a.f)
        )
      )
      .sort((a, b) => b[0].mtimeMs - a[0].mtimeMs || b[0].f.localeCompare(a[0].f));

    const readFrontmatterPrefix = (filePath: string): string => {
      const fd = fs.openSync(filePath, 'r');
      try {
        const buf = Buffer.alloc(8192);
        const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
        const head = buf.subarray(0, bytesRead).toString('utf8');
        // If frontmatter is longer than 8 KiB without closing delimiter, fall back to full file read
        if (head.startsWith('---') && !/^---\r?\n[\s\S]*?\r?\n---/.test(head)) {
          return fs.readFileSync(filePath, 'utf8');
        }
        return head;
      } finally {
        fs.closeSync(fd);
      }
    };

    for (const group of orderedGroups) {
      if (items.length >= 40) break;
      for (const entry of group) {
        let head: string;
        try {
          head = readFrontmatterPrefix(entry.full);
        } catch {
          // File may have been renamed/deleted by a concurrent vault sync; skip cleanly
          continue;
        }
        const fmPeek = parseFrontmatter(head, entry.f);
        if (fmPeek.internal || !fmPeek.channel) continue;

        let content: string;
        try {
          content = fs.readFileSync(entry.full, 'utf8');
        } catch {
          continue;
        }
        const fm = parseFrontmatter(content, entry.f);
        if (fm.internal || !fm.channel) continue;

        const parsed = extractLastMessages(
          content,
          fm.channel,
          config.operatorNames,
          config.operatorEmail
        );
        if (!parsed) continue;

        const workspace = classifyWorkspace(config, `${entry.f} ${fm.contact} ${fm.title}`, 'comms');
        const id = `comm_${crypto.createHash('sha1').update(entry.dedupeKey).digest('hex').slice(0, 14)}`;
        const updatedIso = new Date(entry.mtimeMs).toISOString();
        const direction: CommsItem['direction'] =
          fm.channel === 'Calls'
            ? 'inbound'
            : parsed.isOperatorLast
              ? 'waiting_external'
              : 'inbound';
        const state: CommsItem['state'] =
          fm.channel === 'Calls'
            ? 'waiting'
            : parsed.isOperatorLast
              ? 'waiting'
              : 'needs_reply';

        items.push({
          id,
          workspace,
          channel: fm.channel,
          direction,
          state,
          contact: fm.contact,
          subject: parsed.subjectOverride
            ? `${parsed.subjectOverride} · ${fm.date}`
            : `${fm.title} · ${fm.date}`,
          preview:
            fm.channel === 'Calls'
              ? parsed.lastLine
              : `${parsed.lastSender}: ${parsed.lastLine}`,
          fullText: parsed.tailBlock,
          messages: parsed.messages.map((m) => ({
            ...m,
            sentAt: m.sentAt ?? updatedIso,
          })),
          sourceFile: entry.f,
          threadId: null,
          threadLink: null,
          createdAt: updatedIso,
          updatedAt: updatedIso,
        });
        break;
      }
    }
    return { items, scannedOk: true };
  } catch (err) {
    console.warn('[comms-collector] failed:', (err as Error).message);
    return { items, scannedOk: false };
  }
}
