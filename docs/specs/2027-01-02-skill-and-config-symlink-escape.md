# A repository's skills and `.kermanych` files: a symlink does not carry another file into a prompt

- **Date:** 2027-01-02
- **Branch:** `feature/skill-config-symlink-escape`
- **Origin:** delegated by the session «Зроби загальний аналіз функціоналу.»; finding
  `e5c5acdf-0c36-485a-a3ac-66a2ed352b91`. Fourth of a family, after
  [documentation reads](./2026-12-31-docs-symlink-escape.md),
  [a session's document](./2026-12-31-session-doc-symlink-escape.md) and
  [a design's screenshots](./2027-01-02-design-screens-symlink-escape.md).

## Goal

Kermanych itself puts the text of some repository files into an agent's prompt. A committed
`.claude/skills/task-spec/SKILL.md -> ../../../../outside.txt` must not send a file from outside the
repository to the model provider, and the operator must see why the skill was not added.

## Context

- `repoSkillNames` finds a repository's skills with `stat`, which follows a link of the skill folder and
  of `SKILL.md`. `assignedForNames` read the file found and put its text into `block`.
- `readProjectSetupFiles` read `.kermanych/worktree.json` and `preview.json` for the opening prompt of the
  project's setup card.
- Not named by the task: the **error** of an invalid `worktree.json` or `preview.json` also goes into
  prompts («Налаштувати» → «У цій сесії», «Доручити агенту», the paragraph about a failed setup), and
  `JSON.parse` quotes the text it cannot read. A link to a file with `OUTSIDE_SECRET=1` gave
  `not valid JSON: Unexpected token 'O', "OUTSIDE_SECRET=1" is not valid JSON`.
- `missing` reached the operator only through a trigger's notice and «Розклад». For a skill assigned to an
  agent, or added by Kermanych (`task-spec`, `deep-analysis`…), callers took `block` and dropped it.

## Decisions

1. **The limit is the checkout the file was found in:** the session's directory, or each of
   `scope.repoDirs`, by real path. A link from one repository of a session into another is outside, and so
   is a link from a worktree to the project's main checkout.
2. **A link that stays in the checkout is read,** whether the skill folder or `SKILL.md` is the link.
3. **A skill that leads outside keeps its name.** It still hides the library's skill of that name; its text
   is not read and the name goes to `missing`. Checked with omp 19.9.2 (`get_state` of `omp --mode rpc`)
   and Claude Code (the `initialize` answer): both list a skill whose `SKILL.md`, or whose folder, is a
   link out of the repository, so a library text beside it would be a second skill of one name.
4. **`missing` keeps all the names, `outside` says which of them lead out.** It is absent when there are none.
5. **The reason is shown where a missing skill already is:** the session's log (`skill_outside_repo`), a
   «Розклад» task's refusal and run (`schedule_skill_outside`, `skill_outside`), and the settings (the skill
   sequence of a trigger, and «Навички»). The log notice also covers agents' assigned skills and the ones
   Kermanych adds, where nothing was said before. «Агенти» is a workspace page with no checkout, so it
   cannot show it.
6. **The two `.kermanych` files that lead outside are absent** for the setup card's prompt.
7. **The error of an invalid file that leads outside is a fixed sentence,** set where the file is read, so
   every prompt and screen gets it. What runs does not change: a valid file is valid, an invalid one invalid.
8. **Running the commands of such a file is not changed here.** `readWorktreeConfig` and the preview's
   `readConfig` do follow a link out of the repository and its commands run; reported as finding
   `6360d070-4315-4f21-a4d6-d1294fc95c85`. The command of a failed setup is named in the agent's prompt, so
   that value of an outside file still gets there.

Known limits:

- The harness follows the link itself: it puts the skill's name and description into the system prompt and
  reads the text when the agent takes the skill. Kermanych does not control that.
- A link to `.env` inside the checkout is a link inside the repository, so its text is read. Reported as
  finding `538c5eaa-4f37-482c-97bf-416dd4cdb15f`.
- A native session, and a dormant one that a Kermanych button wakes, have no open log when the prompt is
  built: there the reason is only in the api's console and the settings. The same holds for the rules of a
  trigger that omp matches (`materializeTriggers`).

## Where Kermanych itself reads a repository's file

Continues [the table of the third task](./2027-01-02-design-screens-symlink-escape.md#where-else-a-repository-files-content-goes);
its rows are not repeated. Built from every `readFile*`, `createReadStream` and git read in `apps/api/src`.

| Place | Where the content goes | Real path checked |
| --- | --- | --- |
| `skills.service.ts` `readRepoSkill` ← `assignedForNames`: assigned skills, skills Kermanych adds, triggers, «Розклад» | the prompt; a trigger's rule file | **yes, here** |
| `worktree-config.ts` `readProjectSetupFiles` ← `openingPrompt` | the setup card's prompt | **yes, here** |
| `worktree-config.ts` `readWorktreeConfig`: the error ← `configureWorktreeSetup`, `setupFailurePrompt` | the prompt, the log, the screen | **yes, here** (the error only) |
| `preview.service.ts` `readConfig`: the error ← `configurePreview`, a refused start | the prompt, the agent's tool answer, the screen | **yes, here** (the error only) |
| the same two: the commands | run on this machine; a failed `setup`'s command is named in the prompt | no: finding `6360d070` |
| `skill-files.ts` `skillFileDescription` ← `SkillsService.view` | the settings screen; the UI's chat takes only the names | no: does not leave the machine |
| `mcp-files.ts` `analyticsServersIn`, `McpService.rootServerNames` | the marketer's and the investigator's prompt | no: only server names of a valid MCP config, which the harness loads from the same file |
| `carry-files.ts` `copyCarryFiles` | a copy in the worktree | no: put into no prompt |
| `session-secrets.ts` `carriedSecrets`, `preview-dotenv.ts` | omp's list of values to hide; the environment of processes | no: put into no prompt |
| `worktree.service.ts:1131`, a delegated document against the file already there | nowhere: only «same» or «differs» | no: does not carry it out |
| `triage-tools.ts` `git cat-file blob` | a check of a finding's evidence | git gives a link's own text |
| `AGENTS.md`, `CLAUDE.md`, pull request templates, `CONTRIBUTING` | — | the api does not read them; the harness or the agent does |

`repoSkillNames` itself is unchanged, so `advice.service.ts` and `skill-improvement.service.ts`, which need
only the names, behave as before.

## Changes

- `apps/api/src/worktree/real-path.ts`: new, `realPathInside`, `isInsideSync`, `OUTSIDE_CONFIG_ERROR`.
- `apps/api/src/skills/skills.service.ts`: `scopeRepoSkills` keeps each file's checkout; `readRepoSkill`
  checks it; `AssignedSkills.outside`; `view` marks such a skill.
- `apps/api/src/worktree/worktree-config.ts`, `preview/preview.service.ts`: the reads and the errors above.
- `apps/api/src/supervisor/supervisor.service.ts`: `noteOutsideSkills`; `skillsBlock` replaces eight copies
  of the same `try`/`catch` around `assignedForNames`.
- `apps/api/src/schedules/schedule.service.ts`: `undelivered` tells an unknown skill from an outside one.
- `packages/core`: `RepoSkill.outside`, the run reason `skill_outside`, the codes `skill_outside_repo` and
  `schedule_skill_outside`. UI: both catalogues, `SkillSequence.vue`, `SkillsLibraryPanel.vue`.

## Verification

- `apps/api/test/skill-config-symlink.spec.ts` (8 tests), a real git repository: `SKILL.md`, the skill
  folder and the whole skills folder as links outside; links inside, also with the checkout itself reached
  by a link; two repositories; the settings' mark; both `.kermanych` files as links outside, as ordinary
  files, and `worktree.json` as a link inside; the errors. With the check taken out, 6 of the 8 fail; the
  other two cover what must keep working.
- `schedules.spec.ts`, `supervisor.triggers.spec.ts`, `project-worktree-setup.spec.ts`: the refusal and the
  failed run, the notice from a trigger, from an agent's assigned skills and from a launch.
- The whole api suite, `vitest run --maxWorkers=4`: 2436 tests passed, 4 skipped. Two more tests were added
  after it; their files were run again and pass. Core `i18n-codes` (5) and eight UI files (i18n,
  assignments, triggers, schedules, notifications; 108) pass.
- Typecheck of `api` and `ui`: clean.
- A throwaway test mounted the real `SkillSequence.vue` and `SkillsLibraryPanel.vue` in happy-dom with both
  catalogues: the line stands beside the outside skills and not beside an ordinary one.

Not verified: the screens in a browser (they read the cloud, so they need a signed-in user), a real request
to a model, Codex's own discovery of linked skills, and Windows. The check and the read are two steps; the
read opens the real path that was checked, so only a file replaced at that path in between is followed.

## Documentation impact

`kermanych/README.md`: «Skills» and «Worktree setup» say what happens to a link out of the repository.
`docs/specs/2027-01-02-design-screens-symlink-escape.md`: the two rows of its table this task closes.
