<template>
  <!-- «Документ» (docs/specs/2026-12-15-task-from-doc-picker.md, decisions 2, 3 and 6): a list
       anchored under the task form's attach row. Several documents may be ticked; the list stays
       open until a click away, Escape or Tab. Handoffs and requests for this card's repositories
       head it; the rest of the workspace's documents only show for a search. -->
  <div v-if="open" class="doc-picker">
    <div class="doc-picker__scrim" @mousedown.prevent="emit('close')"></div>
    <div class="doc-picker__panel" role="dialog" :aria-label="t('taskEditor.docs.title')">
      <input
        ref="filterEl"
        v-model="query"
        class="doc-picker__filter mono"
        type="text"
        :placeholder="t('taskEditor.docs.filter')"
        :aria-label="t('taskEditor.docs.filter')"
        @keydown="onKeydown"
      />
      <KSkeleton v-if="phase === 'skeleton'" variant="rows" :rows="4" :label="t('taskEditor.docs.loading')" />
      <template v-else-if="phase === 'ready'">
        <p v-if="error" class="doc-picker__note doc-picker__note--error mono">{{ t('taskEditor.docs.failed', { error }) }}</p>
        <div class="doc-picker__list" role="listbox" aria-multiselectable="true">
          <template v-for="g in groups" :key="g.id">
            <div class="doc-picker__group mono">{{ g.title }}</div>
            <button
              v-for="d in g.items"
              :key="d.key"
              type="button"
              class="doc-picker__item"
              :class="{ 'doc-picker__item--on': d.key === activeKey, 'doc-picker__item--taken': d.takenBy.length > 0 }"
              role="option"
              :aria-selected="picked.includes(d.key)"
              @mousemove="activeKey = d.key"
              @click="emit('toggle', d)"
            >
              <span class="doc-picker__tick" aria-hidden="true">{{ picked.includes(d.key) ? '☑' : '☐' }}</span>
              <span class="doc-picker__body">
                <span class="doc-picker__path mono">{{ d.path }}</span>
                <span class="doc-picker__sub mono">{{ originLabel(d) }}</span>
                <span v-if="d.takenBy.length" class="doc-picker__sub mono">{{ takenLabel(d) }}</span>
              </span>
            </button>
            <p v-if="!g.items.length" class="doc-picker__note mono">{{ g.empty }}</p>
          </template>
          <p v-if="!query.trim()" class="doc-picker__note mono">{{ t('taskEditor.docs.searchHint') }}</p>
        </div>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { DocPick } from '../../lib/doc-task';
import { useLoadPhase } from '../../composables/useLoadPhase';
import KSkeleton from 'components/kit/KSkeleton.vue';

const props = defineProps<{
  open: boolean;
  loading: boolean;
  error: string | null;
  here: DocPick[];
  rest: DocPick[];
  /** The keys of the documents on the card. */
  picked: string[];
  nameOf: (projectId: string) => string;
}>();
const emit = defineEmits<{ toggle: [doc: DocPick]; close: [] }>();
const { t } = useI18n();

const query = ref('');
const activeKey = ref('');
const filterEl = ref<HTMLInputElement | null>(null);
const phase = useLoadPhase(() => props.loading);

function matches(d: DocPick, q: string): boolean {
  return d.path.toLowerCase().includes(q) || props.nameOf(d.projectId).toLowerCase().includes(q);
}

// With no search, only the documents addressed to this card; a search finds any of them.
const groups = computed(() => {
  const q = query.value.trim().toLowerCase();
  const here = {
    id: 'here',
    title: t('taskEditor.docs.here'),
    items: props.here.filter((d) => !q || matches(d, q)),
    empty: t(q ? 'taskEditor.docs.restEmpty' : 'taskEditor.docs.hereEmpty'),
  };
  if (!q) return [here];
  return [here, { id: 'rest', title: t('taskEditor.docs.rest'), items: props.rest.filter((d) => matches(d, q)), empty: t('taskEditor.docs.restEmpty') }];
});
const shown = computed(() => groups.value.flatMap((g) => g.items));

function originLabel(d: DocPick): string {
  const repo = props.nameOf(d.projectId);
  if (d.from.kind === 'base') return t('taskEditor.docs.fromBase', { repo, branch: d.from.branch, sha: d.from.sha });
  return t(d.from.finished ? 'taskEditor.docs.fromFinished' : 'taskEditor.docs.fromSession', { repo, branch: d.from.branch, title: d.from.title });
}

function takenLabel(d: DocPick): string {
  const [first] = d.takenBy;
  return d.takenBy.length > 1
    ? t('taskEditor.docs.takenMany', { title: first?.title ?? '', n: d.takenBy.length - 1 })
    : t('taskEditor.docs.taken', { title: first?.title ?? '' });
}

watch(
  () => props.open,
  (open) => {
    if (!open) return;
    query.value = '';
    activeKey.value = '';
    void nextTick(() => filterEl.value?.focus());
  },
);

function onKeydown(e: KeyboardEvent): void {
  const list = shown.value;
  const at = list.findIndex((d) => d.key === activeKey.value);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    if (!list.length) return;
    const next = e.key === 'ArrowDown' ? (at + 1) % list.length : at <= 0 ? list.length - 1 : at - 1;
    activeKey.value = list[next]!.key;
  } else if (e.key === 'Enter' && !e.isComposing) {
    e.preventDefault();
    const hit = list[at];
    if (hit) emit('toggle', hit);
  } else if (e.key === 'Escape' || e.key === 'Tab') {
    e.preventDefault();
    // Escape closes the list and nothing else: the modal's own Escape would close the form.
    if (e.key === 'Escape') e.stopPropagation();
    emit('close');
  }
}
</script>

<style scoped lang="scss">
.doc-picker {
  position: absolute;
  top: calc(100% + var(--k-sp-1));
  left: 0;
  z-index: 20;
}

.doc-picker__scrim {
  position: fixed;
  inset: 0;
}

.doc-picker__panel {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 520px;
  max-height: 360px;
  border: 1px solid var(--k-line-strong);
  border-radius: var(--k-r);
  background: var(--k-surface);
  box-shadow: 0 8px 24px rgb(0 0 0 / 28%);
  overflow: hidden;
}

.doc-picker__filter {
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

.doc-picker__list {
  flex: 1 1 auto;
  padding: var(--k-sp-1);
  overflow-y: auto;
}

.doc-picker__group {
  padding: var(--k-sp-2) var(--k-sp-2) var(--k-sp-1);
  color: var(--k-muted);
  font-size: var(--k-fs-xs);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.doc-picker__item {
  display: flex;
  gap: var(--k-sp-2);
  width: 100%;
  padding: var(--k-sp-2);
  border: none;
  border-radius: var(--k-r);
  background: transparent;
  color: var(--k-text);
  text-align: left;
  cursor: pointer;
}

.doc-picker__item--on {
  background: var(--k-bg);
}

// Taken: still pickable — the same handoff often goes to a second client — but it reads as done.
.doc-picker__item--taken {
  opacity: 0.6;
}

.doc-picker__tick {
  flex: none;
  font-size: var(--k-fs-sm);
}

.doc-picker__body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.doc-picker__path {
  font-size: var(--k-fs-sm);
  overflow-wrap: anywhere;
}

.doc-picker__sub {
  color: var(--k-muted);
  font-size: var(--k-fs-xs);
}

.doc-picker__note {
  padding: var(--k-sp-2);
  color: var(--k-muted);
  font-size: var(--k-fs-xs);
}

.doc-picker__note--error {
  color: var(--k-danger);
}
</style>
