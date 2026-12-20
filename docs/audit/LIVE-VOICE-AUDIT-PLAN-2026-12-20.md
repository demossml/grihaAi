# План аудита режима Live Voice (WebSocket-стриминг голоса)

Дата: 2026-12-20
Область: `fecdaec` — live voice pipeline (WebSocket, PCM16, VAD, streaming STT, LiveVoiceSession, TTS, PWA AudioWorklet, env/feature flags).

## 1. Цель
Найти причины, почему «живой» голосовой режим не работает в продакшене, и отличить:
- дефекты кода/интеграции;
- отсутствие деплоя/настроек на сервере;
- ограничения браузера/устройства;
- ошибки наблюдаемости/документации.

## 2. Что проверяем
1. **Feature gating:** когда `/api/app/meta` отдаёт `realtimeVoice`, `liveStt`, `serverStt`, `serverTts`; что видит PWA и как реагирует при выключенном флаге.
2. **Транспорт WebSocket:** создание HTTP server, `attachLiveVoiceWebSocket`, пути `/api/app/voice/live` и `/pult/api/app/voice/live`, cookie-auth, Origin check, proxy/Caddy upgrade, TLS (`wss`), reconnect/close.
3. **Протокол:** `session.start` → `session.ready`; `audio.chunk` → `audio.normalized`; `seq`/sampleRate/контракт base64; `audio.end`; `barge_in`; `session.stop`; `ping`; сообщения об ошибках.
4. **Аудио и VAD:** канонические 16 kHz / mono / PCM16LE / 20 мс; ресемплинг; pre-roll; speech threshold; endpoint; min/max utterance; partial interval; потеря/склейка фреймов на iPhone/Safari.
5. **PWA capture:** `AudioWorklet`/`live-pcm-worklet.js` загрузка и путь; `AudioContext`/resume; `getUserMedia`; отправка PCM; работа при `state.liveVoice`; остановка трека/сокета; ошибки разрешений; Safari/WebView.
6. **Streaming STT:** выбор `Mock`/`Buffered`/`LocalStreaming`; `GRIHA_STT_PROVIDER=local`; путь `stt_stream.py`; `GRIHA_STT_PYTHON`; `faster-whisper`; готовность модели; partial/final/endpoint; перезапуск Python-моста; утечки процессов; таймауты.
7. **Live Conversation Controller:** создание/выбор диалога; `turn/queue/steer/interrupt`; создание turn/сообщений; watcher событий; дедупликация; filler; assistant delta/completed; завершение/cancel; ошибки провайдера; отсутствие событий/зависания.
8. **TTS и barge-in:** наличие TTS; разбиение на предложения; синтез; `tts.chunk`; проигрывание в PWA; `tts.stop`; прерывание речи пользователем; fallback `speechSynthesis`; пустой/длинный текст; ошибки Piper.
9. **Надёжность/безопасность:** authz (членство/tenant), лимиты сессий, max payload, Origin, утечка секретов/текста, лимиты CPU/RAM, очистка сессий; аудит/логи.
10. **Тесты и воспроизведение:** наличие unit/integration/E2E; прохождение тестов; ручной протокол через WebSocket; сценарий «тишина → речь → пауза → ответ»; проверка production-среза `meta`/логов.

## 3. Метод
- Статический разбор файлов `apps/api/src/app/voice/live/*`, `apps/api/src/index.ts`, `apps/api/src/app/index.ts`, `apps/secretary/src/app.ts`, `apps/secretary/public/live-pcm-worklet.js`, `apps/agent/scripts/stt_stream.py`, тестов и docs.
- Прогон: `npm run typecheck`, `lint`, `build`, `npm test -w @griha/api`, `npm run test:e2e` (и точечные тесты live voice).
- Мини-репро через WebSocket/mock-сервер и/или E2E с fake media; проверка фактического handshake/protocol, а не только unit.
- Сверка с production-контрактом: `/api/app/meta`, env, Caddy/WebSocket, наличие STT/TTS.
- Все находки: severity, файл:строка/симптом, воспроизведение, причина, влияние, фикс, тест.

## 4. Критерии выхода
- Отчёт с таблицей находок (Blocker/Critical/High/Medium/Low).
- Ясный ответ: что именно мешает работе (код / деплой / env / браузер).
- Пошаговые исправления с тестами и отдельный список внешних действий инженера.
