import { onlyClosesByItself } from '@dusk/shared/alerts';
import { hideTarget, type HideTarget } from '@dusk/shared/hide-target';
import { whenCardNeeded } from '@dusk/shared/when-needed';
import { youAsked } from '../activity.js';
import { cutText } from '../long-texts.js';
import { withoutLinksAndKeys } from '../services/automation-llm.js';
import type { CardStateSnapshot, CardStatus, InboxCard, MaintenanceThing, Priority } from '../types.js';
import type { Hand, Mark, Named, Outcome, Thing, Wanted } from './hand.js';

/** So many of each list are shown. The rest is counted. */
const AT_MOST = { open: 200, later: 60, closed: 30 };
const TITLE_CHARS = 140;
const TEXT_CHARS = 2_500;
const PRIORITIES: readonly string[] = ['urgent', 'high', 'normal', 'low'] satisfies Priority[];

export interface CardsHandDeps {
  /** The cards as the person sees them: none of a hidden group. */
  cards: () => InboxCard[];
  /** Tells of a card by its ID whether it is out of their sight now, because its group is hidden. */
  hidden: () => (cardId: string) => boolean;
  /** Tells the group and the workstream that a card stands in, by name. Asked once for each list. */
  places: () => PlaceOf;
  /** Moves a card as the press does, and gives back what brings it back. */
  move: (cardId: string, to: CardStatus, until: string | null) => CardStateSnapshot;
  /** False when it changed since and stays as it is. */
  putBack: (state: CardStateSnapshot) => boolean;
  prioritize: (card: InboxCard, priority: Priority) => void;
  unprioritize: (before: PriorityBefore) => boolean;
  /** Makes the rule that hides these, or turns it on. Gives back what takes that away again. */
  hideAlways: (target: HideTarget) => RuleMade;
  dropRule: (made: RuleMade) => void;
  /** Recent activity. */
  note: (action: string, card: InboxCard, summary: string, detail: string | null) => void;
}

type PlaceOf = (card: InboxCard) => { group: string | null; workstream: string | null };

/** What a card had before the person's words gave it another priority. */
export type PriorityBefore = Pick<InboxCard, 'id' | 'priority' | 'score' | 'appliedRuleIds'> & { manual: boolean; to: Priority };
/** `was`: there was one already, and it was off. */
export type RuleMade = { id: string; was: 'new' | 'off' | 'on' };

type Undo = { back: CardStateSnapshot; rule?: RuleMade } | { priority: PriorityBefore };

const TO = { put_off: 'snoozed', close: 'done', hide: 'hidden', always_hide: 'hidden', open_again: 'open' } as const;
const DID = { snoozed: 'Put off until', done: 'Marked done', hidden: 'Hidden', open: 'Back in Open' } as const;
const refused = (card: Named, why: string): Outcome => ({ text: 'Not changed', name: card.name, refused: why });
const short = (text: string, most = TITLE_CHARS) => cutText(withoutLinksAndKeys(text).replace(/\s+/g, ' ').trim(), most);
const doorTo = (id: string) => ({ kind: 'card', id }) as const;

const countBy = (cards: readonly InboxCard[], of: (card: InboxCard) => string | null) =>
  cards.reduce<Record<string, number>>((counts, card) => { const name = of(card) ?? 'in no group'; return { ...counts, [name]: (counts[name] ?? 0) + 1 }; }, {});

/** The cards, as the maintenance agent shows and moves them. */
export class CardsHand implements Hand {
  readonly can = {
    put_off: 'takes the cards "ids" off the list until the time "at", and shows them again then. It needs "at".',
    close: 'closes the cards "ids", because the person is through with them.',
    hide: 'closes the cards "ids", because they are not for the person or do not matter to them. Later ones like them still come.',
    always_hide: 'hides the cards "ids", and from now on every new one of the same thread or, where a card has none, of the same sender. Only for words such as "always" or "never again".',
    open_again: 'brings the cards "ids" back to the list, from those that are put off, closed or hidden.',
    priority: 'gives the cards "ids" another priority. "text" is "urgent", "high", "normal" or "low". Words that name a priority for things in the list are for this. "remember" is only for what shall hold for later ones too, such as "from now on" or "always".',
  };

  constructor(private readonly deps: CardsHandDeps) {}

  shows(mark: Mark, about: MaintenanceThing | null): Record<string, unknown[]> {
    const cards = this.deps.cards();
    const placeOf = this.deps.places();
    const named = (card: InboxCard) => mark({ kind: 'card', id: card.id, name: card.title });
    const open = cards.filter(({ status }) => status === 'open');
    const later = cards.filter(({ status }) => status === 'snoozed');
    const closed = cards.filter(({ status }) => status === 'done' || status === 'hidden')
      .sort((a, b) => (b.resolvedAt ?? '').localeCompare(a.resolvedAt ?? ''));
    const it = about?.kind === 'card' ? cards.find(({ id }) => id === about.id) : undefined;
    const left = open.length - AT_MOST.open;
    return {
      cards: [
        ...open.slice(0, AT_MOST.open).map((card) => ({ id: named(card), ...this.row(card, placeOf) })),
        ...(left > 0 ? [{ more_that_are_not_shown: left }] : []),
      ],
      // Plans count long lists wrong.
      how_many_cards: [{ open: open.length, for_today: open.filter((card) => whenCardNeeded(card).countsToday).length, put_off: later.length, open_by_group: countBy(open, (card) => placeOf(card).group) }],
      cards_put_off: later.slice(0, AT_MOST.later).map((card) => ({ id: named(card), title: short(card.title), until: card.snoozedUntil })),
      cards_closed_lately: closed.slice(0, AT_MOST.closed)
        .map((card) => ({ id: named(card), title: short(card.title), how: card.status, at: card.resolvedAt })),
      ...(it && { open_card: [{ id: named(it), ...this.all(it, placeOf) }] }),
    };
  }

  /** One line of the list, with what tells it from the others. */
  private row(card: InboxCard, placeOf: PlaceOf) {
    const { group, workstream } = placeOf(card);
    const needed = whenCardNeeded(card);
    return {
      title: short(card.title),
      ...(card.threadTitle && card.threadTitle !== card.title && { thread: short(card.threadTitle, 100) }),
      ...(card.sender && card.sender !== card.threadTitle && { from: short(card.sender, 60) }),
      ...(card.channel && { at: card.channel }),
      kind: card.kind, priority: card.priority,
      ...(needed.item && { needed: needed.item.day.iso }),
      since: card.askCreatedAt,
      ...(group && { group }), ...(workstream && { workstream }),
    };
  }

  private all(card: InboxCard, placeOf: PlaceOf) {
    return {
      ...this.row(card, placeOf), status: card.status, ...(card.snoozedUntil && { until: card.snoozedUntil }),
      text: cutText(withoutLinksAndKeys(card.body || card.summary), TEXT_CHARS),
      ...(card.items.length && { asks: card.items.slice(0, 12).map(({ ask }) => short(ask, 300)) }),
      ...(card.request && { an_agent_works_on_it: card.request.state }),
    };
  }

  more(thing: Named): unknown {
    const card = thing.kind === 'card' ? this.deps.cards().find(({ id }) => id === thing.id) : undefined;
    return card ? this.all(card, this.deps.places()) : null;
  }

  hidden(): (thing: Thing) => boolean {
    const isOut = this.deps.hidden();
    return ({ kind, id }) => kind === 'card' && isOut(id);
  }

  carryOut(wanted: Wanted): Outcome[] {
    const cards = new Map(this.deps.cards().map((card) => [card.id, card]));
    if (!wanted.things.length) return [{ text: 'Not changed', refused: 'The plan did not say which card.' }];
    return wanted.things.map((thing) => {
      const card = thing.kind === 'card' ? cards.get(thing.id) : undefined;
      if (!card) return refused(thing, thing.kind === 'card' ? 'It is no longer there.' : 'This can only be done with a card.');
      return this.one(wanted, card);
    });
  }

  private one({ do: what, at, text }: Wanted, card: InboxCard): Outcome {
    const it = { kind: 'card', id: card.id, name: card.title };
    if (what === 'priority') {
      const to = text.trim().toLowerCase();
      if (!PRIORITIES.includes(to)) return refused(it, 'A priority is urgent, high, normal or low.');
      if (card.status !== 'open') return refused(it, 'It is not in the list any more.');
      if (card.priority === to) return refused(it, `It has ${to} priority already.`);
      const priority = to as Priority;
      const before = { id: card.id, priority: card.priority, score: card.score, appliedRuleIds: card.appliedRuleIds, manual: Boolean(card.manualPriorityOverride), to: priority };
      this.deps.prioritize(card, priority);
      this.deps.note('priority_change', card, youAsked(priority, card.title), null);
      return { text: `Set to ${priority} priority`, name: card.title, to: doorTo(card.id), undo: { priority: before } satisfies Undo };
    }
    const to = TO[what as keyof typeof TO];
    if (to === 'snoozed' && !at) return refused(it, 'It needs a time.');
    const isClosed = card.status === 'done' || card.status === 'hidden';
    if (to === 'open' ? card.status === 'open' : isClosed) return refused(it, to === 'open' ? 'It is in the list already.' : 'It is closed already.');
    if ((to === 'done' || to === 'hidden') && onlyClosesByItself(card)) return refused(it, 'It closes by itself once its cause is gone. It can be put off.');
    const target = what === 'always_hide' ? hideTarget(card) : null;
    if (what === 'always_hide' && !target) return refused(it, 'No rule can hide cards like this one. It can be put off.');
    const until = to === 'snoozed' ? at!.toISOString() : null;
    const back = this.deps.move(card.id, to, until);
    const rule = target ? this.deps.hideAlways(target) : undefined;
    this.deps.note(`card_${to}`, card, to === 'open' ? `You asked for it back: ${card.title}` : youAsked(to, card.title), until);
    const undo: Undo = { back, ...(rule && { rule }) };
    return {
      text: target ? `Hidden, and later ones ${target.matchField === 'thread_id' ? 'of this thread' : `from ${target.matchValue}`} too` : DID[to],
      ...(until && { until }), name: card.title, to: doorTo(card.id), undo,
    };
  }

  takeBack(undo: unknown): string | null {
    const wanted = undo as Undo;
    if ('priority' in wanted) return this.deps.unprioritize(wanted.priority) ? null : 'It has another priority by now.';
    if (wanted.rule) this.deps.dropRule(wanted.rule);
    return this.deps.putBack(wanted.back) ? null : `The card changed since, and stays as it is.${wanted.rule ? ' Later ones are not hidden any more.' : ''}`;
  }
}
