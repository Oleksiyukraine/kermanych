<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { attentionRows, describeAttention, levelOf, type Attention } from '../../lib/attention';
import { buttonMenuRequest, pointMenuRequest, type RowMenuRequest } from '../../lib/row-menu';
import KAttentionBadge from './KAttentionBadge.vue';
import KIcon from './KIcon.vue';

// A workspace row in the left sidebar: the group header that is also the scope selector
// and the drop target for projects.
//
// Hit areas, deliberately separate — conflating them is the bug this comment exists
// to prevent:
//   chevron      -> toggle expansion only, never changes scope
//   «⋮» button   -> the row menu (docs/specs/2026-12-12-sidebar-item-menu.md), never scopes
//   «чекає рішення» mark -> the session whose proposed tasks wait; no other mark is a control
//   rest of row  -> set the workspace scope, never toggles expansion
// The buttons therefore stop propagation. Clicking an already-active row is a no-op, not
// a collapse: expansion and scope are independent, and a sidebar that folds the group you
// just selected hides exactly what you asked to look at.
//
// The «⋮» replaced the «+» that created a project here: the workspace and project rows behave
// the same on hover (decision 1-2), and «Новий проєкт…» is the menu's second item. A right
// click anywhere on the row opens the same menu at the pointer.
const props = withDefaults(
  defineProps<{
    workspace: { id: string; name: string; color?: string | undefined; icon?: string | undefined };
    active?: boolean;
    expanded?: boolean;
    // The sum of its projects' tallies, so a folded workspace still says one inside waits.
    attention: Attention;
    dropTarget?: boolean;
    // Draggable so the row can be lifted to reorder the sidebar. Off by default; MainLayout
    // turns it on once the cloud list is in hand, matching the project rows below it.
    draggable?: boolean;
    // Its menu is open: the «⋮» stays on screen (and the mark hidden) while the pointer is away.
    menuOpen?: boolean;
  }>(),
  { active: false, expanded: true, dropTarget: false, draggable: false, menuOpen: false },
);

const emit = defineEmits<{
  select: [];
  toggle: [];
  menu: [request: RowMenuRequest];
  proposals: [];
  dragstart: [id: string];
  dragend: [];
}>();

// Mirrors KRailItem: setData makes this a standards-conformant drag (Firefox needs it to
// start one at all), but the DROP reads the id from component state, not dataTransfer,
// because getData() returns '' during dragover under protected mode. A distinct MIME type
// keeps a workspace drag from being read as a project drag.
function onDragStart(e: DragEvent): void {
  if (!props.draggable) return;
  e.dataTransfer?.setData('application/x-kermanych-workspace', props.workspace.id);
  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
  emit('dragstart', props.workspace.id);
}

const { t } = useI18n();

// The mark is aria-hidden, so the breakdown reaches assistive tech through the row's label
// instead.
//
// Never a native `title`, which the OS draws as an unstyled square after ~1s.
const title = computed(() => props.workspace.name + describeAttention(props.attention, t));
// The same, each state beside its mark, as the project rows' (KRailItem).
const tip = computed(() => {
  const rows = attentionRows(props.attention, t);
  return rows.length ? { text: props.workspace.name, rows } : title.value;
});

// Each glyph control gets ONE string that is both its visible tip and its accessible name —
// the house rule KIconButton and MainLayout's «+» already follow. Diverging the two fails
// WCAG 2.5.3 Label in Name: a voice-control user speaks what they can see, and a name that
// does not contain it cannot be reached.
//
// Names are quoted because they are arbitrary text spliced into a Ukrainian sentence:
// «Дії з Особисте» is ungrammatical, «Дії з «Особисте»» is not.
const toggleLabel = computed(() =>
  props.expanded
    ? t('kit.workspaceRow.collapse', { name: props.workspace.name })
    : t('kit.workspaceRow.expand', { name: props.workspace.name }),
);
const menuLabel = computed(() => t('kit.workspaceRow.menu', { name: props.workspace.name }));

const proposalMark = computed(() => levelOf(props.attention) === 'proposal');
const proposalLabel = computed(() => t('kit.attention.openProposals', { name: props.workspace.name }));

const bodyEl = ref<HTMLButtonElement | null>(null);

function onContextMenu(e: MouseEvent): void {
  if (bodyEl.value) emit('menu', pointMenuRequest(e, bodyEl.value));
}
</script>

<template>
  <div
    class="k-ws"
    :class="{ 'k-ws--active': active, 'k-ws--drop': dropTarget, 'k-ws--menu': menuOpen, 'k-ws--proposals': proposalMark }"
    :draggable="draggable"
    @dragstart="onDragStart"
    @dragend="emit('dragend')"
    @contextmenu.prevent="onContextMenu"
  >
    <button
      class="k-ws__chevron"
      type="button"
      :aria-expanded="expanded"
      :aria-label="toggleLabel"
      v-tip="toggleLabel"
      @click.stop="emit('toggle')"
    ><span class="k-ws__caret" :class="{ 'k-ws__caret--open': expanded }" aria-hidden="true"></span></button>
    <button
      ref="bodyEl"
      class="k-ws__body"
      type="button"
      v-tip="tip"
      :aria-label="title"
      :aria-pressed="active"
      @click="emit('select')"
    >
      <span
        v-if="workspace.icon"
        class="k-ws__emoji"
        aria-hidden="true"
      >{{ workspace.icon }}</span>
      <span
        v-else
        class="k-ws__dot"
        :style="workspace.color ? { background: workspace.color } : undefined"
        aria-hidden="true"
      ></span>
      <span class="k-ws__name">{{ workspace.name }}</span>
    </button>
    <!-- The row's right end is ONE 28px slot, and the attention mark and the «⋮» take turns
         in it: the mark while the row rests, the button while it is pointed at, its
         control is focused or its menu is open. They cannot share it — a slot wide enough for
         both would push this row's mark 28px out of the column KNavItem and KRailItem keep
         theirs in, which is exactly the raggedness this replaced — and they must not reflow
         into each other either, so the slot's width is fixed and neither move nor truncate the
         name when the swap happens. Nothing is lost while the «⋮» shows: the mark is
         decoration here (aria-hidden), and the row's own label carries it.
         The «чекає рішення» mark is a button, so it stays and the «⋮» comes up left of it. -->
    <span class="k-ws__end">
      <button
        v-if="proposalMark"
        class="k-ws__proposals"
        type="button"
        v-tip="{ text: proposalLabel, rows: attentionRows(attention, t) }"
        :aria-label="proposalLabel"
        @click.stop="emit('proposals')"
      ><KAttentionBadge :attention="attention" /></button>
      <KAttentionBadge v-else class="k-ws__count" :attention="attention" />
      <button
        class="k-ws__more"
        type="button"
        v-tip="menuLabel"
        :aria-label="menuLabel"
        aria-haspopup="menu"
        :aria-expanded="menuOpen"
        @click.stop="emit('menu', buttonMenuRequest($event.currentTarget as HTMLElement))"
      ><KIcon name="moreVertical" /></button>
    </span>
  </div>
</template>

<style scoped lang="scss">
// The 30px sidebar row (see KNavItem for the box), here built from the 28px control boxes
// inside it plus the 1px border on each side rather than from padding. The 20px line box
// is the same one the other two rows use, so the name and the counter centre on whole
// pixels inside that 28px interior.
.k-ws {
  display: flex;
  align-items: center;
  gap: 2px;
  font-family: var(--k-font-ui);
  line-height: 20px;
  border-radius: var(--k-r);
  border: 1px solid transparent;
  transition: background 0.12s;

  // The row is the tree's primary target, so it answers the pointer like KRailItem does.
  // Skipped while active: the hover tint and the active tint are neighbours on the surface
  // ladder, and swapping one for the other reads as the selection moving. An open menu holds
  // the tint, so the row it belongs to stays marked.
  &:hover:not(.k-ws--active),
  &.k-ws--menu:not(.k-ws--active) {
    background: var(--k-surface);
  }
}

.k-ws--active {
  background: var(--k-surface2);
}

// The drop affordance has to read at a glance mid-drag, so it is a border, not a
// background: a background change is indistinguishable from the active row.
.k-ws--drop {
  border-color: var(--k-accent);
}

// Two 28x28 glyph boxes taken from KIconButton rather than guessed with padding: 28 clears
// the 24x24 minimum of WCAG 2.5.8 and matches every other icon control in the app.
// Borderless, because a rule around each of these would fence the row into three visible
// boxes.
.k-ws__chevron,
.k-ws__more {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 28px;
  height: 28px;
  padding: 0;
  background: none;
  border: none;
  color: var(--k-muted);
  cursor: pointer;
  line-height: 1;
  border-radius: var(--k-r);
  transition: color 0.12s, opacity 0.12s;

  &:hover {
    color: var(--k-text);
  }

  &:focus-visible {
    outline: 1px solid var(--k-accent);
    outline-offset: 1px;
  }
}

// The fold marker is DRAWN, not typed. As a ▾/▸ glyph it sat ~1.6px below the row's centre
// line and no font-size cured it: `--k-font-ui` is the system UI face, which carries no
// geometric-shapes glyph, so the triangle came from a fallback whose 17/4 ascent/descent
// put the baseline of a `line-height: 1` box 6.5px under its own middle — the arrow visibly
// hung below the dot and the name beside it. A clipped box has no baseline to drift: its
// ink IS its box, so flex centring lands it on the row's centre on every platform.
//
// 6x10 keeps the ink at the weight the 18px glyph had, and both it and its 90°-rotated
// footprint (10x6) leave even margins inside the 28x28 hit box, so every edge is on a whole
// pixel in both states.
.k-ws__caret {
  width: 6px;
  height: 10px;
  background: currentColor;
  clip-path: polygon(0 0, 100% 50%, 0 100%);
}

.k-ws__caret--open {
  transform: rotate(90deg);
}

// Secondary action, so it stays out of the way until the row is pointed at — but keyboard
// users never hover, and an invisible tab stop is a trap. Focus reveals it too, which is
// why this is opacity and not `display: none`: a hidden button is not focusable at all.
// An open menu keeps it, so the operator sees which row the menu belongs to.
//
// Pinned over the slot instead of sitting in it, so the 28px box it needs is not also
// charged to the counter beside it. Offsets resolve against the slot's padding box, so
// `right: 0` is the row's inner edge — the same edge the chevron's box starts from.
.k-ws__more {
  position: absolute;
  top: 0;
  right: 0;
  opacity: 0;
  --k-icon-size: var(--k-icon-sm);
}

.k-ws:hover .k-ws__more,
.k-ws--menu .k-ws__more,
.k-ws__more:focus-visible {
  opacity: 1;
}

// The two occupants of the slot are stacked, so the one that is not wanted has to go
// quiet as the other arrives — otherwise the «⋮» is drawn straight over the mark.
// `visibility`, not `opacity`: the waiting-for-an-answer mark pulses by animating opacity,
// and an animation outranks this rule, so an opacity hide let it blink through the «⋮».
.k-ws:hover .k-ws__count,
.k-ws--menu .k-ws__count,
.k-ws:has(.k-ws__more:focus-visible) .k-ws__count {
  visibility: hidden;
}

// 24px around the 16px pill, which stays in the marks' column.
.k-ws__proposals {
  display: flex;
  align-items: center;
  height: 24px;
  margin-right: -4px;
  padding: 0 4px;
  border: none;
  border-radius: var(--k-r);
  background: transparent;
  cursor: pointer;
  transition: background 0.12s;

  &:hover {
    background: color-mix(in srgb, var(--k-state-waiting) 22%, transparent);
  }

  &:focus-visible {
    outline: 1px solid var(--k-accent);
    outline-offset: 1px;
  }
}

// Over the end of the name there, so filled with the row's own tint.
.k-ws--proposals .k-ws__more {
  right: 35px;
  background: var(--k-surface);
}
.k-ws--proposals.k-ws--active .k-ws__more {
  background: var(--k-surface2);
}

.k-ws__body {
  display: flex;
  align-items: center;
  gap: var(--k-sp-2);
  flex: 1;
  min-width: 0;
  background: none;
  border: none;
  color: var(--k-text);
  cursor: pointer;
  font-size: var(--k-fs-base);
  min-height: 28px;
  padding: 0 2px;
  text-align: left;
  border-radius: var(--k-r);

  &:focus-visible {
    outline: 1px solid var(--k-accent);
    outline-offset: 1px;
  }
}

// The workspace's colour, and the row's only chrome — a neutral token when it has none,
// so the name never shifts sideways between coloured and uncoloured workspaces.
.k-ws__dot {
  width: 8px;
  height: 8px;
  flex: none;
  border-radius: var(--k-r-pill);
  background: var(--k-line-strong);
}

// The emoji marker takes the dot's place. Centred in a box the same WIDTH the dot column
// occupies inside the body's gap, so a name sits at the same x whether its workspace shows
// a dot or an emoji — the glyph overflows the 8px box symmetrically rather than pushing the
// name across. line-height:1 keeps it on the row's centre line like every other glyph here.
.k-ws__emoji {
  flex: none;
  width: 8px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 14px;
  line-height: 1;
}

.k-ws__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: var(--k-fw-medium);
}

// The right-end slot the mark and the «+» share. 28px wide because that is the button
// pinned inside it, and the 12px of padding is the rail's indicator gutter: it puts this
// mark's right edge exactly where KNavItem's counter and KRailItem's mark sit.
// `min-width`, not `width`, so a three-digit count widens the slot instead of spilling
// over the name.
.k-ws__end {
  position: relative;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  min-width: 28px;
  height: 28px;
  padding-right: var(--k-sp-3);
}
</style>
