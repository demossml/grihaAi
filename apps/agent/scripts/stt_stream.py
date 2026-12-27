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

The model is loaded once at startup and reused for all utterances. Input is read
without blocking on inference; partial requests are coalesced and final
transcription has priority over queued partials, so a slow CPU cannot build an
unbounded backlog behind stale partials.
"""

import argparse
import base64
import itertools
import json
import os
import queue
import sys
import threading
import time

def env_int(name, default, minimum=0):
    raw = os.getenv(name, "")
    try:
        value = int(raw)
        return max(minimum, value)
    except (TypeError, ValueError):
        return default


DEFAULT_MODEL = os.getenv("GRIHA_STT_LIVE_MODEL") or os.getenv("GRIHA_STT_MODEL", "base")
PARTIAL_MODEL_NAME = os.getenv("GRIHA_STT_PARTIAL_MODEL", "").strip()
PARTIAL_ENABLED = os.getenv("GRIHA_STT_PARTIAL_ENABLED", "1") != "0"
DEFAULT_LANGUAGE = os.getenv("GRIHA_STT_LANGUAGE", "ru")
DEFAULT_PROMPT = os.getenv(
    "GRIHA_STT_INITIAL_PROMPT",
    "Гриша, задачи, напоминания, календарь, встречи, сообщения, кофейня.",
)
PARTIAL_WINDOW_SEC = max(1, env_int("GRIHA_STT_PARTIAL_WINDOW_SEC", 4, 1))
PARTIAL_WINDOW_BYTES = 16_000 * 2 * PARTIAL_WINDOW_SEC
_EMIT_LOCK = threading.Lock()


def emit(payload):
    line = json.dumps(payload, ensure_ascii=False)
    with _EMIT_LOCK:
        sys.stdout.write(line + "\n")
        sys.stdout.flush()


def transcribe_pcm(model, pcm: bytes, language, beam_size: int, partial: bool = False):
    import numpy as np

    if not pcm:
        return "", language
    audio = np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0
    prompt = DEFAULT_PROMPT if language == "ru" and DEFAULT_PROMPT else None
    segments, info = model.transcribe(
        audio,
        language=language,
        beam_size=beam_size,
        condition_on_previous_text=False,
        without_timestamps=partial,
        vad_filter=os.getenv("GRIHA_STT_VAD_FILTER", "0") == "1",
        **({"initial_prompt": prompt} if prompt else {}),
    )
    text = "".join(segment.text for segment in segments).strip()
    return text, getattr(info, "language", language)


def main():
    parser = argparse.ArgumentParser(description="Griha faster-whisper streaming bridge")
    parser.add_argument("--model", default=DEFAULT_MODEL)
    parser.add_argument("--language", default=DEFAULT_LANGUAGE)
    args = parser.parse_args()
    language = args.language.strip() if args.language else None
    if language and language.lower() in ("auto", "none"):
        language = None

    try:
        from faster_whisper import WhisperModel
    except ImportError:
        emit({
            "type": "error",
            "error": "faster-whisper is not installed. pip install -r apps/agent/scripts/requirements.txt",
        })
        return 1

    cpu_threads = env_int("GRIHA_STT_CPU_THREADS", 0, 0)
    model_kwargs = {"device": "cpu", "compute_type": "int8"}
    if cpu_threads > 0:
        model_kwargs["cpu_threads"] = cpu_threads
    model = WhisperModel(args.model, **model_kwargs)
    partial_model = model
    partial_model_name = PARTIAL_MODEL_NAME or ("tiny" if args.model != "tiny" else args.model)
    if PARTIAL_ENABLED and partial_model_name != args.model:
        partial_model = WhisperModel(partial_model_name, **model_kwargs)
    emit({
        "type": "ready",
        "model": args.model,
        "partialModel": partial_model_name if PARTIAL_ENABLED else args.model,
        "partialEnabled": PARTIAL_ENABLED,
        "partialWindowSec": PARTIAL_WINDOW_SEC,
        "cpuThreads": cpu_threads,
    })

    jobs = queue.PriorityQueue()
    seq = itertools.count()
    lock = threading.Lock()
    buffers = {}
    partial_requested = {}
    partial_running = set()
    final_pending = set()
    last_partial_len = {}
    current_id = None
    beam_size = env_int("GRIHA_STT_BEAM_SIZE", 1, 1)
    partial_beam_size = max(1, env_int("GRIHA_STT_PARTIAL_BEAM_SIZE", 1, 1))

    def enqueue_partial(uid):
        if uid in partial_running:
            partial_requested[uid] = True
            return
        partial_running.add(uid)
        jobs.put((1, next(seq), ("partial", uid, None)))

    def worker():
        while True:
            prio, _, job = jobs.get()
            if job is None:
                return
            kind, uid, payload = job
            if kind == "partial":
                with lock:
                    if uid in final_pending or not PARTIAL_ENABLED:
                        partial_running.discard(uid)
                        partial_requested.pop(uid, None)
                        continue
                    buf = buffers.get(uid)
                    if not buf:
                        partial_running.discard(uid)
                        partial_requested.pop(uid, None)
                        continue
                    window = bytes(buf[-PARTIAL_WINDOW_BYTES:])
                    if len(buf) == last_partial_len.get(uid):
                        partial_running.discard(uid)
                        partial_requested.pop(uid, None)
                        continue
                    last_partial_len[uid] = len(buf)
                    partial_requested.pop(uid, None)
                started = time.time()
                try:
                    text, detected = transcribe_pcm(partial_model, window, language, partial_beam_size, partial=True)
                    emit({
                        "type": "partial",
                        "utteranceId": uid,
                        "text": text,
                        "language": detected,
                        "model": partial_model_name if PARTIAL_ENABLED else args.model,
                        "durationMs": int((time.time() - started) * 1000),
                    })
                except Exception as exc:  # noqa: BLE001
                    emit({"type": "error", "error": str(exc), "utteranceId": uid, "stage": "partial"})
                with lock:
                    partial_running.discard(uid)
                    if partial_requested.get(uid) and uid not in final_pending and uid in buffers:
                        enqueue_partial(uid)
                continue
            # final job: always drain before any queued partial because priority 0.
            pcm = payload or b""
            started = time.time()
            try:
                text, detected = transcribe_pcm(model, pcm, language, beam_size)
                emit({
                    "type": "final",
                    "utteranceId": uid,
                    "text": text,
                    "language": detected,
                    "model": args.model,
                    "audioMs": int(len(pcm) / 2 / 16_000 * 1000),
                    "durationMs": int((time.time() - started) * 1000),
                })
            except Exception as exc:  # noqa: BLE001
                emit({"type": "error", "error": str(exc), "utteranceId": uid, "stage": "final"})
            with lock:
                final_pending.discard(uid)
                partial_requested.pop(uid, None)
                last_partial_len.pop(uid, None)
                buffers.pop(uid, None)

    worker_thread = threading.Thread(target=worker, name="stt-worker", daemon=True)
    worker_thread.start()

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
            uid = message.get("utteranceId") or "u"
            with lock:
                current_id = uid
                buffers[uid] = bytearray()
                partial_requested.pop(uid, None)
                last_partial_len.pop(uid, None)
            continue
        if msg_type == "audio":
            uid = message.get("utteranceId") or current_id
            if not uid:
                continue
            try:
                chunk = base64.b64decode(message.get("pcm", ""))
            except Exception:
                emit({"type": "error", "error": "invalid_pcm", "utteranceId": uid})
                continue
            with lock:
                buf = buffers.get(uid)
                if buf is not None:
                    buf.extend(chunk)
            continue
        if msg_type == "partial":
            if not PARTIAL_ENABLED:
                continue
            uid = message.get("utteranceId") or current_id
            if not uid:
                continue
            with lock:
                buf = buffers.get(uid)
                if not buf or uid in final_pending or len(buf) == last_partial_len.get(uid):
                    continue
                partial_requested[uid] = True
                enqueue_partial(uid)
            continue
        if msg_type == "end":
            uid = message.get("utteranceId") or current_id
            if not uid:
                continue
            with lock:
                buf = buffers.pop(uid, None)
                if buf is None:
                    # Duplicate/late end: ignore instead of blocking a worker.
                    continue
                pcm = bytes(buf)
                final_pending.add(uid)
                partial_requested.pop(uid, None)
                last_partial_len.pop(uid, None)
                if current_id == uid:
                    current_id = None
            jobs.put((0, next(seq), ("final", uid, pcm)))
            continue

    jobs.put((0, next(seq), None))
    return 0


if __name__ == "__main__":
    sys.exit(main())
