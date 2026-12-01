# U00 — Инвентаризация multi-chat capacity

## Цель
Зафиксировать факты: сколько чатов/тем, какие session keys, где policy scope, какие лимиты Telegram. Код не менять.

## Зависимости
— (read-only)

## Зона
- `~/.grish-ai/chat-setup.json`, `rules.sqlite`, `documents.sqlite` (только counts).
- `telegram-bot/session-key.ts`, `group-runtime.ts`, `user-rules/prefilter.ts`.

## Сделать
1. Таблица чатов: chat_id | title | type | preset | topics (thread ids).
2. Проверить уникальность session keys на 2 темах.
3. Зафиксировать лимиты: один бот на много чатов, privacy mode, rate limits (не выдумывать точные цифры — «операционный лимит»).
4. Записать в NOTES U00 и research §2.

## Не делать
- Менять конфиг/код, слать сообщения в рабочие чаты.

## Тесты
Нет (read-only).

## Критерий готово
Есть таблица и список ограничений; понятно, что мешает multi-firm.

## Стоп
Нет доступа к хосту → зафиксировать блокер и идти дальше по коду.
