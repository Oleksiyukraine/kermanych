<template>
  <!-- A button, not a bare mark: keyboard focus shows the bubble too, and a click keeps it
       (`v-tip.sticky`) instead of hiding it as an action control's click does. -->
  <button type="button" class="k-info-tip" v-tip.sticky.lines="text" :aria-label="text">
    <KIcon name="info" />
  </button>
</template>

<script setup lang="ts">
import KIcon from './KIcon.vue';
// An ⓘ beside a field, a dropdown or a button, holding the explanation that would otherwise sit
// under it as a caption. A caption is read once or twice and then only takes room; the mark
// keeps the text one hover away. Errors and warnings are NOT for this: they must be seen
// without asking, so they stay as visible lines.
//
// `text` keeps its line breaks (`v-tip.lines`): a caller with two facts puts them on two lines.
defineProps<{ text: string }>();
</script>

<style scoped lang="scss">
.k-info-tip {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  // 18px, the icon at `sm`: it sits beside an 11px section name or a 13px checkbox label, and
  // a bigger mark would push that row taller than the text it explains.
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--k-muted);
  --k-icon-size: var(--k-icon-sm);
  cursor: help;
  transition: color 0.12s;

  &:hover {
    color: var(--k-text);
  }

  &:focus-visible {
    outline: 1px solid var(--k-accent);
    outline-offset: 1px;
  }
}
</style>
