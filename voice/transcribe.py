"""Local faster-whisper transcription script invoked by Command Inbox.

Supports two modes:
  1. Single-shot: `python transcribe.py <wav_path>` -> prints one JSON object to stdout.
  2. Persistent worker: `python transcribe.py --worker` -> loads model once, emits
     `{"ready": true, "model": "..."}` on stdout, then reads JSON lines
     `{"id": "...", "wav_path": "..."}` from stdin and writes one JSON response line per job.
"""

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


def create_model() -> WhisperModel:
    return WhisperModel(
        MODEL_NAME,
        device="cpu",
        compute_type=COMPUTE_TYPE,
        cpu_threads=CPU_THREADS,
    )


def transcribe_wav(model: WhisperModel, audio_path: str) -> dict[str, object]:
    if not audio_path or not os.path.exists(audio_path):
        return {"error": f"audio file not found: {audio_path}"}
    audio = load_pcm16_wav(audio_path)
    segments, info = model.transcribe(audio, vad_filter=True, beam_size=1)
    text = " ".join(seg.text.strip() for seg in segments if seg.text.strip()).strip()
    return {
        "text": text,
        "language": info.language,
        "duration_seconds": round(float(info.duration or 0.0), 2),
        "model": MODEL_NAME,
    }


def run_worker() -> int:
    # Keep a dedicated handle to protocol stdout and redirect library prints to stderr
    proto_out = sys.stdout
    sys.stdout = sys.stderr

    try:
        model = create_model()
    except Exception as exc:  # noqa: BLE001
        proto_out.write(json.dumps({"ready": False, "error": str(exc)}) + "\n")
        proto_out.flush()
        return 1

    proto_out.write(json.dumps({"ready": True, "model": MODEL_NAME}) + "\n")
    proto_out.flush()

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        req_id = None
        try:
            req = json.loads(line)
            if isinstance(req, dict) and req.get("cmd") == "shutdown":
                proto_out.write(json.dumps({"shutdown": True}) + "\n")
                proto_out.flush()
                return 0
            req_id = req.get("id") if isinstance(req, dict) else None
            wav_path = req.get("wav_path") if isinstance(req, dict) else None
            if not isinstance(wav_path, str):
                raise ValueError("missing wav_path")
            result = transcribe_wav(model, wav_path)
            if req_id is not None:
                result["id"] = req_id
        except Exception as exc:  # noqa: BLE001
            result = {"error": str(exc)}
            if req_id is not None:
                result["id"] = req_id

        proto_out.write(json.dumps(result) + "\n")
        proto_out.flush()

    return 0


def main() -> int:
    if len(sys.argv) >= 2 and sys.argv[1] == "--worker":
        return run_worker()

    if len(sys.argv) < 2:
        print(json.dumps({"error": "missing audio file path"}))
        return 2

    audio_path = sys.argv[1]
    if not os.path.exists(audio_path):
        print(json.dumps({"error": f"audio file not found: {audio_path}"}))
        return 2

    model = create_model()
    result = transcribe_wav(model, audio_path)
    print(json.dumps(result))
    return 0 if "error" not in result else 2


if __name__ == "__main__":
    raise SystemExit(main())
