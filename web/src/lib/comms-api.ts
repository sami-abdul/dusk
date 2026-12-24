import { readDraftLaterActivity, type CommsAbout, type CommsItemResponse, type DraftLaterActivity } from '@dusk/shared';
import { apiFetch } from './api';

/** What came of asking T3 about a draft before its text leaves the page. */
export type LaterCheck =
  /** `gone`: the draft is no longer in T3 as written. `sent`: the agent already knows it was sent. */
  | { state: 'clear' | 'gone' | 'sent' | 'unknown' }
  | { state: 'later'; activity: DraftLaterActivity };

const segment = (id: string) => encodeURIComponent(id);

/** The reads of the Comms screen that the snapshot does not carry. */
export const commsApi = {
  /** One conversation the snapshot left out. */
  item: (id: string, signal?: AbortSignal) =>
    apiFetch<CommsItemResponse>(`/api/comms/items/${segment(id)}`, { signal }),

  /** What is known about a person: the right column. */
  about: (personId: string, signal?: AbortSignal) =>
    apiFetch<CommsAbout>(`/api/comms/people/${segment(personId)}/about`, { signal }),

  /** Whether something came after a draft in its thread. It changes nothing. */
  async laterActivity(id: string, signal?: AbortSignal): Promise<LaterCheck> {
    const answer = await apiFetch<{ state?: unknown; laterActivity?: unknown }>(`/api/comms/${segment(id)}/later-activity`, { signal });
    if (answer.state === 'clear' || answer.state === 'gone' || answer.state === 'sent') return { state: answer.state };
    const activity = answer.state === 'later' ? readDraftLaterActivity(answer.laterActivity) : null;
    return activity ? { state: 'later', activity } : { state: 'unknown' };
  },

  /** Says that the question about it now stands on the screen, so no sync closes the draft before it is answered. */
  laterAsked: (id: string) => apiFetch<unknown>(`/api/comms/${segment(id)}/later-activity?asked=1`),
};
