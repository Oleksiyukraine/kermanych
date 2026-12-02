<template>
  <!-- PROTOTYPE, dev only: docs/design/2026-12-02-testing. Deleted after implementation.
       The «Тестування» page on fixtures; `?state=` picks the state (see STATES). -->
  <main class="tst">
    <nav class="tst__states mono" aria-label="Стани прототипу">
      <button
        v-for="s in STATES"
        :key="s"
        type="button"
        class="tst__state"
        :class="{ 'tst__state--on': s === state }"
        @click="setState(s)"
      >{{ s }}</button>
    </nav>

    <div class="tst__content">
      <!-- RAIL — running runs, then the project's scenarios with their last result. -->
      <section class="tst__rail" :class="{ 'tst__rail--run': isRun }">
        <header class="tst__rail-head">
          <div class="tst__rail-title">
            <span class="tst__rail-label">Тестування</span>
            <span v-if="state !== 'loading'" class="tst__rail-count mono">{{ list.length }}</span>
          </div>
          <KBtn variant="primary" @click="setState('new')">+ Нове тестування</KBtn>
          <input v-if="list.length" class="tst__search" placeholder="Пошук сценарію" aria-label="Пошук сценарію" />
        </header>

        <KSkeleton v-if="state === 'loading'" variant="rows" :rows="4" />
        <template v-else>
          <div v-if="showActive" class="tst__active">
            <span class="tst__rail-sub mono">Зараз</span>
            <button type="button" class="tst__run-card" :class="{ 'tst__run-card--on': isRun }" @click="setState('running')">
              <span class="tst__run-card-top">
                <KSpinner :size="11" />
                <span class="tst__run-card-title">Товар: створити, активувати…</span>
              </span>
              <span class="tst__run-card-meta mono">гілка dev · крок 3 з 6</span>
            </button>
            <button v-if="state === 'queued'" type="button" class="tst__run-card">
              <span class="tst__run-card-top">
                <span class="tst__wait mono">◷</span>
                <span class="tst__run-card-title">Замовлення: оформити з кошика</span>
              </span>
              <span class="tst__run-card-meta mono">чекає: на гілці dev іде «Товар…»</span>
            </button>
          </div>

          <span v-if="list.length" class="tst__rail-sub mono">Сценарії</span>
          <ul v-if="list.length" class="tst__list">
            <li v-for="s in list" :key="s.id">
              <button type="button" class="tst__card" :class="{ 'tst__card--on': s.id === 'product' && !isNew }" @click="setState('scenario')">
                <span class="tst__card-title">{{ s.title }}</span>
                <span class="tst__card-meta mono">
                  <span v-if="s.last" :class="`tst__v tst__v--${s.last.verdict}`">{{ VERDICT_MARK[s.last.verdict] }}</span>
                  <template v-if="s.last">{{ s.last.when }} · {{ s.last.target }}</template>
                  <template v-else>ще не запускали</template>
                </span>
                <span class="tst__card-meta mono">{{ s.steps }} кроків<template v-if="s.refs"> · ↳ {{ s.refs }}</template></span>
              </button>
            </li>
          </ul>
          <div v-else class="tst__rail-empty">
            <p>Ще немає жодного сценарію.</p>
            <p class="mono">Опиши, що має пройти користувач, — наприклад, «залогінитись → створити товар → активувати й деактивувати», — і агент пройде це в живому застосунку.</p>
          </div>
        </template>
      </section>

      <!-- RUN — the run's toolbar and the session browser; its steps and log on the right. -->
      <template v-if="isRun">
        <section class="tst__stage">
          <div class="tst__bar">
            <div class="tst__id">
              <button type="button" class="tst__back mono" @click="setState('scenario')">← Товар</button>
              <span class="tst__name">Запуск · сьогодні, 14:03</span>
              <KTag>⑂ dev · a41c9e2</KTag>
              <span v-if="state === 'running'" class="tst__status tst__status--running mono"><KSpinner :size="10" /> іде · 1 хв 12 с</span>
              <span v-else class="tst__status tst__status--failed mono">✗ не пройдено · 5 ✓ · 1 ✗ · 2 проблеми</span>
            </div>
            <div class="tst__actions">
              <KBtn v-if="state === 'running'" variant="secondary">■ Зупинити</KBtn>
              <template v-else>
                <KBtn variant="primary" @click="setState('task')">Створити задачу</KBtn>
                <KBtn variant="ghost">↻ Запустити знову</KBtn>
              </template>
            </div>
          </div>
          <!-- A finished run has no browser any more (its temporary partition went with it): the
               centre shows what came out — the summary and every problem with its screenshot. -->
          <div v-if="state !== 'running'" class="tst__result">
            <div class="tst__section-label mono">Підсумок агента</div>
            <p class="tst__summary">5 з 6 кроків пройшли. Не пройшов крок 4: активований товар не зʼявляється на вітрині — GET /api/storefront/products повертає 500. Прибирання виконано.</p>
            <div class="tst__section-label mono">Проблеми · 3</div>
            <ul class="tst__issues">
              <li class="tst__issue">
                <div class="tst__issue-head">
                  <span class="tst__v tst__v--failed">✗</span>
                  <span class="tst__issue-title">Крок 4 · Активувати товар</span>
                </div>
                <p class="tst__issue-text"><span class="tst__faint">Очікувалося:</span> Статус «Активний», товар є на вітрині</p>
                <p class="tst__issue-text">Після «Активувати» статус став «Активний», але на вітрині /shop товару немає навіть після перезавантаження. У консолі: 500 від GET /api/storefront/products.</p>
                <div class="tst__shot" aria-hidden="true"><span class="mono">скріншот · 1280×720</span></div>
                <KBtn variant="ghost" class="tst__file">Створити задачу →</KBtn>
              </li>
              <li v-for="p in problems" :key="p.id" class="tst__issue">
                <div class="tst__issue-head">
                  <span class="tst__v tst__v--error">⚑</span>
                  <span class="tst__issue-title">{{ p.title }}</span>
                </div>
                <p class="tst__issue-text">{{ p.details }}</p>
                <div v-if="p.shot" class="tst__shot tst__shot--small" aria-hidden="true"><span class="mono">скріншот</span></div>
                <span v-if="p.filed" class="tst__filed mono">→ задача {{ p.filed }}</span>
                <KBtn v-else variant="ghost" class="tst__file">Створити задачу →</KBtn>
              </li>
            </ul>
          </div>
          <div v-else class="tst__canvas">
            <div class="tst__browser">
              <div class="tst__browser-bar mono">
                <span>‹ ›  ↻</span>
                <span class="tst__url">localhost:5173/admin/products/new</span>
                <span class="tst__browser-tag">тимчасовий браузер</span>
              </div>
              <div class="tst__app">
                <div class="tst__app-side">
                  <b>Acme</b>
                  <span>Дашборд</span>
                  <span class="tst__app-on">Товари</span>
                  <span>Замовлення</span>
                </div>
                <div class="tst__app-main">
                  <h3>Новий товар</h3>
                  <label>Назва<span class="tst__app-input">[kermanych-test] Товар 2026-12-02 14:03</span></label>
                  <label>Ціна<span class="tst__app-input">199</span></label>
                  <span class="tst__app-btn">Зберегти</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        <aside class="tst__side">
          <KTabs v-model="sideTab" :tabs="sideTabs" class="tst__side-tabs" />
          <div v-if="sideTab === 'steps'" class="tst__side-body">
            <ProtoStepList :steps="state === 'running' ? runningSteps : doneSteps" :verdicts="true" />
            <div class="tst__section-label mono">Після запуску</div>
            <ProtoStepList :steps="state === 'running' ? runningCleanup : doneCleanup" :verdicts="true" />
          </div>
          <div v-else class="tst__side-body tst__log">
            <div v-for="(l, i) in log" :key="i" class="tst__log-line" :class="`tst__log-line--${l.who}`">{{ l.text }}</div>
            <div class="tst__composer">
              <span class="mono">❯ підкажи агенту — він не чекатиме відповіді</span>
              <span class="tst__mic">🎤</span>
            </div>
          </div>
        </aside>
      </template>

      <!-- SCENARIO — title, actions, «Кроки» / «Запуски». -->
      <!-- Loading ≠ empty: the scenario waits for the cloud read too. -->
      <section v-else-if="state === 'loading'" class="tst__detail tst__body">
        <KSkeleton variant="line" width="45%" />
        <KSkeleton variant="lines" :rows="8" />
      </section>
      <section v-else-if="list.length || isNew" class="tst__detail">
        <div class="tst__bar">
          <div class="tst__id">
            <span v-if="!isNew" class="tst__name">Товар: створити, активувати, деактивувати</span>
            <span v-else class="tst__name">Нове тестування</span>
            <span v-if="!isNew" class="tst__byline mono">змінила Марія · вчора</span>
          </div>
          <div class="tst__actions">
            <template v-if="isEdit">
              <KBtn variant="ghost" @click="setState('scenario')">Скасувати</KBtn>
              <KBtn variant="primary" :disabled="state === 'new'">Зберегти</KBtn>
            </template>
            <template v-else>
              <KBtn
                variant="primary"
                :disabled="state === 'web'"
                v-bind="state === 'web' ? { title: 'Запуск можливий лише в застосунку для компʼютера: у вебверсії немає браузера сесії.' } : {}"
                @click="setState('start')"
              >▶ Запустити</KBtn>
              <KBtn variant="secondary" @click="setState('edit')">Редагувати</KBtn>
              <KBtn variant="ghost">⋯</KBtn>
            </template>
          </div>
        </div>
        <p v-if="state === 'web'" class="tst__note mono">Запуск можливий лише в застосунку для компʼютера: у вебверсії немає браузера сесії. Сценарії та історію можна переглядати й редагувати тут.</p>

        <KTabs v-if="!isEdit" v-model="detailTab" :tabs="detailTabs" class="tst__tabs" />

        <!-- READ — the saved steps. -->
        <div v-if="!isEdit && detailTab === 'steps'" class="tst__body">
          <p class="tst__desc">{{ scenarioText }}</p>
          <ProtoStepList :steps="productSteps" />
          <div class="tst__section-label mono">Після запуску · виконується завжди</div>
          <ProtoStepList :steps="productCleanup" />
          <p class="tst__used mono">Використовується в: — · Посилається на: «Залогінитись»</p>
        </div>

        <!-- HISTORY — every run of the scenario, newest first, from every teammate. -->
        <div v-else-if="!isEdit && detailTab === 'runs'" class="tst__body">
          <table class="tst__runs">
            <thead>
              <tr><th></th><th>Коли</th><th>Що тестували</th><th>Хто</th><th>Кроки</th><th>Проблеми</th><th>Тривалість</th></tr>
            </thead>
            <tbody>
              <tr v-for="r in runs" :key="r.id" @click="setState('done')">
                <td><span :class="`tst__v tst__v--${r.verdict}`">{{ VERDICT_MARK[r.verdict] }}</span></td>
                <td>{{ r.when }}</td>
                <td class="mono">{{ r.target }}<span v-if="r.commit" class="tst__faint"> · {{ r.commit }}</span></td>
                <td>{{ r.who }}</td>
                <td class="mono">{{ r.counts }}</td>
                <td class="mono">{{ r.problems || '—' }}</td>
                <td class="mono">{{ r.duration }}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <!-- EDIT / NEW — free text, «Розбити на кроки», the steps, references, the cleanup block. -->
        <div v-else class="tst__body tst__editor">
          <KField label="Назва" :model-value="isNew ? '' : 'Товар: створити, активувати, деактивувати'" placeholder="Напр. «Товар: створити і деактивувати»" />
          <div>
            <KField
              label="Опис воркфлоу"
              :multiline="true"
              :rows="3"
              :model-value="state === 'new' ? '' : scenarioText"
              placeholder="Залогінитись → створити товар → активувати/деактивувати"
            />
            <div class="tst__draft-row">
              <KBtn variant="secondary" :loading="false">✦ Розбити на кроки</KBtn>
              <span class="tst__hint mono">Один короткий виклик моделі. Кроки можна правити і писати вручну.</span>
            </div>
          </div>
          <template v-if="state !== 'new'">
            <div class="tst__section-label mono">Кроки</div>
            <ProtoStepList :steps="productSteps" :editable="true" :collapsed="true" />
            <div class="tst__add-row">
              <KBtn variant="ghost">+ Крок</KBtn>
              <KBtn variant="ghost">↳ Сценарій…</KBtn>
            </div>
            <div class="tst__section-label mono">Після запуску · виконується завжди, навіть після провалу</div>
            <ProtoStepList :steps="productCleanup" :editable="true" />
            <div class="tst__add-row">
              <KBtn variant="ghost">+ Крок</KBtn>
              <KBtn variant="ghost">↳ Сценарій…</KBtn>
            </div>
          </template>
          <p v-else class="tst__empty-steps mono">Кроків ще немає: опиши воркфлоу і натисни «Розбити на кроки», або додай кроки вручну.</p>
        </div>
      </section>
      <div v-else class="tst__blank mono">Створи перший сценарій ліворуч.</div>
    </div>

    <!-- «▶ Запустити»: what is tested. -->
    <KModal :model-value="state === 'start'" title="Запустити «Товар: створити, активувати, деактивувати»" width="560px" @update:model-value="setState('scenario')">
      <div class="tst__form">
        <KToggle v-model="target" :options="['Гілка', 'Сесія']" />
        <template v-if="target === 'Гілка'">
          <KSelect label="Гілка" model-value="dev" :options="['dev', 'main', 'feature/cart-v2']" searchable />
          <p class="tst__hint mono">Свіжа тестова копія origin/dev із власним превʼю. Повторний запуск на тій самій гілці швидший: залежності вже встановлені.</p>
        </template>
        <template v-else>
          <KSelect
            label="Сесія"
            model-value="Кошик v2"
            :options="[
              { value: 'Кошик v2', label: 'Кошик v2 · feature/cart-v2' },
              { value: 'Фільтр товарів', label: 'Фільтр товарів · feature/product-filter' },
            ]"
          />
          <p class="tst__hint mono">Запуск працює в робочій копії й превʼю цієї сесії, у власному тимчасовому браузері.</p>
        </template>
        <p class="tst__hint mono">Модель і акаунти — з налаштувань «Тестувальника» проєкту. Усе, що створить агент, отримає мітку [kermanych-test].</p>
      </div>
      <template #controls>
        <KBtn variant="ghost" @click="setState('scenario')">Скасувати</KBtn>
        <KBtn variant="primary" @click="setState('running')">▶ Запустити</KBtn>
      </template>
    </KModal>

    <!-- «Створити задачу»: one task from the chosen problems of the run. -->
    <KModal :model-value="state === 'task'" title="Створити задачу" width="640px" @update:model-value="setState('done')">
      <div class="tst__form">
        <div class="tst__pick">
          <KCheckbox :model-value="true" label="✗ Крок 4 · Активувати товар" />
          <KCheckbox :model-value="true" label="⚑ Повільне завантаження «Товари»" />
          <KCheckbox :model-value="false" :disabled="true" label="⚑ Обрізана назва в картці товару · вже ACME-412" />
        </div>
        <KToggle model-value="Дошка" :options="['Дошка', 'Jira', 'Plane']" />
        <KField label="Назва" model-value="Тестування «Товар: створити, активувати, деактивувати»: 2 проблеми" />
        <KField
          label="Опис"
          :multiline="true"
          :rows="7"
          model-value="## 1. Активувати товар
**Step:** Активувати товар
**Expected:** Статус «Активний», товар є на вітрині
**Result:** failed — Після «Активувати» статус став «Активний», але на вітрині /shop товару немає…

## 2. Повільне завантаження «Товари»
Список із 40 товарів відкривається 6–7 с…"
        />
        <p class="tst__hint mono">Скріншоти (1) буде додано до задачі.</p>
      </div>
      <template #controls>
        <KBtn variant="ghost" @click="setState('done')">Скасувати</KBtn>
        <KBtn variant="primary">Створити</KBtn>
      </template>
    </KModal>
  </main>
</template>

<script setup lang="ts">
// PROTOTYPE, dev only: docs/design/2026-12-02-testing. Deleted after implementation.
import { computed, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import KBtn from 'components/kit/KBtn.vue';
import KCheckbox from 'components/kit/KCheckbox.vue';
import KField from 'components/kit/KField.vue';
import KModal from 'components/kit/KModal.vue';
import KSelect from 'components/kit/KSelect.vue';
import KSkeleton from 'components/kit/KSkeleton.vue';
import KSpinner from 'components/kit/KSpinner.vue';
import KTabs from 'components/kit/KTabs.vue';
import KTag from 'components/kit/KTag.vue';
import KToggle from 'components/kit/KToggle.vue';
import ProtoStepList from './ProtoStepList.vue';
import {
  doneCleanup,
  doneSteps,
  log,
  problems,
  productCleanup,
  productSteps,
  runningCleanup,
  runningSteps,
  runs,
  scenarioText,
  scenarios,
} from './fixtures';

const STATES = ['scenario', 'history', 'edit', 'new', 'start', 'queued', 'running', 'done', 'task', 'web', 'empty', 'loading'] as const;
type State = (typeof STATES)[number];

const route = useRoute();
const router = useRouter();
const state = computed<State>(() => (STATES as readonly string[]).includes(String(route.query.state)) ? (route.query.state as State) : 'scenario');
function setState(s: State): void {
  void router.replace({ query: { ...route.query, state: s } });
}

const VERDICT_MARK: Record<string, string> = { passed: '✓', failed: '✗', running: '…', queued: '◷', stopped: '■', error: '!' };

const list = computed(() => (state.value === 'empty' ? [] : scenarios));
const isNew = computed(() => state.value === 'new');
const isEdit = computed(() => state.value === 'edit' || state.value === 'new');
const isRun = computed(() => state.value === 'running' || state.value === 'done' || state.value === 'task');
const showActive = computed(() => state.value === 'running' || state.value === 'queued');

const detailTab = ref(state.value === 'history' ? 'runs' : 'steps');
const detailTabs = [
  { value: 'steps', label: 'Кроки' },
  { value: 'runs', label: 'Запуски', count: runs.length },
];
const sideTab = ref('steps');
const sideTabs = computed(() => [
  { value: 'steps', label: 'Кроки', ...(state.value === 'running' ? { live: true } : {}) },
  { value: 'log', label: 'Лог' },
]);
const target = ref('Гілка');
</script>

<style scoped lang="scss">
.tst {
  height: 100%;
  overflow: hidden;
  padding: var(--k-sp-3);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.tst__states {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  font-size: 11px;
}

.tst__state {
  padding: 2px 8px;
  border: 1px dashed var(--k-line-strong);
  border-radius: var(--k-r-sm);
  background: transparent;
  color: var(--k-muted);
  cursor: pointer;
}

.tst__state--on {
  border-style: solid;
  border-color: var(--k-accent);
  color: var(--k-text);
}

.tst__content {
  flex: 1;
  min-height: 0;
  display: flex;
  background: var(--k-bg);
  border: 1px solid var(--k-line);
  border-radius: var(--k-r-lg);
  overflow: hidden;
}

// ── Rail ──
.tst__rail {
  flex: none;
  width: 250px;
  min-width: 0;
  overflow-y: auto;
  padding: var(--k-sp-4);
  border-right: 1px solid var(--k-line);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.tst__rail-head {
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-2);
}

.tst__rail-title {
  display: flex;
  align-items: baseline;
}

.tst__rail-label {
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-md);
  font-weight: var(--k-fw-semibold);
  color: var(--k-text);
}

.tst__rail-count {
  margin-left: var(--k-sp-2);
  font-size: var(--k-fs-sm);
  color: var(--k-faint);
}

.tst__search {
  padding: 6px 10px;
  border: 1px solid var(--k-line);
  border-radius: var(--k-r);
  background: transparent;
  color: var(--k-text);
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-sm);
}

.tst__rail-sub {
  font-size: var(--k-fs-xs);
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--k-faint);
}

.tst__active,
.tst__list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.tst__card,
.tst__run-card {
  width: 100%;
  text-align: left;
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 8px 10px;
  border: 1px solid var(--k-line);
  border-radius: var(--k-r);
  background: transparent;
  color: var(--k-text);
  cursor: pointer;

  &:hover {
    background: var(--k-surface);
  }
}

.tst__card--on,
.tst__run-card--on {
  border-color: var(--k-accent);
}

.tst__card-title,
.tst__run-card-title {
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-sm);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tst__run-card-top {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.tst__card-meta,
.tst__run-card-meta {
  font-size: var(--k-fs-xs);
  color: var(--k-muted);
  display: flex;
  gap: 5px;
  align-items: baseline;
}

.tst__wait {
  color: var(--k-warning);
}

.tst__v {
  font-weight: var(--k-fw-semibold);
}
.tst__v--passed { color: var(--k-success); }
.tst__v--failed { color: var(--k-danger); }
.tst__v--running { color: var(--k-accent); }
.tst__v--stopped { color: var(--k-muted); }
.tst__v--error { color: var(--k-warning); }

.tst__rail-empty {
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-sm);
  color: var(--k-text);

  p { margin: 0 0 8px; }
  .mono { font-size: var(--k-fs-xs); color: var(--k-muted); line-height: 1.55; }
}

// ── Detail ──
.tst__detail,
.tst__stage {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.tst__bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 44px;
  padding: 4px 8px 4px 16px;
  border-bottom: 2px solid var(--k-line-strong);
  flex-wrap: wrap;
}

.tst__id {
  display: flex;
  align-items: center;
  gap: var(--k-sp-2);
  min-width: 0;
  flex-wrap: wrap;
}

.tst__name {
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-md);
  font-weight: var(--k-fw-semibold);
  color: var(--k-text);
}

.tst__byline {
  font-size: var(--k-fs-xs);
  color: var(--k-faint);
}

.tst__back {
  border: none;
  background: transparent;
  color: var(--k-muted);
  cursor: pointer;
  font-size: var(--k-fs-sm);
  padding: 0 4px 0 0;
}

.tst__status {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--k-fs-xs);
}
.tst__status--running { color: var(--k-accent); }
.tst__status--failed { color: var(--k-danger); }

.tst__actions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.tst__note {
  margin: 10px 16px 0;
  font-size: var(--k-fs-xs);
  color: var(--k-warning);
  line-height: 1.5;
}

.tst__tabs {
  padding: 0 16px;
  flex: none;
}

.tst__body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 14px 16px 24px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.tst__desc {
  margin: 0 0 6px;
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-sm);
  color: var(--k-muted);
  line-height: 1.55;
  max-width: 760px;
}

.tst__section-label {
  margin-top: 12px;
  font-size: var(--k-fs-xs);
  letter-spacing: 0.04em;
  color: var(--k-faint);
}

.tst__used {
  margin-top: 12px;
  font-size: var(--k-fs-xs);
  color: var(--k-faint);
}

.tst__runs {
  width: 100%;
  border-collapse: collapse;
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-sm);

  th {
    text-align: left;
    font-weight: normal;
    font-size: var(--k-fs-xs);
    color: var(--k-faint);
    padding: 6px 8px;
    border-bottom: 1px solid var(--k-line);
  }

  td {
    padding: 8px;
    border-bottom: 1px solid var(--k-line);
    color: var(--k-text);
    white-space: nowrap;
  }

  td.mono { font-size: var(--k-fs-xs); }

  tbody tr {
    cursor: pointer;
    &:hover { background: var(--k-surface); }
  }
}

.tst__faint {
  color: var(--k-faint);
}

.tst__editor {
  max-width: 860px;
  gap: 12px;
}

.tst__draft-row,
.tst__add-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 8px;
  flex-wrap: wrap;
}

.tst__hint {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--k-muted);
}

.tst__empty-steps {
  font-size: var(--k-fs-xs);
  color: var(--k-muted);
  border: 1px dashed var(--k-line-strong);
  border-radius: var(--k-r);
  padding: 18px;
  text-align: center;
}

.tst__blank {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--k-faint);
  font-size: var(--k-fs-sm);
}

// ── Run ──
.tst__result {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 6px 18px 24px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.tst__issues {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.tst__issue {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px 14px;
  border: 1px solid var(--k-line);
  border-radius: var(--k-r);
}

.tst__issue-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.tst__issue-title {
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-sm);
  font-weight: var(--k-fw-semibold);
  color: var(--k-text);
}

.tst__issue-text {
  margin: 0;
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-sm);
  color: var(--k-text);
  line-height: 1.5;
}

.tst__shot {
  width: 100%;
  max-width: 520px;
  aspect-ratio: 16 / 9;
  border: 1px solid var(--k-line-strong);
  border-radius: var(--k-r);
  background: linear-gradient(180deg, var(--k-surface2) 0 14%, #f6f6f4 14% 100%);
  display: flex;
  align-items: flex-end;
  justify-content: flex-end;
  padding: 6px 8px;
  font-size: 11px;
  color: #888;
}

.tst__shot--small {
  max-width: 260px;
}

.tst__canvas {
  flex: 1;
  min-height: 0;
  padding: 12px;
  display: flex;
}

.tst__browser {
  flex: 1;
  border: 1px solid var(--k-line-strong);
  border-radius: var(--k-r);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  background: #f6f6f4;
}

.tst__browser-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 6px 10px;
  font-size: 11px;
  color: var(--k-muted);
  background: var(--k-surface);
  border-bottom: 1px solid var(--k-line);
}

.tst__url {
  flex: 1;
  padding: 2px 8px;
  border-radius: var(--k-r-sm);
  background: var(--k-bg);
  color: var(--k-text);
}

.tst__browser-tag {
  color: var(--k-warning);
}

.tst__app {
  flex: 1;
  display: flex;
  color: #222;
  font-family: system-ui, sans-serif;
  font-size: 13px;
}

.tst__app-side {
  width: 150px;
  padding: 14px;
  background: #ecebe6;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.tst__app-on {
  font-weight: 600;
  color: #b4472a;
}

.tst__app-main {
  padding: 18px 24px;
  display: flex;
  flex-direction: column;
  gap: 12px;

  h3 { margin: 0; font-size: 18px; }
  label { display: flex; flex-direction: column; gap: 4px; color: #555; font-size: 12px; }
}

.tst__app-input {
  width: 320px;
  padding: 7px 9px;
  border: 1px solid #ccc;
  border-radius: 4px;
  background: #fff;
  color: #222;
  font-size: 13px;
  box-shadow: 0 0 0 2px rgba(180, 71, 42, 0.35);
}

.tst__app-btn {
  align-self: flex-start;
  padding: 7px 14px;
  border-radius: 4px;
  background: #b4472a;
  color: #fff;
}

.tst__side {
  flex: none;
  width: 340px;
  min-width: 0;
  display: flex;
  flex-direction: column;
  border-left: 1px solid var(--k-line);
}

.tst__side-tabs {
  flex: none;
  padding: 0 12px;
}

.tst__side-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 10px 10px 20px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.tst__problems {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.tst__problem {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 8px;
  border: 1px solid var(--k-line);
  border-radius: var(--k-r);
}

.tst__problem-title {
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-sm);
  color: var(--k-text);
}

.tst__problem-details {
  font-size: var(--k-fs-xs);
  color: var(--k-muted);
  line-height: 1.5;
}

.tst__thumb {
  width: 64px;
  height: 40px;
  border-radius: var(--k-r-sm);
  border: 1px solid var(--k-line-strong);
  background: linear-gradient(180deg, var(--k-surface2) 0 30%, var(--k-surface) 30% 100%);
}

.tst__filed {
  font-size: var(--k-fs-xs);
  color: var(--k-success);
}

.tst__file {
  align-self: flex-start;
  padding-left: 0;
}

.tst__summary {
  margin: 0;
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-sm);
  color: var(--k-text);
  line-height: 1.55;
}

.tst__log {
  gap: 8px;
  font-size: var(--k-fs-sm);
}

.tst__log-line {
  font-family: var(--k-font-ui);
  color: var(--k-text);
  line-height: 1.5;
}

.tst__log-line--tool {
  font-family: var(--k-font-mono, monospace);
  font-size: var(--k-fs-xs);
  color: var(--k-muted);
}

.tst__composer {
  margin-top: auto;
  display: flex;
  justify-content: space-between;
  padding: 10px;
  border: 1px solid var(--k-line-strong);
  border-radius: var(--k-r);
  font-size: var(--k-fs-xs);
  color: var(--k-faint);
}

.tst__form {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.tst__pick {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

// A run on a small window: the browser needs the width more than the list does, so the rail
// steps aside; «← <сценарій>» in the run's bar leads back.
@media (max-width: 1199px) {
  .tst__rail--run {
    display: none;
  }
}

// ── Narrow (390): the columns stack; the rail becomes a strip above. ──
@media (max-width: 720px) {
  .tst__content {
    flex-direction: column;
    overflow-y: auto;
  }

  .tst__rail {
    width: auto;
    border-right: none;
    border-bottom: 1px solid var(--k-line);
    max-height: 260px;
  }

  .tst__side {
    width: auto;
    border-left: none;
    border-top: 1px solid var(--k-line);
  }

  .tst__canvas {
    min-height: 260px;
  }

  .tst__app-side {
    display: none;
  }

  .tst__app-input {
    width: 200px;
  }

  .tst__runs th:nth-child(4),
  .tst__runs td:nth-child(4),
  .tst__runs th:nth-child(7),
  .tst__runs td:nth-child(7) {
    display: none;
  }
}
</style>
