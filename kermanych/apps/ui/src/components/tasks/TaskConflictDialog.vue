<template>
  <!-- «Чиє лишити»: the card no longer matches the form in these fields
       (docs/specs/2026-12-31-concurrent-card-edits.md, decision 4; for «Запустити»,
       docs/specs/2026-12-31-confirm-launch-on-concurrent-edits.md). Closing it goes back to the
       form; nothing is written until one of the two is picked. -->
  <KModal :model-value="!!conflicts" :title="t('taskEditor.conflict.title')" width="760px" :persistent="!!saving" @update:model-value="(open: boolean) => { if (!open) emit('cancel'); }">
    <p class="task-conflict__intro">{{ t('taskEditor.conflict.intro') }}</p>
    <section v-for="c in conflicts" :key="c.field" class="task-conflict__field">
      <h4 class="task-conflict__label">{{ c.label }}</h4>
      <div class="task-conflict__sides">
        <div v-for="side in SIDES" :key="side" class="task-conflict__side">
          <div class="task-conflict__whose">{{ t(`taskEditor.conflict.${side}`) }}</div>
          <!-- Focusable, so a long text scrolls from the keyboard as well. -->
          <div class="task-conflict__value mono" :class="{ 'task-conflict__value--blank': !c[side] }" tabindex="0">{{ c[side] || t('taskEditor.conflict.blank') }}</div>
        </div>
      </div>
    </section>
    <template #controls>
      <KBtn variant="ghost" :disabled="!!saving" @click="emit('cancel')">{{ t('taskEditor.conflict.back') }}</KBtn>
      <KBtn :loading="saving === 'theirs'" :disabled="!!saving" @click="emit('keep', 'theirs')">{{ t('taskEditor.conflict.keepTheirs') }}</KBtn>
      <KBtn :loading="saving === 'mine'" :disabled="!!saving" @click="emit('keep', 'mine')">{{ t('taskEditor.conflict.keepMine') }}</KBtn>
    </template>
  </KModal>
</template>

<script lang="ts">
/** One field to choose between, in the words the form uses; '' is a blank value. */
export type ConflictRow = { field: string; label: string; theirs: string; mine: string };
</script>

<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import KModal from 'components/kit/KModal.vue';
import KBtn from 'components/kit/KBtn.vue';

defineProps<{
  /** Absent: closed. */
  conflicts: ConflictRow[] | undefined;
  /** The answer being saved. */
  saving?: 'mine' | 'theirs' | undefined;
}>();
const emit = defineEmits<{ keep: [side: 'mine' | 'theirs']; cancel: [] }>();
const { t } = useI18n();
const SIDES = ['theirs', 'mine'] as const;
</script>

<style scoped lang="scss">
.task-conflict__intro {
  margin: 0;
  color: var(--k-text);
}
.task-conflict__field {
  margin-top: 18px;
}
.task-conflict__label {
  margin: 0 0 8px;
  font-family: var(--k-font-ui);
  font-size: 13px;
  font-weight: 800;
  line-height: 1.3;
  color: var(--k-text);
}
.task-conflict__sides {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 14px;
}
.task-conflict__side {
  min-width: 0;
}
.task-conflict__whose {
  margin-bottom: 4px;
  font-size: 12px;
  color: var(--k-muted);
}
.task-conflict__value {
  max-height: 240px;
  overflow-y: auto;
  padding: 9px 11px;
  border: 1px solid var(--k-line);
  border-radius: var(--k-r);
  background: var(--k-surface);
  color: var(--k-text);
  font-size: 12.5px;
  line-height: 1.6;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.task-conflict__value--blank {
  color: var(--k-muted);
}
</style>
