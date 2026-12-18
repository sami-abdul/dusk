import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '@/lib/api';

export function useVoiceRecorder(onTranscript: (text: string) => void) {
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const startingRef = useRef(false);
  const cancelledRef = useRef(false);
  const unmountedRef = useRef(false);
  const onTranscriptRef = useRef(onTranscript);
  onTranscriptRef.current = onTranscript;

  const stopTracks = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  }, []);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      cancelledRef.current = true;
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
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      chunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onstop = async () => {
        stopTracks();
        if (unmountedRef.current) return;
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        if (blob.size < 256) return;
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
  }, [transcribing, stopTracks]);

  const stop = useCallback(() => {
    cancelledRef.current = true;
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
    } catch {
      stopTracks();
    }
  }, [stopTracks]);

  return useMemo(
    () => ({ recording, transcribing, error, start, stop }),
    [recording, transcribing, error, start, stop]
  );
}
