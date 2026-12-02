# План: наскрізні картки

Специфікація: [docs/specs/2026-12-02-cross-repo-cards.md](../specs/2026-12-02-cross-repo-cards.md).

Стан: кроки 1–7 виконано; перевірки й їхні результати — у розділі Verification специфікації.

## Steps

1. **Контракт.** Типи й промпти в `packages/core` (`types.ts`, `pr-loop.ts`, `cross-repo.ts`,
   `agents.ts`, `i18n-codes.ts`); міграція `supabase/migrations/20261202090000_cross_repo_cards.sql`;
   `packages/cloud` (`projects.ts`, `tasks.ts`, `types.ts`).
   Перевірка: `pnpm --filter @kermanych/core build`, `pnpm --filter @kermanych/cloud build`,
   `packages/core` vitest (`cross-repo`, `pr-loop`, `i18n-codes`).
2. **Реєстр і рантайм.** `registry.service.ts` (колонка `extra_repos`), `rpc-session.ts` +
   `agent-runtime.ts` (`addDirs` → `--add-dir`).
   Перевірка: `test/registry.spec.ts`, `test/rpc-session.config.spec.ts`.
3. **Супервізор.** Запуск, спавни, «Зміни», конфлікти, ПР-промпти й URL, `prCheck`,
   finish/reopen/delete; контролер `sessions.controller.ts`.
   Перевірка: `test/supervisor.pr.spec.ts`, `test/supervisor.pr-merged.spec.ts`,
   `test/finish.spec.ts`, `test/reopen.spec.ts`, новий `test/cross-repo.spec.ts`.
4. **Петля після ПР.** `pr-loop.service.ts`, `pr-loop.controller.ts`.
   Перевірка: `test/pr-loop.spec.ts`.
5. **Startup GC.** `startup-gc.service.ts`. Перевірка: `test/startup-gc.spec.ts`.
6. **UI.** Налаштування, лончер, «Зміни», «Завершити сесію», ПР-перевірка, статус-рядок і стор
   петлі. Перевірка: `vue-tsc`, vitest UI для змінених `lib/*`, огляд у прев'ю.
7. **Документація.** README (розділи про запуск картки, «Зміни», ПР і петлю), специфікація
   (Verification, Documentation impact).

## Risks and order

- Міграцію треба застосувати до хмари раніше за клієнт: клієнт вибирає
  `linked_project_ids` у кожному читанні проєктів і задач (так само, як попередні колонки).
- Наявні сесії не змінюються: `extra_repos` порожнє, ключі петлі основного ПР — ті самі.
