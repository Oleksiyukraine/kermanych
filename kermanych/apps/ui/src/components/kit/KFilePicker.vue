<template>
  <div v-if="open" class="k-fp" :class="{ 'k-fp--below': placement === 'below' }">
    <!-- Click-away, the same as KHelperPicker's: `mousedown.prevent` closes before the
         textarea underneath can take the caret. -->
    <div class="k-fp__scrim" @mousedown.prevent="emit('close')"></div>
    <div class="k-fp__panel" role="dialog" :aria-label="t('kit.filePicker.title')">
      <!-- Where the tree comes from: the project's checkout, or this machine's whole filesystem
           for a file or folder outside it. ← / → on an empty filter switch too. -->
      <div class="k-fp__scopes" role="tablist">
        <button
          v-for="s in SCOPES"
          :key="s"
          type="button"
          role="tab"
          class="k-fp__scope mono"
          :class="{ 'k-fp__scope--on': s === scope }"
          :aria-selected="s === scope"
          :disabled="s === 'project' && !source"
          v-tip="s === 'project' && !source ? t('kit.filePicker.projectUnavailable') : ''"
          @mousedown.prevent
          @click="switchScope(s)"
        >{{ s === 'project' ? t('kit.filePicker.scopeProject') : t('kit.filePicker.scopeMachine') }}</button>
      </div>
      <input
        ref="filterEl"
        v-model="query"
        class="k-fp__filter mono"
        type="text"
        :placeholder="t('kit.filePicker.filter')"
        :aria-label="t('kit.filePicker.filterLabel')"
        @keydown="onKeydown"
      />
      <!-- A long absolute path loses its head, not the folder the operator is in. -->
      <p class="k-fp__path mono"><bdi dir="ltr">{{ scope === 'project' ? `/${dir}` : dir || '~' }}</bdi></p>
      <KSkeleton v-if="phase === 'skeleton'" class="k-fp__skeleton" variant="lines" :rows="4" />
      <template v-else-if="phase === 'blank'"></template>
      <p v-else-if="error && !shown.length" class="k-fp__error mono" role="alert">{{ error }}</p>
      <ul v-else-if="shown.length" class="k-fp__list" role="listbox">
        <li v-if="error" class="k-fp__error mono" role="alert">{{ error }}</li>
        <li v-for="(row, i) in shown" :key="`${row.kind}:${row.name}`">
          <button
            type="button"
            class="k-fp__item mono"
            :class="{ 'k-fp__item--on': i === active }"
            role="option"
            :aria-selected="i === active"
            @mousemove="active = i"
            @click="choose(row)"
          >
            <span class="k-fp__icon" aria-hidden="true">{{ ICONS[row.kind] }}</span>
            <span class="k-fp__name" :class="{ 'k-fp__name--dir': row.kind !== 'file' }">{{ label(row) }}</span>
            <span v-if="row.repo" class="k-fp__repo" v-tip="t('kit.dirPicker.repo')">⑂</span>
          </button>
        </li>
      </ul>
      <p v-else class="k-fp__empty mono">{{ t('kit.filePicker.empty') }}</p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { api } from '../../lib/api';
import { typedPath } from '../../lib/file-mention';
import { useLoadPhase } from '../../composables/useLoadPhase';
import KSkeleton from './KSkeleton.vue';

// The «@ Файл» panel: a tree, one folder at a time, so the operator can name a file or a folder
// in a task or a chat message. Shaped and keyed like KHelperPicker — anchored to whichever
// field opened it, its own filter input owning the keyboard while open — and, like it, it only
// says WHICH path was picked: the host decides where the `@path` token lands.
//
// Two scopes (docs/specs/2026-12-21-external-folder-mentions.md):
// - «Проєкт» reads `source`: a session's tree (its worktree, or the checkout an in-place session
//   runs in) or a project's local checkout — the Файли dock's own endpoints. Picks are
//   repo-relative. Without a `source` (no checkout here, a multi-repo task) it is unavailable.
// - «Комп'ютер» reads this machine's filesystem (GET /fs/list?files=1) for another project or
//   folder the task points at. Picks are absolute. It opens where it was last left.
// Either scope can pick the open folder itself («ця тека»), which lands with a trailing `/`.
// Each call reads one level, so the filter narrows the folder on screen rather than searching;
// a filter that is a path (`/…`, `~/…`) jumps there instead.
const props = withDefaults(
  defineProps<{
    open: boolean;
    source: { kind: 'session' | 'project'; id: string } | null;
    placement?: 'above' | 'below';
  }>(),
  { placement: 'above' },
);
const emit = defineEmits<{ select: [path: string]; close: [] }>();

const { t } = useI18n();

type Scope = 'project' | 'machine';
const SCOPES: Scope[] = ['project', 'machine'];
const MACHINE_DIR_KEY = 'kermanych.file-picker.machine-dir';

type Kind = 'here' | 'up' | 'go' | 'dir' | 'file';
type Row = { kind: Kind; name: string; repo?: boolean };
type Entry = { name: string; type: 'dir' | 'file'; repo?: boolean };
const ICONS: Record<Kind, string> = { here: '@', up: '↑', go: '↵', dir: '▸', file: '·' };

const scope = ref<Scope>('project');
// Project: repo-relative ('' = the root). Machine: absolute, as the api resolved it.
const dir = ref('');
// Machine only: the folder above `dir`, null at the filesystem root.
const parent = ref<string | null>(null);
const query = ref('');
const active = ref(0);
const filterEl = ref<HTMLInputElement | null>(null);
// `undefined` = this folder has not arrived yet, kept apart from an empty one.
const entries = ref<Entry[] | undefined>(undefined);
const error = ref<string | null>(null);
const phase = useLoadPhase(() => entries.value === undefined && error.value === null);

// A slow listing of a folder already left must not overwrite the one now on screen. Resolves
// to whether the folder loaded, so a remembered folder that is gone can fall back to home.
// A folder that cannot be read (a mistyped path) leaves the one on screen in place, its filter
// as typed and the error above it, so the operator corrects the path instead of starting over.
let run = 0;
async function load(to: Scope, path: string, filter = ''): Promise<boolean> {
  const src = props.source;
  const mine = ++run;
  const prev = { scope: scope.value, dir: dir.value, parent: parent.value, query: query.value, entries: entries.value };
  scope.value = to;
  dir.value = path;
  query.value = filter;
  active.value = 0;
  entries.value = undefined;
  error.value = null;
  try {
    if (to === 'machine') {
      const listing = await api.listDirs(path, { files: true });
      if (mine !== run) return false;
      dir.value = listing.path;
      parent.value = listing.parent;
      entries.value = listing.entries.map((e) => ({ name: e.name, type: e.file ? 'file' : 'dir', repo: e.isRepo }));
      try {
        localStorage.setItem(MACHINE_DIR_KEY, listing.path);
      } catch {
        // storage refused: the next open starts at home
      }
      return true;
    }
    if (!src) {
      entries.value = [];
      return true;
    }
    const list = src.kind === 'session' ? await api.sessionTree(src.id, path) : await api.projectTree(src.id, path);
    if (mine === run) entries.value = list;
    return mine === run;
  } catch (e) {
    if (mine !== run) return false;
    error.value = e instanceof Error ? e.message : String(e);
    if (prev.entries !== undefined) {
      scope.value = prev.scope;
      dir.value = prev.dir;
      parent.value = prev.parent;
      query.value = prev.query;
      entries.value = prev.entries;
    }
    return false;
  }
}

async function switchScope(to: Scope): Promise<void> {
  void nextTick(() => filterEl.value?.focus());
  if (to === 'project') {
    if (props.source) void load('project', '');
    return;
  }
  let last = '';
  try {
    last = localStorage.getItem(MACHINE_DIR_KEY) ?? '';
  } catch {
    // storage refused: start at home
  }
  if (!(await load('machine', last)) && last && error.value !== null) void load('machine', '');
}

// Opening is the reset: the project's root (this machine's last folder when there is no
// project tree) with an empty filter, focus in the filter.
watch(
  () => props.open,
  (open) => {
    if (!open) return;
    // The last open's folder is no fallback for this one's first load.
    entries.value = undefined;
    void switchScope(props.source ? 'project' : 'machine');
  },
);

const shown = computed<Row[]>(() => {
  const q = query.value.trim().replace(/^@+/, '');
  const path = typedPath(q);
  if (path) return [{ kind: 'go', name: q }];
  const needle = q.toLowerCase();
  const machine = scope.value === 'machine';
  const list = (entries.value ?? [])
    // A home folder is mostly dot-entries; they show once the filter asks for one.
    .filter((e) => !machine || needle.startsWith('.') || !e.name.startsWith('.'))
    .filter((e) => !needle || e.name.toLowerCase().includes(needle))
    .map((e): Row => ({ kind: e.type, name: e.name, ...(e.repo ? { repo: true } : {}) }));
  if (needle || entries.value === undefined) return list;
  const canUp = machine ? parent.value !== null : !!dir.value;
  // The project's root is the project itself, already the agent's working tree.
  const canPick = machine || !!dir.value;
  return [
    ...(canPick ? [{ kind: 'here' as const, name: '.' }] : []),
    ...(canUp ? [{ kind: 'up' as const, name: '..' }] : []),
    ...list,
  ];
});
watch(shown, (list) => {
  if (active.value >= list.length) active.value = 0;
});

function label(row: Row): string {
  if (row.kind === 'here') return t('kit.filePicker.here');
  if (row.kind === 'up') return t('kit.filePicker.up');
  if (row.kind === 'go') return t('kit.filePicker.go', { path: row.name });
  return row.kind === 'dir' ? `${row.name}/` : row.name;
}

function join(base: string, name: string): string {
  if (!base) return name;
  return base.endsWith('/') ? base + name : `${base}/${name}`;
}

function goUp(): void {
  if (scope.value === 'machine') {
    if (parent.value !== null) void load('machine', parent.value);
    return;
  }
  const cut = dir.value.lastIndexOf('/');
  void load('project', cut < 0 ? '' : dir.value.slice(0, cut));
}

function choose(row: Row): void {
  if (row.kind === 'up') {
    goUp();
  } else if (row.kind === 'go') {
    const path = typedPath(row.name);
    if (path) void load('machine', path.dir, path.name);
  } else if (row.kind === 'dir') {
    void load(scope.value, join(dir.value, row.name));
  } else {
    emit('select', row.kind === 'here' ? join(dir.value, '') : join(dir.value, row.name));
    emit('close');
  }
  void nextTick(() => filterEl.value?.focus());
}

function onKeydown(e: KeyboardEvent): void {
  const last = shown.value.length - 1;
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    active.value = active.value >= last ? 0 : active.value + 1;
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    active.value = active.value <= 0 ? last : active.value - 1;
  } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !query.value) {
    e.preventDefault();
    const to: Scope = e.key === 'ArrowLeft' ? 'project' : 'machine';
    if (to !== scope.value) void switchScope(to);
  } else if (e.key === 'Enter' && !e.isComposing) {
    // Never reaches the form around the host field: there Enter sends the message.
    e.preventDefault();
    const hit = shown.value[active.value];
    if (hit) choose(hit);
  } else if (e.key === 'Backspace' && !query.value && (scope.value === 'machine' ? parent.value !== null : dir.value)) {
    // An empty filter has nothing left to delete, so Backspace climbs a folder instead.
    e.preventDefault();
    goUp();
  } else if (e.key === 'Escape' || e.key === 'Tab') {
    e.preventDefault();
    // Escape closes the panel and nothing else — not the KModal the task form sits in.
    if (e.key === 'Escape') e.stopPropagation();
    emit('close');
  }
}
</script>

<style scoped lang="scss">
.k-fp {
  position: absolute;
  bottom: calc(100% - var(--k-sp-2));
  left: var(--k-sp-3);
  z-index: 20;
}

.k-fp--below {
  top: calc(100% - var(--k-sp-2));
  bottom: auto;
}

.k-fp__scrim {
  position: fixed;
  inset: 0;
}

.k-fp__panel {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 360px;
  max-height: 340px;
  border: 1px solid var(--k-line-strong);
  border-radius: var(--k-r);
  background: var(--k-surface);
  box-shadow: 0 8px 24px rgb(0 0 0 / 28%);
  overflow: hidden;
}

.k-fp__scopes {
  display: flex;
  flex: none;
  border-bottom: 1px solid var(--k-line);
}

.k-fp__scope {
  flex: 1 1 0;
  padding: var(--k-sp-1) var(--k-sp-2);
  border: none;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--k-muted);
  font-size: var(--k-fs-xs);
  cursor: pointer;

  &:hover:not(:disabled) {
    color: var(--k-text);
  }

  &:disabled {
    opacity: 0.5;
    cursor: default;
  }
}

.k-fp__scope--on {
  border-bottom-color: var(--k-accent);
  color: var(--k-text);
}

.k-fp__filter {
  flex: none;
  padding: var(--k-sp-2) var(--k-sp-3);
  border: none;
  border-bottom: 1px solid var(--k-line);
  background: transparent;
  color: var(--k-text);
  font-size: var(--k-fs-sm);
  outline: none;

  &::placeholder {
    color: var(--k-muted);
  }
}

.k-fp__path {
  flex: none;
  margin: 0;
  padding: var(--k-sp-1) var(--k-sp-3);
  border-bottom: 1px solid var(--k-line);
  color: var(--k-muted);
  font-size: var(--k-fs-xs);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  direction: rtl;
  text-align: left;
}

.k-fp__skeleton {
  padding: var(--k-sp-3);
}

.k-fp__list {
  flex: 1 1 auto;
  margin: 0;
  padding: var(--k-sp-1);
  list-style: none;
  overflow-y: auto;
}

.k-fp__item {
  display: flex;
  align-items: baseline;
  gap: var(--k-sp-2);
  width: 100%;
  padding: var(--k-sp-1) var(--k-sp-2);
  border: none;
  border-radius: var(--k-r);
  background: transparent;
  color: var(--k-text);
  font-size: var(--k-fs-sm);
  text-align: left;
  cursor: pointer;
}

// Pointer and keyboard share one highlight, as in KHelperPicker.
.k-fp__item--on {
  background: var(--k-bg);
}

.k-fp__icon {
  flex: none;
  width: 1ch;
  color: var(--k-muted);
}

.k-fp__name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.k-fp__name--dir {
  color: var(--k-accent);
}

.k-fp__repo {
  flex: none;
  margin-left: auto;
  color: var(--k-accent);
}

.k-fp__empty,
.k-fp__error {
  margin: 0;
  padding: var(--k-sp-3);
  color: var(--k-muted);
  font-size: var(--k-fs-xs);
}

.k-fp__error {
  color: var(--k-danger);
}
</style>
