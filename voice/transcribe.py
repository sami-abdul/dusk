"""Local faster-whisper transcription script invoked by Command Inbox."""

from __future__ import annotations

import json
import os
import sys
import wave
import numpy as np
from faster_whisper import WhisperModel

MODEL_NAME = os.environ.get("COMMAND_INBOX_WHISPER_MODEL", "base.en")
COMPUTE_TYPE = os.environ.get("COMMAND_INBOX_WHISPER_COMPUTE", "int8")
CPU_THREADS = int(os.environ.get("COMMAND_INBOX_WHISPER_THREADS", "4"))


def load_pcm16_wav(wav_path: str) -> np.ndarray:
    with wave.open(wav_path, "rb") as wf:
        if wf.getsampwidth() != 2:
            raise ValueError(f"Expected 16-bit PCM WAV, got {wf.getsampwidth() * 8}-bit")
        channels = wf.getnchannels()
        frames = wf.readframes(wf.getnframes())
    pcm = np.frombuffer(frames, dtype=np.int16).astype(np.float32) / 32768.0
    if channels > 1:
        pcm = pcm.reshape(-1, channels).mean(axis=1)
    return pcm


def main() -> int:
    if len(sys.argv) < 2:
        print(json.dumps({"error": "missing audio file path"}))
        return 2

    audio_path = sys.argv[1]
    if not os.path.exists(audio_path):
        print(json.dumps({"error": f"audio file not found: {audio_path}"}))
        return 2

    audio = load_pcm16_wav(audio_path)
    model = WhisperModel(
        MODEL_NAME,
        device="cpu",
        compute_type=COMPUTE_TYPE,
        cpu_threads=CPU_THREADS,
    )
    segments, info = model.transcribe(audio, vad_filter=True, beam_size=1)
    text = " ".join(seg.text.strip() for seg in segments if seg.text.strip()).strip()
    print(
        json.dumps(
            {
                "text": text,
                "language": info.language,
                "duration_seconds": round(float(info.duration or 0.0), 2),
                "model": MODEL_NAME,
            }
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
