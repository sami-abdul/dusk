// Shared by the composer preview and dispatch. Keep this module free of server dependencies.
type ReplyAsk = { summary: string; title: string; buriedTurns: number; askCreatedAt: string };

const MAX_REPLY_CONTEXT_CHARS = 100;

export function formatReplyContextSummary(raw: string): string {
  const expanded = raw
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, url: string) => {
      const cleanLabel = label.trim();
      const tailMatch = url.replace(/[?#].*$/, '').replace(/\/+$/, '').match(/([^/]+)$/);
      const tail = tailMatch?.[1]?.trim() ?? '';
      if (!tail || cleanLabel.toLowerCase().includes(tail.toLowerCase())) return cleanLabel;
      return `${cleanLabel} (${tail})`;
    })
    .replace(/[\[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = Array.from(expanded);
  if (chars.length <= MAX_REPLY_CONTEXT_CHARS) return expanded;

  // When distinct trailing words sit past character 100, keep both the leading context and the
  // distinguishing tail inside the 100-character cap using a middle ellipsis. Fall back to a
  // simple 100-character prefix when the tail is one unbroken token with no word boundary.
  const tailWindow = chars.slice(-48).join('');
  if (/\s/.test(tailWindow.trim())) {
    const headRaw = chars.slice(0, 47).join('').trimEnd();
    const headCut = headRaw.lastIndexOf(' ');
    const head = headCut >= 20 ? headRaw.slice(0, headCut).trimEnd() : headRaw;
    const tailBudget = MAX_REPLY_CONTEXT_CHARS - Array.from(head).length - 5; // " ... "
    const tailSlice = chars.slice(-Math.max(20, tailBudget)).join('').trimStart();
    const firstSpace = tailSlice.indexOf(' ');
    const tail =
      firstSpace > 0 && tailSlice.length - firstSpace - 1 >= 16
        ? tailSlice.slice(firstSpace + 1).trimStart()
        : tailSlice;
    const combined = `${head} ... ${tail}`.trim();
    if (Array.from(combined).length <= MAX_REPLY_CONTEXT_CHARS) return combined;
  }

  return chars.slice(0, MAX_REPLY_CONTEXT_CHARS).join('').trimEnd();
}

export function needsReplyContext(card: ReplyAsk, otherOpen: boolean, latestAssistantAt?: string): boolean {
  return otherOpen || card.buriedTurns > 0 ||
    Date.parse(latestAssistantAt ?? '') > Date.parse(card.askCreatedAt);
}

export function withReplyContext(card: ReplyAsk, message: string, needed: boolean): string {
  if (!needed || !message.trim() || /^(?:(?:min|max) lane\s+)?(?:Confirmed sent\.|(?:\[Re: [^\n]+\]))(?:\s|$)/i.test(message)) {
    return message;
  }
  const concise = formatReplyContextSummary(card.summary.trim() || card.title.trim());
  if (!concise) return message;
  const body = message.replace(/\s+/g, ' ').trim().toLowerCase();
  if (body.includes(concise.toLowerCase()) && (concise.length >= 12 || /^(?:>|["“'])/.test(body))) {
    return message;
  }
  return `[Re: ${concise}]\n\n${message}`;
}
