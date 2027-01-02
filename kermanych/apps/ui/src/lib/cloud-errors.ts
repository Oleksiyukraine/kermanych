// apps/ui/src/lib/cloud-errors.ts
// Supabase/PostgREST refusals, in Ukrainian.
//
// Every owner-only policy in this schema refuses a write by matching zero rows
// rather than by raising, and the cloud client throws `new Error(error.message)`
// and drops `error.code` — so the TEXT is all a caller gets. That makes these
// patterns load-bearing, and it is why they live in one module: the sidebar's
// drag-to-move (layouts/MainLayout.vue) and the settings screen's saves
// (pages/SettingsPage.vue) map the same refusals, and two copies of a
// version-dependent regex is how one of them silently stops matching.

// The refusal text lives in the catalog (`errors.*`); this module keeps the load-bearing
// substring→key mapping and resolves each key through the global i18n adapter, exactly the way
// api.ts localizes a server code. These run outside a component, so they use `globalTr`, not
// `useI18n()`; the raw server sentence stays the fallback whenever a match is not one of ours.
import { globalTr } from '../boot/i18n';

/**
 * «Zero rows through .single()», in BOTH of its spellings. PostgREST ≤11 said
 * «JSON object requested, multiple (or no) rows returned»; this server says
 * «Cannot coerce the result to a single JSON object» — AgentsPage.vue records
 * that first-hand, and packages/cloud/test/rls.spec.ts asserts the CODE
 * precisely because the message is version-dependent. Testing one spelling
 * leaves the branch dead against the other server and puts raw English in a
 * Ukrainian pane, so this MUST keep both.
 */
export const NO_ROWS = /rows returned|coerce the result/;

/**
 * The two refusals projects_guard_managers() raises
 * (20270102090000_project_launch_fields_managers.sql). Both carry 42501, but
 * the client drops the code, so the sentence is what tells them apart.
 */
const MOVE_IN_REFUSAL = 'project_move_in_managers_only';
const LAUNCH_FIELDS_REFUSAL = 'project_launch_fields_managers_only';

/**
 * A refused MOVE has three shapes. The trigger refuses a DESTINATION the user
 * does not manage (MOVE_IN_REFUSAL) and runs before the policy; a cloud without
 * it refuses only a destination the user does not belong to, through
 * projects_update_member's WITH CHECK (`new row violates row-level security
 * policy`). A SOURCE they cannot see fails USING, matches zero rows, and
 * surfaces through .single() as PGRST116 — i.e. as NO_ROWS above. To the
 * operator the last two are the same sentence.
 */
export function isMoveRefusal(raw: string): boolean {
  return raw.includes(MOVE_IN_REFUSAL) || /42501|row-level security/.test(raw) || NO_ROWS.test(raw);
}

/** `raw` is what isMoveRefusal() matched. */
export function moveRefusalText(raw: string): string {
  return globalTr.t(raw.includes(MOVE_IN_REFUSAL) ? 'errors.move_in_refusal' : 'errors.move_refusal');
}

/**
 * A write of the base branch, the conventions or the git remote by someone who
 * is neither the workspace's owner nor a manager. The screens lock the fields
 * for them, so this is reached when the role changed after the screen read it.
 * `undefined` means «not this refusal».
 */
export function launchFieldsRefusalText(raw: string): string | undefined {
  return raw.includes(LAUNCH_FIELDS_REFUSAL) ? globalTr.t('errors.launch_fields_refusal') : undefined;
}

/**
 * tasks_guard()'s two ASSIGNMENT refusals
 * (20260830090000_tasks_assignment.sql:45,81), in Ukrainian.
 *
 * Both sentences reach the UI through more than one door: the local API
 * re-raises `task assigned to someone else` from POST /sessions/from-task, and
 * the guard itself raises either one at a board assign or at a create carrying
 * an assignee who is not in the project's workspace. One copy here for the same
 * reason as everything else in this module — two copies of a refusal text is how
 * one of them silently stops matching the sentence Postgres actually sends.
 */
export const ASSIGNMENT_REFUSALS: Record<string, string> = {
  'task assigned to someone else': 'errors.assign_other',
  'assignee is not a workspace member': 'errors.assign_not_member',
};

/**
 * The same two refusals as a WRITE delivers them: Postgres raises the sentence
 * and the cloud client rethrows `error.message`. Matched by SUBSTRING rather
 * than by key, for the same reason stores/board.ts's forceStop branch matches
 * `only the assignee can change status` that way — what the caller receives is
 * the guard's sentence inside whatever the server wrapped it in, and an exact
 * lookup that stops matching fails silently, in English, in a Ukrainian pane.
 * `undefined` means «not one of ours», i.e. show the raw text.
 */
export function assignmentRefusalText(raw: string): string | undefined {
  const key = Object.entries(ASSIGNMENT_REFUSALS).find(([refusal]) => raw.includes(refusal))?.[1];
  return key ? globalTr.t(key) : undefined;
}

/**
 * The refusals a workspace MEMBERSHIP write really produces. The first two come
 * from inviteMember / the cloud client, the third from
 * invite_workspace_member's own owner check. Removal needs no branch: a DELETE
 * the policy refuses matches zero rows WITHOUT an error, which the caller
 * catches by re-reading instead.
 */
export function memberErrorText(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  if (raw.includes('no Kermanych account for')) return globalTr.t('errors.member_no_account');
  if (raw.includes('not a valid email address')) return globalTr.t('errors.member_bad_email');
  if (raw.includes('only the workspace owner can invite')) return globalTr.t('errors.member_not_owner_invite');
  if (raw.includes('only the workspace owner can change roles')) return globalTr.t('errors.member_not_owner_roles');
  return raw;
}

/**
 * A read that never reached the cloud: no network, the laptop just woke, the host is down. The
 * cloud client turns the browser's fetch failure into the message `TypeError: Failed to fetch`
 * (Chromium, so Electron), `NetworkError when attempting to fetch resource` (Firefox) or
 * `Load failed` (Safari) — English and meaningless to the operator, so it gets one sentence of
 * ours. Any other failure is the server's own words.
 */
const NETWORK_FAILURE = /Failed to fetch|NetworkError when attempting to fetch|Load failed/;

export function cloudReadErrorText(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  return NETWORK_FAILURE.test(raw) ? globalTr.t('errors.cloud_unreachable') : raw;
}
