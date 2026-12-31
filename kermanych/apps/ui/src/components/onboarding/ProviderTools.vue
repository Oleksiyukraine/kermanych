<template>
  <!-- What the chosen provider still needs on this machine, under the gate's choices
       (docs/specs/2026-12-31-first-run-diagnostics.md). Advisory: it never blocks the choice,
       because the operator may be about to install or sign in. -->
  <div class="ptools">
    <p class="ptools__note">{{ t('onboarding.provider.ompNote') }}</p>
    <KSkeleton v-if="phase === 'skeleton'" variant="lines" :rows="2" :label="t('onboarding.provider.checking')" />
    <template v-else-if="phase === 'ready' && view">
      <section v-for="m in view.missing" :key="m.tool" class="ptools__tool" role="alert">
        <p class="ptools__missing"><strong>{{ t('onboarding.provider.notInstalled', { tool: m.tool }) }}</strong> {{ t(`onboarding.provider.tools.${m.tool}`) }}
          <a class="ptools__link" :href="m.install.url" target="_blank" rel="noopener">{{ t('onboarding.provider.installPage', { tool: m.tool }) }}</a>
        </p>
        <div class="ptools__command">
          <code class="ptools__code mono">{{ m.install.command }}</code>
          <KBtn class="ptools__copy" :loading="copying(m.tool)" :aria-label="t('onboarding.provider.copyFor', { tool: m.tool })" @click="copy(m.tool, m.install.command)">
            {{ copied === m.tool ? t('onboarding.provider.copied') : t('onboarding.provider.copy') }}
          </KBtn>
        </div>
      </section>
      <p v-if="problem" class="ptools__problem" role="alert">{{ problem }}</p>
      <p v-if="view.found.length" class="ptools__found">
        <span class="ptools__dot" aria-hidden="true" />
        {{ t('onboarding.provider.found', { tools: foundLine }) }}
      </p>
    </template>
    <div v-if="phase === 'ready' && !allGood" class="ptools__again">
      <p class="ptools__note">{{ view?.missing.length ? t('onboarding.provider.afterInstall') : '' }}</p>
      <KBtn class="ptools__recheck" :loading="rechecking" @click="recheck()">{{ t('onboarding.provider.recheck') }}</KBtn>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AgentProvider } from '@kermanych/core';
import KBtn from 'components/kit/KBtn.vue';
import KSkeleton from 'components/kit/KSkeleton.vue';
import { useAsyncAction, useKeyedAction } from '../../composables/useAsyncAction';
import { useLoadPhase } from '../../composables/useLoadPhase';
import { checkFailure, toolsView } from '../../lib/provider-tools';
import { track } from '../../lib/telemetry';
import { useOmpCheck } from '../../stores/omp-check';

// `null` until the operator picks one: then only what every provider needs is shown.
const props = defineProps<{ provider: AgentProvider | null }>();

const { t, te } = useI18n();
const ompCheck = useOmpCheck();

const phase = useLoadPhase(() => !ompCheck.settled);
// Undefined after a check that could not run (the api is still booting): nothing is claimed then.
const view = computed(() => ompCheck.report && toolsView(ompCheck.report, props.provider, te));
const problem = computed(() => {
  const p = view.value?.problem;
  return p && ('key' in p ? t(p.key) : p.text);
});
const allGood = computed(() => !!view.value && !view.value.missing.length && !problem.value);
const foundLine = computed(() => view.value?.found.map((x) => (x.version ? `${x.tool} ${x.version}` : x.tool)).join(', ') ?? '');

const copied = ref('');
const { run: copy, busyFor: copying } = useKeyedAction(async (tool: string, command: string) => {
  await navigator.clipboard.writeText(command);
  copied.value = tool;
});
const { run: recheck, busy: rechecking } = useAsyncAction(() => ompCheck.recheck());

// Where a new person stops, and over what: once per distinct answer while the gate is open.
const reported = new Set<string>();
watch(
  () => ompCheck.report && checkFailure(ompCheck.report, props.provider),
  (failure) => {
    if (!failure) return;
    const key = JSON.stringify(failure);
    if (reported.has(key)) return;
    reported.add(key);
    track('runtime_check_failed', { ...failure, where: 'provider_gate' });
  },
  { immediate: true },
);
</script>

<style scoped lang="scss">
.ptools {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  background: var(--k-surface);
  border: 1px solid var(--k-line);
  border-radius: var(--k-r);
  font-size: 12.5px;
  line-height: 1.5;
}
.ptools__note,
.ptools__missing,
.ptools__problem,
.ptools__found { margin: 0; }
.ptools__note,
.ptools__found { color: var(--k-muted); }
.ptools__problem { color: var(--k-accent); }
.ptools__tool { display: flex; flex-direction: column; gap: 6px; }
.ptools__missing { color: var(--k-text); }
.ptools__missing strong { color: var(--k-accent); }
.ptools__command { display: flex; align-items: stretch; gap: 8px; }
.ptools__code {
  flex: 1;
  min-width: 0;
  padding: 7px 10px;
  background: var(--k-bg);
  border: 1px solid var(--k-line);
  border-radius: var(--k-r-sm);
  font-size: 12px;
  overflow-wrap: anywhere;
  user-select: text;
}
.ptools__link { color: var(--k-accent); white-space: nowrap; }
.ptools__found { display: flex; align-items: baseline; gap: 8px; }
.ptools__dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--k-success); }
.ptools__copy { padding: 6px 12px; }
.ptools__again { display: flex; align-items: center; gap: 12px; }
.ptools__again .ptools__note { flex: 1; }
.ptools__recheck { flex: none; }
</style>
