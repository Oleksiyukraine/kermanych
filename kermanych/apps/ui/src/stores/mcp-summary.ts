// apps/ui/src/stores/mcp-summary.ts
// The sidebar's MCP mark (docs/specs/2026-12-02-sidebar-mcp-mark.md): which MCP servers each project
// bound on this machine gives its sessions, read from the repositories by the local api. Files
// change outside Kermanych (a pull, an edit in the editor), so the read repeats while visible.
import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import { mcpRailEntry, type McpProjectView, type McpSummary } from '@kermanych/core';
import { api } from '../lib/api';
import { installReconcile } from '../lib/reconcile';
import { useOrchestrator } from './orchestrator';

export const useMcpSummary = defineStore('mcpSummary', () => {
  const local = useOrchestrator();
  // A project absent here has no mark: not bound on this machine, or not read yet. «Not loaded»
  // must never show as «nothing connected».
  const summary = ref<McpSummary>({});

  // Replies can overlap (a binding change during the minute's read); only the newest paints.
  let readRun = 0;
  async function load(): Promise<void> {
    const run = ++readRun;
    try {
      const next = await api.mcpSummary();
      if (run === readRun) summary.value = next;
    } catch {
      // Background read: what is on screen stays, and the next trigger reads again.
    }
  }

  // The first snapshot, then every change of which projects are bound where.
  const bindings = computed(() =>
    local.snapshotReceived ? local.projects.map((p) => `${p.id}:${p.localRepoPath}`).sort().join('\n') : '',
  );
  watch(
    bindings,
    (key) => {
      if (key) void load();
    },
    { immediate: true },
  );
  installReconcile(() => void load());

  // «ШІ-команда → MCP-сервери» read or wrote this project's files: its mark follows at once.
  function apply(projectId: string, view: McpProjectView): void {
    readRun++;
    summary.value = { ...summary.value, [projectId]: mcpRailEntry(view.servers, view.errors) };
  }

  return { summary, load, apply };
});
