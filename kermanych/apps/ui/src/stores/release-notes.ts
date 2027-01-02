// apps/ui/src/stores/release-notes.ts
// The workspace's release notes. Keyed by WORKSPACE for the reason stores/risks.ts is: the
// section is a screen you open for one workspace, and a shared list would flash the
// previous workspace's notes for the length of a fetch every time the sidebar moved.
//
// Generation IS here, and deliberately so: the local api writes the document
// (api.generateReleaseNotes — git history and a one-shot omp child live behind that call),
// this store hands the result to `create` below, which stores it in
// `workspace_release_notes` under the operator's own JWT. A run legitimately takes tens of
// seconds, so holding its promise in the screen that started it meant the operator had to
// sit in front of a modal to keep a document that needed nothing from them — one unmount
// and the note was gone. A store outlives the route: the placeholder row, the elapsed
// clock and the cloud write are all read off `jobs` below, and the toast at the end finds
// the operator wherever they walked to.
//
// Two callers START a generation and neither owns it: the section screen's form, and the
// management assistant's `release.notes` action (./management-chat.ts) for an operator who
// typed the request into the chat field instead of opening that form. Both hand `generate`
// one job and walk away, which is what makes «все, що згенеровано, зберігається у
// воркспейсі» true however it was asked for.
//
// Every cloud read and write still goes through the same client, so what a member can read
// or edit is decided by RLS, never by this code.
//
// Deliberately no Realtime channel (`workspace_release_notes` is not in the
// supabase_realtime publication): a note is generated a handful of times per release cycle
// by people who are looking at the screen, and the screen refetches on open.
import { defineStore } from 'pinia';
import { ref, watch } from 'vue';
import type {
  WorkspaceReleaseNote,
  WorkspaceReleaseNoteInsert,
  WorkspaceReleaseNotePatch,
} from '@kermanych/cloud';
import {
  createWorkspaceReleaseNote as cloudCreateNote,
  listWorkspaceReleaseNotes as cloudListNotes,
  patchWorkspaceReleaseNote as cloudPatchNote,
} from '@kermanych/cloud';
import type { ReleaseGrouping } from '@kermanych/core';
import { useAuth } from './auth';
import { useOrchestrator } from './orchestrator';
import { api } from '../lib/api';
import { IS_PREVIEW } from '../lib/preview';
import { globalTr } from '../boot/i18n';

// One project of a job: the id the api resolves, the name the row and the stored note show,
// and the branch read for it.
export type ReleaseJobSource = {
  projectId: string;
  projectName: string;
  branch: string;
};

// One generation in flight, or one that failed and still owes the operator a reason. Held
// as plain data rather than a promise because the screen renders it: a row in the history
// that says which projects, which branches, which period and how long it has been running.
export type ReleaseNotesJob = {
  id: string;
  workspaceId: string;
  workspaceName: string;
  // One or more projects, each with its own branch, in the order the note writes its
  // sections. The form sends as many as were ticked; the chat sends one.
  sources: ReleaseJobSource[];
  rangeFrom: string;
  rangeTo: string;
  // `topic` — the original by-meaning note; `person` — one section per commit author.
  groupBy: ReleaseGrouping;
  // `person` only: the commit authors the report is restricted to. Absent is the whole team.
  authors?: string[];
  startedAt: number;
  // A failed run KEEPS its row with the reason attached. The toast that announced the
  // failure is gone four seconds later, and the person it was meant for was on another
  // screen — the row is what is still there when they come back.
  error: string | null;
};

export const useReleaseNotes = defineStore('release-notes', () => {
  const auth = useAuth();
  const local = useOrchestrator();

  const byWorkspace = ref<Record<string, WorkspaceReleaseNote[]>>({});
  // In-flight and failed generations, flat and unkeyed: there is normally one, and the
  // screen filters by workspace anyway.
  const jobs = ref<ReleaseNotesJob[]>([]);
  const loading = ref(false);
  // Inline on the screen, never a toast: an unreachable Supabase must not greet someone
  // who opened the section only to read it (same call as stores/risks.ts).
  const loadError = ref<string | null>(null);

  // The notes and the generations belong to the account that read or started them: a sign-out or
  // another user drops both, a refreshed token of the same user does not. A generation already with
  // the api finishes there; its document is dropped here (docs/specs/2027-01-02-isolate-account-data-on-switch.md).
  let account = 0;
  watch(
    () => auth.user?.id,
    () => {
      account++;
      byWorkspace.value = {};
      jobs.value = [];
      loading.value = false;
      loadError.value = null;
    },
    { flush: 'sync' },
  );

  // For work that awaits: taken when it starts, false once the account that started it is gone.
  function forAccount(): () => boolean {
    const mine = account;
    return () => mine === account;
  }

  // Replace-or-append keyed by id, re-sorted the way the cloud returns a fresh page
  // (newest first), so an edited note does not jump to the top as if it were regenerated.
  function upsert(workspaceId: string, note: WorkspaceReleaseNote): void {
    const rows = (byWorkspace.value[workspaceId] ?? []).filter((n) => n.id !== note.id);
    rows.push(note);
    rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    byWorkspace.value = { ...byWorkspace.value, [workspaceId]: rows };
  }

  async function load(workspaceId: string): Promise<void> {
    await auth.ready;
    if (!workspaceId) return;
    // A preview signs in against a cloudless api (lib/preview.ts): there is no Supabase
    // project behind it, so there is no history to read — an empty one, settled, so the
    // screen shows its empty state instead of a skeleton that never resolves.
    if (IS_PREVIEW || !auth.user) {
      if (!byWorkspace.value[workspaceId]) byWorkspace.value = { ...byWorkspace.value, [workspaceId]: [] };
      return;
    }
    const current = forAccount();
    loading.value = true;
    loadError.value = null;
    try {
      const notes = await cloudListNotes(auth.client, workspaceId);
      if (current()) byWorkspace.value = { ...byWorkspace.value, [workspaceId]: notes };
    } catch (e) {
      if (current()) loadError.value = e instanceof Error ? e.message : String(e);
    } finally {
      if (current()) loading.value = false;
    }
  }

  // Private: the note that reaches the workspace is always the one `generate` below just
  // wrote, so there is no second caller to hand a failure to. It still THROWS rather than
  // reporting — `generate` turns the throw into the failed row, which is the only place
  // this failure can be read.
  async function create(
    workspaceId: string,
    input: Omit<WorkspaceReleaseNoteInsert, 'workspaceId'>,
  ): Promise<WorkspaceReleaseNote> {
    if (!auth.user) throw new Error(globalTr.t('common.notify.signInFirst'));
    const current = forAccount();
    const created = await cloudCreateNote(auth.client, { workspaceId, ...input });
    if (current()) upsert(workspaceId, created);
    return created;
  }

  async function save(
    workspaceId: string,
    id: string,
    patch: WorkspaceReleaseNotePatch,
  ): Promise<WorkspaceReleaseNote> {
    const current = forAccount();
    const saved = await cloudPatchNote(auth.client, id, patch);
    if (current()) upsert(workspaceId, saved);
    return saved;
  }

  // ── Generation ──────────────────────────────────────────────────────────────
  // Two awaits, one job: write the document on this machine, then land it in the
  // workspace. The second is not optional — a note that exists only in this browser is not
  // a release note anybody else can read — so a refused cloud write fails the whole job and
  // says so, rather than dropping a document that cost a model turn in silence.
  //
  // Takes an id and reads the row back from `jobs`, so a first run and a retry are the same
  // code path and a retried row keeps its place in the list.
  async function run(id: string): Promise<void> {
    const job = jobs.value.find((j) => j.id === id);
    if (!job) return;
    const current = forAccount();
    try {
      const reply = await api.generateReleaseNotes({
        sources: job.sources.map((s) => ({ projectId: s.projectId, branch: s.branch })),
        workspaceName: job.workspaceName,
        rangeFrom: job.rangeFrom,
        rangeTo: job.rangeTo,
        groupBy: job.groupBy,
        ...(job.authors ? { authors: job.authors } : {}),
      });
      // `create` writes under whoever is signed in now: a document of an account that left is not
      // stored, and nobody is told about it.
      if (!current() || !jobs.value.some((j) => j.id === id)) return;
      await create(job.workspaceId, {
        sources: job.sources,
        rangeFrom: job.rangeFrom,
        rangeTo: job.rangeTo,
        title: reply.title,
        bodyMd: reply.markdown,
      });
      if (!current()) return;
      jobs.value = jobs.value.filter((j) => j.id !== id);
      // The note is NOT opened for them: the operator walked away on purpose, and a modal
      // that mounts itself over whatever they are doing now is the interruption this whole
      // change removed. The toast says where to find it.
      local.notify(globalTr.t('management.releases.notifyReady', { title: reply.title, count: reply.commitCount }));
    } catch (e) {
      if (!current()) return;
      const message = e instanceof Error ? e.message : String(e);
      jobs.value = jobs.value.map((j) => (j.id === id ? { ...j, error: message } : j));
      local.notify(globalTr.t('management.releases.notifyFailed', { error: message }), 'error');
    }
  }

  async function generate(input: Omit<ReleaseNotesJob, 'id' | 'startedAt' | 'error'>): Promise<void> {
    // The form closes on submit now, so «did that go through?» is otherwise answered by
    // opening it again and pressing the button — which would spend a second model turn on
    // a document already being written. Identical asks collapse onto the running job.
    const already = jobs.value.some(
      (j) =>
        !j.error &&
        j.workspaceId === input.workspaceId &&
        // The same projects on the same branches in the same order — the same document.
        // Order counts: it is the order of the note's sections.
        j.sources.length === input.sources.length &&
        j.sources.every((s, i) => s.projectId === input.sources[i]?.projectId && s.branch === input.sources[i]?.branch) &&
        j.rangeFrom === input.rangeFrom &&
        j.rangeTo === input.rangeTo &&
        j.groupBy === input.groupBy &&
        // The same people, in any order — the note's sections follow commit counts, not the pick.
        (j.authors ?? []).length === (input.authors ?? []).length &&
        (j.authors ?? []).every((a) => input.authors?.includes(a)),
    );
    if (already) return;

    const job: ReleaseNotesJob = {
      ...input,
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      startedAt: Date.now(),
      error: null,
    };
    jobs.value = [...jobs.value, job];
    await run(job.id);
  }

  // Re-run a failed job with the same parameters — the form is closed and its fields are in
  // the row, so retyping them would be the only alternative. The clock restarts because the
  // wait restarts; the row does not move, because it is the same row.
  async function retry(id: string): Promise<void> {
    const job = jobs.value.find((j) => j.id === id);
    if (!job?.error) return;
    jobs.value = jobs.value.map((j) =>
      j.id === id ? { ...j, error: null, startedAt: Date.now() } : j,
    );
    await run(id);
  }

  function dismissJob(id: string): void {
    jobs.value = jobs.value.filter((j) => j.id !== id);
  }

  return { byWorkspace, jobs, loading, loadError, load, save, generate, retry, dismissJob };
});
