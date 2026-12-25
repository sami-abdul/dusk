import { beforeCut, BRAND } from '@dusk/shared';
import { useEffect, useRef, useState, type ClipboardEvent, type ReactNode } from 'react';
import { CloudOff, Copy, ExternalLink, Link2Off, MessageSquareReply, PencilLine, Scissors } from 'lucide-react';
import { LaterActivityNotice } from '@/components/composer/LaterActivityNotice';
import { GlassSlideToConfirm } from '@/components/liquid-glass/glass-slide-to-confirm';
import { Banner, BannerAction, BannerActions, BannerDescription, BannerTitle } from '@/components/ui/banner';
import { InputMessage } from '@/components/ui/input-message';
import { useAutoHeight } from '@/hooks/useAutoHeight';
import { useFinger } from '@/hooks/useMediaQuery';
import { endDraft } from '@/lib/comms-held-drafts';
import { onChannel } from '@/lib/comms-words';
import { useOpenInT3, type OpenThread } from '@/lib/open-in-t3';
import type { CommsItem, DashboardSnapshot } from '@/lib/types';
import { cn } from '@/lib/utils';
import { ComposerField, ComposerFrame, ComposerWords, QUIET_FRAME, SLIDER_BOX } from './ComposerFrame';
import { Button, useFingers } from './controls';
import { draftConfirmKey, useDraftActions, type LaterAsk } from './useDraftActions';
import { useFieldMax } from './useFieldMax';

export interface DraftComposerProps {
  item: CommsItem;
  /** It closed while the operator was in the middle of it, so they may have sent it by now. */
  closed: boolean;
  /** The IDs of this person's drafts that wait to be checked, this one too. */
  waiting: ReadonlySet<string>;
  /** The person as the list names them. */
  to: string;
  /** The operator's own address or number the answer goes out from, when it is known. */
  account: string | null;
  menu?: ReactNode;
  then?: ReactNode;
  offline: boolean;
  /** A reply to the card with this draft is on its way. A confirmation can close that card, and a closed one takes no reply. */
  replying?: boolean;
  /** Changes with every sync. */
  stamp: string;
  onSnapshot: (snapshot: DashboardSnapshot) => void;
  onConfirmed: () => void;
  onUnsaved: (unsaved: boolean) => void;
}

/** The way to the thread that a notice asks to look into, or where that thread is. */
function TheThread({ link, place, variant = 'ghost' }: OpenThread & { variant?: 'ghost' | 'primary' }) {
  if (!link) return place && <span className="px-1">{`It is in ${place}.`}</span>;
  return (
    <Button asChild variant={variant} trailingIcon={ExternalLink}>
      <a {...link}>Open thread</a>
    </Button>
  );
}

/** A question that came up before Copy, when the draft itself is out of date. */
function OutdatedNotice({ sent, busy, onYes, onNo }: { sent: boolean; busy: boolean; onYes: () => void; onNo: () => void }) {
  const noRef = useRef<HTMLButtonElement>(null);
  useEffect(() => noRef.current?.focus({ preventScroll: true }), []);
  const title = sent ? 'The agent already knows that this was sent' : 'This draft is no longer in T3 as it stands here';
  return (
    <Banner status="warning" role="group" aria-label={title} data-copy-question={sent ? 'sent' : 'gone'}>
      <BannerTitle>{title}</BannerTitle>
      <BannerDescription>{sent ? 'Copy it only when you want to send it once more.' : 'Look into the thread before you send it.'}</BannerDescription>
      <BannerActions>
        <BannerAction variant="primary" data-copy-anyway loading={busy} disabled={busy} onClick={onYes}>Copy it anyway</BannerAction>
        <BannerAction ref={noRef} variant="ghost" data-dont-copy disabled={busy} onClick={onNo}>Go back</BannerAction>
      </BannerActions>
    </Banner>
  );
}

const CARE = 'flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--u-high-edge)] bg-[var(--u-high-soft)] px-3 py-2 text-[12px] leading-[17px] text-[var(--u-high-ink)]';

/** An agent's draft in the composer. One of which a part or a link is missing can only be read. */
export function DraftComposer(props: DraftComposerProps) {
  const start = beforeCut(props.item.fullText);
  if (start !== null) return <CutDraft {...props} start={start} />;
  if (props.item.missingLinks) return <MissingLinksDraft {...props} />;
  return <WholeDraft {...props} />;
}

/** At least one link in this draft is hidden here, so Copy is held as for a cut draft. */
function MissingLinksDraft({ item, to, menu }: DraftComposerProps) {
  const thread = useOpenInT3()(item.threadLink);
  return (
    <ComposerFrame
      data-draft-missing-links
      data-read-only
      chip={{ tone: 'high', icon: Link2Off, label: 'Draft, link missing' }}
      to={`For ${to} · ${item.channel}`}
      menu={menu}
      hint="A link in this draft is missing here. Open the thread in T3 to read and copy all of it."
      className={QUIET_FRAME}
      left={(thread.link || thread.place) && <TheThread {...thread} variant="primary" />}
    >
      {item.fullText && <ComposerWords>{item.fullText}</ComposerWords>}
    </ComposerFrame>
  );
}

/** Its end is not known here, so it is neither copied nor marked as sent. */
function CutDraft({ item, to, menu, start }: DraftComposerProps & { start: string }) {
  const thread = useOpenInT3()(item.threadLink);
  return (
    <ComposerFrame
      data-draft-cut
      data-read-only
      chip={{ tone: 'high', icon: Scissors, label: 'Draft, cut off' }}
      to={`For ${to} · ${item.channel}`}
      menu={menu}
      hint="Only the start of this draft is here, because its message is very long. Open the thread in T3 to read and copy all of it."
      className={QUIET_FRAME}
      left={(thread.link || thread.place) && <TheThread {...thread} variant="primary" />}
    >
      {start && <ComposerWords>{start}</ComposerWords>}
    </ComposerFrame>
  );
}

/**
 * Read it, change it, send it back for changes, or copy it, send it yourself and confirm. Nothing here
 * sends anything to the person.
 */
export function WholeDraft({
  item, closed, waiting, to, account, menu, then, offline, replying = false, stamp, onSnapshot, onConfirmed, onUnsaved,
}: DraftComposerProps) {
  const activeDraftConfirmKey = draftConfirmKey(item);
  const fingers = useFingers();
  const touch = useFinger();
  // T3 is asked anew when the draft closes
  const draft = useDraftActions({ item, waiting, stamp: closed ? `${stamp} closed` : stamp, onSnapshot, onConfirmed });
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  useAutoHeight(fieldRef, draft.text, useFieldMax());
  const [asking, setAsking] = useState(() => draft.note.trim().length > 0 || draft.uncertainRevision !== null);
  const noteRef = useRef<HTMLDivElement>(null);
  const thread = useOpenInT3()(item.threadLink);
  const busy = draft.confirming || draft.revising;

  useEffect(() => onUnsaved(draft.unsaved), [draft.unsaved, onUnsaved]);
  useEffect(() => () => onUnsaved(false), [onUnsaved]);

  // The operator is asked only while the agent can still be told: nobody confirmed it, and T3 holds it
  const [asks, setAsks] = useState(false);
  const { look, settle } = draft;
  useEffect(() => {
    if (!closed || busy) return;
    let alive = true;
    void look().then(({ state }) => {
      if (!alive) return;
      if (state === 'sent' || state === 'gone') settle(state);
      else setAsks(true);
    });
    return () => {
      alive = false;
    };
  }, [closed, busy, stamp, look, settle]);
  const over = closed && asks;

  /** Most of the text is the message. A number or a name out of it is not. */
  const takenByHand = ({ currentTarget: { selectionStart, selectionEnd, value } }: ClipboardEvent<HTMLTextAreaElement>) => {
    if (selectionEnd - selectionStart > value.length / 2) draft.copiedByHand();
  };

  const openNote = () => {
    if (asking && !draft.note.trim()) return setAsking(false);
    setAsking(true);
    requestAnimationFrame(() => noteRef.current?.querySelector('textarea')?.focus());
  };

  const where = onChannel(item.channel);
  const self = account ? `from ${account} yourself` : 'yourself';
  const told = item.threadId ? ', and the agent knows' : ' to mark it sent';
  const hint = offline ? (
    `${BRAND.name} does not answer. Your changes are kept, and you can confirm once it is back.`
  ) : replying ? (
    'Your reply is on its way. You can confirm once the agent has it.'
  ) : over ? (
    <>This draft closed meanwhile. If you sent it, slide{told}.</>
  ) : draft.copied ? (
    <>Copied. Send it {where}, then slide{told}.</>
  ) : (
    <>Copy it and send it {where} {self}. Then slide{told}.</>
  );

  return (
    <div data-draft-composer className="flex flex-col gap-2">
      {draft.uncertainConfirm && (
        <div role="alert" data-uncertain-confirm className={CARE}>
          <span className="min-w-[220px] flex-1">
            It is not sure that the agent heard about this. Look into the thread first. Trying again tells the agent, and sends nothing to {to}.
          </span>
          <span className="flex flex-wrap items-center gap-1.5">
            <TheThread {...thread} />
            <Button type="button" variant="secondary" loading={draft.confirming} disabled={draft.confirming || offline || replying} onClick={() => void draft.retryConfirm()}>
              Tell the agent again
            </Button>
          </span>
        </div>
      )}
      {draft.laterAsk && (
        <div className={fingers ? '[&_[data-slot=banner-action]]:h-11 [&_[data-slot=banner-action]]:px-4' : undefined}>
          <LaterQuestion ask={draft.laterAsk} busy={busy || draft.copying} yesDisabled={draft.yesDisabled || (replying && draft.laterAsk.mode === 'send')}
            onYes={draft.answerYes} onNo={draft.answerNo} />
        </div>
      )}

      <ComposerFrame
        data-draft-confirm
        data-confirm-key={activeDraftConfirmKey}
        chip={offline ? { tone: 'high', icon: CloudOff, label: 'Offline' } : { tone: 'high', icon: PencilLine, label: over ? 'Draft, closed' : 'Draft, not sent' }}
        to={`For ${to} · ${item.channel}`}
        menu={menu}
        // Read aloud when it changes: a draft can close while the operator is in another field
        hint={<span aria-live="polite">{hint}</span>}
        then={then}
        left={
          <>
            <Button
              type="button"
              variant={draft.copied || over ? 'secondary' : 'primary'}
              leadingIcon={Copy}
              data-copy-draft
              loading={draft.copying}
              disabled={draft.copying || draft.text.trim().length === 0}
              onClick={() => void draft.copy()}
            >
              {draft.copied ? 'Copy again' : 'Copy draft'}
            </Button>
            {/* Two keys: a press that began on one of them never ends on the other */}
            {over ? (
              <Button key="not-sent" type="button" variant="ghost" data-not-sent disabled={busy} onClick={() => endDraft(item.id)}>
                I did not send it
              </Button>
            ) : item.threadId && (
              <Button
                key="changes"
                type="button"
                variant="ghost"
                leadingIcon={MessageSquareReply}
                data-ask-changes
                aria-expanded={asking}
                onClick={openNote}
              >
                Ask for changes
              </Button>
            )}
          </>
        }
        right={
          <div key={activeDraftConfirmKey} className={SLIDER_BOX} data-confirm-slider>
            <GlassSlideToConfirm
              key={activeDraftConfirmKey}
              size={fingers ? 'md' : 'sm'}
              shimmer={false}
              disabled={busy || offline || replying}
              pendingLabel="Confirming"
              successLabel="Marked sent"
              onConfirm={draft.confirm}
              onConfirmError={draft.showConfirmError}
            >
              {over ? 'Slide if you sent it' : 'Slide after sending'}
            </GlassSlideToConfirm>
          </div>
        }
      >
        {(draft.sourceChanged || (draft.older && !closed)) && (
          <div data-draft-source-changed className={`mt-2 ${CARE}`}>
            <span className="min-w-[180px] flex-1">
              {draft.sourceChanged
                ? 'The agent changed this draft. Your version is still here.'
                : draft.older?.text !== null
                  ? 'The agent wrote a new draft. Your changes to the one before are kept.'
                  : 'The agent wrote a new draft. Your note about the one before is kept.'}
            </span>
            <span className="flex items-center gap-1.5">
              {draft.sourceChanged ? (
                <Button type="button" variant="secondary" data-load-latest onClick={draft.loadLatest}>Load latest</Button>
              ) : (
                <>
                  <Button
                    type="button"
                    variant="secondary"
                    data-take-older
                    onClick={() => {
                      if (draft.older?.note) setAsking(true);
                      draft.takeOlder();
                    }}
                  >
                    {draft.older?.text !== null ? 'Use my version' : 'Use my note'}
                  </Button>
                  <Button type="button" variant="ghost" data-drop-older onClick={draft.dropOlder}>Drop it</Button>
                </>
              )}
            </span>
          </div>
        )}
        <ComposerField
          ref={fieldRef}
          value={draft.text}
          onChange={(event) => draft.setText(event.target.value)}
          onCopy={takenByHand}
          onCut={takenByHand}
          aria-label={`Draft for ${to}`}
          data-draft-editor
          rows={3}
        />
        {draft.edited && (
          <button
            type="button"
            data-reset-draft
            onClick={draft.loadLatest}
            className={cn(
              'rounded px-0.5 text-[12px] leading-[17px] text-[var(--brand-ink)] underline-offset-2 outline-none hover:underline focus-visible:outline-2 focus-visible:outline-[var(--brand)]',
              fingers ? 'h-11' : 'mt-1'
            )}
          >
            Back to the agent’s wording
          </button>
        )}
      </ComposerFrame>

      {draft.uncertainRevision && (
        <div role="alert" data-uncertain-revision className={CARE}>
          <div className="min-w-[220px] flex-1">
            <p style={{ fontVariationSettings: '"wght" 560' }}>It is not sure that the agent got this. Look into the thread before you send it again.</p>
            <p className="opacity-85">{draft.uncertainRevision.detail}</p>
          </div>
          <span className="flex flex-wrap items-center gap-1.5">
            <TheThread {...thread} />
            <Button
              type="button"
              variant="secondary"
              data-retry-revision
              loading={draft.revising}
              disabled={draft.revising || offline}
              onClick={() => {
                const { note, clientRequestId } = draft.uncertainRevision!;
                void draft.requestRevision(note, { allowRetry: true, confirmNotDelivered: true, overrideClientRequestId: clientRequestId });
              }}
            >
              Send it again
            </Button>
            <Button type="button" variant="ghost" disabled={draft.revising} onClick={draft.dismissUncertainRevision}>Dismiss</Button>
          </span>
        </div>
      )}
      {item.threadId && asking && (
        <div ref={noteRef} className={fingers ? '[&_button]:size-11' : undefined}>
          <InputMessage
            // Its own key: sharing the slider's key left a copy behind on each update
            key={`revision:${activeDraftConfirmKey}`}
            data-revision-composer
            value={draft.note}
            onValueChange={draft.setNote}
            onSend={(value) => void draft.requestRevision(value)}
            disabled={draft.revising || offline}
            minRows={1}
            maxRows={5}
            sendLabel="Ask the agent for this change"
            placeholder="What should the agent change?"
            textareaProps={{
              'aria-label': 'What should the agent change?',
              onKeyDownCapture: (event) => {
                // A phone's keyboard has no Shift and Return: there Return starts a new line, and the button sends.
                if (touch && event.key === 'Enter' && !event.metaKey && !event.ctrlKey) return event.stopPropagation();
                if (event.key !== 'Escape' || draft.note.trim()) return;
                event.stopPropagation();
                setAsking(false);
              },
            }}
          />
        </div>
      )}
    </div>
  );
}

function LaterQuestion({ ask, busy, yesDisabled, onYes, onNo }: {
  ask: LaterAsk;
  busy: boolean;
  yesDisabled: boolean;
  onYes: () => void;
  onNo: () => void;
}) {
  if (ask.mode === 'copy' && ask.check.state !== 'later') {
    return <OutdatedNotice sent={ask.check.state === 'sent'} busy={busy} onYes={onYes} onNo={onNo} />;
  }
  const activity = ask.mode === 'copy' ? (ask.check.state === 'later' ? ask.check.activity : null) : ask.activity;
  if (!activity) return null;
  return (
    <LaterActivityNotice activity={activity} mode={ask.mode} busy={busy} sendDisabled={yesDisabled} onSendAnyway={onYes} onDontSend={onNo} />
  );
}
