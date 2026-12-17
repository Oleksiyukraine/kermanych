<template>
  <div v-if="open" class="k-hp" :class="{ 'k-hp--below': placement === 'below' }">
    <!-- Click-away. `mousedown` rather than `click` so the panel closes before the textarea
         underneath can take the caret, and `.prevent` so focus never leaves on the way out. -->
    <div class="k-hp__scrim" @mousedown.prevent="emit('close')"></div>
    <div class="k-hp__panel" role="dialog" :aria-label="t('kit.helperPicker.title')">
      <input
        ref="filterEl"
        v-model="query"
        class="k-hp__filter mono"
        type="text"
        :placeholder="t('kit.helperPicker.filter')"
        :aria-label="t('kit.helperPicker.filterLabel')"
        @keydown="onKeydown"
      />
      <ul v-if="shown.length" class="k-hp__list" role="listbox">
        <li v-for="(h, i) in shown" :key="h.name">
          <button
            type="button"
            class="k-hp__item"
            :class="{ 'k-hp__item--on': i === active }"
            role="option"
            :aria-selected="i === active"
            @mousemove="active = i"
            @click="pick(h.name)"
          >
            <span class="k-hp__head">
              <span class="k-hp__label">{{ h.label }}</span>
              <span class="k-hp__name mono">/{{ h.name }}</span>
              <span v-if="h.command" class="k-hp__badge mono">{{ t('kit.helperPicker.command') }}</span>
            </span>
            <span class="k-hp__hint">{{ h.hint }}</span>
          </button>
        </li>
      </ul>
      <p v-else class="k-hp__empty mono">{{ t('kit.helperPicker.empty') }}</p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { DEFAULT_HELPERS, type CommandDef } from '@kermanych/core';

// The Хелпери panel: an emoji-picker-shaped list of the app's command-instructions, anchored
// above whichever composer opened it. The host owns the draft, so this component only ever
// says WHICH helper (or command) was picked — the composer decides where the token lands.
//
// The panel keeps its own filter input and owns the keyboard while open. That is what makes it
// safe to mount inside a composer whose Enter already sends: the keystrokes land here, not on
// the textarea, and Enter never reaches the form.
//
// `commands` are harness actions (e.g. `/compact`) the host makes available; they render above
// the helpers with a badge. Empty by default, so a surface that only offers helpers (the
// Менеджмент composer, the task forms) passes nothing and shows the list it always did.
//
// `placement`: the panel opens above its anchor by default — a chat composer sits at the
// bottom of its screen. A field near the top of a modal opens it below instead, where the
// dialog has room for it rather than clipping it at its own top edge.
const props = withDefaults(
  defineProps<{ open: boolean; commands?: readonly CommandDef[]; placement?: 'above' | 'below' }>(),
  { commands: () => [], placement: 'above' },
);
const emit = defineEmits<{ select: [name: string]; close: [] }>();

const { t } = useI18n();

const query = ref('');
const active = ref(0);
const filterEl = ref<HTMLInputElement | null>(null);

// One picklist: the host's commands first (badged actions), then the baked-in helpers. Each row
// carries a `command` flag so the template can badge the actions and the composer can route the
// pick to the right prepend. `label/hint` are UI strings keyed by the name, worded in the UI
// language — the filter matches what the operator reads. A helper whose name a command takes
// (`/deep` in a «Посіпака» session) is left out: the token runs the command there.
type Item = { name: string; label: string; hint: string; command: boolean };
const item = (name: string, command: boolean): Item => {
  const key = `kit.helperPicker.${command ? 'commands' : 'helpers'}.${name}`;
  return { name, label: t(`${key}.label`), hint: t(`${key}.hint`), command };
};
const items = computed<Item[]>(() => [
  ...props.commands.map((c) => item(c.name, true)),
  ...DEFAULT_HELPERS.filter((h) => !props.commands.some((c) => c.name === h.name)).map((h) => item(h.name, false)),
]);

// A leading slash is how the operator thinks of a helper and how the picker opens, so it is
// stripped rather than matched against — otherwise typing `/el` would find nothing.
const shown = computed(() => {
  const q = query.value.trim().replace(/^\/+/, '').toLowerCase();
  if (!q) return items.value;
  return items.value.filter(
    (h) =>
      h.name.includes(q) || h.label.toLowerCase().includes(q) || h.hint.toLowerCase().includes(q),
  );
});

// Opening is the reset: a panel that reopened on last time's filter would hide the list the
// operator came for.
watch(
  () => props.open,
  (open) => {
    if (!open) return;
    query.value = '';
    active.value = 0;
    void nextTick(() => filterEl.value?.focus());
  },
);
// Typing narrows the list under the cursor, so the highlight has to come back into range.
watch(shown, (list) => {
  if (active.value >= list.length) active.value = 0;
});

function pick(name: string): void {
  emit('select', name);
  emit('close');
}

function onKeydown(e: KeyboardEvent): void {
  const last = shown.value.length - 1;
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    active.value = active.value >= last ? 0 : active.value + 1;
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    active.value = active.value <= 0 ? last : active.value - 1;
  } else if (e.key === 'Enter' && !e.isComposing) {
    // Also the reason this panel lives OUTSIDE the composer's <form>: an un-prevented Enter in
    // a text input submits the form it sits in, which here means sending the message.
    e.preventDefault();
    const hit = shown.value[active.value];
    if (hit) pick(hit.name);
  } else if (e.key === 'Escape' || e.key === 'Tab') {
    e.preventDefault();
    // Escape closes the panel and nothing else: inside a KModal the dialog's own Escape
    // (Quasar's window listener) would otherwise close the whole form with it.
    if (e.key === 'Escape') e.stopPropagation();
    emit('close');
  }
}
</script>

<style scoped lang="scss">
.k-hp {
  position: absolute;
  bottom: calc(100% - var(--k-sp-2));
  left: var(--k-sp-3);
  z-index: 20;
}

.k-hp--below {
  top: calc(100% - var(--k-sp-2));
  bottom: auto;
}

.k-hp__scrim {
  position: fixed;
  inset: 0;
}

.k-hp__panel {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 320px;
  max-height: 320px;
  border: 1px solid var(--k-line-strong);
  border-radius: var(--k-r);
  background: var(--k-surface);
  box-shadow: 0 8px 24px rgb(0 0 0 / 28%);
  overflow: hidden;
}

.k-hp__filter {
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

.k-hp__list {
  flex: 1 1 auto;
  margin: 0;
  padding: var(--k-sp-1);
  list-style: none;
  overflow-y: auto;
}

.k-hp__item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 100%;
  padding: var(--k-sp-2);
  border: none;
  border-radius: var(--k-r);
  background: transparent;
  text-align: left;
  cursor: pointer;
}

// Pointer and keyboard share ONE highlight: `@mousemove` moves the same index the arrows do,
// so the list never shows two candidates at once.
.k-hp__item--on {
  background: var(--k-bg);
}

.k-hp__head {
  display: flex;
  align-items: baseline;
  gap: var(--k-sp-2);
}

.k-hp__label {
  color: var(--k-text);
  font-size: var(--k-fs-sm);
}

.k-hp__name {
  color: var(--k-accent);
  font-size: var(--k-fs-xs);
}

// A command runs a harness action rather than adding text, so it wears the accent frame that
// marks it apart from the plain-text helpers below it.
.k-hp__badge {
  margin-left: auto;
  padding: 0 var(--k-sp-1);
  border: 1px solid var(--k-accent);
  border-radius: var(--k-r);
  color: var(--k-accent);
  font-size: var(--k-fs-xs);
}

.k-hp__hint {
  color: var(--k-muted);
  font-size: var(--k-fs-xs);
  line-height: 1.4;
}

.k-hp__empty {
  padding: var(--k-sp-3);
  color: var(--k-muted);
  font-size: var(--k-fs-xs);
}
</style>
