# 08. Голос: push-to-talk MVP, STT/TTS, realtime v2

## 1. Цель
Голосовое общение с секретарём: пользователь говорит, Гриша отвечает голосом/текстом. В MVP — надёжный push-to-talk с предсказуемой задержкой 1–2 с; realtime (WebRTC/WS) — вторым этапом.

## 2. Текущее состояние
- `packages/stt` — STT boundary; `apps/api/src/routes/transcribe.ts` (multipart `filePath`/audio) и `apps/agent/src/utils` интеграция; `docs/VOICE-STT-SETUP.md`.
- `apps/agent` умеет отправлять/принимать голосовые в Telegram (transcribe), TTS пока нет.
- `apps/mini-app` — нет голоса; PWA будет новым клиентом.

## 3. Решение MVP: push-to-talk

### 3.1. Поток
```text
[PWA] hold/tap mic → MediaRecorder(audio/webm;codecs=opus) → blob (≤25MB, ≤120s)
   → POST /api/app/voice/transcribe (multipart audio, conversationId)
   → сервер: сохранить voice_asset (TTL), STT adapter → text
   → вернуть {text, assetId, durationMs}
   → PWA показывает text (можно поправить) → POST /api/app/chat/conversations/:id/messages {text}
   → turn выполняется агентом (как текст)
   → если включено «озвучивать»: POST /api/app/voice/tts {text} → audio/mpeg (или asset URL)
   → PWA <audio> воспроизводит; текст остаётся в чате
```
- Альтернативный one-shot endpoint `POST /api/app/voice/turns`: audio → STT → создать turn → вернуть `{turnId, text}`; используется для «сказал — сразу ответ».
- Голос в Telegram: существующий путь voice note → STT → агент; ответ можно озвучивать (кнопка/настройка) через тот же TTS.

### 3.2. STT адаптеры
```ts
// packages/stt/src/types.ts (расширить)
export interface SttProvider {
  readonly id: string;
  transcribe(audio: Buffer, opts: { mime: string; language?: string; durationMs?: number; signal?: AbortSignal }): Promise<{ text: string; language?: string }>;
}
```
- Реализации: OpenAI-compatible `/audio/transcriptions` (whisper-1/gpt-4o-transcribe), локальный whisper.cpp/faster-whisper (если есть), заглушка для тестов.
- Автовыбор: BYOK провайдер пользователя → платформенный env → локальный.
- Формат: принимать webm/ogg/opus/mp3/wav; при необходимости конвертировать (ffmpeg) или отдавать провайдеру как есть; проверять MIME magic bytes.
- Язык: `auto`/`ru`/`en` из настроек/запроса; для коротких команд — `ru` по умолчанию (GRIHA_TZ/locale).

### 3.3. TTS адаптеры
```ts
// packages/tts/src/types.ts
export interface TtsProvider {
  readonly id: string;
  synthesize(text: string, opts: { voice?: string; format?: "mp3"|"opus"|"wav"; signal?: AbortSignal }): Promise<{ audio: Buffer; mime: string }>;
}
```
- Реализации: OpenAI-compatible `/audio/speech` / ElevenLabs / локальный Piper (fallback).
- Ограничения: текст ≤ 4000 символов; длинный ответ разбивать на предложения/абзацы и синтезировать по частям (стрим/последовательное воспроизведение).
- Кэш TTS по hash(текст+голос+провайдер) с TTL (например, 24 ч) — экономия и повторные ответы.
- Секреты TTS-провайдера — в BYOK/платформенном vault, не в клиенте.

## 4. Где код
```text
packages/stt/src/{types,openai-transcribe,local-whisper,index}.ts
packages/tts/src/{types,openai-tts,piper,index}.ts
apps/api/src/app/voice/service.ts       # транскрибация, TTS, voice_assets, квоты
apps/api/src/routes/app/voice.ts
apps/secretary/src/lib/voice.ts         # MediaRecorder, upload, playback
apps/secretary/src/components/voice/*
apps/agent/.pi/extensions/telegram-bot/ # voice note → STT существующий + TTS (опц.)
```

## 5. Realtime v2
- **WebRTC** (рекомендуется для браузера/мобильных) или WebSocket.
- Сервер выдаёт клиенту **ephemeral token** (OpenAI Realtime/Gemini Live) или проксирует аудио; постоянный API-ключ на клиент не попадает.
- Возможности: VAD, barge-in (перебивание), отмена текущего TTS, контекстное сжатие длинных сессий, tool calls во время разговора.
- Собственный pipeline (STT→LLM→TTS) с streaming partial STT и ранним TTS для снижения задержки.
- Фича-флаг `GRIHA_SECRETARY_REALTIME=1`; PWA fallback на push-to-talk при недоступности.

## 6. Задержка и оптимизация
Целевые метрики:
- STT короткого аудио ≤ 1.0 c p50, ≤ 2.0 c p95;
- первый текстовый токен агента ≤ 1.5 c p50;
- TTS первый аудио-чанк ≤ 1.0 c;
- общий ответ на голосовую команду ≤ 3 c p50.

Оптимизации:
- запись Opus (webm) — меньше байт; останавливать tracks сразу после stop;
- не ждать окончания всего TTS: стримить/воспроизводить по предложениям;
- TTS-кэш; STT-кэш по hash аудио (короткий TTL) — опционально;
- параллелить STT и подготовку контекста/провайдера (нормализация/история читаются заранее);
- prompt caching + fast-модель для коротких голосовых команд;
- таймауты: STT 60 c, TTS 30 c, turn 60–120 c; отмена по кнопке.
- Аудио asset: хранить в `/data/voice/` или S3, TTL 7–30 дней (настройка), удалять по cron.

## 7. Безопасность и приватность
- Микрофон только по явному действию (tap/hold); показывать индикатор записи.
- Не отправлять аудио в третьи сервисы без согласия/настройки; в настройках явно указать провайдера STT/TTS.
- Валидация размера/MIME/длительности; лимит частоты; защита от zip-bomb/больших файлов.
- Транскрипт может содержать PII — не логировать полностью; audit — только метаданные (длина, язык, провайдер, latency).
- Голосовые ассеты недоступны без auth; подписанные/проверяемые URL или стрим через API.
- При SaaS — изоляция tenant; retention-политика.

## 8. Тестирование
- Unit: `stt` и `tts` адаптеры с mock fetch; разбиение длинного текста; лимиты; hash-кэш.
- Integration API: multipart upload (маленький webm/wav) → mock STT → текст; неверный MIME/размер → 413/415/422; TTS → audio bytes/mime; auth/ownership.
- Voice turn: audio → turn создан → SSE события.
- PWA: mock MediaRecorder; состояние записи/отмены/ошибки разрешения; воспроизведение.
- Load: 10 параллельных STT-запросов; измерить latency/память.
- Security: файл без расширения, огромный файл, path traversal в assetId, чужой asset → 404.

## 9. Критерии приёмки
- [ ] Push-to-talk запись → распознавание → ответ агента работает на телефоне/десктопе.
- [ ] Ответ можно озвучить (TTS), аудио воспроизводится в PWA; длинный текст не ломает.
- [ ] Ошибки/таймауты/отмена обработаны, UI не зависает.
- [ ] Голосовые ассеты защищены и чистятся по TTL.
- [ ] Метрики latency STT/TTS/turn пишутся; тесты зелёные.

## 10. Риски
- Качество STT на шумном фоне/русском; нужен выбор провайдера и возможность правки текста перед отправкой.
- Safari/iOS ограничения MediaRecorder/autoplay: пользовательский жест для play; fallback на текстовый ввод.
- VPN/прокси к STT/TTS: таймауты; очередь/ретраи.
- Стоимость realtime-голоса: лимиты/квоты на пользователя; по умолчанию push-to-talk.
