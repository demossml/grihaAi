#!/usr/bin/env python3
"""Long-lived faster-whisper streaming bridge.

Protocol (JSON lines on stdin/stdout):
  -> {"type":"start","utteranceId":"u1"}
  -> {"type":"audio","utteranceId":"u1","pcm":"<base64 PCM16LE 16kHz mono>"}
  -> {"type":"partial","utteranceId":"u1"}
  -> {"type":"end","utteranceId":"u1"}
  -> {"type":"close"}
  <- {"type":"ready"}
  <- {"type":"partial","utteranceId":"u1","text":"..."}
  <- {"type":"final","utteranceId":"u1","text":"...","language":"ru","durationMs":...}
  <- {"type":"error","error":"..."}

The model is loaded once at startup and reused for all utterances in a session.
"""

import argparse
import base64
import json
import sys
import time

DEFAULT_MODEL = "small"


def emit(payload):
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def transcribe_pcm(model, pcm: bytes, language, beam_size: int):
    import numpy as np

    if not pcm:
        return "", language
    audio = np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0
    segments, info = model.transcribe(audio, language=language, beam_size=beam_size)
    text = "".join(segment.text for segment in segments).strip()
    return text, getattr(info, "language", language)


def main():
    parser = argparse.ArgumentParser(description="Griha faster-whisper streaming bridge")
    parser.add_argument("--model", default=DEFAULT_MODEL)
    parser.add_argument("--language", default=None)
    args = parser.parse_args()

    try:
        from faster_whisper import WhisperModel
    except ImportError:
        emit({
            "type": "error",
            "error": "faster-whisper is not installed. pip install -r apps/agent/scripts/requirements.txt",
        })
        return 1

    model = WhisperModel(args.model, device="cpu", compute_type="int8")
    emit({"type": "ready"})
    current_id = None
    buffer = bytearray()

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        try:
            message = json.loads(line)
        except json.JSONDecodeError:
            emit({"type": "error", "error": "invalid_json"})
            continue
        msg_type = message.get("type")
        if msg_type == "close":
            break
        if msg_type == "start":
            current_id = message.get("utteranceId") or "u"
            buffer = bytearray()
            continue
        if msg_type == "audio":
            utterance_id = message.get("utteranceId")
            if current_id is not None and utterance_id not in (None, current_id):
                continue
            try:
                buffer.extend(base64.b64decode(message.get("pcm", "")))
            except Exception:
                emit({"type": "error", "error": "invalid_pcm", "utteranceId": utterance_id})
            continue
        if msg_type == "partial":
            utterance_id = message.get("utteranceId") or current_id
            if not utterance_id or not buffer:
                continue
            try:
                text, language = transcribe_pcm(model, bytes(buffer), args.language, 1)
                emit({"type": "partial", "utteranceId": utterance_id, "text": text, "language": language})
            except Exception as exc:  # noqa: BLE001
                emit({"type": "error", "error": str(exc), "utteranceId": utterance_id})
            continue
        if msg_type == "end":
            utterance_id = message.get("utteranceId") or current_id
            started = time.time()
            try:
                text, language = transcribe_pcm(model, bytes(buffer), args.language, 5)
                emit({
                    "type": "final",
                    "utteranceId": utterance_id,
                    "text": text,
                    "language": language,
                    "durationMs": int((time.time() - started) * 1000),
                })
            except Exception as exc:  # noqa: BLE001
                emit({"type": "error", "error": str(exc), "utteranceId": utterance_id})
            current_id = None
            buffer = bytearray()
    return 0


if __name__ == "__main__":
    sys.exit(main())
