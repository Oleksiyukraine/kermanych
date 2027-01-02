// apps/ui/src/lib/settings.ts
// The settings registry and its pure logic.
//
// ONE table (`SETTINGS_CATEGORIES`) drives the category rail, the pane heading and the
// section's address (the URL segment of the app screen, the modal's section). Adding a
// category is one row here; the `v-if` for it in its panel is the only other edit.
// This mirrors lib/management.ts, which does the same for the Менеджмент tab.
//
// The three scopes are NOT cosmetic. They are the three places settings actually
// live in this product: team membership hangs off the WORKSPACE (one invitation opens
// every project in the group — see the workspaces migration), so listing «Учасники»
// under a project would name the wrong owner of that data. They never share a surface:
// the app's settings are a screen (pages/SettingsPage.vue, the header gear), a project's
// and a workspace's open in a modal from their sidebar row
// (components/settings/SettingsDialog.vue, docs/specs/2026-12-27-settings-scopes-modal.md).
//
// Everything registered below is backed by real data. Most rows carry a read and a
// write; «Гарячі клавіші» is a reference pane over something the application hard-codes,
// and says so in the pane itself. «ШІ-команда» used to be three
// rows here; it is its own top-nav screen now (lib/ai-team.ts, pages/AiTeamPage.vue), so
// nothing about agents, triggers or the skill library is registered below any more — the
// pure merge those panels still share lives on in this file. Nothing here is a
// placeholder: harness paths, provider API keys for the agents, spend caps, a context-warning
// threshold and remappable keys have no storage, no endpoint and no column anywhere in the repo,
// so they get no panel. The parallel agent limit does: it is part of «Ресурси машини», stored
// per machine by the api (`/machine/resources`); so does the voice conversation's OpenAI key
// («Голос», stored per machine by the api, `/voice/key`).

import { EXPLORATORY_TESTER_AGENT_ID, INVESTIGATOR_AGENT_ID, MARKETER_AGENT_ID, MINION_AGENT_ID, PLATFORMS, PORT_GUIDE_AGENT_ID, SCENARIO_TESTER_AGENT_ID, SYNERGY_AGENT_ID, SYNERGY_IMPLEMENT_AGENT_ID, TESTER_AGENT_ID, type AgentDef, type EnvEntry, type MachineResources, type Platform, type RepoSkill, type ResourceLimits, type ResourcesUpdate, type SkillView } from '@kermanych/core';
import type { AiAgentSkill, TriggerSource } from '@kermanych/cloud';

export type SettingsScope = 'project' | 'workspace' | 'app';
/** The scopes that open in the modal. */
export type SettingsDialogScope = Exclude<SettingsScope, 'app'>;

export interface SettingsCategory {
  /** The section's address (for the app scope, the URL segment under /settings) AND the rail's nav value. */
  key: string;
  scope: SettingsScope;
  /** Irreversible actions. Renders in the danger colour, sorts last. */
  danger?: boolean;
}

// The rail label, its second line and the pane subtitle are NOT stored here: the
// registry is pure structure, and every visible string is a key derived from `key`
// (`settings.categories.<key>.{label,sub,blurb}`) resolved at the callsite via t().

export const SETTINGS_CATEGORIES: readonly SettingsCategory[] = [
  { key: 'project-basics', scope: 'project' },
  { key: 'project-git', scope: 'project' },
  { key: 'project-files', scope: 'project' },
  { key: 'project-defaults', scope: 'project' },
  { key: 'project-env', scope: 'project' },
  { key: 'project-danger', scope: 'project', danger: true },
  { key: 'workspace-basics', scope: 'workspace' },
  { key: 'workspace-members', scope: 'workspace' },
  { key: 'workspace-danger', scope: 'workspace', danger: true },
  { key: 'app-general', scope: 'app' },
  { key: 'app-notifications', scope: 'app' },
  // «Пульт» right after «Сповіщення» (docs/specs/2026-11-24-mobile-remote-control.md, decision 7).
  { key: 'app-remote', scope: 'app' },
  { key: 'app-keymap', scope: 'app' },
  { key: 'app-runtime', scope: 'app' },
  { key: 'app-voice', scope: 'app' },
  { key: 'app-resources', scope: 'app' },
  { key: 'app-account', scope: 'app' },
  // «Git-акаунти» right after «Акаунт» (docs/specs/2026-12-22-git-account-sign-in.md, decision 11).
  { key: 'app-git', scope: 'app' },
];

export function settingsCategories(scope: SettingsScope): readonly SettingsCategory[] {
  return SETTINGS_CATEGORIES.filter((c) => c.scope === scope);
}

/**
 * The category a key names WITHIN a scope, or the scope's first. A stale bookmark, a typo and
 * another scope's key (an old `/settings/project-git`) are the same case: land on something
 * rather than render an empty pane.
 */
export function settingsSection(scope: SettingsScope, key: unknown): SettingsCategory {
  const own = settingsCategories(scope);
  // Every scope has rows, so the non-null assertion cannot be wrong without the table itself
  // being broken.
  return own.find((c) => c.key === key) ?? own[0]!;
}

/**
 * The project platform picker's choices, shared by the «Новий проєкт» modal and the project's
 * settings → «Основне» (docs/specs/2026-11-03-session-browser-preview.md, decision 9). `''` is
 * «Не визначено» (NULL in the cloud), listed last and the default for a new project.
 */
export const PLATFORM_CHOICES: readonly { value: Platform | ''; labelKey: string }[] = [
  ...PLATFORMS.map((p) => ({ value: p, labelKey: `settings.project.platformChoice.${p}` })),
  { value: '', labelKey: 'settings.project.platformChoice.none' },
];

/**
 * One row of the assignment board: an agent, what this project gave it, and what that
 * costs. `skills` is display data only — the merge below is the sole producer, and the
 * panel adds nothing to it.
 *
 * `bytes` is a LOWER BOUND whenever `unmeasured` is non-empty: those names are delivered
 * from a file in the repository, whose size this process cannot see.
 */
export interface AssignmentRow {
  agent: AgentDef;
  skills: AssignedSkill[];
  bytes: number;
  unmeasured: string[];
}

/** One assigned skill as the board shows it. A `broken` entry carries nothing else. */
export interface AssignedSkill {
  name: string;
  source?: SkillView['source'];
  shadowedByRepo?: string;
  broken?: boolean;
}

/**
 * THE BOARD: a pure merge of four reads — the agent registry, the project's assignments,
 * the RESOLVED library view, and the names the bound repository itself defines.
 *
 * Only instruction-bearing agents get a row. An `automation` agent involves no model at
 * all, so there is no text for an assigned skill to be pasted into; offering the operator
 * a slot there would promise a delivery that cannot happen.
 *
 * BROKEN MEANS ABSENT FROM BOTH LISTS, never from `view` alone. The library and the
 * repository are different places, and the resolver reads either of them for an assigned
 * name (SkillsService.assignedForNames: `if (!hit && !repoPath) missing`). A name the
 * repository alone defines is therefore delivered in full on every launch — calling it
 * «немає навички» would tell the operator to remove a working assignment, and they would.
 * The reachable path is short: assign a repo-shadowed name, then delete its project row in
 * the library pane. The row leaves `view`; the repository still owns the name.
 *
 * A name in neither list is still `broken` rather than dropped: that row of
 * `project_agent_skills` is live, the launcher reports it as `missing`, and the board is
 * the only surface on which the operator can see it and take it off.
 *
 * `bodyBytes` is keyed by skill name because the byte cost is a property of the LIBRARY,
 * not of the assignment: the same skill on two agents is paid for twice, once per launch.
 */
export function assignmentRows(
  agents: readonly AgentDef[],
  assignments: readonly AiAgentSkill[],
  view: readonly SkillView[],
  bodyBytes: Readonly<Record<string, number>>,
  repo: Readonly<Record<string, RepoSkill>>,
): AssignmentRow[] {
  const byName = new Map(view.map((v) => [v.name, v]));
  return agents
    .filter((a) => a.instruction)
    .map((agent) => {
      // The operator's own order, with the name as the tiebreak — the exact comparator
      // SkillsService.assignedFor sorts by, so the board's order is the launch order.
      const mine = assignments
        .filter((r) => r.agentId === agent.id)
        .sort((a, b) => a.position - b.position || a.skillName.localeCompare(b.skillName));
      const unmeasured: string[] = [];
      let bytes = 0;
      const skills = mine.map<AssignedSkill>((r) => {
        const hit = byName.get(r.skillName);
        // `Object.hasOwn`, never a bare `repo[name]`: `repo` is a plain JSON-parsed object,
        // and `constructor` is a LEGAL skill name under SKILL_NAME_RE — lowercase, no
        // separators, so it passes both the pattern and the DB's identical check constraint.
        // It is creatable and assignable through the library pane, and inherited from
        // Object.prototype as a truthy value. A dangling assignment named `constructor` would
        // otherwise render as a live «перекрито репо» row with a stringified function for a
        // path — exactly the misinformation this condition exists to prevent. (`toString` and
        // `valueOf` carry capitals and so cannot be skill names at all; `constructor` is the
        // one member of the prototype that can.) The api-side mirror of this rule is safe for
        // free because it reads a Map (assignedForNames).
        const repoPath = Object.hasOwn(repo, r.skillName) ? repo[r.skillName]!.path : undefined;
        // A broken name contributes no bytes and counts as measured: there is no body to
        // pay for, so the total stays an honest figure rather than an open question.
        if (!hit && !repoPath) return { name: r.skillName, broken: true };
        if (Object.hasOwn(bodyBytes, r.skillName)) bytes += bodyBytes[r.skillName]!;
        else unmeasured.push(r.skillName);
        // Repository-only: there is no library entry to describe it, and `source` would be
        // a guess. The badge reads `shadowedByRepo` first, so the path alone is enough to
        // label it «перекрито репо» — which is exactly what it is.
        if (!hit) return { name: r.skillName, shadowedByRepo: repoPath! };
        return {
          name: hit.name,
          source: hit.source,
          // Spread rather than `shadowedByRepo: hit.shadowedByRepo`: an explicit
          // `undefined` would make the key present, and the broken row is compared as a
          // whole object.
          ...(hit.shadowedByRepo ? { shadowedByRepo: hit.shadowedByRepo } : {}),
        };
      });
      return { agent, skills, bytes, unmeasured };
    });
}

/**
 * WHAT A SKILL SEQUENCE CAN STILL ADD: the resolved library's names in its order, then the names
 * only the checkout defines, alphabetically (spec 2026-10-22-skill-import, decision 2). Both are
 * deliverable — `assignedForNames` reads the repository's file for the latter — and anything
 * else would reach the launcher as `missing`. A name already in the sequence is not offered.
 */
export function sequenceCandidates(
  view: readonly SkillView[],
  repo: Readonly<Record<string, RepoSkill>>,
  taken: readonly string[],
): { name: string; repoOnly: boolean }[] {
  const library = new Set(view.map((v) => v.name));
  const used = new Set(taken);
  const repoOnly = Object.keys(repo)
    .filter((name) => !library.has(name))
    .sort((a, b) => a.localeCompare(b));
  return [
    ...view.map((v) => ({ name: v.name, repoOnly: false })),
    ...repoOnly.map((name) => ({ name, repoOnly: true })),
  ].filter((c) => !used.has(c.name));
}

/**
 * WHERE AN ASSIGNED SKILL'S TEXT COMES FROM, as one badge.
 *
 * `shadowedByRepo` is checked BEFORE `source`, and that order is the whole point.
 * `SkillView.source` has no repository value (it is "default" or the owning scope), so the
 * endpoint reports a skill the repository provides as `source: 'project'` (SkillsService.view /
 * assignedForNames, `hit?.source ?? "project"`). Reading `source` first would tell the
 * operator the project owns a text the repository actually supplies — and the repository
 * always wins the name.
 */
export type AssignmentBadge = { kind: SkillView['source'] | 'repo' | 'broken' };

export function assignmentBadge(skill: AssignedSkill): AssignmentBadge {
  if (skill.broken) return { kind: 'broken' };
  if (skill.shadowedByRepo) return { kind: 'repo' };
  return { kind: skill.source ?? 'project' };
}

/**
 * WHEN AN AGENT'S ASSIGNED BLOCK IS BIG ENOUGH TO SAY SO. Assigned text is pasted into
 * the instruction and is therefore paid for on every one of that agent's turns, unlike a
 * library skill the agent may never take.
 *
 * 8 KiB is roughly two thousand tokens — enough to hold both harness skills
 * (`kermanych-session`, `kermanych-pull-request`) and a project skill or two without a word
 * of complaint, and past it the block is a material share of a short task's budget. It is a
 * warning and nothing else: no write is blocked, because the operator may well mean it.
 */
export const ASSIGNED_BYTES_WARN = 8 * 1024;

/**
 * THE FOUR THINGS A TRIGGER CAN WATCH, as the editor names them.
 *
 * `operator` is the odd one out and the labels say so: Kermanych matches it itself, before
 * the message is forwarded, while the other three become TTSR rule conditions inside the omp
 * child (SkillsService.renderRuleFile maps them to `[text]`, `[thinking]` and `[tool]`).
 * That split is not cosmetic — it decides which actions are available and who compiles the
 * pattern.
 */
export const TRIGGER_SOURCE_OPTIONS: readonly { value: TriggerSource; labelKey: string }[] = [
  { value: 'operator', labelKey: 'settings.logChannel.operator' },
  { value: 'assistant', labelKey: 'settings.logChannel.assistant' },
  { value: 'thinking', labelKey: 'settings.logChannel.thinking' },
  { value: 'tool', labelKey: 'settings.logChannel.tool' },
];

/**
 * A stored source as a label. Takes a bare `string`, not `TriggerSource`, on purpose: the
 * value comes from a database row, and a row predating the check constraint can carry a
 * source outside the union — the api's own tests keep one (`reasoning`). Such a row still has
 * to be visible and deletable from this pane, so it labels itself with the raw value rather
 * than rendering an empty cell.
 *
 * A `find` over four entries and not a lookup object: an object indexed by a DB string is the
 * exact shape that hands back `Object.prototype.constructor` for a row whose source is
 * `constructor`, and there is nothing here worth guarding with `Object.hasOwn` when the total
 * scan is the same four comparisons.
 */
export function triggerSourceLabelKey(source: string): string | undefined {
  return TRIGGER_SOURCE_OPTIONS.find((o) => o.value === source)?.labelKey;
}

/**
 * WHETHER A SOURCE'S TRIGGER BECOMES A RULE FILE — which is the same question as «does `mode` or
 * `repeat` mean anything for this row?».
 *
 * Both fields exist only in the TTSR front matter (`interruptMode`, `repeatMode` in
 * SkillsService.renderRuleFile). An `operator` trigger has no rule file at all: Kermanych matches
 * it in `sendMessage`, BEFORE the text is forwarded, so there is no turn in flight to abort, and
 * `matchOperatorTriggers` re-tests every message instead of counting firings. Showing the
 * hard-mode warning on such a draft would promise an abort the runtime cannot perform.
 *
 * A source OUTSIDE the union answers `false` too, and that is the accurate reading rather than a
 * convenience: `materializeTriggers` drops a row whose source TTSR has no scope for, so it gets
 * no rule file either and its mode is equally inert. Hence membership of the offered set, not
 * `source !== 'operator'`.
 */
export function triggerUsesRuleFile(source: string): boolean {
  return TRIGGER_SOURCE_OPTIONS.some((o) => o.value === source && o.value !== 'operator');
}

/**
 * WHICH ACTIONS A SOURCE CAN CARRY. A child cannot call back into Kermanych, so only a
 * trigger matched on the OPERATOR's message can run an agent; the DB carries the same rule as
 * a check constraint (`project_triggers_agent_action_is_operator`), and this is what stops the
 * editor from offering an unsavable choice.
 *
 * `prompt` is the action every source has: an instruction of the trigger's own plus an ordered
 * list of skills, in one body. It is one option rather than two because a trigger with only
 * skills and a trigger with only text are the same delivery with one half left empty.
 */
export function triggerActionOptions(source: TriggerSource): { value: 'prompt' | 'agent'; labelKey: string }[] {
  const prompt = { value: 'prompt' as const, labelKey: 'settings.sourceAction.prompt' };
  return source === 'operator'
    ? [prompt, { value: 'agent' as const, labelKey: 'settings.sourceAction.agent' }]
    : [prompt];
}

/**
 * THE AGENTS A TRIGGER CAN RUN, derived from the registry rather than listed.
 *
 * The filter is the presence of an `instruction`, which is exactly what separates the agents
 * SupervisorService.runTriggerAgent can start from `finish` and `summary`: those are
 * automations with no model and no session of their own, and naming one produces the error
 * notice «агента … не існує» and nothing else. Same filter as `assignmentRows`, and for the
 * same reason — a new agent must not be able to drift out of this list.
 *
 * «Посіпака» is an exception by id: it carries an instruction, but it runs a CARD, not a
 * message, and runTriggerAgent refuses it (docs/specs/2026-10-23-minion-auto-run.md, decision 11).
 * «Тестувальник» needs a doer session and a scope, which a
 * trigger does not give (docs/specs/2026-11-04-qa-tester-agent.md, decision 15).
 */
const NOT_TRIGGERABLE: readonly string[] = [
  MINION_AGENT_ID,
  // «Синергія» (docs/specs/2026-11-06-synergy.md) starts from its own page; its handoff from
  // «Імплементувати» only.
  SYNERGY_AGENT_ID,
  SYNERGY_IMPLEMENT_AGENT_ID,
  TESTER_AGENT_ID,
  // «Тестування за сценарієм» needs a scenario and a target, which the «Тестування» page gives
  // (docs/specs/2026-12-02-testing-scenarios.md).
  SCENARIO_TESTER_AGENT_ID,
  // «Дослідницьке тестування» needs a target, which «Дослідити застосунок» on the «Тестування»
  // page gives (docs/specs/2026-12-06-exploratory-testing.md).
  EXPLORATORY_TESTER_AGENT_ID,
  // «Маркетолог» is a card's mode (docs/specs/2026-12-02-marketer-agent.md): it needs a card.
  MARKETER_AGENT_ID,
  // «Розслідувач» is a card's mode behind its access gate (docs/specs/2026-12-14-investigation-card.md).
  INVESTIGATOR_AGENT_ID,
  // «Перенесення фічі» is a card's mode (docs/specs/2026-12-15-feature-port-guide.md): it needs a card.
  PORT_GUIDE_AGENT_ID,
];
export function triggerAgentOptions(agents: readonly AgentDef[]): { value: string; labelKey: string }[] {
  return agents.filter((a) => a.instruction && !NOT_TRIGGERABLE.includes(a.id)).map((a) => ({ value: a.id, labelKey: a.labelKey }));
}

/**
 * THE EDITOR'S TEST FIELD: does this pattern match this sample?
 *
 * A pattern that does not compile returns its error MESSAGE rather than `false`, and that is
 * the whole point of the field. At launch an unparseable pattern costs its own trigger
 * silently — Kermanych's operator loop `continue`s past it, and a TTSR rule that omp cannot
 * compile simply never fires — so the editor is the only place it can ever be seen. A miss
 * and a broken pattern must therefore never be the same answer: a miss invites widening the
 * pattern, a broken one means it can never match anything.
 *
 * `source` decides the flags because Kermanych's two matchers do not agree, and the field must
 * report the one that will actually run. An `operator` pattern is compiled with `i`
 * (SupervisorService.matchOperatorTriggers): it runs against prose a human typed, where the
 * capitalisation of a sentence is not a decision they made. The other three are written into a
 * rule file verbatim and compiled by omp, and Kermanych adds no flag — so neither does this.
 * A ternary and not a flags table: `source` is a database value, and a plain object indexed by
 * one is how a row named after an `Object.prototype` member gets a truthy answer it never
 * stored.
 */
export function triggerMatches(pattern: string, sample: string, source: TriggerSource = 'operator'): boolean | string {
  try {
    return new RegExp(pattern, source === 'operator' ? 'i' : '').test(sample);
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/**
 * WHICH KEYS OF A DRAFT DIFFER FROM ITS BASELINE. Drives both the «не збережено»
 * pill and the save bar's count, and it is what the save path consults to decide
 * whether a write is worth making at all.
 *
 * Arrays are compared by their JOINED contents, not by identity: `carryFiles` and
 * `docFolders` are rebuilt on every chip edit, so an identity check would report a change the
 * moment the operator opened the field. Everything else in a settings draft is a
 * string or a boolean, so `!==` is exact for it.
 */
export function changedFields<T extends object>(draft: T, base: T): (keyof T)[] {
  const out: (keyof T)[] = [];
  for (const key of Object.keys(draft) as (keyof T)[]) {
    const a = draft[key];
    const b = base[key];
    const same =
      Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((x, i) => x === b[i]) : a === b;
    if (!same) out.push(key);
  }
  return out;
}

/**
 * The project fields that decide what runs on a colleague's machine: only the workspace's owner or
 * a manager may change them (projects_guard_managers, 20270102090000).
 */
type LaunchFields = { gitRemoteUrl: string; defaultBranch: string; conventions: string };

/**
 * The launch fields a settings save sends: the edited ones only. The fields are locked for a
 * developer, so their save of another field carries none of the three and cannot be refused over a
 * difference in whitespace or a value a colleague has changed since.
 */
export function launchFieldsPatch(draft: LaunchFields, base: LaunchFields): Partial<LaunchFields> {
  return {
    ...(draft.gitRemoteUrl !== base.gitRemoteUrl ? { gitRemoteUrl: draft.gitRemoteUrl } : {}),
    ...(draft.defaultBranch !== base.defaultBranch ? { defaultBranch: draft.defaultBranch } : {}),
    ...(draft.conventions !== base.conventions ? { conventions: draft.conventions } : {}),
  };
}

/**
 * The «Ресурси машини» draft: the limits plus the «Застосовувати обмеження» switch, which is
 * the stored decision. Flat, so `changedFields` counts it like any other pane.
 */
export type ResourcesDraft = ResourceLimits & { applied: boolean };

/**
 * What the pane shows as saved. `fromProfile` is the consent popup's «Налаштувати»: the
 * detected profile with the switch on, offered as an unsaved draft over this saved state.
 */
export function resourcesDraft(r: MachineResources, fromProfile = false): ResourcesDraft {
  return fromProfile ? { ...r.profile, applied: true } : { ...r.effective, applied: r.decision === 'applied' };
}

/**
 * The save body. Only values that differ from the profile become overrides, so a later
 * hardware change (a new profile) still moves every value the operator never touched.
 */
export function resourcesUpdate(draft: ResourcesDraft, profile: ResourceLimits): ResourcesUpdate {
  const overrides: Partial<ResourceLimits> = {};
  for (const key of Object.keys(profile) as (keyof ResourceLimits)[]) {
    if (draft[key] !== profile[key]) (overrides as Record<string, unknown>)[key] = draft[key];
  }
  return {
    decision: draft.applied ? 'applied' : 'declined',
    overrides: Object.keys(overrides).length > 0 ? overrides : null,
  };
}

/**
 * A cap field that may be left empty (`ResourceLimits` `residentChildren`, `previewIdleMin`):
 * empty is `null` — no cap —, a number is clamped to 1..`max`, anything else is `undefined`,
 * not a value yet.
 */
export function parseOptionalLimit(text: string, max = 64): number | null | undefined {
  if (!text.trim()) return null;
  const n = Number.parseInt(text, 10);
  if (!Number.isFinite(n)) return undefined;
  return Math.min(max, Math.max(1, n));
}

/** A count field's text as a limit the api accepts (1..64), or null while it is not a number yet. */
export function parseLimitCount(text: string): number | null {
  const n = Number.parseInt(text, 10);
  if (!Number.isFinite(n)) return null;
  return Math.min(64, Math.max(1, n));
}

/**
 * One row of the env table. `required` mirrors membership of the CLOUD's
 * `projects.env_keys` — the names-only list the team shares — while `value` is
 * this machine's `.env` and never leaves it (Requirement 9).
 */
export interface EnvRow {
  key: string;
  value: string;
  required: boolean;
}

/**
 * The table the operator edits: the bound repo's `.env`, plus a valueless row
 * for every required key the file has no value for.
 *
 * Those placeholder rows are the whole reason this is a union rather than a map
 * over `entries`. The old modal reported a missing required key as a red sentence
 * under a checklist, which named the problem and offered nothing to do about it;
 * a row with the pill already lit and an empty value box is the same fact with
 * the fix attached. File order is preserved — it is the operator's own grouping —
 * and the additions land after it, in the cloud's order.
 */
export function buildEnvRows(entries: readonly EnvEntry[], requiredKeys: readonly string[]): EnvRow[] {
  const required = new Set(requiredKeys);
  const rows: EnvRow[] = entries.map((e) => ({ key: e.key, value: e.value, required: required.has(e.key) }));
  const present = new Set(entries.map((e) => e.key));
  for (const key of requiredKeys) {
    if (!present.has(key)) rows.push({ key, value: '', required: true });
  }
  return rows;
}

/** The required-key NAMES to store in the cloud, in table order and deduped. */
export function envRequiredKeys(rows: readonly EnvRow[]): string[] {
  const out: string[] = [];
  for (const r of rows) {
    const key = r.key.trim();
    if (r.required && key && !out.includes(key)) out.push(key);
  }
  return out;
}

/**
 * THE `envKeys` A PROJECT SAVE SHOULD SEND — or `null` for «say nothing about
 * them», which is not the same as «there are none».
 *
 * The required list lives in the env TABLE, and that table exists only after the
 * bound repo's `.env` has actually been read — a disk hit made for the env
 * section alone. In every other section the table is still empty, and an empty
 * table means NOT LOADED, not «no required keys». Deriving the patch from it
 * would erase the team's shared checklist as a side effect of renaming the
 * project, so `loaded` is what separates the two readings.
 *
 * A loaded table that matches the cloud also returns `null`: the field is sent
 * only when it changed, for the reason `workspaceId` is (see the save path).
 */
export function envKeysChange(
  loaded: boolean,
  rows: readonly EnvRow[],
  current: readonly string[],
): string[] | null {
  if (!loaded) return null;
  const next = envRequiredKeys(rows);
  return next.join('\n') === current.join('\n') ? null : next;
}

/**
 * The PUT /projects/:id/env payload for a table against the file it was built
 * from.
 *
 * A row whose value is empty AND whose key is not in the file is a declared
 * requirement, not a variable: writing `KEY=` would hand the agent an empty
 * string where it expects a secret, and the launch would fail further away from
 * the cause. It contributes to `envKeys` (above) and to nothing else.
 *
 * Clearing an EXISTING key's value still writes the empty string, because that
 * is an edit the operator made deliberately on a line they can see.
 */
export function envEdits(
  rows: readonly EnvRow[],
  entries: readonly EnvEntry[],
): { set: Record<string, string>; remove: string[] } {
  const inFile = new Set(entries.map((e) => e.key));
  const set: Record<string, string> = {};
  for (const r of rows) {
    const key = r.key.trim();
    if (!key) continue;
    if (r.value === '' && !inFile.has(key)) continue;
    set[key] = r.value;
  }
  const remove = entries.map((e) => e.key).filter((k) => !Object.hasOwn(set, k));
  return { set, remove };
}

/**
 * THE TABLE WITH ONE KEY SET — what a single-secret field (the GIT_TOKEN box in
 * «Git Налаштування») edits, since a token is a VALUE and every value in this
 * product lives in the bound repo's `.env`. One row of the same table
 * «Змінні середовища» draws, so there is no second store and no second save path.
 *
 * An empty value DROPS the row rather than storing `KEY=`: `envEdits` then lists
 * the key in `remove` and the line leaves the file, because a carried empty secret
 * fails further from the cause than a missing one. The exception is a row the cloud
 * DECLARED required — dropping that one would also drop the name from
 * `projects.env_keys`, which is shared config and nobody's idea of «clear my
 * token», so it keeps its row and empties in place.
 */
export function setEnvValue(rows: readonly EnvRow[], key: string, value: string): EnvRow[] {
  const i = rows.findIndex((r) => r.key === key);
  if (i < 0) return value ? [...rows, { key, value, required: false }] : [...rows];
  if (value || rows[i]!.required) return rows.map((r, j) => (j === i ? { ...r, value } : r));
  return rows.filter((_, j) => j !== i);
}

/**
 * «Пульт» → «Підключити телефон» (docs/specs/2026-11-24-mobile-remote-control.md → Pairing and
 * devices): what is left of a one-time code's life as `m:ss`, or `undefined` once it has run out
 * (the dialog then offers «Новий код» instead of a code that the api would refuse). Seconds are
 * rounded UP, so `0:00` never shows while the code still works, and an unreadable `expiresAt`
 * counts as expired rather than as forever.
 */
export function remotePairingLeft(expiresAt: string, now: number): string | undefined {
  const ms = Date.parse(expiresAt) - now;
  if (!(ms > 0)) return undefined;
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * What «Локальна тека цієї машини» knows about a project's folder. Before the first local snapshot
 * a missing path means «not read», never «not connected».
 */
export type FolderState = 'loading' | 'bound' | 'unbound';
export function folderState(snapshotReceived: boolean, boundPath: string): FolderState {
  if (!snapshotReceived) return 'loading';
  return boundPath ? 'bound' : 'unbound';
}
