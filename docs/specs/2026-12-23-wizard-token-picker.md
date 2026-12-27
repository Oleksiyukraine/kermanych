# Project wizard: one list instead of a button per project's token

## Goal

Card «Покращити UI/UX», narrowed by the operator's screenshot of the project wizard's step 1
«Доступ до git»: with ten connected projects the step showed ten near-identical buttons
«Використати токен з проєкту «X»» and had to be scrolled.

## Context

`ProjectWizard.vue` reads `GIT_TOKEN` from the `.env` of every other project connected on this
machine and drew one ghost button per project. One token is usually pasted into several projects,
so most buttons did the same thing. Tokens of projects on another provider were offered too.

## Decisions

The screenshot came without a comment; these readings of it are open to correction.

1. **One searchable `KSelect` «Токен з іншого проєкту»**, above the token field. Rejected: a
   scrolling list of rows like step 2's repositories — it still takes a third of the window for a
   secondary way in.
2. **One row per token, not per project**, naming every project that holds it.
3. **Only projects on the host the wizard will use are listed**, since picking sends the token there
   at once. The host comes from the project's remote, else from its folder's `origin`; a project with
   neither is left out. When the host changes, the list follows and a picked token is dropped.
4. **Picking checks the token at once**, as the buttons did. The list shows what the field holds,
   so editing the token by hand clears the pick.
5. **A rule separates the token from the account sign-in**, and the result of «Перевірити» shows
   right under the button instead of below the rights hint.

## Changes

- `apps/ui/src/lib/token-sources.ts` (new): `tokenChoices(sources, host)`.
- `apps/ui/src/components/onboarding/ProjectWizard.vue`: the list, the order and the rule.
- `apps/ui/src/i18n/{uk,en}/index.ts`: `onboarding.wizard.token.reuse` reworded, `reusePick` added.

## Verification

- `vue-tsc --noEmit` — no errors.
- `vitest run` on `token-sources.spec.ts` (new) and the four `i18n-*` specs — 42 passed.
- Live preview, the real wizard over stubbed projects and api answers (12 projects): 11 of them
  collapse to 6 rows on GitHub and the step fits an 800 px window without scrolling; search +
  Enter picks and checks; a refused token shows its error under the button; typing a token clears
  the pick; the GitLab project appears only after switching to GitLab.

Not verified: real tokens against GitHub, GitLab or Bitbucket (the preview has no signed-in user),
the light theme, and the English layout.

## Documentation impact

`kermanych/README.md` → «The project wizard», step 1.
