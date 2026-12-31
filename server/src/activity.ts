import type { ProviderCatalogEntry } from './services/provider-catalog.js';
import type { AuditEntry, CardStatus, InboxCard, PreferenceRule, Priority } from './types.js';

type Named = Pick<InboxCard, 'title' | 'threadTitle'> | null;

/** The reason of a card whose agent asked something newer, which took its place. */
export const ASKED_AGAIN = 'asked_again_later';

const PRESSED: Record<CardStatus, string> = { done: 'Done', hidden: 'Hidden', snoozed: 'Snoozed', open: 'Reopened' };

/** What Recent activity says of a press that moved cards. The press comes first, because a long title gets cut. */
export const pressed = (status: CardStatus, what: string) => `${PRESSED[status]}: ${what}`;

/** What it says of words on a card that had the app itself do something with it. The words or the time stand below. */
export const youAsked = (to: Exclude<CardStatus, 'open'> | Priority, title: string) => {
  const what = { snoozed: 'to snooze', done: 'to close', hidden: 'to hide', urgent: '', high: '', normal: '', low: '' }[to] || `for ${to} priority`;
  return `You asked ${what}: ${title}`;
};

/** What it says of a rule that hides cards, by the thread, the sender or the words that it goes by. */
export const alwaysHides = ({ matchField, matchValue, matchName }: PreferenceRule) =>
  `Always hide: ${matchField === 'keyword' ? `“${matchValue}”` : matchField === 'thread_id' ? matchName ?? 'a thread'
    : matchField === 'due_tasks' ? `due tasks from ${matchValue}` : matchValue}`;

/** What it says of words sent to a thread from a card, by the way they were sent. A card can be gone by then. */
export const sentFrom = {
  reply: (card: Named) => `Replied to ${card?.threadTitle ?? card?.title ?? 'a thread'}`,
  decide: (card: Named) => (card ? `Answered: ${card.title}` : 'Answered a question'),
  default: (card: Named) => (card ? `Approved the default: ${card.title}` : 'Approved a default'),
  /** Of a sign-in it says what it was for, and nothing of what was typed. */
  signIn: (card: Named, isSaved: boolean) => `${isSaved ? 'Saved in T3' : 'Declined'}: ${card?.title ?? 'a sign-in'}`,
};

export const answeredInFlow = (what: string) => 'Answered in Flow: ' + Array.from(what).slice(0, 200).join('');

export const cardCount = (n: number) => `${n} card${n === 1 ? '' : 's'}`;

/** A picked plan with its model and effort, as the plan list names them: "Claude Work, Opus 4.8, High". */
export function planWords(
  plans: ProviderCatalogEntry[],
  picked: { provider: string; model: string; options?: Record<string, string> }
): string {
  const plan = plans.find((p) => p.providerInstanceId === picked.provider);
  const model = plan?.models.find((m) => m.id === picked.model);
  const options = Object.entries(picked.options ?? {}).map(
    ([id, value]) => model?.options.find((o) => o.id === id)?.values.find((v) => v.value === value)?.label ?? value
  );
  return [plan?.displayName ?? picked.provider, model?.label ?? picked.model, ...options].join(', ');
}

const DAY = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
/** A day as an issue is due on, such as `2026-12-25`: "25 Dec". */
export const dayWords = (day: string) => DAY.format(new Date(day));

const MOVED_CARDS = /^(?:batch_)?card_(?:done|hidden|snoozed|open)$/;
/** How a version before this one told of such a press. */
const BEFORE = /^(?:Marked "(.*)" as|Updated (\d+ cards?) to) (done|hidden|snoozed|open)$/s;
/** How it told of a press on one card that was taken back. It counted that as one on several, which opens no card. */
const PUT_BACK = /^Put "(.*)" back in (Open|Later|Closed)$/s;
/** The notes that the page gives by itself. A person can write a reason that looks like one, so each is named. */
const CODE_NAME = /^(?:marked_done_in_inbox|hidden_by_operator|batch_(?:done|hidden|snoozed|open)_in_inbox)$/;

/** A stored entry as the page shows it: in the words above, and without names that only the code uses. */
export function shownEntry(entry: AuditEntry): AuditEntry {
  const [, back, tab] = (entry.action === 'batch_card_undo' && PUT_BACK.exec(entry.summary)) || [];
  if (tab) return { ...entry, action: 'card_undo', summary: `Back in ${tab}: ${back}` };
  if (!MOVED_CARDS.test(entry.action)) return entry;
  const [, title, several, status] = BEFORE.exec(entry.summary) ?? [];
  return {
    ...entry,
    summary: status ? pressed(status as CardStatus, title ?? several) : entry.summary,
    detail: entry.detail && CODE_NAME.test(entry.detail) ? null : entry.detail,
  };
}
