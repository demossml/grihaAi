# IMPLEMENTATION NOTES — Griha universal multi-workspace

Серия `griha-universal`. Правила: [`prompts/griha-universal/RULES-FOR-CODER-AGENT.md`](prompts/griha-universal/RULES-FOR-CODER-AGENT.md).
Research: [`RESEARCH-GRIHA-UNIVERSAL-SECRETARY.md`](RESEARCH-GRIHA-UNIVERSAL-SECRETARY.md).

---

## U00 — Инвентаризация multi-chat capacity

**Статус:** выполнено 2026-12-01 (read-only).

### Факты
- Один бот `griha_ai_bot` обслуживает многие чаты; session key `tg:{uid}:{chat}[:t:{thread}]`.
- Policy scope — `global|chat` (`user-rules`); per-topic override отсутствует.
- 3 активных чата в chat-setup (listener), 2 темы в ЦЕХ (`thread_id=2`); 6.7 — `group` без тем.
- Privacy mode выключен (архив обычных текстов).
- Workspace/tenant-сущности нет; память `memory.sqlite` глобальная и не подключена в Telegram-субсессии.

### Ограничения
- Нельзя разделить «фирма A / фирма B»; нельзя per-topic policy; все skills инжектятся всем.

### Следующий шаг
U01

---

## U01 — Workspace / ChatBinding

**Статус:** выполнено 2026-12-01.

### Факты
- `apps/agent/src/services/workspace/WorkspaceService.ts`: SQLite `~/.grish-ai/workspaces.sqlite`, таблицы `workspaces`, `chat_bindings`, `workspace_skills`.
- `default` workspace + идемпотентная миграция chat-setup чатов на старте telegram-bot.
- Session key и chat-setup.json не менялись; unbind не удаляет данные.
- Obs: `workspace.created`, `workspace.bound`.

### Тесты
- `cd apps/agent && GRIHA_OBS=0 npx tsx --test "tests/unit/workspace/*.test.ts"` → **6 pass / 0 fail**.

### Следующий шаг
U02

---

## U02 — Topic policy

**Статус:** не начато

---

## U03 — Memory isolation

**Статус:** не начато

---

## U04 — Owner Daily Brief

**Статус:** не начато

---

## U05 — Owner digest

**Статус:** не начато

---

## U06 — Moderation v1

**Статус:** не начато

---

## U07 — Moderation safety

**Статус:** не начато

---

## U08 — Client intake

**Статус:** не начато

---

## U09 — Skill registry

**Статус:** не начато

---

## U10 — Onboarding

**Статус:** не начато

---

## U11 — Obs/metrics

**Статус:** не начато

---

## U12 — Docs/migration/rollback

**Статус:** не начато
