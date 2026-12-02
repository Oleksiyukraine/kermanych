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
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { McpRailEntry } from '@kermanych/core';
import { initialsOf } from '../../lib/initials';
import { describeAttention, type Attention } from '../../lib/attention';
import KAttentionBadge from './KAttentionBadge.vue';
import KIcon from './KIcon.vue';

// A project row in the left sidebar. The name plus the attention mark on the right
// (KAttentionBadge): whether an agent waits for an answer, has failed, is running, or has
// left a result nobody opened — and no mark when nothing is going on. Binding state stays
// in the tooltip — one indicator cannot carry two meanings, and «does this project need me»
// is the question the rail gets scanned for. The active row gets a subtle surface
// highlight — no colour fill, no initials chip. A project where «Посіпака» is activated on this
// machine (docs/specs/2026-10-23-minion-auto-run.md, decision 6) carries its bot mark before the
// name: it says the backlog may move without the operator, not that anything waits. Right of it,
// the project's MCP mark (docs/specs/2026-12-02-sidebar-mcp-mark.md): a plug whose tooltip lists
// the servers its sessions get, grey with advice on adding one when there are none.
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
    // The project's MCP servers (stores/mcp-summary.ts); absent while unknown or unbound, and
    // then there is no mark at all.
    mcp?: McpRailEntry | undefined;
  }>(),
  { indent: false, draggable: false, minion: false, mcp: undefined },
);

const emit = defineEmits<{ dragstart: [id: string]; dragend: [] }>();

const { t } = useI18n();

const stateHint = (state: RailProject['state']): string =>
  state === 'unbound' ? t('kit.railItem.unbound') : state === 'orphan' ? t('kit.railItem.orphan') : '';

// The mark is aria-hidden, so the breakdown travels to assistive tech through the button's
// label instead.
//
// Feeds `v-tip` (src/lib/tip.ts) AND `aria-label`, never the native `title`: the rail is the
// most-hovered surface in the app, and `title` drew the OS rectangle there — square, delayed,
// and the one bubble in the UI the app does not style.
const title = computed(
  () =>
    props.project.name +
    stateHint(props.project.state) +
    (props.minion ? t('kit.railItem.minion') : '') +
    describeAttention(props.attention, t),
);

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
  return lines.join('\n');
});

// The mark is aria-hidden like the others, so the button's label carries its names.
const label = computed(() => {
  const m = props.mcp;
  if (!m) return title.value;
  return (
    title.value +
    (m.servers.length ? t('kit.railItem.mcpLabel', { names: m.servers.map((s) => s.name).join(', ') }) : t('kit.railItem.mcpLabelNone'))
  );
});
const initials = computed(() => initialsOf(props.project.name, '#'));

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
  <button
    class="k-rail"
    :class="{ 'k-rail--active': active, 'k-rail--indent': indent }"
    type="button"
    v-tip="title"
    :aria-label="label"
    :aria-pressed="active"
    :draggable="draggable"
    @dragstart="onDragStart"
    @dragend="emit('dragend')"
  >
    <span class="k-rail__initials" aria-hidden="true">{{ initials }}</span>
    <!-- Aria-hidden like the badge: the button's label says it. `k-rail__minion` names the slot
         so the minified rail can hide it with the name. -->
    <KIcon v-if="minion" name="minion" class="k-rail__minion" />
    <!-- Its own bubble, over the row's: hovering the plug swaps the row's tooltip for the list. -->
    <span v-if="mcp" class="k-rail__mcp" :class="`k-rail__mcp--${mcpTone}`" v-tip.lines="mcpTip" aria-hidden="true">
      <KIcon name="integrations" />
    </span>
    <span class="k-rail__name">{{ project.name }}</span>
    <!-- `k-rail__agents` names the slot so the minified rail (MainLayout's .shell--min)
         can hide it; the look lives in KAttentionBadge. -->
    <KAttentionBadge class="k-rail__agents" :attention="attention" />
  </button>
</template>

<style scoped lang="scss">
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

  &:hover:not(.k-rail--active) {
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
