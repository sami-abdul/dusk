import { useCallback, useEffect, useReducer, useRef } from 'react';
import {
  demoKeyActions,
  initialSampleInbox,
  sampleInboxReducer,
  type SampleInboxAction,
  type SampleInboxState,
} from './sample-inbox';

export const TAP_LISTEN_MS = 1400;
export const TRANSCRIBE_MS = 700;
export const APPROVE_ADVANCE_MS = 900;

type KeyLike = Pick<KeyboardEvent, 'key' | 'code' | 'repeat' | 'metaKey' | 'ctrlKey' | 'altKey' | 'target'> & {
  preventDefault(): void;
};

/** Whether a key went to a text field or to a control that handles Enter and Space itself. */
export function describeTarget(target: EventTarget | null): { typing: boolean; onControl: boolean } {
  const el = target as { closest?: (selector: string) => unknown } | null;
  if (!el || typeof el.closest !== 'function') return { typing: false, onControl: false };
  return {
    typing: Boolean(el.closest('input, textarea, select, [contenteditable="true"]')),
    onControl: Boolean(el.closest('button, a[href], summary, [role="button"], [role="switch"], [role="radio"], [role="menuitem"]')),
  };
}

export interface SampleInboxController {
  state: SampleInboxState;
  dispatch: (action: SampleInboxAction) => void;
  /** Feeds a key to the demo. Returns true when the demo used it. */
  handleKey: (event: KeyLike, type: 'down' | 'up') => boolean;
}

/** The demo's state, its timed steps (listening, transcribing, moving on after approval) and its keys. */
export function useSampleInbox(options: { listenOnWindow?: boolean } = {}): SampleInboxController {
  const [state, dispatch] = useReducer(sampleInboxReducer, initialSampleInbox);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    if (state.voicePhase === 'listening' && state.voiceSource === 'tap') {
      const timer = setTimeout(() => dispatch({ type: 'voice-stop' }), TAP_LISTEN_MS);
      return () => clearTimeout(timer);
    }
    if (state.voicePhase === 'transcribing') {
      const timer = setTimeout(() => dispatch({ type: 'voice-transcribed' }), TRANSCRIBE_MS);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [state.voicePhase, state.voiceSource]);

  // After the approval lands, move on to the voice card.
  const celebrated = useRef(state.celebrate);
  useEffect(() => {
    if (state.celebrate === celebrated.current) return;
    celebrated.current = state.celebrate;
    if (stateRef.current.view !== 'approve') return;
    const timer = setTimeout(() => {
      if (stateRef.current.view === 'approve') dispatch({ type: 'open', view: 'voice' });
    }, APPROVE_ADVANCE_MS);
    return () => clearTimeout(timer);
  }, [state.celebrate]);

  const handleKey = useCallback((event: KeyLike, type: 'down' | 'up') => {
    const { typing, onControl } = describeTarget(event.target);
    const actions = demoKeyActions(stateRef.current, {
      key: event.key,
      code: event.code,
      type,
      repeat: event.repeat,
      typing,
      onControl,
      modifier: event.metaKey || event.ctrlKey || event.altKey,
    });
    if (actions === null) return false;
    // Space on a focused button would press it on release: the demo owns Space while it talks.
    event.preventDefault();
    for (const action of actions) dispatch(action);
    return true;
  }, []);

  useEffect(() => {
    if (!options.listenOnWindow || typeof window === 'undefined') return;
    const down = (e: KeyboardEvent) => void handleKey(e, 'down');
    const up = (e: KeyboardEvent) => void handleKey(e, 'up');
    const release = () => dispatch({ type: 'voice-stop' });
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', release);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', release);
    };
  }, [options.listenOnWindow, handleKey]);

  return { state, dispatch, handleKey };
}
