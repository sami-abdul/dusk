import type { UrgencyLevel } from '@/lib/urgency';
import { BRAND } from '@dusk/shared';

/**
 * The sample inbox behind screen 1 and the landing-page demo. Everything here is made up and
 * local: no request leaves the page, whatever the operator presses.
 */

export type SampleView = 'list' | 'approve' | 'voice' | 'teach';
export type VoicePhase = 'idle' | 'listening' | 'transcribing' | 'queued';
export type SampleTask = 'approve' | 'voice' | 'teach';

export interface SampleCard {
  id: SampleTask;
  level: UrgencyLevel;
  workspace: string;
  age: string;
  title: string;
  tag: string;
  doneTag: string;
}

export const SAMPLE_CARDS: readonly SampleCard[] = [
  {
    id: 'approve',
    level: 'urgent',
    workspace: 'Payments API',
    age: '10h',
    title: '3 decisions before Friday release',
    tag: 'Under 6 newer messages',
    doneTag: 'Approved',
  },
  {
    id: 'voice',
    level: 'high',
    workspace: 'Mobile Checkout',
    age: '42m',
    title: 'QA asks: ship build 4.2 today?',
    tag: 'Due 13:00',
    doneTag: 'Reply queued',
  },
  {
    id: 'teach',
    level: 'low',
    workspace: 'Nightly CI digest',
    age: '2m',
    title: '42 passing checks on main',
    tag: 'Noise',
    doneTag: 'Hidden',
  },
];

/** Twelve running threads; the three above are the only ones that need the operator. */
export const SAMPLE_THREAD_COUNT = 12;

export const SAMPLE_QUESTION = 'Ship the refund fix to staging and keep a 7-day backup?';
export const SAMPLE_INCOMING = 'Are we still shipping 4.2 before 3pm?';
export const SAMPLE_DRAFT = 'Yes, staging is green. Shipping at 3pm.';
export const SAMPLE_TRANSCRIPT = 'Tell QA staging passed, shipping 4.2 at 3pm.';

export interface SampleInboxState {
  view: SampleView;
  selected: number;
  done: Record<SampleTask, boolean>;
  voicePhase: VoicePhase;
  /** How the current take started: a held key or pointer stops on release, a tap stops itself. */
  voiceSource: 'hold' | 'tap' | null;
  transcript: string;
  /** The noisy card is hidden, and the rule for later ones is on offer. */
  hidden: boolean;
  /** Bumped on each approval so the celebration replays. */
  celebrate: number;
}

export type SampleInboxAction =
  | { type: 'open'; view: SampleView }
  | { type: 'back' }
  | { type: 'select'; index: number }
  | { type: 'approve' }
  | { type: 'voice-start'; source: 'hold' | 'tap' }
  | { type: 'voice-stop' }
  | { type: 'voice-transcribed' }
  | { type: 'hide' }
  | { type: 'teach' }
  | { type: 'reset' };

export const initialSampleInbox: SampleInboxState = {
  view: 'list',
  selected: 0,
  done: { approve: false, voice: false, teach: false },
  voicePhase: 'idle',
  voiceSource: null,
  transcript: '',
  hidden: false,
  celebrate: 0,
};

export function completedCount(state: SampleInboxState): number {
  return Object.values(state.done).filter(Boolean).length;
}

/** The first task not yet tried, for "open first ask". */
export function nextTask(state: SampleInboxState): SampleTask {
  return (['approve', 'voice', 'teach'] as const).find((t) => !state.done[t]) ?? 'approve';
}

export function sampleInboxReducer(state: SampleInboxState, action: SampleInboxAction): SampleInboxState {
  switch (action.type) {
    case 'open':
      return { ...state, view: action.view, selected: Math.max(0, SAMPLE_CARDS.findIndex((c) => c.id === action.view)) };
    case 'back':
      return state.voicePhase === 'listening' ? state : { ...state, view: 'list' };
    case 'select':
      return { ...state, selected: Math.min(Math.max(action.index, 0), SAMPLE_CARDS.length - 1) };
    case 'approve':
      if (state.done.approve) return state;
      return { ...state, done: { ...state.done, approve: true }, celebrate: state.celebrate + 1 };
    case 'voice-start':
      if (state.voicePhase === 'listening' || state.voicePhase === 'transcribing') return state;
      return { ...state, view: 'voice', selected: 1, voicePhase: 'listening', voiceSource: action.source };
    case 'voice-stop':
      return state.voicePhase === 'listening' ? { ...state, voicePhase: 'transcribing', voiceSource: null } : state;
    case 'voice-transcribed':
      return state.voicePhase === 'transcribing'
        ? { ...state, voicePhase: 'queued', transcript: SAMPLE_TRANSCRIPT, done: { ...state.done, voice: true } }
        : state;
    case 'hide':
      return state.hidden ? state : { ...state, hidden: true };
    case 'teach':
      if (!state.hidden || state.done.teach) return state;
      return { ...state, done: { ...state.done, teach: true } };
    case 'reset':
      return initialSampleInbox;
    default:
      return state;
  }
}

export interface DemoKey {
  key: string;
  code?: string;
  type: 'down' | 'up';
  repeat?: boolean;
  /** The key went to a text field. */
  typing?: boolean;
  /** The key went to a button or link, which handles Enter and Space itself. */
  onControl?: boolean;
  modifier?: boolean;
}

/**
 * Maps a key to demo actions. Returns null when the demo leaves the key alone, so the shell can
 * use it (Escape on the queue, for one). Hold Space to talk; Enter acts on the current card; X
 * opens the noise card and hides it there; arrows move through the queue; Escape steps back to the queue.
 */
export function demoKeyActions(state: SampleInboxState, key: DemoKey): SampleInboxAction[] | null {
  if (key.modifier) return null;
  const space = key.code === 'Space' || key.key === ' ';
  if (space && !key.typing) {
    if (key.type === 'up') return state.voicePhase === 'listening' && state.voiceSource === 'hold' ? [{ type: 'voice-stop' }] : [];
    if (key.repeat) return [];
    return [{ type: 'voice-start', source: 'hold' }];
  }
  if (key.type === 'up') return null;
  if (key.key === 'Escape') return state.view === 'list' ? null : [{ type: 'back' }];
  if (key.typing) return null;
  if (key.key === 'x' || key.key === 'X') {
    // Held down it acts once, so the card that it opens is not hidden before anybody saw it.
    if (key.repeat) return [];
    return [state.view === 'teach' ? { type: 'hide' } : { type: 'open', view: 'teach' }];
  }
  if (key.key === 'Enter' && key.repeat) return [];
  if (key.key === 'Enter' && !key.onControl) {
    if (state.view === 'list') return [{ type: 'open', view: SAMPLE_CARDS[state.selected]?.id ?? nextTask(state) }];
    if (state.view === 'approve') return state.done.approve ? [{ type: 'open', view: 'voice' }] : [{ type: 'approve' }];
    if (state.view === 'voice') return state.voicePhase === 'queued' ? [{ type: 'open', view: 'teach' }] : [{ type: 'voice-start', source: 'tap' }];
    if (state.view === 'teach') return state.done.teach ? null : [{ type: state.hidden ? 'teach' : 'hide' }];
  }
  if (state.view === 'list' && (key.key === 'ArrowDown' || key.key === 'j')) return [{ type: 'select', index: state.selected + 1 }];
  if (state.view === 'list' && (key.key === 'ArrowUp' || key.key === 'k')) return [{ type: 'select', index: state.selected - 1 }];
  return null;
}

/** Editorial copy beside the card for each view. */
export const SAMPLE_COPY: Record<SampleView, { title: string; copy: string }> = {
  list: {
    title: 'Try a sample inbox',
    copy: `${BRAND.name} reads your T3 threads and pulls out every ask that needs you, such as a decision, an approval or a failed run. Each one waits here until you answer.`,
  },
  approve: {
    title: 'You make the call',
    copy: 'Approve the safe defaults in one press, or override any step.',
  },
  voice: {
    title: "Speak, don't type",
    copy: 'Hold Space or tap the mic. Your reply queues for the thread.',
  },
  teach: {
    title: `Teach ${BRAND.name} what to skip`,
    copy: `Hide a noisy update with one press. ${BRAND.name} then offers to hide later ones from its thread too.`,
  },
};
