import type { DraftLaterActivity } from '@dusk/shared';
import { useEffect, useRef } from 'react';
import { InlineMarkdown } from '@/components/MarkdownText';
import { Banner, BannerAction, BannerActions, BannerDescription, BannerTitle } from '@/components/ui/banner';
import { formatRelativeTime } from '@/lib/api';

export interface LaterActivityNoticeProps {
  activity: DraftLaterActivity;
  /** `send` confirms the draft; `revise` asks the agent to change it; `copy` puts it on the clipboard. */
  mode: 'send' | 'revise' | 'copy';
  busy?: boolean;
  /** The answer that goes to T3 is off, for example while the revision box is empty. */
  sendDisabled?: boolean;
  onSendAnyway: () => void;
  /** "Go back": closes the question and leaves the draft as it was. */
  onDontSend: () => void;
}

const YES = { send: 'I sent this one', revise: 'Ask for the change anyway', copy: 'Copy this one anyway' } as const;

/** The question shown in place of a send when something came after the draft in its thread. */
export function laterActivityTitle(activity: DraftLaterActivity): string {
  if (activity.reason === 'user') return 'You wrote in this thread after this draft';
  if (activity.reason === 'draft') {
    const who = activity.contact?.trim() || 'this person';
    const how = activity.channel?.trim();
    return how ? `There is a newer draft for ${who} by ${how}` : `There is a newer draft for ${who}`;
  }
  return 'The agent has finished since this draft';
}

/**
 * Asks before a confirmation or a revision goes to T3, or a draft goes to the clipboard, when
 * something came after the draft: the operator wrote, a newer draft for the same person and channel
 * arrived, or the agent finished. Nothing went to T3. A confirm comes after the person sent the message by hand, so its answer is
 * "I sent this one". Focus starts on Go back, so Enter alone never confirms.
 */
export function LaterActivityNotice({ activity, mode, busy = false, sendDisabled = false, onSendAnyway, onDontSend }: LaterActivityNoticeProps) {
  const dontSendRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    dontSendRef.current?.focus({ preventScroll: true });
  }, [activity.messageId]);
  const when = activity.at ? formatRelativeTime(activity.at) : '';
  const absolute = activity.at && Number.isFinite(Date.parse(activity.at)) ? new Date(activity.at).toLocaleString() : undefined;
  return (
    <Banner
      status="warning"
      role="group"
      aria-label={laterActivityTitle(activity)}
      data-later-activity={activity.reason}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !busy) {
          event.stopPropagation();
          onDontSend();
        }
      }}
    >
      <BannerTitle>{laterActivityTitle(activity)}</BannerTitle>
      <BannerDescription>
        {activity.excerpt ? (
          <span data-later-activity-excerpt className="block break-words">
            <InlineMarkdown plainLinks text={activity.excerpt} />
          </span>
        ) : null}
        {when ? (
          <time data-later-activity-time dateTime={activity.at ?? undefined} title={absolute} className="block opacity-80">
            {when}
          </time>
        ) : null}
      </BannerDescription>
      <BannerActions>
        <BannerAction variant="primary" data-send-anyway loading={busy} disabled={busy || sendDisabled} onClick={onSendAnyway}>
          {YES[mode]}
        </BannerAction>
        <BannerAction ref={dontSendRef} variant="ghost" data-dont-send disabled={busy} onClick={onDontSend}>
          Go back
        </BannerAction>
      </BannerActions>
    </Banner>
  );
}
