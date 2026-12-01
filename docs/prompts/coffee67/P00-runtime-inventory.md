# P00 — Инвентаризация рантайма Griha (read-only)

## Цель
Понять, на чём реально крутится бот для кофейни 67: сервис, chat_id, пресет, vision, ACL. **Код не менять.**

## Сделать
1. Найти unit/service: `griha-ai` / `journalctl --user -u griha-ai` (или актуальный unit из `deploy/`).
2. Зафиксировать:
   - бот username / id;
   - список настроенных групп (в т.ч. «6.7 Багратиона» / 67), chat_id, preset, configured yes/no;
   - `ownerUserId` / admins в users/ACL;
   - `aclMode` (closed/open);
   - есть ли `models.vision.apiKey` (только **да/нет**, не значение);
   - флаги: `GRIHA_AGENT_RUNTIME`, FLASH_ROUTER, GENERATION_POLICY, OBS;
   - последние 24ч: падения сервиса, `gate.block`, ошибки vision (obs/journal).
3. Проверить privacy: бот видит медиа в группе без mention? (документация BotFather / факт из логов).
4. Записать в `docs/IMPLEMENTATION-NOTES-COFFEE67.md` секция P00.

## Не делать
- Менять код, пресеты, users.json, ключи.
- Деплоить.
- Писать в рабочие чаты от имени бота тестовый спам (один smoke — только если владелец явно разрешил).

## Критерий готово
- Таблица: chat_id | title | preset | topics? | vision configured?
- Явный блокер или «блокеров нет, можно P01».
- Если vision = нет ключа → это блокер для P03 live, не для P02.

## Стоп
Сервис down / нет доступа к хосту → описать, что нужно от владельца (SSH, пути).
