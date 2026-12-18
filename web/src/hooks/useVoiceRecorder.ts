import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { emptyLevels, pushLevel, rmsLevel } from '@/lib/voice-levels';

const METER_INTERVAL_MS = 60;

type AudioContextCtor = typeof AudioContext;

function audioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

/**
 * Records the microphone and hands back a transcript. While it records it also measures the
 * signal, so the composer can draw a live meter (`levels`, newest on the right) and a clock
 * (`elapsedMs`). `stop` ends the take and transcribes it; `cancel` ends it and throws it away.
 * Nothing here sends a message: the transcript goes to `onTranscript` and stays a draft.
 */
export function useVoiceRecorder(onTranscript: (text: string) => void) {
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [levels, setLevels] = useState<number[]>(() => emptyLevels());
  const [elapsedMs, setElapsedMs] = useState(0);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const startingRef = useRef(false);
  const cancelledRef = useRef(false);
  const discardRef = useRef(false);
  const unmountedRef = useRef(false);
  const audioRef = useRef<AudioContext | null>(null);
  const meterRef = useRef<number | null>(null);
  const onTranscriptRef = useRef(onTranscript);
  onTranscriptRef.current = onTranscript;

  const stopMeter = useCallback(() => {
    if (meterRef.current !== null) {
      window.clearInterval(meterRef.current);
      meterRef.current = null;
    }
    const ctx = audioRef.current;
    audioRef.current = null;
    if (ctx && ctx.state !== 'closed') void ctx.close().catch(() => undefined);
  }, []);

  const stopTracks = useCallback(() => {
    stopMeter();
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  }, [stopMeter]);

  /** The meter is a nicety: if the browser has no audio graph, recording still works. */
  const startMeter = useCallback((stream: MediaStream) => {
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
  }, []);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      cancelledRef.current = true;
      discardRef.current = true;
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        try {
          recorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      recorderRef.current = null;
      stopTracks();
    };
  }, [stopTracks]);

  const start = useCallback(async () => {
    if (startingRef.current || recorderRef.current || transcribing) return;
    startingRef.current = true;
    cancelledRef.current = false;
    discardRef.current = false;
    setError(null);

    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (cancelledRef.current || unmountedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      streamRef.current = stream;

      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
          ? 'audio/webm'
          : '';
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      chunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onstop = async () => {
        stopTracks();
        if (unmountedRef.current) return;
        const discard = discardRef.current;
        discardRef.current = false;
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        chunksRef.current = [];
        if (discard || blob.size < 256) return;
        setTranscribing(true);
        try {
          const res = await api.transcribeAudio(blob);
          if (unmountedRef.current) return;
          if (res.text.trim()) {
            onTranscriptRef.current(res.text.trim());
          } else {
            setError('No speech detected.');
          }
        } catch (err) {
          if (!unmountedRef.current) {
            setError((err as Error).message || 'Voice transcription failed');
          }
        } finally {
          if (!unmountedRef.current) setTranscribing(false);
        }
      };
      recorderRef.current = recorder;
      recorder.start();
      startMeter(stream);
      setRecording(true);
    } catch (err) {
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
      }
      stopTracks();
      if (!unmountedRef.current) {
        setError((err as Error).message || 'Microphone permission denied');
      }
    } finally {
      startingRef.current = false;
    }
  }, [transcribing, stopTracks, startMeter]);

  const finish = useCallback(
    (discard: boolean) => {
      cancelledRef.current = true;
      discardRef.current = discard;
      stopMeter();
      const rec = recorderRef.current;
      if (!rec) {
        stopTracks();
        setRecording(false);
        return;
      }
      recorderRef.current = null;
      setRecording(false);
      try {
        if (rec.state !== 'inactive') rec.stop();
        else stopTracks();
      } catch {
        stopTracks();
      }
    },
    [stopMeter, stopTracks]
  );

  /** End the take and transcribe it. */
  const stop = useCallback(() => finish(false), [finish]);
  /** End the take and throw it away. */
  const cancel = useCallback(() => finish(true), [finish]);
  const clearError = useCallback(() => setError(null), []);

  return useMemo(
    () => ({ recording, transcribing, error, levels, elapsedMs, start, stop, cancel, clearError }),
    [recording, transcribing, error, levels, elapsedMs, start, stop, cancel, clearError]
  );
}

export type VoiceRecorder = ReturnType<typeof useVoiceRecorder>;
