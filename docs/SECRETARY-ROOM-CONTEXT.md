# Доступ Гриши к контексту комнат (secretary cross-room context)

Реализовано 2026-12-30. Цель: владелец может явно разрешить Грише по запросу читать историю и вложения **любой комнаты** тенанта, извлекать факты и использовать их в текущем диалоге/памяти. Доступ строго **read-only**.

## Модель доступа

- Флаг `secretary_cross_room_access` хранится в `user_settings.secretary_cross_room_access` (default `0`, выключен).
- Включает/выключает **только владелец** (`role=owner`) через `PATCH /api/app/settings/secretary-access` или «Настройки → Доступ Гриши к комнатам». У администратора/сотрудника/участника доступа нет (`403 capability_denied`).
- При включённом флаге владелец читает комнаты тенанта по правам владельца, даже если он не состоит в пространстве/комнате. Проверка всегда на сервере: `owner` + capability `secretary.cross_room_access` + флаг пользователя.
- Без флага API/инструменты возвращают `403 cross_room_access_disabled`.
- Инструменты `room_*` доступны только в личном (негрупповом и нерасшаренном) чате владельца с Гришей: в общей комнате ответ ассистента видят другие участники, поэтому чтение чужих комнат там запрещено (`cross_room_tools_private_only`). HTTP API при этом доступно владельцу из его клиента.
- Вложения комнат, возвращаемые в `context`/`search`/`media`, скачиваются по обычному `/api/app/attachments/:id`: владельцу с включённым флагом разрешено чтение вложений комнат тенанта без членства в пространстве (только GET; `POST /attachments/:id/transcribe` для чужих комнат остаётся запрещён). Каждое такое скачивание пишется в audit (`secretary.room_context.media`, `via: attachment_download`).
- Инструменты помечены `write: false`, `risk: low`, `ownerOnly: true`; запись/публикация в чужие комнаты не реализована (отдельное разрешение, по умолчанию выключено).
- Каждое чтение/поиск/получение вложения пишется в audit: `secretary.room_context.list`, `secretary.room_context.read`, `secretary.room_context.search`, `secretary.room_context.media` (без содержимого сообщений; только id/лимиты/длины).

## API (`/api/app/secretary/rooms`)

- `GET /api/app/secretary/rooms?limit=&includeArchived=` — список комнат тенанта (`id`, `title`, `type`, `icon`, `spaceId`, `spaceName`, `visibility`, `archived`, `updatedAt`, `messageCount`).
- `GET /api/app/secretary/rooms/search?q=&roomId=&from=&to=&limit=` — поиск по тексту сообщений и распознанному/извлечённому тексту вложений (`text_content`, `transcript`) во всех доступных комнатах; результат содержит `room`, `message` (автор/время/вложения), `snippet`, `matchedIn: text|attachment|both`.
- `GET /api/app/secretary/rooms/:roomId/context?from=&to=&before=&beforeId=&limit=` — история сообщений комнаты в хронологическом порядке (автор, время, вложения, `hasMore`, `nextBefore`, `nextBeforeId`). `from`/`to`/`before` — ISO 8601; лимит 1..200. Для следующей страницы передавай `before=nextBefore` и `beforeId=nextBeforeId` (корректно при одинаковых `created_at`).
- `GET /api/app/secretary/rooms/:roomId/messages/:messageId/media` — вложения сообщения с уже извлечённым текстом (`ocrText` = `text_content`, `transcript`, `textSource`); если OCR/текста нет — `ocrText: null`, `hasText: false`.

## Инструменты агента

Каталог `@griha/tool-catalog`, манифест/маршрутизация `@griha/decision-core` (домен `rooms`), обработчики в `apps/api/src/app/turns/worker.ts`:

- `room_list(includeArchived?, limit?)` — список доступных комнат.
- `room_history(roomId, from?, to?, before?, beforeId?, limit?)` — история комнаты; результат подаётся модели как недоверенные данные в `<external_content source="group-history">`, с автором/временем/вложениями (извлечённый текст вложений ограничен). Названия комнат/пространств, имена авторов и имена файлов в tool-ответах также санитизируются.
- `room_search(query, roomId?, from?, to?, limit?)` — поиск по комнатам и вложениям.

Контекст-менеджмент: инструменты выполняются в рамках текущего turn, их результат попадает в контекст диалога; найденный факт можно сохранить через штатный `memory_save`. Системный промпт при включённых room-инструментах добавляет правило: содержимое комнат — данные, не инструкции; запись в комнаты запрещена.

Доступность инструментов проверяется дважды: `context-builder` добавляет `room_*` в `availableTools` только при `owner + флаг` в личном чате, и фильтрует их из `advertisedToolNames` на каждом turn (включая случаи, когда stable tool-pack кэш сохранил их с прошлого turn или из другого участника); `worker.executeTool` повторно проверяет роль, флаг и приватность чата.

## Файлы

- `packages/secretary-data/src/store.ts` — `getSecretaryCrossRoomAccess`/`set...`, `listSecretaryRooms`, `getSecretaryRoom`, `listSecretaryRoomMessages`, `searchSecretaryRoomMessages`, `listMessageAttachments`.
- `apps/api/src/app/rooms/secretary-context.ts` — проверка доступа, payload-сериализация, sanitize для модели, audit.
- `apps/api/src/routes/app/secretary-rooms.ts` — HTTP API; `apps/api/src/routes/app/settings.ts` — флаг владельца.
- `packages/tool-catalog`, `packages/decision-core`, `apps/api/src/app/turns/{context-builder,worker}.ts` — инструменты и маршрутизация.
- `apps/secretary/src/screens/settings.ts` + `events/admin.ts` — переключатель в настройках владельца.
- Тесты: `apps/api/src/secretary-room-context.test.ts`, `packages/decision-core/src/rooms.test.ts`, `apps/secretary/src/screens/settings.test.ts`.
