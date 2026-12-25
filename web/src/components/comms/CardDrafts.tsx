import { findCommsPerson, isPendingDraft } from '@dusk/shared';
import { useEffect, useMemo } from 'react';
import { rememberDraft } from '@/lib/comms-held-drafts';
import { draftsOfCard, type CommsPerson } from '@/lib/comms-people';
import type { CommsItem, DashboardSnapshot, InboxCard } from '@/lib/types';
import { DraftComposer } from './DraftComposer';
import { draftConfirmKey } from './useDraftActions';

const NO_DRAFTS: readonly CommsItem[] = [];
const NOBODY: readonly CommsPerson[] = [];
/** A card closes with its drafts, and what was typed is kept, so there is nothing left to do here. */
const nothing = () => {};

/** The drafts that a card asks about, each in a composer of its own, as Comms has them. */
export function CardDrafts({ card, comms = NO_DRAFTS, people = NOBODY, offline, replying, stamp, onSnapshot, excludeBrought = true }: {
  card: InboxCard;
  /** Every conversation of the snapshot. The drafts are some of them. */
  comms?: readonly CommsItem[];
  /** Everybody in Comms. */
  people?: readonly CommsPerson[];
  offline: boolean;
  /** A reply to this card is on its way. */
  replying: boolean;
  /** Changes with every sync. */
  stamp: string;
  onSnapshot: (snapshot: DashboardSnapshot) => void;
  /** Exclude drafts already shown inside a reading's BroughtBox. False when DecisionPanel is not rendered. */
  excludeBrought?: boolean;
}) {
  const drafts = useMemo(() => draftsOfCard(card, comms, { excludeBrought }), [card, comms, excludeBrought]);
  const waiting = useMemo(() => new Set(comms.filter(isPendingDraft).map(({ id }) => id)), [comms]);
  // The card goes when its drafts close. One that was copied here goes on in Comms, which asks whether it was sent.
  useEffect(() => {
    for (const item of drafts) {
      const person = findCommsPerson(people, item.id)?.person;
      if (person) rememberDraft({ item, person, place: `${person.workspace}:${person.id}` });
    }
  }, [drafts, people]);
  return drafts.map((item, index) => {
    const which = drafts.length > 1 ? `${index + 1} of ${drafts.length}` : null;
    return (
      <div key={draftConfirmKey(item)} role={which ? 'group' : undefined} aria-label={which ? `Draft ${which}` : undefined}>
        <DraftComposer item={item} closed={false} waiting={waiting} to={item.contact} account={null}
          menu={which && <span className="shrink-0 text-[12px] leading-[16px] text-[var(--ink-secondary)]">{which}</span>}
          offline={offline} replying={replying} stamp={stamp} onSnapshot={onSnapshot} onConfirmed={nothing} onUnsaved={nothing} />
      </div>
    );
  });
}
