# P04 — Автоответ на фото только в теме «Уборка» (default OFF)

## Цель
Фото в настроенном thread обрабатываются **без** @mention; текст по-прежнему по mention. Другие темы без изменений.

## Важно
**Default OFF.** В прод не включать до приёмки P09. Код и тесты — можно; флаг/правило выключено.

## Зависимости
P03; желательно пилот на @ уже начат.

## Зона
- `prefilter.ts` / `RulePreFilterInput` — добавить `threadId`
- `group-runtime.ts` — прокинуть threadId
- Structured rule: `cleaning_threads` (csv ids) + `auto_reply_photos` (bool) — одно имя, без альтернатив
- `prefilter` — фото в разрешённом thread считается обращённым к боту; снимает **только** `require_mention`
- Обновить `policy-per-chat-contract` тесты: зафиксировать **исключение**, не ломая per-chat default
- Obs: reason `auto_thread`

## Сделать
1. Правило OFF по умолчанию.
2. Только `photo` / image-document, не текст.
3. Альбом = один ответ.
4. Идемпотентность update сохраняется.

## Не делать
- Глобальный автоответ на все фото чата.
- Обходить `listen_only` / scenario `secretary` / pending: исключение снимает **только** `require_mention`; ACL, silent-archive и onboarding остаются как есть.
- Менять onboarding UI без необходимости.
- Включать правило на боевом chat_id в этом промпте без явной команды владельца.

## Критерий готово
Тесты: photo+thread+flag → agent; text без mention → нет; другая тема → нет; listener/secretary без mention по-прежнему молчат.

## Стоп
Контрактные тесты policy падают без согласованного исключения → не мержить.
