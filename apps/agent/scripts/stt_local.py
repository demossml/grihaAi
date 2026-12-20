#!/usr/bin/env python3
"""Local voice transcription via faster-whisper (offline, CPU).

Usage:
    python3 stt_local.py <audio-file> [--language LANG] [--model SIZE]

Prints a single JSON object to stdout:
    {"ok": bool, "text": str, "error": str, "durationMs": int, "language": str}

This is the backend for @griha/stt (`transcribeVoice` → python3 bridge).
No network is used at transcription time — the model is downloaded once and
cached locally by faster-whisper.
"""

import argparse
import json
import os
import sys
import time

DEFAULT_MODEL = os.getenv("GRIHA_STT_MODEL", "small")
DEFAULT_LANGUAGE = os.getenv("GRIHA_STT_LANGUAGE", "ru")
DEFAULT_PROMPT = os.getenv(
    "GRIHA_STT_INITIAL_PROMPT",
    "Гриша, задачи, напоминания, календарь, встречи, сообщения, кофейня.",
)

_MODELS: dict[str, object] = {}


def get_model(model_size: str):
    if model_size not in _MODELS:
        from faster_whisper import WhisperModel

        _MODELS[model_size] = WhisperModel(model_size, device="cpu", compute_type="int8")
    return _MODELS[model_size]


def transcribe(file_path: str, model_size: str, language: str | None):
    try:
        from faster_whisper import WhisperModel
    except ImportError:
        return {
            "ok": False,
            "text": "",
            "error": (
                "faster-whisper is not installed. "
                "Install it with: pip install -r apps/agent/scripts/requirements.txt"
            ),
        }

    try:
        # device="cpu" + int8 keeps this dependency-free of CUDA and
        # privacy-friendly (audio never leaves the machine).
        language = language.strip() if language else None
        if language and language.lower() in ("auto", "none"):
            language = None
        model = get_model(model_size)
        started = time.time()
        prompt = DEFAULT_PROMPT if language == "ru" and DEFAULT_PROMPT else None
        segments, info = model.transcribe(
            file_path,
            language=language,
            beam_size=int(os.getenv("GRIHA_STT_BEAM_SIZE", "5")),
            condition_on_previous_text=False,
            vad_filter=os.getenv("GRIHA_STT_VAD_FILTER", "0") == "1",
            **({"initial_prompt": prompt} if prompt else {}),
        )
        text = "".join(segment.text for segment in segments).strip()
        duration_ms = int((time.time() - started) * 1000)
        return {
            "ok": True,
            "text": text,
            "durationMs": duration_ms,
            "language": getattr(info, "language", None),
        }
    except Exception as exc:  # noqa: BLE001 — the bridge reports errors as JSON
        return {"ok": False, "text": "", "error": str(exc)}


def serve() -> None:
    """Long-lived JSON-lines worker: model stays warm between dictations."""
    for line in sys.stdin:
        if not line.strip():
            continue
        try:
            request = json.loads(line)
            file_path = request.get("file_path")
            if not file_path:
                result = {"ok": False, "text": "", "error": "no audio file provided"}
            else:
                result = transcribe(
                    file_path,
                    request.get("model") or DEFAULT_MODEL,
                    request.get("language") or DEFAULT_LANGUAGE,
                )
            if "id" in request:
                result["id"] = request["id"]
        except Exception as exc:  # noqa: BLE001
            result = {"ok": False, "text": "", "error": str(exc)}
        print(json.dumps(result, ensure_ascii=False), flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(description="faster-whisper STT bridge")
    parser.add_argument("file_path", nargs="?")
    parser.add_argument("--language", default=DEFAULT_LANGUAGE)
    parser.add_argument("--model", default=DEFAULT_MODEL)
    parser.add_argument("--serve", action="store_true")
    args = parser.parse_args()

    if args.serve:
        serve()
        return
    if not args.file_path:
        print(json.dumps({"ok": False, "text": "", "error": "no audio file provided"}))
        return

    result = transcribe(args.file_path, args.model, args.language)
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    sys.exit(main())
