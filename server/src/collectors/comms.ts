import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { classifyWorkspace } from '../config.js';
import type { CommsItem, RuntimeConfig } from '../types.js';

interface ParsedFrontmatter {
  internal: boolean;
  channel: string;
  contact: string;
  date: string;
}

function isOperatorSender(sender: string, operatorNames: string[]): boolean {
  const low = sender.trim().toLowerCase();
  return operatorNames.some((name) => {
    const n = name.trim().toLowerCase();
    return n.length > 0 && (low === n || low.split(/\s+/).includes(n));
  });
}

function parseFrontmatter(content: string, filename: string): ParsedFrontmatter {
  const fmMatch = content.match(/^---\n([\s\S]*?)\n---/);
  const fm = fmMatch ? fmMatch[1] : '';
  const internal = /\binternal:\s*true\b/i.test(fm) || filename.includes('-drafts-');
  const titleMatch = fm.match(/^title:\s*["']?([^"'\n]+)["']?/m);
  const dateMatch = filename.match(/^(\d{4}-\d{2}-\d{2})-(.+?)(?:-whatsapp)?\.md$/);
  const slug = dateMatch ? dateMatch[2] : filename.replace(/\.md$/, '');
  const rawTitle = titleMatch ? titleMatch[1].trim() : '';

  const cleanedTitle = rawTitle
    .replace(/\s+on WhatsApp,\s+\d{1,2}\s+\w+\s+\d{4}.*$/i, '')
    .replace(/\s*[-—]\s*WhatsApp.*$/i, '')
    .replace(/\s+Missive\s+comments?\s+through.*$/i, ' (Missive)')
    .trim();

  const contact =
    cleanedTitle ||
    slug
      .split('-')
      .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
      .join(' ');

  return {
    internal,
    channel: filename.includes('missive') ? 'Missive' : 'WhatsApp',
    contact,
    date: dateMatch ? dateMatch[1] : new Date().toISOString().slice(0, 10),
  };
}

interface ParsedMessageBlock {
  lastSender: string;
  lastLine: string;
  tailBlock: string;
  isOperatorLast: boolean;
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

function parseMissiveBody(
  body: string,
  operatorNames: string[]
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
        const text = String(m.preview ?? m.body ?? '').replace(/\s+/g, ' ').trim();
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
        return {
          lastSender: last.sender,
          lastLine: last.text.slice(0, 260),
          tailBlock: fullBlock.slice(0, 2400),
          isOperatorLast: isOperatorSender(last.sender, operatorNames),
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
  };
}

export function extractLastMessages(
  content: string,
  channel: string,
  operatorNames: string[]
): ParsedMessageBlock | null {
  const body = content.replace(/^---\n[\s\S]*?\n---\s*/, '').trim();
  if (!body) return null;

  if (channel === 'Missive') {
    return parseMissiveBody(body, operatorNames);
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
  const messages: { time: string; sender: string; text: string }[] = [];
  for (const line of rawLines) {
    const waMatch = line.match(
      /^\[(\d{4}-\d{2}-\d{2}\s+(\d{2}:\d{2})(?::\d{2})?(?:\s+[+-]\d{2}:\d{2})?)\]\s*(?:\[id\s+[^\]]+\]\s*)?([^:]{1,64}):\s*(.+)$/
    );
    if (waMatch) {
      messages.push({
        time: waMatch[2],
        sender: waMatch[3].trim(),
        text: waMatch[4].trim(),
      });
      continue;
    }
    const simpleMatch =
      line.match(/^\*\*([^*]+)\*\*(?:\s*\([^)]*\))?:\s*(.+)$/) ??
      line.match(/^\[([^\]]+)\]\s*([^:]{1,64}):\s*(.+)$/) ??
      line.match(/^-\s*`?([\d:]+)`?\s*\*\*([^*]+)\*\*:\s*(.+)$/);
    if (simpleMatch) {
      if (simpleMatch.length === 3) {
        messages.push({ time: '', sender: simpleMatch[1].trim(), text: simpleMatch[2].trim() });
      } else {
        messages.push({
          time: simpleMatch[1].trim(),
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
      messages.push({ time: '', sender: 'Contact', text: line });
    }
  }

  if (messages.length === 0) return null;
  const recent = messages.slice(-12);
  const last = recent[recent.length - 1];
  const tailBlock = recent
    .map((m) => `${m.time ? `[${m.time}] ` : ''}${m.sender}: ${m.text}`)
    .join('\n')
    .slice(0, 2400);

  return {
    lastSender: last.sender,
    lastLine: last.text.replace(/\s+/g, ' ').trim().slice(0, 260),
    tailBlock,
    isOperatorLast: isOperatorSender(last.sender, operatorNames),
  };
}

export function collectVaultComms(config: RuntimeConfig): CommsItem[] {
  const meetingsDir = path.join(config.vaultDir, 'meetings');
  if (!fs.existsSync(meetingsDir)) return [];

  const cutoffMs = Date.now() - 5 * 24 * 3600 * 1000;
  const items: CommsItem[] = [];

  try {
    const entries = fs
      .readdirSync(meetingsDir)
      .filter((f) => f.endsWith('-whatsapp.md') || f.includes('missive'))
      .map((f) => {
        const full = path.join(meetingsDir, f);
        try {
          const st = fs.statSync(full);
          if (!st.isFile()) return null;
          return { f, full, mtimeMs: st.mtimeMs };
        } catch {
          return null;
        }
      })
      .filter((e): e is { f: string; full: string; mtimeMs: number } => e !== null && e.mtimeMs >= cutoffMs)
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, 24);

    for (const entry of entries) {
      const content = fs.readFileSync(entry.full, 'utf8');
      const fm = parseFrontmatter(content, entry.f);
      // Skip internal draft-forwarding logs from client comms so they never mix
      if (fm.internal) continue;

      const parsed = extractLastMessages(content, fm.channel, config.operatorNames);
      if (!parsed) continue;

      const workspace = classifyWorkspace(config, `${entry.f} ${fm.contact}`, 'comms');
      const id = `comm_${crypto.createHash('sha1').update(entry.f).digest('hex').slice(0, 14)}`;
      const updatedIso = new Date(entry.mtimeMs).toISOString();

      items.push({
        id,
        workspace,
        channel: fm.channel,
        direction: parsed.isOperatorLast ? 'waiting_external' : 'inbound',
        state: parsed.isOperatorLast ? 'waiting' : 'needs_reply',
        contact: fm.contact,
        subject: `${fm.contact} · ${fm.date}`,
        preview: `${parsed.lastSender}: ${parsed.lastLine}`,
        fullText: parsed.tailBlock,
        sourceFile: entry.f,
        threadId: null,
        threadLink: null,
        createdAt: updatedIso,
        updatedAt: updatedIso,
      });
    }
  } catch (err) {
    console.warn('[comms-collector] failed:', (err as Error).message);
  }

  return items;
}
