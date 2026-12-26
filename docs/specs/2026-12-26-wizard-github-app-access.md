# The wizard says why GitHub refuses a repository to a signed-in account

## Goal

The developer @Rlr0052 signed in to GitHub in the project wizard, but the clone of
`faynosoftua/fs-admin` failed: «Write access to repository not granted», 403. The wizard blamed a
token he had never entered. Say what is wrong, who can fix it, and offer a way that works.

## Context

- The clone used the connected account: the screenshot has no «Зберігаємо токен у .env» stage, which
  the wizard shows whenever a token is typed.
- The account's token comes from the GitHub App «Kermanych Git» and reaches only repositories the
  App is installed on (`2026-12-22-git-account-sign-in.md`, decision 12). `faynosoftua` is a
  personal account (`GET /users/faynosoftua` → `type: User`), so only its owner can install the App.
- That the App is missing there, or installed without `fs-admin`, is inferred from the 403: the
  installation list of another account is not readable from here.
- The advised fallback was a dead end too. The token hint asks for a fine-grained token, and GitHub
  does not support those «where the user is an outside or repository collaborator»
  (<https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens>).
- «Повернутися до токена» led to a step where the connected account hides the token field.

## Decisions

- The explanation shows when an https github.com repository is read with the account and git's
  output has a 403 or «Repository not found». `Authentication failed` (a revoked token) is left
  out: installing the App would not help there.
- The text says «most likely»: the same 403 can mean the person has no access to the repository.
- The link can be copied as well as opened, because the person who sees it is often not the owner.
- Rejected: asking GitHub before the clone whether the App reaches the repository. It is one more
  request on every connect, and git's refusal already answers.

## Changes

- `apps/ui/src/components/onboarding/GitAppNoAccess.vue` (new): the explanation, the install link
  and «Копіювати посилання».
- `ProjectWizard.vue`: shows it for a refused clone (step 4) and a refused URL check (step 2, create
  mode). Step 4 offers «Спробувати ще раз» and «Вставити токен», which opens the token field. Any
  other refusal of an account names the account instead of a token.
- The GitHub token hint names the classic token with scope `repo` for a collaborator on someone
  else's personal account. Texts in `uk` and `en`.

## Verification

- `apps/ui`: `vue-tsc --noEmit`; the four `i18n-*` specs, 40 passed.
- Browser, preview mode, with an invented account and github.com redirected to a local server that
  answers the same 403: the explanation on step 4 and on step 2, «Спробувати ще раз» repeats the
  clone, «Вставити токен» opens the field. With the redirect off, github.com itself refused the
  invented token (`Authentication failed`) and step 2 showed git's message without the explanation.
- On the developer's machine (reported by the operator): after he was advised to use a classic token
  with scope `repo`, connecting with a token worked.
- Not verified: a real clone after the App is installed on `faynosoftua`; «Копіювати посилання»; the sentence for other refusals on step 4; the English texts on screen.

## Documentation impact

`README.md`: «The project wizard» (steps 1 and 4) and «Git accounts».
`2026-12-22-git-account-sign-in.md`, decision 19.
