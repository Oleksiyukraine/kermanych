<template>
  <section class="archive">
    <header class="archive__head">
      <h1 class="archive__heading">{{ t('board.archive.title') }}</h1>
      <p class="archive__lead">{{ t('board.archive.lead') }}</p>
    </header>

    <!-- Not loaded for THIS scope: blank, then the skeleton (useLoadPhase); a failed first read is
         said with its retry, never left as an endless skeleton. -->
    <div v-if="failure" class="archive__error" role="alert">
      <span>{{ failure }}</span>
      <KBtn :loading="retry.busy.value" @click="retry.run()">{{ t('board.archive.retry') }}</KBtn>
    </div>
    <KSkeleton v-else-if="phase === 'skeleton'" variant="rows" :rows="6" />
    <template v-else-if="phase === 'ready'">
      <ul v-if="rows.length" class="archive__list">
        <li v-for="row in rows" :key="row.id" class="archive__row">
          <span class="archive__name">{{ row.title }}</span>
          <span class="archive__meta mono">
            <span>{{ cloud.byId.get(row.projectId)?.name ?? '—' }}</span>
            <span v-tip="new Date(row.deletedAt).toLocaleString(locale)">{{ deletedLine(row) }}</span>
          </span>
          <!-- «Повернути» last: every row has it, so the column of buttons stays straight. -->
          <span class="archive__actions">
            <KBtn
              v-if="canPurge(row)"
              variant="ghost"
              :loading="purge.busyFor(row.id)"
              :disabled="restore.busyFor(row.id)"
              @click="onPurge(row)"
            >{{ t('board.archive.purge') }}</KBtn>
            <KBtn
              :loading="restore.busyFor(row.id)"
              :disabled="purge.busyFor(row.id)"
              @click="restore.run(row.id, row.title)"
            >{{ t('board.archive.restore') }}</KBtn>
          </span>
        </li>
      </ul>
      <p v-else-if="!hasMore" class="archive__empty mono">{{ t('board.archive.empty') }}</p>
      <KBtn v-if="hasMore" class="archive__more" :loading="loadMore.busy.value" @click="loadMore.run()">{{
        t('board.archive.loadMore')
      }}</KBtn>
    </template>
  </section>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import type { ArchivedTask } from '@kermanych/cloud';
import KBtn from 'components/kit/KBtn.vue';
import KSkeleton from 'components/kit/KSkeleton.vue';
import { useLoadPhase } from '../../composables/useLoadPhase';
import { useNow } from '../../composables/useNow';
import { useTaskArchive } from '../../composables/useTaskArchive';
import { confirmAction } from '../../lib/confirm';
import { relativeTime, renderTime } from '../../lib/time';
import { useProjects } from 'stores/projects';

const { t, locale } = useI18n();
const cloud = useProjects();
const now = useNow(60_000);
const { rows, loaded, failure, hasMore, loadMore, retry, restore, purge, canPurge } = useTaskArchive();
const phase = useLoadPhase(() => !loaded.value && !failure.value);

function deletedLine(row: ArchivedTask): string {
  const when = renderTime(t, relativeTime(row.deletedAt, now.value));
  return row.deletedBy ? t('board.archive.deletedBy', { who: row.deletedBy, when }) : t('board.archive.deleted', { when });
}

async function onPurge(row: ArchivedTask): Promise<void> {
  const ok = await confirmAction({
    title: t('confirmations.purgeCard.title'),
    message: t('confirmations.purgeCard.message', { title: row.title }),
    confirmLabel: t('board.archive.purge'),
  });
  if (ok) void purge.run(row.id, row.title);
}
</script>

<style scoped lang="scss">
.archive {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  overflow-y: auto;
}

.archive__head {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.archive__heading {
  margin: 0;
  font-family: var(--k-font-ui);
  font-size: 20px;
  font-weight: 800;
  line-height: 1.3;
  letter-spacing: 0.04em;
  color: var(--k-text);
}

.archive__lead {
  margin: 0;
  font-size: 12.5px;
  color: var(--k-muted);
}

.archive__list {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}

.archive__row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 16px;
  padding: 8px 0;
  border-bottom: 1px solid var(--k-line);
}

.archive__name {
  flex: 1 1 320px;
  min-width: 0;
  font-size: 13.5px;
  font-weight: 500;
  color: var(--k-text);
  overflow-wrap: anywhere;
}

.archive__meta {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  font-size: 11px;
  color: var(--k-muted);
}

.archive__actions {
  display: inline-flex;
  gap: var(--k-sp-1);
}

.archive__more {
  align-self: flex-start;
}

.archive__empty {
  margin: 0;
  font-size: 12px;
  color: var(--k-muted);
}

.archive__error {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--k-sp-3);
  font-size: 12.5px;
  color: var(--k-text);
}
</style>
