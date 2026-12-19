// Shared by the composer preview and dispatch. Keep this module free of server dependencies.
type ReplyAsk = { summary: string; title: string; buriedTurns: number; askCreatedAt: string };

export function needsReplyContext(card: ReplyAsk, otherOpen: boolean, latestAssistantAt?: string): boolean {
  return otherOpen || card.buriedTurns > 0 ||
    Date.parse(latestAssistantAt ?? '') > Date.parse(card.askCreatedAt);
}

export function withReplyContext(card: ReplyAsk, message: string, needed: boolean): string {
  if (!needed || !message.trim() || /^(?:(?:min|max) lane\s+)?(?:Confirmed sent\.|(?:\[Re: [^\n]+\]))(?:\s|$)/i.test(message)) {
    return message;
  }
  const summary = (card.summary.trim() || card.title.trim())
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[\[\]]/g, '')
    .replace(/\s+/g, ' ').trim();
  const concise = Array.from(summary).slice(0, 100).join('').trimEnd();
  if (!concise) return message;
  const body = message.replace(/\s+/g, ' ').trim().toLowerCase();
  if (body.includes(concise.toLowerCase()) && (concise.length >= 12 || /^(?:>|["“'])/.test(body))) {
    return message;
  }
  return `[Re: ${concise}]\n\n${message}`;
}
