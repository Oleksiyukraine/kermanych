<template>
  <div v-if="open" class="k-ph" :class="{ 'k-ph--below': placement === 'below' }">
    <!-- Click-away, as in KHelperPicker: `mousedown.prevent` so the textarea never takes the
         caret on the way out. -->
    <div class="k-ph__scrim" @mousedown.prevent="emit('close')"></div>
    <div class="k-ph__panel" role="dialog" :aria-label="t('kit.historyPicker.title')">
      <input
        ref="filterEl"
        v-model="query"
        class="k-ph__filter mono"
        type="text"
        :placeholder="t('kit.historyPicker.filter')"
        :aria-label="t('kit.historyPicker.filterLabel')"
        @keydown="onKeydown"
      />
      <ul v-if="shown.length" ref="listEl" class="k-ph__list" role="listbox">
        <li v-for="(entry, i) in shown" :key="entry">
          <button
            type="button"
            class="k-ph__item mono"
            :class="{ 'k-ph__item--on': i === active }"
            role="option"
            :aria-selected="i === active"
            :title="entry"
            @mousemove="active = i"
            @click="pick(entry)"
          >
            <span class="k-ph__text">{{ firstLine(entry) }}</span>
            <span v-if="moreLines(entry)" class="k-ph__more">{{ t('kit.historyPicker.moreLines', { n: moreLines(entry) }) }}</span>
          </button>
        </li>
      </ul>
      <p v-else class="k-ph__empty mono">
        {{ history.length ? t('kit.historyPicker.empty') : t('kit.historyPicker.none') }}
      </p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { searchHistory } from '../../lib/prompt-history';
import { promptHistory } from 'stores/prompt-history';

// The Ctrl+R panel: a search over the prompts sent from any composer, newest first
// (docs/specs/2026-12-14-composer-history-and-word-completion.md, decision 3). Shaped and
// anchored like KHelperPicker: its own filter input owns the keyboard while it is open, so Enter
// picks here and never sends the message. The pick replaces the draft; the host does that.
const props = withDefaults(defineProps<{ open: boolean; placement?: 'above' | 'below' }>(), { placement: 'above' });
const emit = defineEmits<{ select: [text: string]; close: [] }>();

const { t } = useI18n();

const history = computed(promptHistory);
const query = ref('');
const active = ref(0);
const filterEl = ref<HTMLInputElement | null>(null);
const listEl = ref<HTMLElement | null>(null);

const shown = computed(() => searchHistory(history.value, query.value));

watch(
  () => props.open,
  (open) => {
    if (!open) return;
    query.value = '';
    active.value = 0;
    void nextTick(() => filterEl.value?.focus());
  },
);
watch(shown, (list) => {
  if (active.value >= list.length) active.value = 0;
});

function firstLine(entry: string): string {
  const end = entry.indexOf('\n');
  return end < 0 ? entry : entry.slice(0, end);
}
function moreLines(entry: string): number {
  return entry.split('\n').length - 1;
}

function pick(entry: string): void {
  emit('select', entry);
  emit('close');
}

function move(by: 1 | -1): void {
  const last = shown.value.length - 1;
  if (last < 0) return;
  active.value = by > 0 ? (active.value >= last ? 0 : active.value + 1) : active.value <= 0 ? last : active.value - 1;
  void nextTick(() => listEl.value?.querySelector('.k-ph__item--on')?.scrollIntoView({ block: 'nearest' }));
}

function onKeydown(e: KeyboardEvent): void {
  // Ctrl+R again steps to the next match, as in a shell's reverse search.
  if (e.key === 'ArrowDown' || (e.ctrlKey && e.code === 'KeyR')) {
    e.preventDefault();
    move(1);
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    move(-1);
  } else if (e.key === 'Enter' && !e.isComposing) {
    e.preventDefault();
    const hit = shown.value[active.value];
    if (hit) pick(hit);
  } else if (e.key === 'Escape' || e.key === 'Tab') {
    e.preventDefault();
    // Escape closes the panel and nothing else (a KModal's own Escape would close the form too).
    if (e.key === 'Escape') e.stopPropagation();
    emit('close');
  }
}
</script>

<style scoped lang="scss">
.k-ph {
  position: absolute;
  bottom: calc(100% - var(--k-sp-2));
  left: var(--k-sp-3);
  right: var(--k-sp-3);
  z-index: 20;
}

.k-ph--below {
  top: calc(100% - var(--k-sp-2));
  bottom: auto;
}

.k-ph__scrim {
  position: fixed;
  inset: 0;
}

.k-ph__panel {
  position: relative;
  display: flex;
  flex-direction: column;
  max-width: 560px;
  max-height: 320px;
  border: 1px solid var(--k-line-strong);
  border-radius: var(--k-r);
  background: var(--k-surface);
  box-shadow: 0 8px 24px rgb(0 0 0 / 28%);
  overflow: hidden;
}

.k-ph__filter {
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

.k-ph__list {
  flex: 1 1 auto;
  margin: 0;
  padding: var(--k-sp-1);
  list-style: none;
  overflow-y: auto;
}

.k-ph__item {
  display: flex;
  align-items: baseline;
  gap: var(--k-sp-2);
  width: 100%;
  padding: var(--k-sp-1) var(--k-sp-2);
  border: none;
  border-radius: var(--k-r);
  background: transparent;
  color: var(--k-text);
  font-size: var(--k-fs-xs);
  text-align: left;
  cursor: pointer;
}

// One highlight for pointer and keyboard, as in KHelperPicker.
.k-ph__item--on {
  background: var(--k-bg);
}

.k-ph__text {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.k-ph__more {
  flex: none;
  color: var(--k-muted);
}

.k-ph__empty {
  padding: var(--k-sp-3);
  color: var(--k-muted);
  font-size: var(--k-fs-xs);
}
</style>
