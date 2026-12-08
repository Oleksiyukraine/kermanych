// The task editor every screen opens (docs/specs/2026-12-08-unified-task-form.md, decision 9):
// one instance in MainLayout, opened from «Агенти», «Дошка», a selection, a document, a
// prototype, a finding or a ЦТ slip without leaving the screen. A flow that puts its own block
// into the form (a test run's problems) mounts its own TaskEditor instead.
import { defineStore } from 'pinia';
import { ref, shallowRef } from 'vue';
import type { TaskEditorRequest } from '../lib/task-editor';

export const useTaskEditor = defineStore('task-editor', () => {
  const open = ref(false);
  // Shallow: the request carries callbacks, files and a card the editor re-reads from the board
  // store; nothing in it is edited in place.
  const request = shallowRef<TaskEditorRequest | undefined>();

  function openTaskEditor(req: TaskEditorRequest): void {
    request.value = req;
    open.value = true;
  }

  function setOpen(value: boolean): void {
    open.value = value;
  }

  return { open, request, openTaskEditor, setOpen };
});
