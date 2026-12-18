# 15. Дорожная карта внедрения T3 Code-паттернов

## Волна 1 - «Надёжный диалог» (P0)
Цель: PWA/Telegram чат как в T3 по прозрачности и устойчивости.
- [ ] 01 Thread/turn event protocol: типы событий, seq/cursor, snapshot, resumable SSE.
- [ ] 02 Steering/queue/cancel: очередь, steer, interrupt, recovery lease.
- [ ] 09 PWA thread timeline: tool/activity/approval карточки, reconnect, мобильная вёрстка.
- [ ] 13 базовый `/ready` и диагностика PWA.
**DoD:** E2E стрим + reconnect + cancel + очередь; API/agent тесты зелёные.

## Волна 2 - «Доверие и модели» (P0/P1)
Цель: агент безопасно действует и использует выбранную модель.
- [ ] 03 Approvals + permission modes (backend + PWA + Telegram).
- [ ] 04 Capabilities/policy enforcement (единый каталог, scopes, mode limit).
- [ ] 05 Provider gateway: descriptors/capabilities/catalog, usage/limits, DeepSeek+OpenAI-compatible.
- [ ] 10 PWA approvals-центр и provider picker.
**DoD:** опасный tool не выполняется без approve; ключи не утекают; тесты на роли/режимы.

## Волна 3 - «Удалённое управление» (P1)
- [ ] 07 Remote/control plane: pairing/OAuth/PKCE, scoped tokens, SSE/RPC.
- [ ] 08 Linked environments: registry, relay/long-poll, health, переключение в PWA.
- [ ] 13 метрики/логи/backup + safe update/rollback.
**DoD:** PWA с одного устройства управляет Mac mini/VPS в рамках scope; есть backup/rollback drill.

## Волна 4 - «Секретарь работает сам» (P2)
- [ ] 11 Background jobs/subagents/scheduler + notifications.
- [ ] 12 MCP registry + skills (capability-aware).
- [ ] 10/09 UI фоновых задач/инструментов.
**DoD:** фоновая задача переживает рестарт, subagent не превышает права, MCP tools доступны в чате.

## Волна 5 - «Опционально coding» (P3/P4)
- [ ] 06 ACP coding adapter + sandbox.
- [ ] 14 worktrees/diff/PR/terminal.
- [ ] отдельный skill `coding`, выключен по умолчанию.
**DoD:** coding-задача изолирована, все опасные действия через approve, секретарь не затронут.

## Порядок PR
1. `feat(core): turn events + resumable stream` (01)
2. `feat(turns): steering/queue/recovery` (02)
3. `feat(pwa): thread timeline` (09)
4. `feat(security): approvals + permission modes` (03)
5. `feat(core): capabilities/policy` (04)
6. `feat(providers): descriptors/catalog/limits` (05)
7. `feat(pwa): approvals/provider UI` (10)
8. `feat(remote): control plane` (07)
9. `feat(remote): linked environments` (08)
10. `feat(ops): health/backup/safe update` (13)
11. `feat(jobs): background tasks/subagents` (11)
12. `feat(tools): MCP/skills registry` (12)
13. `feat(coding): ACP adapter` (06)
14. `feat(coding): sandbox/worktrees/PR` (14)

## Общие метрики готовности
- turn first-token p95, turn total p95, error rate, queue lag;
- approvals latency, pending count, reject/expire rate;
- provider error rate by class, tokens/cost per turn;
- SSE reconnect success rate, duplicate/missing event count = 0;
- remote command success/latency, environment offline detection;
- job failure/retry, dead-letter count;
- backup age, restore drill success, update rollback success.

## Решения перед стартом
1. Включать ли `permissionMode` в PWA сразу или сначала настройкой в config/Telegram?
2. Нужны ли remote environments в MVP или после стабилизации чата/голоса?
3. Использовать единый `secretary.sqlite` для approvals или связать с существующим `approvals.sqlite`?
4. Лимиты/стоимость: нужен ли учёт usage с первого дня?
5. Активировать ли ACP/coding skill только флагом и отдельным окружением (рекомендуется).
