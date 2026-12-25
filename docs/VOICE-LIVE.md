# Живой голос в PWA (v2)

Актуально для `apps/api/src/app/voice/live/*` и `apps/secretary/src/voice/*`.

## Поток

```
микрофон -> AudioWorklet (16k PCM16, 20 мс, локальный RMS VAD)
  -> WebSocket v2 (бинарный кадр: version=2, seq u32 LE, flags, PCM)
  -> LiveVoiceSession (нормализация, адаптивный VAD, backchannel filter)
  -> StreamingSttProvider -> turn/worker (событийный watcher)
  -> assistant.* -> StreamingTtsProvider (fallback: предложения)
  -> tts.chunk (generation/segment/seq/text) -> LivePlayback
  -> barge_in -> tts.stop + локальный fade-out
```

## Протокол v2

- `session.start`: `protocolVersion: 2`, `clientFeatures.{localVad,bargeIn,binaryAudio}`, аудио 16 kHz mono PCM16 20 мс.
- Бинарный аудио-кадр: `[version=2][seq uint32 LE][flags uint8][pcm16le...]`.
- Сервер: `session.ready.features.binaryAudio/bargeIn`, `state`, `transcript.partial/final`, `endpoint`,
  `turn.created`, `assistant.filler/delta/completed`, `tts.chunk` (`turnId`, `segmentId`, `seq`, `generation`, `text`),
  `tts.done`, `tts.stop` (`generation`), `metrics`, `ping/pong`, `error`, `session.closed`.
- Клиент: `audio.chunk` (JSON fallback v1), `barge_in` (`speech|stop_phrase|manual`), `tts.played`, `session.stop`, `ping/pong`.
- Любой `tts.chunk` с устаревшим `generation` отбрасывается клиентом до и после `decodeAudioData`.

## Надёжность

- Сообщения соединения обрабатываются последовательной очередью (без гонок audio/barge_in/stop).
- Heartbeat: сервер шлёт `ping` каждые 15 с, закрывает без `pong` 30 с; клиент отвечает и шлёт свой `ping`.
- Backpressure: сервер закрывает соединение при переполнении исходящего буфера; клиент не отправляет аудио при `bufferedAmount > 64 KiB`.
- Лимит сессии по умолчанию 30 минут (`GRIHA_LIVE_MAX_SESSION_MS`).
- VAD: адаптивный noise floor (`noiseFloorMultiplier`/`noiseFloorMax`), pre-roll/post-roll, endpoint; короткие backchannels и однозначные перебивания игнорируются (`GRIHA_LIVE_MIN_INTERRUPT_WORDS`).

## Barge-in и эхо

- Локальный VAD в worklet при `speaking` немедленно останавливает `LivePlayback`, отправляет `barge_in`, UI переходит в `listening`.
- Сервер останавливает TTS, прерывает in-flight синтез (`AbortController`) и увеличивает `ttsGeneration`.
- `tts.stop`/`tts.done` синхронизируют клиентский `LivePlayback` (fade-out 60 мс, generation guard).
- `Полудуплекс`: пока TTS играет, клиент не отправляет микрофонные кадры; сервер не получает эхо.
- `Дуплекс`: полагаемся на `echoCancellation/noiseSuppression/autoGainControl` браузера + локальный порог речи.

## UI

- Кнопка «Живой»/«Стоп», статус (`Подключаюсь/Слушаю/Думаю/Отвечаю/Ошибка`), уровень микрофона, partial transcript, кнопка «Перебить» во время ответа.
- Переключатель `Дуплекс/Полудуплекс` в композере. Состояние хранится в `localStorage` (`griha_live_half_duplex`).

## Ограничения и следующий слой
- `tts.played` фиксирует фактически проигранные сегменты; при barge-in сохранённое assistant-сообщение обрезается до произнесённого префикса (`updateAssistantMessageContent`), чтобы неозвученный хвост не попадал в следующий контекст.
- PWA не имеет фонового аудио/локскрина и системного AEC уровня нативного приложения.
- Серверный streaming зависит от выбранного STT/TTS провайдера; без streaming-провайдера используется честный fallback по предложениям.
- Нативная оболочка (Capacitor + `AVAudioEngine`/`AudioRecord` + foreground service + WebRTC) остаётся следующим этапом после стабилизации PWA-контура на реальных устройствах.
