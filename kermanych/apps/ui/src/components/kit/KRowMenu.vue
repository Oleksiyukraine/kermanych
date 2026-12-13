<template>
  <!-- Under <body>, `position: fixed`, like KSplitButton's menu: the sidebar scrolls, and an
       in-flow popup would be cropped by it and by the drawer's own box. -->
  <Teleport to="body">
    <div
      v-if="open"
      ref="menuEl"
      class="k-row-menu"
      :class="{ 'k-row-menu--placed': placed }"
      role="menu"
      :aria-label="label"
      @keydown="onKeydown"
      @contextmenu.prevent
    >
      <template v-for="(e, i) in entries" :key="e.kind === 'item' ? e.id : `${e.kind}-${i}`">
        <div v-if="e.kind === 'separator'" class="k-row-menu__sep" role="separator"></div>
        <div v-else-if="e.kind === 'heading'" class="k-row-menu__heading" role="presentation">{{ e.label }}</div>
        <!-- A blocked item stays focusable (aria-disabled, not `disabled`) so its reason can show:
             v-tip needs mouseenter/focusin, which a disabled button never gets. -->
        <button
          v-else
          type="button"
          class="k-row-menu__item"
          :class="{ 'k-row-menu__item--danger': e.danger, 'k-row-menu__item--blocked': e.disabled }"
          role="menuitem"
          :aria-disabled="e.disabled || undefined"
          :aria-haspopup="e.drill ? 'menu' : undefined"
          v-tip="e.hint"
          @click="pick(e.id, !!e.disabled)"
        >
          <span class="k-row-menu__mark" aria-hidden="true">
            <KIcon v-if="e.icon" :name="e.icon" />
            <template v-else-if="e.glyph">{{ e.glyph }}</template>
          </span>
          <span class="k-row-menu__label">{{ e.label }}</span>
          <KKbd v-if="ROW_SHORTCUTS[e.id]" tone="muted" class="k-row-menu__kbd">{{ shortcutLabel(ROW_SHORTCUTS[e.id]!, IS_MAC) }}</KKbd>
          <KIcon v-if="e.drill" name="chevronRight" class="k-row-menu__drill" />
        </button>
      </template>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue';
import KIcon from './KIcon.vue';
import KKbd from './KKbd.vue';
import { placeMenu, type AnchorRect } from '../../lib/menu';
import { IS_MAC, ROW_SHORTCUTS, shortcutItem, shortcutLabel, type RowMenuEntry } from '../../lib/row-menu';

// The sidebar's row menu (docs/specs/2026-12-12-sidebar-item-menu.md): the list a row's «⋮» or
// a right click opens. It only draws and walks the list; the parent decides what each id does,
// and whether a pick closes the menu or swaps the list (`entries` changes → focus goes to the
// first item of the new list, as a drill-in should).
//
// Anchored either to the «⋮» (its rect) or to the pointer of a right click (a zero-size rect).
// A scroll or resize outside the menu closes it: a right-click point cannot follow the row.
const props = defineProps<{
  open: boolean;
  entries: readonly RowMenuEntry[];
  anchor: AnchorRect | undefined;
  // The «⋮» that opened it, if a button did: a press on it is not «outside», so its own click
  // can toggle the menu shut instead of closing and reopening it.
  opener?: HTMLElement | undefined;
  // The menu's accessible name: the row's name.
  label: string;
}>();

const emit = defineEmits<{
  select: [id: string];
  // `refocus`: the keyboard closed it (Esc, Tab) — focus goes back to what opened it.
  close: [refocus: boolean];
}>();

const menuEl = ref<HTMLElement | null>(null);
const placed = ref(false);

function items(): HTMLButtonElement[] {
  return [...(menuEl.value?.querySelectorAll<HTMLButtonElement>('.k-row-menu__item') ?? [])];
}

function place(): void {
  const m = menuEl.value;
  const a = props.anchor;
  if (!m || !a) return;
  m.style.maxHeight = '';
  // Infinity: a command menu is read whole, so it scrolls only when the window cannot hold it.
  const at = placeMenu(a, { width: m.offsetWidth, height: m.offsetHeight }, { width: window.innerWidth, height: window.innerHeight }, 'bottom', Infinity);
  m.style.left = `${at.left}px`;
  m.style.top = `${at.top}px`;
  m.style.maxHeight = `${at.maxHeight}px`;
  m.dataset.side = at.side;
}

async function show(): Promise<void> {
  placed.value = false;
  await nextTick();
  place();
  placed.value = true;
  // Focus moves in so ↑/↓, Enter and Esc work at once; after a pointer open the programmatic
  // focus does not match :focus-visible, so no ring flashes.
  items()[0]?.focus();
}

function pick(id: string, blocked: boolean): void {
  if (!blocked) emit('select', id);
}

// ↑/↓ walk the items (wrapping), Home/End jump, Esc closes back onto the opener, Tab leaves and
// closes. Enter/Space are the focused item's own click. An item's shortcut runs it for this
// menu's row; stopped here, so the app's own binding for the same keys (⌘B, Ctrl+`) does not
// also act on the selected row.
function onKeydown(e: KeyboardEvent): void {
  const hit = shortcutItem(e, props.entries);
  if (hit) {
    e.preventDefault();
    e.stopPropagation();
    emit('select', hit);
    return;
  }
  const buttons = items();
  const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
  let next: number | undefined;
  if (e.key === 'ArrowDown') next = (at + 1) % buttons.length;
  else if (e.key === 'ArrowUp') next = (at - 1 + buttons.length) % buttons.length;
  else if (e.key === 'Home') next = 0;
  else if (e.key === 'End') next = buttons.length - 1;
  else if (e.key === 'Escape') {
    e.preventDefault();
    // Stops here: an Esc that reached the page would also close whatever the page closes.
    e.stopPropagation();
    emit('close', true);
    return;
  } else if (e.key === 'Tab') {
    e.preventDefault();
    emit('close', true);
    return;
  }
  if (next === undefined) return;
  e.preventDefault();
  buttons[next]?.focus();
}

// A pointer outside the menu (and outside the «⋮» that opened it) closes it.
function onDocPointerDown(e: PointerEvent): void {
  const target = e.target as Node;
  if (!menuEl.value?.contains(target) && !props.opener?.contains(target)) emit('close', false);
}

function onScroll(e: Event): void {
  if (!menuEl.value?.contains(e.target as Node)) emit('close', false);
}

function onResize(): void {
  emit('close', false);
}

function listen(on: boolean): void {
  const method = on ? 'addEventListener' : 'removeEventListener';
  document[method]('pointerdown', onDocPointerDown as EventListener, true);
  // `capture`, because a scroll inside the sidebar never bubbles to window.
  window[method]('scroll', onScroll, true);
  window[method]('resize', onResize);
}

watch(
  () => props.open,
  (open) => {
    listen(open);
    if (open) void show();
  },
  { immediate: true },
);

// A new anchor while open (a right click on another row) or a swapped list (the move drill-in):
// place and focus again.
watch(
  () => [props.anchor, props.entries] as const,
  () => {
    if (props.open) void show();
  },
);

onBeforeUnmount(() => listen(false));
</script>

<style scoped lang="scss">
// KSplitButton's floating surface and z-index band (above QDialog's 6000, below the toasts at
// 7000), with the compact rows of «Агенти»' ⋯ menu: this is a list of commands, not of choices
// that need a caption each.
.k-row-menu {
  position: fixed;
  top: 0;
  left: 0;
  z-index: 6500;
  box-sizing: border-box;
  min-width: 232px;
  max-width: calc(100vw - 16px);
  overflow-y: auto;
  overscroll-behavior: contain;
  display: flex;
  flex-direction: column;
  padding: var(--k-sp-1);
  background: var(--k-grad-raise), var(--k-surface);
  border: 1px solid var(--k-line-strong);
  border-radius: var(--k-r);
  box-shadow: var(--k-sheen), var(--k-shadow-pop);
  opacity: 0;
  transition: opacity 0.12s ease;
}

.k-row-menu--placed {
  opacity: 1;
}

.k-row-menu__item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 7px 9px;
  border: none;
  border-radius: var(--k-r-sm);
  background: transparent;
  color: var(--k-text);
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-sm);
  text-align: left;
  cursor: pointer;
  transition: background 0.12s, color 0.12s;

  &:hover:not(.k-row-menu__item--blocked) {
    background: var(--k-surface2);
  }
  &:focus-visible {
    outline: 1px solid var(--k-accent);
    outline-offset: -1px;
  }
}

.k-row-menu__item--blocked {
  opacity: 0.45;
  cursor: default;
}

.k-row-menu__item--danger {
  color: var(--k-accent);
}

// One column for drawn marks and text glyphs alike, so every label starts at the same x.
.k-row-menu__mark {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  font-size: var(--k-fs-xs);
  line-height: 1;
  color: var(--k-muted);
  --k-icon-size: var(--k-icon-sm);
}

.k-row-menu__item--danger .k-row-menu__mark {
  color: inherit;
}

.k-row-menu__label {
  flex: 1;
  white-space: nowrap;
}

// The shortcut, flush right like «Агенти»' ⋯ menu; the gap keeps it off a long label.
.k-row-menu__kbd {
  margin-left: var(--k-sp-4);
}

.k-row-menu__drill {
  --k-icon-size: var(--k-icon-sm);
  color: var(--k-muted);
}

.k-row-menu__heading {
  padding: 6px 9px 2px;
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-xs);
  color: var(--k-muted);
}

.k-row-menu__sep {
  height: 1px;
  margin: var(--k-sp-1) 6px;
  background: var(--k-line);
}

@media (prefers-reduced-motion: reduce) {
  .k-row-menu {
    transition: none;
  }
}
</style>
