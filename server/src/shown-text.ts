import type { ThreadMessageItem } from './types.js';

// Neither a T3 message ID nor an SQL argument can contain NUL. This key lives only in a reading or a look.
const prefix = '\0shown:';
export const isShown = (id: string) => id.startsWith(prefix);
export const sourceMessageId = (id: string) => isShown(id) ? null : id;

/** Match T3's send_to_user aliases, including OpenCode's Code Mode result. */
function showsText(name: string) {
  if (name === 'execute') return true;
  const label = name.replace(/\s+(?:complete|completed)\s*$/i, '').trim();
  const mcp = /^mcp__(.+?)__(.+)$/i.exec(label);
  if (mcp) return /^(?:t3-code|t3_code|t3code|t3-code-direct|t3_code_direct)$/i.test(mcp[1]) && mcp[2] === 'send_to_user';
  const namespace = /^(?:t3[-_]code[-_]direct|t3-code|t3_code|t3code)(?:[.:/]|\s*·\s*)(.+)$/i.exec(label);
  if (namespace) return namespace[1] === 'send_to_user';
  return label.replace(/^(?:mcp[-_]{1,2})?t3[-_ ]?code(?:__|[-_.:/ ])/i, '') === 'send_to_user' ||
    (/^t3-code-/i.test(label) && label.endsWith('_send_to_user'));
}

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object';

/** T3 sends a compact result over the link. Local history holds the provider's original MCP envelope. */
function sentMessage(output: unknown) {
  let bytes = 16384, nodes = 128, failed = false;
  function read(value: unknown, depth: number): Record<string, unknown> | undefined {
    if (depth > 4 || --nodes < 0) { failed = true; return; }
    if (typeof value === 'string') {
      if ((bytes -= Buffer.byteLength(value)) < 0) { failed = true; return; }
      try { return read(JSON.parse(value), depth + 1); } catch { return; }
    }
    if (!record(value)) return;
    if (Array.isArray(value)) {
      if (value.length > 32) { failed = true; return; }
      let first;
      for (const block of value) {
        const text = block?.text;
        const part = read(record(text) ? text.text ?? text : text, depth + 1);
        first ??= part;
        if (failed) break;
      }
      return first;
    }
    if (value.isError === true || value.is_error === true || value.error != null || value._tag === 'OrchestratorMcpFailure') failed = true;
    const marker = '\nCommand output:\n';
    const terminal = typeof value.output === 'string' ? value.output : '';
    const inner = value.structuredContent ?? value.content ?? (terminal.includes(marker) ? terminal.slice(terminal.indexOf(marker) + marker.length) : undefined);
    return inner === undefined ? value : read(inner, depth + 1);
  }
  const text = read(output, 0)?.sentMessage;
  return !failed && typeof text === 'string' && text.trim() && text.length <= 4000 ? text : null;
}

export function shownText(item: unknown): ThreadMessageItem | null {
  if (!record(item) || item.type !== 'dynamic_tool' || item.status !== 'completed' ||
      typeof item.toolName !== 'string' || !showsText(item.toolName) || typeof item.id !== 'string' || !item.id) return null;
  const text = sentMessage(item.output);
  const createdAt = item.completedAt ?? item.startedAt ?? item.updatedAt;
  if (!text || typeof createdAt !== 'string' || !Number.isFinite(Date.parse(createdAt))) return null;
  return { id: prefix + item.id, role: 'assistant', createdBy: 'agent', text, createdAt };
}
