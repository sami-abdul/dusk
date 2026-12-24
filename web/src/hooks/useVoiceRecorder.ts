import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useUnsentWork } from '@/lib/chunk-recovery';
import { microphoneWords, noteSpeaking, useWriting, writeDown } from '@/lib/dictation';
import { emptyLevels, pushLevel, rmsLevel } from '@/lib/voice-levels';

const METER_INTERVAL_MS = 60;

type AudioContextCtor = typeof AudioContext;

function audioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

interface ActiveTake {
  id: number;
  recorder: MediaRecorder;
  stream: MediaStream;
  chunks: BlobPart[];
  discard: boolean;
  place: string;
  targetKey?: string;
}

/** What became of a recording: its words, or why there are none. */
type Outcome = { targetKey?: string } & ({ words: string } | { error: string });
/** The field that is on the page now for each place. A recording can outlive the field that it was made in. */
const fields = new Map<string, (outcome: Outcome) => void>();

export interface VoiceRecorderOptions {
  /** Where the person speaks, such as a card. A field that comes back for the same place has the recording that is still on its way. */
  place: string;
  /** What the words are meant for there, such as the ask of the card. When it is another one by the time they come, `onBackgroundTranscript` gets them. */
  targetKey?: string;
  /** Called with words that came after the field was gone, or for another targetKey than the one it has now. */
  onBackgroundTranscript?: (text: string, capturedTargetKey?: string) => void;
  /** Called with the reason when there are no words and the field is gone. */
  onBackgroundError?: (message: string) => void;
  /** Called if an active microphone recording had to be discarded because the component unmounted. */
  onDiscardedOnUnmount?: () => void;
}

/**
 * Records the microphone and hands back a transcript. While it records it also measures the
 * signal, so the composer can draw a live meter (`levels`, newest on the right) and a clock
 * (`elapsedMs`). `stop` ends the take and transcribes it; `cancel` throws it away, also while it is
 * being transcribed or is `waiting` because Dusk does not answer.
 * Nothing here sends a message: the transcript goes to `onTranscript` and stays a draft.
 */
export function useVoiceRecorder(onTranscript: (text: string) => void, options: VoiceRecorderOptions) {
  const { place } = options;
  const [recording, setRecording] = useState(false);
  const writing = useWriting(place);
  const transcribing = writing !== null;
  const waiting = writing?.waits ?? false;
  const [error, setError] = useState<string | null>(null);
  const [levels, setLevels] = useState<number[]>(() => emptyLevels());
  const [elapsedMs, setElapsedMs] = useState(0);
  // What was said is nowhere else yet. While it is written down, `writeDown` keeps the page.
  useUnsentWork(recording);

  const activeTakeRef = useRef<ActiveTake | null>(null);
  const liveStreamsRef = useRef<Set<MediaStream>>(new Set());
  const nextTakeIdRef = useRef(1);
  const startingRef = useRef(false);
  const cancelStartRef = useRef(false);
  const unmountedRef = useRef(false);
  const audioRef = useRef<AudioContext | null>(null);
  const meterRef = useRef<number | null>(null);
  const hearRef = useRef((_: Outcome) => {});
  hearRef.current = (outcome) => {
    if ('error' in outcome) setError(outcome.error);
    else if (outcome.targetKey === options.targetKey) onTranscript(outcome.words);
    else options.onBackgroundTranscript?.(outcome.words, outcome.targetKey);
  };
  useEffect(() => {
    const field = (outcome: Outcome) => hearRef.current(outcome);
    fields.set(place, field);
    return () => { if (fields.get(place) === field) fields.delete(place); };
  }, [place]);
  const onBackgroundTranscriptRef = useRef(options.onBackgroundTranscript);
  onBackgroundTranscriptRef.current = options.onBackgroundTranscript;
  const onBackgroundErrorRef = useRef(options.onBackgroundError);
  onBackgroundErrorRef.current = options.onBackgroundError;
  const onDiscardedOnUnmountRef = useRef(options.onDiscardedOnUnmount);
  onDiscardedOnUnmountRef.current = options.onDiscardedOnUnmount;
  const targetKeyRef = useRef(options.targetKey);
  targetKeyRef.current = options.targetKey;

  const stopMeter = useCallback(() => {
    if (meterRef.current !== null) {
      window.clearInterval(meterRef.current);
      meterRef.current = null;
    }
    const ctx = audioRef.current;
    audioRef.current = null;
    if (ctx && ctx.state !== 'closed') void ctx.close().catch(() => undefined);
  }, []);

  const stopStream = useCallback((stream: MediaStream | null | undefined) => {
    if (!stream) return;
    liveStreamsRef.current.delete(stream);
    try {
      stream.getTracks().forEach((t) => t.stop());
    } catch {
      // ignore
    }
  }, []);

  const stopAllStreams = useCallback(() => {
    stopMeter();
    for (const stream of Array.from(liveStreamsRef.current)) {
      stopStream(stream);
    }
  }, [stopMeter, stopStream]);

  /** The meter is a nicety: if the browser has no audio graph, recording still works. */
  const startMeter = useCallback(
    (stream: MediaStream) => {
      stopMeter();
      setLevels(emptyLevels());
      setElapsedMs(0);
      const startedAt = performance.now();
      let analyser: AnalyserNode | null = null;
      let buffer: Uint8Array<ArrayBuffer> | null = null;
      try {
        const Ctor = audioContextCtor();
        if (Ctor) {
          const ctx = new Ctor();
          audioRef.current = ctx;
          analyser = ctx.createAnalyser();
          analyser.fftSize = 1024;
          analyser.smoothingTimeConstant = 0.6;
          ctx.createMediaStreamSource(stream).connect(analyser);
          buffer = new Uint8Array(new ArrayBuffer(analyser.fftSize));
        }
      } catch {
        analyser = null;
      }
      meterRef.current = window.setInterval(() => {
        if (unmountedRef.current) return;
        setElapsedMs(performance.now() - startedAt);
        if (analyser && buffer) {
          analyser.getByteTimeDomainData(buffer);
          const level = rmsLevel(buffer);
          setLevels((current) => pushLevel(current, level));
        }
      }, METER_INTERVAL_MS);
    },
    [stopMeter]
  );

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      cancelStartRef.current = true;
      const current = activeTakeRef.current;
      activeTakeRef.current = null;
      if (current) {
        current.discard = true;
        if (current.recorder.state !== 'inactive') {
          try {
            current.recorder.stop();
          } catch {
            // ignore
          }
        }
        onDiscardedOnUnmountRef.current?.();
      }
      stopAllStreams();
    };
  }, [stopAllStreams]);

  const start = useCallback(async () => {
    if (startingRef.current || activeTakeRef.current || transcribing) return;
    startingRef.current = true;
    cancelStartRef.current = false;
    setError(null);

    let stream: MediaStream | null = null;
    const startedTargetKey = targetKeyRef.current;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      liveStreamsRef.current.add(stream);
      if (
        cancelStartRef.current ||
        unmountedRef.current ||
        (startedTargetKey !== undefined && targetKeyRef.current !== startedTargetKey)
      ) {
        stopStream(stream);
        return;
      }

      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
          ? 'audio/webm'
          : '';
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      const take: ActiveTake = {
        id: nextTakeIdRef.current++,
        recorder,
        stream,
        chunks: [],
        discard: false,
        place,
        targetKey: startedTargetKey,
      };
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) take.chunks.push(ev.data);
      };
      let spoken = () => {};
      recorder.onstop = async () => {
        // Release ONLY this take's own stream and meter; never disturb a newer take's stream.
        if (activeTakeRef.current?.id === take.id) {
          activeTakeRef.current = null;
          stopMeter();
          if (!unmountedRef.current) setRecording(false);
        }
        stopStream(take.stream);
        const chunks = take.chunks;
        take.chunks = [];
        // One that was stopped goes on also when the field is gone by now. Leaving in the middle of one throws it away.
        if (take.discard) return spoken();
        const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
        let outcome: Outcome;
        try {
          // So few bytes hold no word.
          const written = blob.size < 256 ? '' : writeDown(blob, take.place);
          spoken();
          const words = await written;
          // The person threw it away.
          if (words === null) return;
          outcome = { targetKey: take.targetKey, ...(words ? { words } : { error: 'No speech detected.' }) };
        } catch (err) {
          outcome = { error: (err as Error).message || 'Voice transcription failed' };
        }
        const field = fields.get(take.place);
        if (field) field(outcome);
        else if ('error' in outcome) onBackgroundErrorRef.current?.(outcome.error);
        else onBackgroundTranscriptRef.current?.(outcome.words, outcome.targetKey);
      };
      recorder.start();
      spoken = noteSpeaking(place);
      activeTakeRef.current = take;
      startMeter(stream);
      setRecording(true);
    } catch (err) {
      if (activeTakeRef.current?.stream === stream) activeTakeRef.current = null;
      stopStream(stream);
      stopMeter();
      if (!unmountedRef.current) {
        setError(microphoneWords(err));
      }
    } finally {
      startingRef.current = false;
    }
  }, [place, transcribing, stopMeter, stopStream, startMeter]);

  const finish = useCallback(
    (discard: boolean) => {
      cancelStartRef.current = true;
      stopMeter();
      const take = activeTakeRef.current;
      if (!take) {
        setRecording(false);
        return;
      }
      take.discard = discard;
      activeTakeRef.current = null;
      setRecording(false);
      try {
        if (take.recorder.state !== 'inactive') {
          take.recorder.stop();
        } else {
          stopStream(take.stream);
        }
      } catch {
        stopStream(take.stream);
      }
    },
    [stopMeter, stopStream]
  );

  /** End the take and transcribe it. */
  const stop = useCallback(() => finish(false), [finish]);
  /** End the take and throw it away, also one that is written down right now. */
  const cancel = useCallback(() => {
    writing?.discard();
    finish(true);
  }, [writing, finish]);
  const clearError = useCallback(() => setError(null), []);

  return useMemo(
    () => ({ recording, transcribing, waiting, error, levels, elapsedMs, start, stop, cancel, clearError }),
    [recording, transcribing, waiting, error, levels, elapsedMs, start, stop, cancel, clearError]
  );
}

export type VoiceRecorder = ReturnType<typeof useVoiceRecorder>;
