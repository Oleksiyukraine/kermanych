<template>
  <!-- PROTOTYPE, dev only: docs/design/2026-12-02-testing. One list of steps, groups nested. -->
  <ol class="psl" :class="{ 'psl--nested': nested }">
    <li v-for="s in steps" :key="s.n" class="psl__item" :class="[`psl__item--${s.kind}`, s.verdict ? `psl__item--${s.verdict}` : '']">
      <template v-if="s.kind === 'group'">
        <div class="psl__row psl__row--group">
          <span class="psl__mark mono" :class="s.verdict ? `psl__mark--${s.verdict}` : ''">{{ s.verdict ? MARK[s.verdict] : '' }}</span>
          <span class="psl__n mono">{{ s.n }}</span>
          <span class="psl__group-title"><span class="psl__link" aria-hidden="true">↳</span> {{ s.title }}</span>
          <span v-if="editable" class="psl__ref-tag mono">сценарій</span>
          <span v-if="editable" class="psl__tools">
            <button type="button" class="psl__tool" title="Відкрити сценарій">↗</button>
            <button type="button" class="psl__tool" title="Перемістити">⋮⋮</button>
            <button type="button" class="psl__tool" title="Прибрати">✕</button>
          </span>
        </div>
        <ProtoStepList v-if="!collapsed" :steps="s.children" :nested="true" :editable="false" :verdicts="verdicts" />
      </template>
      <template v-else>
        <div class="psl__row">
          <span v-if="verdicts" class="psl__mark mono" :class="s.verdict ? `psl__mark--${s.verdict}` : ''">
            <KSpinner v-if="s.verdict === 'running'" :size="11" />
            <template v-else>{{ s.verdict ? MARK[s.verdict] : '·' }}</template>
          </span>
          <span class="psl__n mono">{{ s.n }}</span>
          <div class="psl__body">
            <template v-if="editable">
              <input class="psl__input" :value="s.text" aria-label="Дія" />
              <input class="psl__input psl__input--expected" :value="s.expected" placeholder="Очікуваний результат" aria-label="Очікуваний результат" />
            </template>
            <template v-else>
              <span class="psl__text">{{ s.text }}</span>
              <span v-if="s.expected && !verdicts" class="psl__expected">→ {{ s.expected }}</span>
              <span v-if="s.note" class="psl__note">{{ s.note }}</span>
              <span v-if="s.blockedBy" class="psl__note psl__note--muted">заблоковано: не пройдено «{{ s.blockedBy }}»</span>
              <span v-if="s.shot" class="psl__shot">
                <span class="psl__thumb" aria-hidden="true"></span>
                <span class="mono">скріншот</span>
              </span>
              <span v-if="s.verdict === 'failed' && issues" class="psl__issue">
                <KBtn variant="ghost" class="psl__file">Створити задачу →</KBtn>
              </span>
            </template>
          </div>
          <span v-if="editable" class="psl__tools">
            <button type="button" class="psl__tool" title="Перемістити">⋮⋮</button>
            <button type="button" class="psl__tool" title="Прибрати">✕</button>
          </span>
        </div>
      </template>
    </li>
  </ol>
</template>

<script setup lang="ts">
// PROTOTYPE, dev only: docs/design/2026-12-02-testing. Deleted after implementation.
import KBtn from 'components/kit/KBtn.vue';
import KSpinner from 'components/kit/KSpinner.vue';
import type { ProtoStep, ProtoVerdict } from './fixtures';

defineProps<{ steps: ProtoStep[]; nested?: boolean; editable?: boolean; verdicts?: boolean | undefined; issues?: boolean; collapsed?: boolean }>();

const MARK: Record<ProtoVerdict, string> = { passed: '✓', failed: '✗', blocked: '⏸', skipped: '–', running: '…', pending: '·' };
</script>

<style scoped lang="scss">
.psl {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.psl--nested {
  margin: 2px 0 4px 26px;
  padding-left: 10px;
  border-left: 1px dashed var(--k-line-strong);
}

.psl__row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 6px 8px;
  border-radius: var(--k-r);
}

.psl__row:hover {
  background: var(--k-surface);
}

.psl__row--group {
  align-items: center;
}

.psl__mark {
  flex: none;
  width: 14px;
  display: inline-flex;
  justify-content: center;
  font-size: var(--k-fs-sm);
  color: var(--k-faint);
  padding-top: 1px;
}

.psl__mark--passed { color: var(--k-success); }
.psl__mark--failed { color: var(--k-danger); }
.psl__mark--blocked { color: var(--k-warning); }
.psl__mark--running { color: var(--k-accent); }

.psl__n {
  flex: none;
  min-width: 22px;
  font-size: var(--k-fs-xs);
  color: var(--k-faint);
  padding-top: 2px;
}

.psl__group-title {
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-sm);
  font-weight: var(--k-fw-semibold);
  color: var(--k-text);
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.psl__link {
  color: var(--k-muted);
}

.psl__ref-tag {
  font-size: var(--k-fs-xs);
  color: var(--k-muted);
  border: 1px solid var(--k-line);
  border-radius: var(--k-r-sm);
  padding: 0 5px;
}

.psl__body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.psl__text {
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-sm);
  color: var(--k-text);
  line-height: 1.45;
}

.psl__expected {
  font-size: var(--k-fs-xs);
  color: var(--k-muted);
  line-height: 1.45;
}

.psl__note {
  font-size: var(--k-fs-xs);
  color: var(--k-text);
  line-height: 1.5;
  opacity: 0.85;
}

.psl__note--muted {
  color: var(--k-muted);
}

.psl__item--failed > .psl__row {
  background: color-mix(in srgb, var(--k-danger) 8%, transparent);
}

.psl__shot {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--k-fs-xs);
  color: var(--k-muted);
}

.psl__thumb {
  width: 64px;
  height: 40px;
  border-radius: var(--k-r-sm);
  border: 1px solid var(--k-line-strong);
  background: linear-gradient(180deg, var(--k-surface2) 0 30%, var(--k-surface) 30% 100%);
}

.psl__issue {
  display: flex;
}

.psl__file {
  padding-left: 0;
}

.psl__input {
  width: 100%;
  padding: 5px 8px;
  border: 1px solid var(--k-line);
  border-radius: var(--k-r-sm);
  background: var(--k-bg);
  color: var(--k-text);
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-sm);
}

.psl__input--expected {
  font-size: var(--k-fs-xs);
  color: var(--k-muted);
}

.psl__tools {
  flex: none;
  display: inline-flex;
  gap: 2px;
  margin-left: auto;
}

.psl__tool {
  width: 24px;
  height: 24px;
  border: none;
  background: transparent;
  color: var(--k-faint);
  border-radius: var(--k-r-sm);
  cursor: pointer;
  font-size: 11px;

  &:hover {
    color: var(--k-text);
    background: var(--k-surface);
  }
}
</style>
