<template>
  <section class="k-rb">
    <button
      v-if="block.request"
      type="button"
      class="k-rb__head"
      :aria-expanded="shown"
      @pointerdown="onHeadDown"
      @click="onHead"
    >
      <span class="k-rb__bar" aria-hidden="true"></span>
      <!-- Said in a voice conversation: the text is a speech transcript, with its slips. -->
      <span v-if="block.request.via === 'voice'" class="k-rb__voice" role="img" :aria-label="t('kit.requestBlock.voice')" v-tip="t('kit.requestBlock.voice')">
        <KIcon name="mic" />
      </span>
      <!-- It waited for a slot and never reached the agent: the notice under it says why. -->
      <span v-if="block.request.undelivered" class="k-rb__from k-rb__from--undelivered mono">{{ t('kit.requestBlock.undelivered') }}</span>
      <!-- Kermanych's own message (a PR request, an added repository, a resume): one line, open
           or not — its full text is behind «Показати інструкцію» below
           (docs/specs/2026-12-22-collapse-kermanych-instructions.md). -->
      <span v-if="instruction" class="k-rb__from mono" v-tip="t('kit.requestBlock.instructionTip')">{{ t('kit.requestBlock.instructionMark') }}</span>
      <span v-if="instruction" v-tip.overflow="headline" class="k-rb__tx k-rb__tx--instr">{{ headline }}</span>
      <!-- `.trim()`: a whitespace-only request is as empty as a missing one, and would
           otherwise render a blank header line instead of the attachment placeholder. -->
      <span v-else class="k-rb__tx" :class="{ 'k-rb__tx--full': shown }">{{ block.request.text.trim() || t('kit.requestBlock.attachment') }}</span>
      <span v-if="!shown" class="k-rb__sum mono">{{ summary }}</span>
      <span v-else class="k-rb__time mono">{{ clock }}</span>
    </button>

    <template v-if="shown && instruction && foldsMore">
      <button type="button" class="k-rb__instr-toggle mono" :aria-expanded="instructionOpen" @click="instructionOpen = !instructionOpen">
        {{ instructionOpen ? t('kit.requestBlock.instructionHide') : t('kit.requestBlock.instructionShow', { count: lineCount }, lineCount) }}
      </button>
      <div v-if="instructionOpen" class="k-rb__instr">{{ block.request!.text.trim() }}</div>
    </template>

    <!-- The operator's attachments. `buildChatBlocks` keeps `user_text` out of `items`, so
         this is the only place they can render; gated on `shown` to keep the collapsed row
         one line, and outside the header because a button may not contain images. -->
    <div v-if="shown && block.request?.images?.length" class="k-rb__imgs">
      <KImageThumb
        v-for="(src, n) in block.request.images"
        :key="n"
        :src="src"
        :group="block.request.images"
        :index="n"
        class="k-rb__img"
        :alt="t('kit.requestBlock.attachmentAlt')"
      />
    </div>

    <template v-if="shown">
      <template v-for="(item, i) in rows" :key="i">
        <div v-if="item.kind === 'group'" class="k-rb__group">
          <button type="button" class="k-rb__grow" :aria-expanded="opened.has(i)" @click="toggle(i)">
            <span class="k-rb__g" :class="`k-rb__g--${item.status}`" role="img" :aria-label="statusLabel(item.status)">{{ GLYPH[item.status] }}</span>
            <span v-tip.overflow="item.tool" class="k-rb__gt">{{ item.tool }}</span>
            <span v-tip.overflow="groupTargets(item)" class="k-rb__gtg">{{ groupTargets(item) }}</span>
            <span class="k-rb__gx">×{{ item.members.length }}</span>
            <span class="k-rb__gst">{{ groupStatText(item.stat) }}</span>
            <span class="k-rb__gch" aria-hidden="true">{{ opened.has(i) ? '⌄' : '›' }}</span>
          </button>
          <div v-if="opened.has(i)" class="k-rb__members">
            <KToolRow v-for="m in item.members" :key="m.id" :entry="m" :session-id="sessionId" :expand-all="expandAll" />
          </div>
        </div>
        <KToolCommandsRow v-else-if="item.kind === 'commands'" class="k-rb__cmds" :notices="item.notices" :expand-all="expandAll" />
        <KLogBlock
          v-else-if="!item.muted || expandAll.on"
          :entry="item.entry"
          :session-id="sessionId"
          :expand-all="expandAll"
        />
      </template>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { instructionHeadline, type ChatBlock, type GroupStat, type ToolEntry } from '@kermanych/core';
import KLogBlock from './KLogBlock.vue';
import KToolRow from './KToolRow.vue';
import KToolCommandsRow from './KToolCommandsRow.vue';
import KIcon from './KIcon.vue';
import KImageThumb from './KImageThumb.vue';
import type { ExpandAllCommand } from '../../lib/expand-all';
import { dur, renderTime } from '../../lib/time';
import { usd } from '../../lib/format';

const props = defineProps<{ block: ChatBlock; sessionId: string; open: boolean; expandAll: ExpandAllCommand }>();

const { t, locale } = useI18n();
// A coalesced group's summed count plus its unit word, which core hands over as an i18n key
// so the whole row reads in the active locale. See core/chat-blocks.ts `groupStat`.
function groupStatText(stat?: GroupStat): string {
  if (!stat) return '';
  return stat.unitKey ? `${stat.count} ${t(stat.unitKey)}` : String(stat.count);
}

const open = ref(props.open);
// The live block is the open one: when a new request arrives this block stops being
// last, `open` flips to false and the finished work collapses to its summary row.
// A manual toggle survives, because the prop only changes when the tail moves.
watch(() => props.open, (v) => { open.value = v; });

// A block with no request — buildChatBlocks' "pre" block, holding startup notices and
// anything before the first user message — renders no header, so nothing could ever
// expand it. Its rows are always shown rather than silently unreachable.
const shown = computed(() => !props.block.request || open.value);

// The header is a button wrapping the operator's own prose, so a gesture that lands on it
// is either a click (toggle) or a selection (leave the block alone). The question asked is
// "did the pointer travel", not "is something selected": selection state at click time is
// unreliable — mousedown may already have collapsed it — while the drag terminus is not.
// A stationary click therefore always toggles, whatever is selected anywhere on the page,
// and keyboard activation (`detail === 0`) is never suppressed.
//
// Travel only reads as a selection while the block is expanded: `user-select: text` lives
// on `.k-rb__tx--full` alone, so on the collapsed one-liner there is nothing to select and
// a shaky click is only ever a click. Suppressing it there would swallow the operator's
// press for the sake of a selection that cannot happen.
const DRAG_SLOP = 4;
let downX = 0;
let downY = 0;
function onHeadDown(e: PointerEvent): void {
  downX = e.clientX;
  downY = e.clientY;
}
function onHead(e: MouseEvent): void {
  // Double- and triple-click select a word or the whole message; neither is a toggle.
  if (e.detail > 1) return;
  if (shown.value && e.detail > 0 && Math.hypot(e.clientX - downX, e.clientY - downY) > DRAG_SLOP) return;
  open.value = !open.value;
}

// Kermanych's own message folds to its first line: nobody reads a screen of PR instructions to
// follow the log. The text stays one click away, and «розгорнути все» opens it with the rest.
const instruction = computed(() => props.block.request?.from === 'kermanych');
const headline = computed(() => (instruction.value ? instructionHeadline(props.block.request!.text) : ''));
// Lines of text, not the blank ones between paragraphs.
const lineCount = computed(() => (instruction.value ? props.block.request!.text.split('\n').filter((l) => l.trim()).length : 0));
// A one-line instruction short enough to read whole in the header has nothing more to show.
const HEADLINE_FITS = 120;
const foldsMore = computed(() => lineCount.value > 1 || headline.value.length > HEADLINE_FITS);
const instructionOpen = ref(false);

const opened = ref(new Set<number>());
function toggle(i: number): void {
  const next = new Set(opened.value);
  if (next.has(i)) next.delete(i);
  else next.add(i);
  opened.value = next;
}

// The toolbar reaches the coalesced groups too: their members are KToolRow rows that are
// not even rendered while the group is shut, so leaving the set alone would make
// `розгорнути все` a no-op for every grouped call. Written as a command, like `open`
// above, so `стиснути все` also closes a group the operator opened by hand.
// Deliberately NOT applied to `open`: this switch is about detail inside a block, and a
// `стиснути все` that shut the live block would hide the work in flight.
watch(
  () => props.expandAll.seq,
  () => {
    opened.value = props.expandAll.on
      ? new Set(props.block.items.flatMap((it, i) => (it.kind === 'group' ? [i] : [])))
      : new Set();
    instructionOpen.value = props.expandAll.on;
  },
  { immediate: true },
);

// A coalesced run is only as good as its worst member: `buildChatBlocks` groups
// consecutive read-likes regardless of status, so a hardcoded tick would hide a failed
// read behind a collapsed row. Glyphs and labels are KToolRow's, since the members render
// as KToolRow rows right below and the aggregate must not invent a second vocabulary.
const GLYPH = { pending: '◆', ok: '✓', error: '✗' } as const;
function statusLabel(s: 'pending' | 'ok' | 'error'): string {
  return s === 'pending' ? t('kit.requestBlock.statusPending') : s === 'ok' ? t('kit.requestBlock.statusOk') : t('kit.requestBlock.statusError');
}
// A group row's targets, one after another — the cell clips them, its tooltip repeats them whole.
function groupTargets(item: { members: ToolEntry[] }): string {
  return item.members.map((m) => m.target).filter(Boolean).join(', ');
}
function gStatus(members: ToolEntry[]): 'pending' | 'ok' | 'error' {
  if (members.some((m) => m.status === 'error')) return 'error';
  if (members.some((m) => m.status === 'pending')) return 'pending';
  return 'ok';
}

// One status per group row: the glyph, its colour class and its label all read the same
// fold, instead of recomputing it three times per render.
const rows = computed(() =>
  props.block.items.map((item) => (item.kind === 'group' ? { ...item, status: gStatus(item.members) } : item)),
);

const clock = computed(() =>
  props.block.request ? new Date(props.block.request.at).toLocaleTimeString(locale.value === 'uk' ? 'uk-UA' : 'en-GB', { hour: '2-digit', minute: '2-digit' }) : '',
);

// Five facts, all derived from the block's own entries — see the spec's requirement 8.
// A metric that did not happen renders nothing rather than a zero, so a prose-only answer
// collapses to its duration instead of claiming `0 викликів · 0 файлів`.
const summary = computed(() => {
  const s = props.block.summary;
  return [
    renderTime(t, dur(s.ms)),
    s.calls ? t('kit.requestBlock.calls', { count: s.calls }) : '',
    s.files ? t('kit.requestBlock.files', { count: s.files }) : '',
    // Reasoning under a second is latency, not a pause: `summary.thinkMs` sums even the
    // sub-threshold entries that render no chip, and they do not earn one of five slots.
    s.thinkMs >= 1000 ? t('kit.requestBlock.think', { value: renderTime(t, dur(s.thinkMs)) }) : '',
    usd(s.cost),
  ].filter(Boolean).join(' · ');
});
</script>

<style scoped lang="scss">
.k-rb + .k-rb { margin-top: 10px; }
.k-rb { border-radius: var(--k-r-lg); }
.k-rb__head {
  position: relative; isolation: isolate;
  display: flex; align-items: baseline; gap: 8px; width: 100%; padding: 6px 0;
  background: transparent; border: none; cursor: pointer; text-align: left;
}
/* Hover: a `--k-tint-hover` wash that leaves the accent bar and fades out across the row,
   so a full-width log does not light up a solid stripe. Painted on a pseudo-element
   (`isolation` keeps its z-index under the text) because a gradient does not transition
   and because KPanel's `.k-log--flash` animates this button's own `background`. */
.k-rb__head::before {
  content: ''; position: absolute; inset: 0; z-index: -1; pointer-events: none;
  background: linear-gradient(90deg, var(--k-tint-hover), transparent 75%);
  opacity: 0; transition: opacity 0.12s;
}
.k-rb__head:hover::before { opacity: 1; }
.k-rb__head:focus-visible { outline: 1px solid var(--k-accent); outline-offset: 2px; }
.k-rb__bar { flex: none; width: 2px; align-self: stretch; background: var(--k-accent); }
.k-rb__voice { flex: none; align-self: center; color: var(--k-muted); --k-icon-size: var(--k-icon-sm); }
.k-rb__tx {
  flex: 1; font-family: var(--k-font-ui); font-size: 14px; line-height: 1.5; color: var(--k-text);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
/* Collapsed the request is a one-line summary; expanded it is the only copy of the
   operator's message in the log, so it wraps in full like KLogBlock's `.k-log__user`.
   Chrome makes a button's contents unselectable, verified by drag-selecting one, so the
   expanded prose also has to opt back into selection to be readable and copyable — the
   collapsed one-liner stays unselectable, and `onHead`'s drag guard is scoped to match:
   with nothing to select there, travel over the collapsed row is not a selection. */
.k-rb__tx--full { overflow: visible; text-overflow: clip; white-space: pre-wrap; word-break: break-word; user-select: text; }
/* Kermanych's own message: a mark naming who sent it, then its first line in muted ink — it is
   context, not the operator's words. */
.k-rb__from {
  flex: none; align-self: center; padding: 1px 5px;
  border: 1px solid var(--k-line-strong); border-radius: var(--k-r);
  font-size: 10.5px; line-height: 1.4; color: var(--k-muted);
}
.k-rb__from--undelivered { border-color: var(--k-accent); color: var(--k-accent); }
.k-rb__tx--instr { color: var(--k-muted); }
.k-rb__instr-toggle {
  display: block; margin: 0 0 6px 10px; padding: 0;
  background: transparent; border: none; cursor: pointer;
  font-size: 11.5px; color: var(--k-muted); text-decoration: underline dotted;
}
.k-rb__instr-toggle:hover { color: var(--k-text); }
.k-rb__instr-toggle:focus-visible { outline: 1px solid var(--k-accent); outline-offset: 2px; }
.k-rb__instr {
  margin: 0 0 10px 10px; padding: 8px 10px;
  border-left: 2px solid var(--k-line-strong); background: var(--k-surface);
  font-family: var(--k-font-ui); font-size: 13px; line-height: 1.5; color: var(--k-muted);
  white-space: pre-wrap; word-break: break-word; user-select: text;
}
.k-rb__imgs { display: flex; flex-wrap: wrap; gap: 8px; margin: 6px 0 0 10px; }
.k-rb__img { display: block; max-width: 220px; max-height: 220px; border: 1px solid var(--k-line-strong); }
.k-rb__sum, .k-rb__time { flex: none; font-size: 10.5px; color: var(--k-muted); }
.k-rb__grow {
  display: flex; align-items: baseline; gap: 8px; width: 100%; padding: 0;
  background: transparent; border: none; cursor: pointer; text-align: left;
  font-family: var(--k-font-mono); font-size: 12.5px; line-height: 1.7;
  white-space: nowrap; overflow: hidden; color: var(--k-muted);
}
.k-rb__grow:hover { background: var(--k-surface); }
.k-rb__grow:focus-visible { outline: 1px solid var(--k-accent); outline-offset: -1px; }
.k-rb__g { flex: none; width: 9px; font-size: 10.5px; }
.k-rb__g--pending { color: var(--k-accent); animation: k-rb-pulse 1.4s ease-in-out infinite; }
.k-rb__g--error { color: var(--k-accent); }
/* Scoped `@keyframes` names are hash-rewritten per SFC, so KToolRow's pulse cannot be
   reused by name — this is the same animation, declared locally. */
@keyframes k-rb-pulse { 0%, 100% { opacity: 0.4; } 50% { opacity: 1; } }
/* Same fixed column as KToolRow's `.k-tr__t`: the group row sits directly among
   those rows, so its tool name has to land on the same 60px grid — with the same
   ellipsis backstop for names past eight characters. */
.k-rb__gt { flex: none; width: 60px; overflow: hidden; text-overflow: ellipsis; color: var(--k-text); }
.k-rb__gx { flex: none; font-size: var(--k-icon-xs); }
.k-rb__gtg { flex: 1; overflow: hidden; text-overflow: ellipsis; }
.k-rb__gst { flex: none; font-size: 11.5px; color: var(--k-text); }
.k-rb__gch { flex: none; width: 10px; text-align: right; font-size: var(--k-icon-xs); color: var(--k-line-strong); }
.k-rb__members { padding-left: 17px; }
.k-rb__cmds { margin: 10px 0; }
</style>
