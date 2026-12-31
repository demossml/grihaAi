# Аудит соответствия прототипу v9 — итерация 1 (2026-12-31)

Эталон: `docs/design/griha-visual-concept-2027-breezy-v9.html`.

## Сделано
- CSS эталона переносится дословно: `apps/secretary/src/styles/proto-2027.css` (генерация `scripts/extract-prototype.mjs`, скоуп `[data-design="2027"]`).
- Все 29 токенов эталона заведены алиасами на `--g-*` (`tokens.css`).
- Каркас: `app with-c` (4 колонки 220/250/1fr/300), `side`, `navi`, `chats`, `main`, `appbar`, `thread`, `insp`.
- Тред: сообщения получают `usermsg` (свои) и `text` (Гриша), композер — `composer-wrap` / `composer`.
- Бэкенд проверен: `GET /conversations/:id/receipts`, задачи комнаты по `roomId`, вложения — есть.

## Найденные расхождения (осталось закрыть)
1. **Сообщения**: нет `orb`/`who`/`body`-структуры (аватар-орб + имя-время), мета не `meta`, действия не `mbtn`.
2. **Тул-карточка**: `tool-card` не имеет `thead`/`table`/`pill` эталона.
3. **Подсказки**: `suggest`-список эталона (нумерованный `ol`, `b`) не совпадает.
4. **Код**: `code`-блок не имеет `chead`/`lang`/`copy`.
5. **Комната**: нет `room-head`, `rmessages`, `rcomposer`, `sysline`-классов (кроме треда), `gcard`.
6. **Календарь**: `cal-top`, `seg`, `daystrip`, `dc`, `agenda`, `ev`, `stats`, `src`, `caldock` — не навешены.
7. **Мобайл**: `ph-top`, `ph-thread`, `ph-composer`, `ph-listhead`, `ph-search`, `rm` — частично.
8. **Галерея**: `btn pri/ink/sec/ghost`, `field`, `tabs`, `sk`, `emptybox`, `card` — не приведены к разметке эталона.
9. **Снапшоты**: 18 снимков 1280×900 / 390×844 не сняты.
