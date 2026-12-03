<template>
  <span class="k-ai-mark mono" v-tip="t('kit.aiMark.tip')" :aria-label="t('kit.aiMark.tip')">
    <span aria-hidden="true">{{ t('kit.aiMark.label') }}</span>
  </span>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n';

// «ШІ» before a button's label: pressing it hands the work to an agent — a session starts and
// does it (docs/specs/2026-12-03-project-worktree-setup.md, decision 6). Drawn in the button's own
// ink (currentColor), so it reads on a primary, secondary or ghost KBtn alike.
const { t } = useI18n();
</script>

<style scoped lang="scss">
.k-ai-mark {
  display: inline-flex;
  flex: none;
  align-items: center;
  margin-right: 6px;
  padding: 2px 4px;
  border: 1px solid currentColor;
  border-radius: var(--k-r);
  font-size: var(--k-fs-xs);
  font-weight: 700;
  line-height: 1;
  letter-spacing: 0.04em;
  opacity: 0.85;
  white-space: nowrap;
}
</style>
