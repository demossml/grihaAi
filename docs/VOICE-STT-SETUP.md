# Голосовой ввод (STT) — установка и настройка

Griha транскрибирует голосовые **локально** через [faster-whisper](https://github.com/SYSTRAN/faster-whisper).
Аудио не уходит в интернет: модель скачивается один раз, дальше всё офлайн.

Если бот отвечает «голосовой недоступен / не установлен faster-whisper» — зависимости стоят
не в том Python, которым запускается сервис. Ниже — как это исправить на Mac mini.

## 1. Установка в venv (рекомендуется)

Системный Python на macOS/Homebrew часто «externally managed» (PEP 668) — ставить пакеты
в него нельзя. Поэтому отдельное окружение:

```bash
cd ~/grihaAi
python3 -m venv .venv-stt
.venv-stt/bin/pip install --upgrade pip
.venv-stt/bin/pip install -r apps/agent/scripts/requirements.txt
```

Что ставится: `faster-whisper` (+ `ctranslate2`, `onnxruntime`, `av`, `tokenizers`).
Первая установка качает wheel'ы (несколько сотен МБ).

## 2. Указать интерпретатор боту

`@griha/stt` берёт Python в таком порядке:

1. `options.pythonPath` (используется только кодом, не конфигом);
2. env `GRIHA_STT_PYTHON`;
3. `python3` из `PATH`.

Для сервиса задай переменную окружения:

```bash
# временно, для проверки
export GRIHA_STT_PYTHON="$HOME/grihaAi/.venv-stt/bin/python3"
```

Для постоянной работы — в окружение сервиса:

- **systemd** (`~/.config/systemd/user/griha-ai.service`): добавить строку
  `Environment=GRIHA_STT_PYTHON=/Users/<user>/grihaAi/.venv-stt/bin/python3`,
  затем `systemctl --user daemon-reload && systemctl --user restart griha-ai`.
- **launchd** (macOS): в plist добавить `GRIHA_STT_PYTHON` в `EnvironmentVariables`,
  затем `launchctl unload/load` (или `kickstart`) вашего агента.
- **ручной запуск**: `export ...` в том же shell перед стартом.

Перезапуск обязателен: процесс читает env один раз при старте.

## 3. Проверка без бота

```bash
$GRIHA_STT_PYTHON apps/agent/scripts/stt_local.py /path/to/voice.ogg --language ru
```

Ожидаемо — один JSON:

```json
{"ok": true, "text": "план на сегодня: ...", "decision": "...", "durationMs": 1234, "language": "ru"}
```

Первый запуск скачивает модель `small` (~460 МБ) в кэш (`~/.cache/huggingface`), поэтому
может занять минуту. Дальше — офлайн.

## 3.1. После обновления из git (важно)

`@griha/stt` публикуется как собранный пакет (`dist/` в git не хранится). Если в
`packages/stt` были изменения (поддержка `GRIHA_STT_PYTHON`), после `git pull` нужно
пересобрать пакет:

```bash
cd ~/grihaAi
npm run build -w @griha/stt
# или всё: npm run build
```

Затем перезапуск сервиса. Без пересборки бот продолжит использовать старый `dist`.

## 4. Как это работает в боте

1. Telegram voice/audio → временный файл.
2. STT **до** агента: `@griha/stt` → `scripts/stt_local.py` → JSON → текст.
3. Агент получает уже текст; временный файл удаляется.
4. Медиа в архив/БД — по политике чата (`archive_ocr_ingest`, `cleaning_mode` и т.п.).

Транскрипт с низкой уверенностью помечается как «переспроси» — бот не додумывает числа,
даты, имена и суммы.

## 5. Типичные ошибки

| Сообщение / симптом | Причина | Что делать |
|---|---|---|
| `faster-whisper is not installed. Install it with: pip install -r ...` | сервис запущен системным `python3`, зависимости в venv | задать `GRIHA_STT_PYTHON`, перезапустить |
| `python не найден: <путь> (задай GRIHA_STT_PYTHON)` | неверный путь к интерпретатору | проверить путь (`ls -l`), указать верный |
| `No module named ctranslate2` / `onnxruntime` | частичная установка | переустановить requirements в venv |
| транскрипция идёт долго | CPU-only, длинное аудио | короче голосовые; модель `small` уже дефолт |
| пустой текст | тишина/шум/далеко от микрофона | переписать голосовое или прислать текстом |

## 6. Приватность и ограничения

- Аудио не отправляется в облако; распознавание локальное.
- Модель скачивается один раз (нужен интернет только на этом шаге).
- Mac mini без GPU → CPU `int8`, скорость около реального времени или медленнее.
- Fallback всегда есть: текстовое сообщение обрабатывается так же.

## 7. Production: включение локальных STT/TTS и smoke (R-17)

1. На сервере: `python3 -m venv .venv-stt && .venv-stt/bin/pip install -r apps/agent/scripts/requirements.txt`, поставить `ffmpeg`, бинарник `piper` и русскую `.onnx`-модель (например `ru_RU-irina-medium.onnx`).
2. В окружение API (`deploy/griha-api.service` / `/etc/griha/<client>.env`, см. `deploy/griha-ai.env.example`):
   ```
   GRIHA_SECRETARY_REALTIME=1
   GRIHA_STT_PROVIDER=local
   GRIHA_STT_STREAM_SCRIPT=/path/to/repo/apps/agent/scripts/stt_stream.py
   GRIHA_STT_SCRIPT=/path/to/repo/apps/agent/scripts/stt_local.py
   GRIHA_STT_PYTHON=/path/to/repo/.venv-stt/bin/python3
   GRIHA_TTS_PROVIDER=local
   GRIHA_PIPER_BIN=/usr/local/bin/piper
   GRIHA_PIPER_MODEL=/opt/piper/ru_RU-irina-medium.onnx
   GRIHA_LIVE_ALLOWED_ORIGINS=https://<host>
   # факультативно:
   # GRIHA_LIVE_MAX_SESSIONS=4
   # GRIHA_LIVE_TRUST_PROXY=0
   ```
   Все пути должны быть **абсолютными**: API запускается с `WorkingDirectory=apps/api`, относительные пути `apps/...` или `.venv-stt/...` оттуда не найдутся.
   Перезапустить `griha-api.service`.
3. Проверить `GET /api/app/meta` → `features.realtimeVoice: true`, `features.liveStt: true`, `features.serverStt: true`, `features.serverTts: true`, `GET /ready` → `checks.liveVoice.ok: true`.
4. Smoke (нужны 3 короткие русские записи в `scripts/voice-smoke-audio/`, формат `.ogg/.wav/.mp3`):
   ```bash
   GRIHA_APP_URL=https://<host> GRIHA_COOKIE="griha_app_session=..." bash scripts/voice-smoke.sh
   ```
   Ожидаемо: 3/3 транскрибации с непустым текстом и 3/3 WAV-озвучки; скрипт печатает latency по каждому вызову.
5. Записать фактические latency (STT/TTS p50) в этот файл/`docs/SLO.md` (CPU-only: ориентир — STT около реального времени, TTS < 2 с на короткую фразу).
6. iPhone-чек-лист (ручной, владелец): Автоголос в PWA, пауза/VAD, barge-in (перебивание ответа), ответ голосом, переключение на браузерный fallback при недоступном сервере.

Статус на 2026-12-19: код и smoke-скрипт готовы; реальные faster-whisper/Piper/модели на сервере и iPhone-проверка — `BLOCKED` (нужен доступ владельца к серверу и устройству).
