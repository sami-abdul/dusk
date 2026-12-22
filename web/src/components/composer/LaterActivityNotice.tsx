import type { DraftLaterActivity } from '@dusk/shared';
import { useEffect, useRef } from 'react';
import { Banner, BannerAction, BannerActions, BannerDescription, BannerTitle } from '@/components/ui/banner';
import { formatRelativeTime } from '@/lib/api';

export interface LaterActivityNoticeProps {
  activity: DraftLaterActivity;
  /** `send` confirms the draft; `revise` asks the agent to change it. */
  mode: 'send' | 'revise';
  busy?: boolean;
  onSendAnyway: () => void;
  /** Closes the question and leaves the draft as it was. */
  onDontSend: () => void;
}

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
 * Asks before a draft goes to T3 when something came after it: the operator wrote, a newer draft for
 * the same person and channel arrived, or the agent finished. Nothing was sent. Focus starts on
 * Don't send, so Enter alone never sends.
 */
export function LaterActivityNotice({ activity, mode, busy = false, onSendAnyway, onDontSend }: LaterActivityNoticeProps) {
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
            {activity.excerpt}
          </span>
        ) : null}
        {when ? (
          <time data-later-activity-time dateTime={activity.at ?? undefined} title={absolute} className="block opacity-80">
            {when}
          </time>
        ) : null}
      </BannerDescription>
      <BannerActions>
        <BannerAction variant="primary" data-send-anyway loading={busy} disabled={busy} onClick={onSendAnyway}>
          {mode === 'revise' ? 'Ask for the change anyway' : 'Send anyway'}
        </BannerAction>
        <BannerAction ref={dontSendRef} variant="ghost" data-dont-send disabled={busy} onClick={onDontSend}>
          {"Don't send"}
        </BannerAction>
      </BannerActions>
    </Banner>
  );
}
