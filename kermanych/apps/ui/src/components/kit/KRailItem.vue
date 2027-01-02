<script lang="ts">
// The rail tile's view model. MainLayout builds it by joining the CLOUD project list (what
// exists for the whole team) with the LOCAL project rows (what this machine can actually
// run), so the tile renders the binding state without importing either store:
//   bound   — a local row with a localRepoPath; agents can be launched here.
//   unbound — the project exists in the cloud, this machine has no repo for it yet.
//   orphan  — a local row whose cloud project is gone (sync's prune kept it because it
//             still owns sessions); its agents stay usable, nothing new should start.
export type RailProject = {
  id: string;
  name: string;
  color?: string | undefined;
  state: 'bound' | 'unbound' | 'orphan';
};
</script>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { McpRailEntry } from '@kermanych/core';
import { initialsOf } from '../../lib/initials';
import { attentionRows, describeAttention, levelOf, type Attention } from '../../lib/attention';
import { buttonMenuRequest, pointMenuRequest, type RowMenuRequest } from '../../lib/row-menu';
import KAttentionBadge from './KAttentionBadge.vue';
import KIcon from './KIcon.vue';

// A project row in the left sidebar. The name plus the attention mark on the right
// (KAttentionBadge): whether an agent waits for an answer, has failed, is running, or has
// left a result nobody opened — and no mark when nothing is going on. Binding state stays
// in the tooltip — one indicator cannot carry two meanings, and «does this project need me»
// is the question the rail gets scanned for. The active row gets a subtle surface
// highlight — no colour fill, no initials chip. A project where «Посіпака» is activated on this
// machine (docs/specs/2026-10-23-minion-auto-run.md, decision 6) carries its bot mark before the
// name: it says the backlog may move without the operator, not that anything waits. With
// `minionLink` on (the sidebar, docs/specs/2026-12-17-sidebar-minion-link.md) the mark stands on
// every row, faint where the minion is not activated, and is a button to «Посіпака»'s page — a
// sibling laid over a placeholder in the row, for the same reason as the «⋮» below. Right of it,
// the project's MCP mark (docs/specs/2026-12-02-sidebar-mcp-mark.md): a plug whose tooltip lists
// the servers its sessions get, grey with advice on adding one when there are none. With
// `mcpLink` on (the sidebar, docs/specs/2026-12-18-sidebar-mcp-link.md) the plug is a button to
// the project's «ШІ-команда» → «MCP-сервери», laid over a placeholder like the bot's.
//
// With `proposalLink` on (the sidebar) the «чекає рішення» mark is a button to the session whose
// proposed tasks wait, laid over the mark in the row. It stays put under the pointer: the «⋮» comes
// up left of it instead of in its place.
//
// With `menu` on (the sidebar, not the header switcher) the row carries the «⋮» of its menu
// (docs/specs/2026-12-12-sidebar-item-menu.md): on hover or focus it takes the attention mark's
// place, as the workspace row's does, and a right click opens the same menu at the pointer. The
// root is therefore a wrapper around two sibling buttons — a button inside the row's button
// would be invalid HTML. Fallthrough attributes (`@click`, `class`, the switcher's
// `role="menuitem"` and `data-switcher-item`) still land on the row's button, as they did when
// it was the root: everything outside reads that button as the row.
defineOptions({ inheritAttrs: false });

const props = withDefaults(
  defineProps<{
    project: RailProject;
    active?: boolean;
    attention: Attention;
    // Nested under a workspace row in the tree.
    indent?: boolean;
    // Draggable so it can be moved to another workspace. Off by default: a local-only
    // project has no cloud row and therefore nowhere to move to.
    draggable?: boolean;
    // «Посіпака» is activated for this project on this machine (MinionState.projects).
    minion?: boolean;
    // The mark is on every row and opens «Посіпака»'s page (`minion` event); faint while `minion`
    // is off. Off in the header switcher, whose rows only select: there the mark shows only
    // where the minion is active, and is not a control.
    minionLink?: boolean;
    // The project's MCP servers (stores/mcp-summary.ts); absent while unknown or unbound, and
    // then there is no mark at all.
    mcp?: McpRailEntry | undefined;
    // The plug opens the project's MCP servers (`openMcp` event). Off in the header switcher and
    // the gallery's plain rail, where the plug only shows.
    mcpLink?: boolean;
    // The «чекає рішення» mark opens the tasks that wait (`proposals` event). Off in the header
    // switcher, whose rows only select.
    proposalLink?: boolean;
    // The row offers its menu («⋮» + right click). Off in the header switcher.
    menu?: boolean;
    // Its menu is open: the «⋮» stays on screen while the pointer is away.
    menuOpen?: boolean;
  }>(),
  {
    indent: false,
    draggable: false,
    minion: false,
    minionLink: false,
    mcp: undefined,
    mcpLink: false,
    proposalLink: false,
    menu: false,
    menuOpen: false,
  },
);

const emit = defineEmits<{
  dragstart: [id: string];
  dragend: [];
  menu: [request: RowMenuRequest];
  minion: [];
  openMcp: [];
  proposals: [];
}>();

const { t } = useI18n();

const stateHint = (state: RailProject['state']): string =>
  state === 'unbound' ? t('kit.railItem.unbound') : state === 'orphan' ? t('kit.railItem.orphan') : '';

// The mark is aria-hidden, so the breakdown travels to assistive tech through the button's
// label instead.
//
// Never the native `title`: the rail is the most-hovered surface in the app, and `title` drew the
// OS rectangle there — square, delayed, and the one bubble in the UI the app does not style.
const base = computed(() => props.project.name + stateHint(props.project.state) + (props.minion ? t('kit.railItem.minion') : ''));
const title = computed(() => base.value + describeAttention(props.attention, t));
// The same as `title`, each state on a row of its own beside its mark: the legend of the colours.
const tip = computed(() => {
  const rows = attentionRows(props.attention, t);
  return rows.length ? { text: base.value, rows } : title.value;
});

// `off` — nothing a session gets; `warn` — a variable set nowhere or a file that does not parse
// (either breaks a server silently); `on` — the rest.
const mcpTone = computed(() => {
  const m = props.mcp;
  if (!m) return undefined;
  if (m.errors.length || m.servers.some((s) => s.unset.length)) return 'warn';
  return m.servers.length ? 'on' : 'off';
});

// One item per line (`v-tip.lines`): the servers, then what keeps the list from being whole.
const mcpTip = computed(() => {
  const m = props.mcp;
  if (!m) return '';
  const lines = m.servers.length
    ? [
        t('kit.railItem.mcpCount', { count: m.servers.length }),
        ...m.servers.map((s) =>
          [s.name, s.seenBy.join(', '), s.unset.length ? t('kit.railItem.mcpUnset', { vars: s.unset.join(', ') }) : '']
            .filter(Boolean)
            .join(' · '),
        ),
      ]
    : [t('kit.railItem.mcpNone'), t('kit.railItem.mcpHowTo'), t('kit.railItem.mcpCommit')];
  if (m.hidden.length) lines.push(t('kit.railItem.mcpHidden', { names: m.hidden.join(', ') }));
  if (m.errors.length) lines.push(t('kit.railItem.mcpErrors', { files: m.errors.join(', ') }));
  if (props.mcpLink) lines.push(t('kit.railItem.mcpOpenHint'));
  return lines.join('\n');
});
const mcpLinkLabel = computed(() => t('kit.railItem.mcpOpen', { name: props.project.name }));

// The mark is aria-hidden like the others, so the button's label carries its names.
const label = computed(() => {
  const m = props.mcp;
  if (!m) return title.value;
  return (
    title.value +
    (m.servers.length ? t('kit.railItem.mcpLabel', { names: m.servers.map((s) => s.name).join(', ') }) : t('kit.railItem.mcpLabelNone'))
  );
});
const proposalMark = computed(() => props.proposalLink && levelOf(props.attention) === 'proposal');
const proposalLabel = computed(() => t('kit.attention.openProposals', { name: props.project.name }));
const initials = computed(() => initialsOf(props.project.name, '#'));
const menuLabel = computed(() => t('kit.railItem.menu', { name: props.project.name }));
const minionLabel = computed(() =>
  t(props.minion ? 'kit.railItem.minionOn' : 'kit.railItem.minionOff', { name: props.project.name }),
);

const rowEl = ref<HTMLButtonElement | null>(null);

function onContextMenu(e: MouseEvent): void {
  if (!props.menu || !rowEl.value) return;
  e.preventDefault();
  emit('menu', pointMenuRequest(e, rowEl.value));
}

// `setData` is what makes this a standards-conformant drag, but the DROP cannot read it
// back: under the protected-mode rules `getData()` returns '' during `dragover`, which
// exposes the types and nothing else. So the id also travels up through `dragstart` and
// the consumer keeps it in component state.
function onDragStart(e: DragEvent): void {
  if (!props.draggable) return;
  e.dataTransfer?.setData('application/x-kermanych-project', props.project.id);
  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
  emit('dragstart', props.project.id);
}
</script>

<template>
  <div class="k-rail-row" :class="{ 'k-rail-row--more': menu, 'k-rail-row--menu': menuOpen, 'k-rail-row--proposals': proposalMark }" @contextmenu="onContextMenu">
    <button
      ref="rowEl"
      v-bind="$attrs"
      class="k-rail"
      :class="{ 'k-rail--active': active, 'k-rail--indent': indent }"
      type="button"
      v-tip="tip"
      :aria-label="label"
      :aria-pressed="active"
      :draggable="draggable"
      @dragstart="onDragStart"
      @dragend="emit('dragend')"
    >
      <span class="k-rail__initials" aria-hidden="true">{{ initials }}</span>
      <!-- Aria-hidden like the badge: the button's label says it. `k-rail__minion` names the slot
           so the minified rail can hide it with the name. -->
      <span v-if="minionLink" class="k-rail__minion k-rail__minion-slot" aria-hidden="true"></span>
      <KIcon v-else-if="minion" name="minion" class="k-rail__minion" />
      <!-- With `mcpLink` only a placeholder: the plug is the button laid over it below. -->
      <span v-if="mcp && mcpLink" class="k-rail__mcp k-rail__mcp-slot" aria-hidden="true"></span>
      <!-- Its own bubble, over the row's: hovering the plug swaps the row's tooltip for the list. -->
      <span v-else-if="mcp" class="k-rail__mcp" :class="`k-rail__mcp--${mcpTone}`" v-tip.lines="mcpTip" aria-hidden="true">
        <KIcon name="integrations" />
      </span>
      <span class="k-rail__name">{{ project.name }}</span>
      <!-- `k-rail__agents` names the slot so the minified rail (MainLayout's .shell--min)
           can hide it; the look lives in KAttentionBadge. -->
      <KAttentionBadge class="k-rail__agents" :attention="attention" />
    </button>
    <!-- Over the placeholder above, same box and column. `k-rail__minion` lets the minified rail
         hide it together with the placeholder. -->
    <button
      v-if="minionLink"
      class="k-rail__minion k-rail__minion-link"
      :class="{ 'k-rail__minion-link--off': !minion, 'k-rail__minion-link--indent': indent }"
      type="button"
      v-tip="minionLabel"
      :aria-label="minionLabel"
      @click.stop="emit('minion')"
    ><KIcon name="minion" /></button>
    <!-- Over the plug's placeholder, as the bot's button is over its own. `k-rail__mcp` lets the
         minified rail hide it with the placeholder; the list rides in its tooltip. -->
    <button
      v-if="mcp && mcpLink"
      class="k-rail__mcp k-rail__mcp-link"
      :class="[
        `k-rail__mcp--${mcpTone}`,
        {
          'k-rail__mcp-link--indent': indent,
          'k-rail__mcp-link--after-minion': minionLink || minion,
        },
      ]"
      type="button"
      v-tip.lines="mcpTip"
      :aria-label="mcpLinkLabel"
      @click.stop="emit('openMcp')"
    ><KIcon name="integrations" /></button>
    <!-- Over the mark in the row, which keeps the place. `k-rail__proposals` lets the minified rail
         hide it with the mark. -->
    <button
      v-if="proposalMark"
      class="k-rail__proposals"
      type="button"
      v-tip="{ text: proposalLabel, rows: attentionRows(attention, t) }"
      :aria-label="proposalLabel"
      @click.stop="emit('proposals')"
    ><KAttentionBadge :attention="attention" /></button>
    <!-- Over the mark's slot, not in the row: it takes turns with the mark (hover, focus, open
         menu) and the name never reflows when it appears. `k-rail__more` names it so the
         minified rail hides it; the right click is the way to the menu there. -->
    <button
      v-if="menu"
      class="k-rail__more"
      :class="{ 'k-rail__more--active': active }"
      type="button"
      v-tip="menuLabel"
      :aria-label="menuLabel"
      aria-haspopup="menu"
      :aria-expanded="menuOpen"
      @click.stop="emit('menu', buttonMenuRequest($event.currentTarget as HTMLElement))"
    ><KIcon name="moreVertical" /></button>
  </div>
</template>

<style scoped lang="scss">
// The wrapper only positions the «⋮» over the row; the row's box is still `.k-rail`.
.k-rail-row {
  position: relative;
}

// The 30px sidebar row (see KNavItem for the box): 4px padding + a 20px line box + the
// 1px border on each side. The right padding is the rail's 12px indicator gutter, so this
// row's badge lands in the same column as KNavItem's counter and KWorkspaceRow's — the
// three used to sit at 9, 13 and 33px from the row's edge.
.k-rail {
  display: flex;
  align-items: center;
  gap: var(--k-sp-2);
  width: 100%;
  padding: var(--k-sp-1) var(--k-sp-3);
  line-height: 20px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--k-muted);
  cursor: pointer;
  border-radius: var(--k-r);
  text-align: left;
  transition: background 0.12s, color 0.12s;

  // On the wrapper's hover, not the button's: the «⋮» is a sibling laid over the row, and the
  // tint must not drop while the pointer is on it. An open menu holds the tint too.
  .k-rail-row:hover &:not(.k-rail--active),
  .k-rail-row--menu &:not(.k-rail--active) {
    background: var(--k-surface);
    color: var(--k-text);
  }

  &:focus-visible {
    outline: 1px solid var(--k-accent);
    outline-offset: 1px;
  }
}

.k-rail--active {
  background: var(--k-surface2);
  color: var(--k-text);
}

// KWorkspaceRow's «⋮» box: 28x28 on the row's inner edge, so the two rows' buttons stand in
// one column. Filled with the row's own tint, so it covers the end of a long name cleanly
// instead of the name reflowing when it appears.
.k-rail__more {
  position: absolute;
  top: 1px;
  right: 1px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: var(--k-r);
  background: var(--k-surface);
  color: var(--k-muted);
  cursor: pointer;
  opacity: 0;
  transition: color 0.12s, opacity 0.12s;
  --k-icon-size: var(--k-icon-sm);

  &:hover {
    color: var(--k-text);
  }

  &:focus-visible {
    outline: 1px solid var(--k-accent);
    outline-offset: 1px;
  }
}

.k-rail__more--active {
  background: var(--k-surface2);
}

// Shown on hover, on keyboard focus (an invisible tab stop is a trap — hence opacity, not
// `display: none`) and while its menu is open; the mark under it goes quiet meanwhile.
// `visibility` for the mark, as in KWorkspaceRow: its pulse animates opacity.
.k-rail-row:hover .k-rail__more,
.k-rail-row--menu .k-rail__more,
.k-rail__more:focus-visible {
  opacity: 1;
}

.k-rail-row--more:hover .k-rail__agents,
.k-rail-row--menu .k-rail__agents,
.k-rail-row:has(.k-rail__more:focus-visible) .k-rail__agents {
  visibility: hidden;
}

// The mark under the button only keeps the place.
.k-rail-row--proposals .k-rail__agents {
  visibility: hidden;
}

// 24px around the 16px pill, its centre on the mark's: the row's border and right padding, less the
// 4px the box is wider than the pill on each side.
.k-rail__proposals {
  position: absolute;
  top: 50%;
  right: calc(1px + var(--k-sp-3) - 4px);
  display: flex;
  align-items: center;
  height: 24px;
  padding: 0 4px;
  border: none;
  border-radius: var(--k-r);
  background: transparent;
  cursor: pointer;
  transform: translateY(-50%);
  transition: background 0.12s;

  &:hover {
    background: color-mix(in srgb, var(--k-state-waiting) 22%, transparent);
  }

  &:focus-visible {
    outline: 1px solid var(--k-accent);
    outline-offset: 1px;
  }
}

.k-rail-row--proposals .k-rail__more {
  right: 36px;
}

// Nested under a workspace row: the child's name starts where the PARENT's name starts, so
// the tree reads as a tree instead of hanging its children out to the left. Both offsets are
// measured from the same edge and both include a 1px border, so they cancel:
//
//   parent .k-ws__name = 28 chevron + 2 row gap + 2 body padding + 8 dot + 8 dot gap = 48
//   child  .k-rail__name = padding-left                                              = 48
//
// A literal rather than a spacing token because it tracks KWorkspaceRow's internals, not the
// 8pt rhythm — change the chevron box or the dot there and this has to move with it.
.k-rail--indent {
  padding-left: 48px;
}

.k-rail__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--k-fs-base);
}

// The muted ink of the row, never the accent: the mark is a standing state of the project, and
// the accent belongs to the attention badge.
.k-rail__minion {
  --k-icon-size: var(--k-icon-sm);
  color: var(--k-muted);
}

// Holds the mark's place in the row so the name never moves; the button lies over it.
.k-rail__minion-slot {
  flex: none;
  width: var(--k-icon-sm);
  height: var(--k-icon-sm);
}

// A 20px hit box centred on the slot: the row's border + its left padding, less the 3px the box
// is wider than the icon on each side.
.k-rail__minion-link {
  position: absolute;
  top: 50%;
  left: calc(1px + var(--k-sp-3) - 3px);
  display: flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: none;
  border-radius: var(--k-r);
  background: transparent;
  cursor: pointer;
  transform: translateY(-50%);
  transition: color 0.12s, opacity 0.12s;

  &:hover {
    color: var(--k-text);
  }

  &:focus-visible {
    outline: 1px solid var(--k-accent);
    outline-offset: 1px;
  }
}

// Matches `.k-rail--indent`'s 48px padding.
.k-rail__minion-link--indent {
  left: calc(1px + 48px - 3px);
}

// Not activated: the faint grey of the MCP mark's «nothing connected», not the error red — on
// most projects the minion is off by choice, and red belongs to the attention badge.
.k-rail__minion-link--off {
  color: var(--k-faint);
  opacity: 0.6;

  &:hover,
  &:focus-visible {
    opacity: 1;
  }
}

// The plug is `KToolCommandsRow`'s MCP mark. Its colours stay off the accent and the green, which
// belong to the attention badge: the row's text ink when servers are there, the warning colour
// when one of them cannot start as written, the faint grey when there is none.
.k-rail__mcp {
  display: inline-flex;
  flex: none;
  --k-icon-size: var(--k-icon-sm);
}
.k-rail__mcp--on {
  color: var(--k-text);
}
.k-rail__mcp--warn {
  color: var(--k-warning);
}
.k-rail__mcp--off {
  color: var(--k-faint);
  opacity: 0.6;
}

// Holds the plug's place in the row so the name never moves; the button lies over it.
.k-rail__mcp-slot {
  width: var(--k-icon-sm);
  height: var(--k-icon-sm);
}

// The bot's 20px hit box, one column further: past the row's left padding, and past the bot's
// slot and the row's gap when the bot stands before it.
.k-rail__mcp-link {
  --mcp-left: var(--k-sp-3);
  position: absolute;
  top: 50%;
  left: calc(1px + var(--mcp-left) - 3px);
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: none;
  border-radius: var(--k-r);
  background: transparent;
  cursor: pointer;
  transform: translateY(-50%);
  transition: color 0.12s, opacity 0.12s;

  &:hover,
  &:focus-visible {
    opacity: 1;
  }

  &:focus-visible {
    outline: 1px solid var(--k-accent);
    outline-offset: 1px;
  }
}

// Matches `.k-rail--indent`'s 48px padding.
.k-rail__mcp-link--indent {
  --mcp-left: 48px;
}

.k-rail__mcp-link--after-minion {
  left: calc(1px + var(--mcp-left) + var(--k-icon-sm) + var(--k-sp-2) - 3px);
}

// Compact tile shown only in the minified rail; the parent toggles it on via .shell--min.
.k-rail__initials {
  display: none;
  flex: none;
  width: 28px;
  height: 28px;
  align-items: center;
  justify-content: center;
  border-radius: var(--k-r);
  background: var(--k-surface2);
  color: var(--k-text);
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-xs);
  font-weight: var(--k-fw-semibold);
}
</style>
