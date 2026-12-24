"""Local faster-whisper transcription script invoked by Command Inbox.

Supports three modes:
  1. Single-shot: `python transcribe.py <audio_path>` -> prints one JSON object to stdout.
  2. Persistent worker: `python transcribe.py --worker` -> loads model once, emits
     `{"ready": true, "model": "..."}` on stdout, then reads JSON lines
     `{"id": "...", "audio_path": "..."}` from stdin and writes one JSON response line per job.
  3. Set-up: `python transcribe.py --prepare` -> downloads the model and tries it, so the first dictation has not to
     wait for it. The app offers no dictation until this has ended.
"""

from __future__ import annotations

import json
import os
import sys
from collections.abc import Iterator
from pathlib import Path

# The set-up keeps this file until the speech model has arrived and worked, and the app looks for it
# (server/src/services/voice.ts). It is there before the packages load, so it also stays when one does not load.
PREPARING = Path(sys.prefix) / "preparing"
if sys.argv[1:2] == ["--prepare"]:
    PREPARING.touch()

import av  # noqa: E402
import numpy as np  # noqa: E402
from faster_whisper import WhisperModel  # noqa: E402

MODEL_NAME = os.environ.get("COMMAND_INBOX_WHISPER_MODEL", "base.en")
COMPUTE_TYPE = os.environ.get("COMMAND_INBOX_WHISPER_COMPUTE", "int8")
CPU_THREADS = int(os.environ.get("COMMAND_INBOX_WHISPER_THREADS", "4"))
RATE = 16_000
MAX_SAMPLES = 120 * RATE


def frames_of(recording: av.container.InputContainer) -> Iterator[av.AudioFrame | None]:
    """The sound of a recording. A damaged piece costs only that piece, as with `ffmpeg`."""
    packets = recording.demux(audio=0)
    heard = False
    damage = None
    while True:
        try:
            packet = next(packets, None)
        except av.error.FFmpegError as error:
            # The file cannot be read past this place. What came before it counts.
            damage = error
            break
        if packet is None:
            break
        try:
            for frame in packet.decode():
                heard = True
                yield frame
        except av.error.FFmpegError as error:
            damage = error
    if damage and not heard:
        raise damage
    # This asks the resampler for what it still holds.
    yield None


def new_resampler() -> av.AudioResampler:
    return av.AudioResampler(format="s16", layout="mono", rate=RATE)


def load_audio(audio_path: str) -> np.ndarray:
    """The first two minutes of a recording as any browser makes it, in one channel at 16 kHz.

    PyAV brings FFmpeg's own libraries, so the host needs no `ffmpeg` program.
    """
    resampler = new_resampler()
    pieces = [np.empty(0, np.int16)]
    length = 0
    # A file can name others to read. Only files are allowed, never an address.
    only_files = {"protocol_whitelist": "file"}
    with av.open(audio_path, container_options=only_files) as recording:
        for frame in frames_of(recording):
            try:
                resampled = resampler.resample(frame)
            except ValueError:
                # From here on the sound has another rate or other channels, and a resampler takes one kind only.
                resampler = new_resampler()
                resampled = resampler.resample(frame)
            for piece in resampled:
                pieces.append(piece.to_ndarray()[0])
                length += piece.samples
            if length >= MAX_SAMPLES:
                break
    return np.concatenate(pieces)[:MAX_SAMPLES].astype(np.float32) / 32768.0


def create_model() -> WhisperModel:
    return WhisperModel(
        MODEL_NAME,
        device="cpu",
        compute_type=COMPUTE_TYPE,
        cpu_threads=CPU_THREADS,
    )


def transcribe(model: WhisperModel, audio_path: str) -> dict[str, object]:
    if not audio_path or not os.path.exists(audio_path):
        return {"error": f"audio file not found: {audio_path}"}
    segments, info = model.transcribe(load_audio(audio_path), vad_filter=True, beam_size=1)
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
            audio_path = req.get("audio_path") if isinstance(req, dict) else None
            if not isinstance(audio_path, str):
                raise ValueError("missing audio_path")
            result = transcribe(model, audio_path)
            if req_id is not None:
                result["id"] = req_id
        except Exception as exc:  # noqa: BLE001
            result = {"error": str(exc)}
            if req_id is not None:
                result["id"] = req_id

        proto_out.write(json.dumps(result) + "\n")
        proto_out.flush()

    return 0


def prepare() -> int:
    model = create_model()
    silence = np.zeros(RATE, np.float32)
    # The filter keeps silence from the model, so a second time without it. What does not load is found here.
    for vad_filter in (True, False):
        list(model.transcribe(silence, vad_filter=vad_filter, beam_size=1)[0])
    PREPARING.unlink(missing_ok=True)
    print("Dictation is ready.")
    return 0


def main() -> int:
    if len(sys.argv) >= 2 and sys.argv[1] == "--worker":
        return run_worker()
    if len(sys.argv) >= 2 and sys.argv[1] == "--prepare":
        return prepare()

    if len(sys.argv) < 2:
        print(json.dumps({"error": "missing audio file path"}))
        return 2

    audio_path = sys.argv[1]
    if not os.path.exists(audio_path):
        print(json.dumps({"error": f"audio file not found: {audio_path}"}))
        return 2

    model = create_model()
    result = transcribe(model, audio_path)
    print(json.dumps(result))
    return 0 if "error" not in result else 2


if __name__ == "__main__":
    raise SystemExit(main())
