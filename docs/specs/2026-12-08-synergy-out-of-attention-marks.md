# «Синергія» prototypes leave the attention marks

- **Branch:** `feature/fix-platinum-fe-red-dot-indicator`
- **Scope:** `packages/core` (`isTracked`), `apps/ui` (attention, «Синергія» page), `kermanych/README.md`.

## Goal

The operator reported that the sidebar row of the project «Platinum OS - FE» showed the red
«помилка» dot all the time. The project's «Агенти» list showed no failed agent, so the operator
could not find the session behind the dot or clear it.

## Context

- The dot is the `error` level of the sidebar mark (`apps/ui/src/lib/attention.ts`,
  `KAttentionBadge.vue`). It counts every session that core `isTracked`
  (`packages/core/src/buckets.ts`) accepts and that sits at `error` or `conflict`.
- `isTracked` excluded chats and «Тестування» runs only. «Агенти» (`AgentsPage.vue`,
  `scopedBuckets`) also hides «Синергія» sessions (`s.synergy`), so the mark counted sessions the
  list under it never showed. `buckets.ts` states the rule this broke: every reader shares one set,
  because «a count that disagrees with the list it counts is worse than no count».
- On this machine the dot came from a «Синергія» session (`name "/"`, `status error`, not archived).
  The only place it can be seen and discarded is the «Синергія» rail.
- The same set drives the Dock icon's number and bounce, the pop-up on «your turn»
  (`isYourTurnEvent`) and the session list of «Пульт» (`apps/api/src/remote/remote-feed.ts`).

## Decisions

1. **`isTracked` excludes a «Синергія» prototype (`s.synergy`), the same way it excludes a
   «Тестування» run.** The sidebar marks, the Dock, the pop-ups and «Пульт» stop counting it. Its
   state stays on its card in the «Синергія» rail. «Імплементувати» clears `synergy`, so the
   implemented session is tracked like any agent. Chosen by the operator.
   - Trade-off accepted: a «Синергія» turn that settles while the operator is in another app no
     longer bounces the Dock.
   - Rejected: keep counting and add a «Синергія: N потребують уваги → Відкрити» row on «Агенти»
     (more UI for a loop the operator is already watching on its own page).
   - Rejected: count «Синергія» for every state except `error` (a partial rule nobody could predict).
2. **«Синергія» no longer marks its open session as read** (`useMarkSeen` removed from
   `SynergyPage.vue`). Read state only feeds the marks, which ignore these sessions now.

## Changes

- `packages/core/src/buckets.ts`: `isTracked` returns `false` for `s.synergy`.
- `packages/core/test/buckets.spec.ts`: a prototype is not tracked; the same session after
  «Імплементувати» is.
- `apps/ui/src/lib/attention.ts`: the separate `testRun` check in `attentionByProject` is removed
  (`isTracked` already makes it); comments updated.
- `apps/ui/src/pages/SynergyPage.vue`, `apps/ui/src/composables/useMarkSeen.ts`: the read-marking
  in «Синергія» is removed.
- `kermanych/README.md`: the sidebar mark, the Dock icon and the «Синергія» section say that
  prototypes are not counted.

## Verification

- `pnpm --filter @kermanych/core exec vitest run test/buckets.spec.ts`: passed.
- `apps/ui` attention tests (`apps/ui/test/attention.spec.ts`) and `apps/api` remote-feed tests:
  passed.
- `pnpm --filter @kermanych/core build` followed by the `apps/ui` type check: no errors.
- Not verified: the live sidebar on the operator's machine. It reads the operator's local
  registry, and the running desktop app needs a rebuild with this change first.

## Documentation impact

`kermanych/README.md`: «Sidebar» attention marks, «Desktop app» Dock icon, «Prototyping
(«Синергія»)» → «Marks».
