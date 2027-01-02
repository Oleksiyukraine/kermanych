<template>
  <section class="cap">
    <p class="cap__lead">
      {{ t('management.capacity.leadBefore') }}
      <span class="cap__lead-workspace mono">{{ workspaceName }}</span>
      {{ t('management.capacity.leadAfter', { hours: DEFAULT_HOURS_PER_DAY }) }}
    </p>

    <!-- The «regular board only» state, stated rather than hidden: the section exists in
         the rail for every workspace, and an empty pane under a finished nav reads as a bug. -->
    <div v-if="src.integration === null" class="cap__gate">
      <span class="cap__gate-title mono">{{ t('management.capacity.gateTitle') }}</span>
      <p class="cap__gate-text">{{ t('management.capacity.gateText') }}</p>
      <KBtn variant="primary" @click="router.push({ name: 'management-integrations' })">
        {{ t('management.capacity.gateButton') }}
      </KBtn>
    </div>

    <!-- Not loaded for THIS workspace yet: the tracker stores reset on a workspace switch and
         keep `loading` up from probe through loadBoard, so this covers both. -->
    <template v-else-if="phase !== 'ready'">
      <div v-if="phase === 'skeleton'" class="cap__skeleton">
        <KSkeleton variant="line" width="60%" />
        <KSkeleton variant="block" width="100%" height="64px" />
        <KSkeleton variant="block" width="100%" height="220px" />
      </div>
    </template>

    <template v-else>
      <!-- Which tracker every figure below comes from, and its switch when both are connected.
           Its own row: the toolbar's widths are positional (nth-child) and assume dates first. -->
      <div class="cap__source">
        <TrackerSource />
      </div>

      <div class="cap__toolbar">
        <KDateField
          :model-value="from"
          :label="t('management.capacity.from')"
          :now-ms="nowMs"
          @update:model-value="(v: string) => editDate('from', v)"
        />
        <KDateField
          :model-value="to"
          :label="t('management.capacity.to')"
          :now-ms="nowMs"
          @update:model-value="(v: string) => editDate('to', v)"
        />
        <KChipSelect v-model="presetModel" :options="presetOptions" :title="t('management.capacity.from')" />
        <KSelect
          multiple
          :values="personModel"
          :options="personOptions"
          :summary="personSummary"
          @update:values="onActiveChange"
        />
        <KTabs v-model="granularityModel" :tabs="granularityTabs" />
        <KTabs v-model="view" :tabs="viewTabs" />
      </div>

      <p v-if="src.loadError" class="cap__error">{{ t('management.capacity.loadError', { error: src.loadError }) }}</p>

      <div class="cap__capbar">
        <span class="cap__capbar-label mono">{{ t('management.capacity.capacityLabel') }}</span>
        <KChipSelect v-model="capacityMode" :options="capacityModeOptions" :title="t('management.capacity.capacityLabel')" placement="down" />
        <label v-if="capacityMode === 'team'" class="cap__capnum">
          <input
            class="cap__capnum-input mono"
            type="number"
            min="0"
            max="24"
            step="0.5"
            :value="teamHoursPerDay"
            :aria-label="t('management.capacity.capacityLabel')"
            @input="(e) => setTeamHours((e.target as HTMLInputElement).value)"
          />
          <span class="cap__capnum-unit mono">{{ t('management.capacity.hPerDay') }}</span>
        </label>
      </div>

      <div v-if="capacityMode === 'member' && members.length" class="cap__members">
        <label v-for="p in members" :key="p.id" class="cap__member">
          <span class="cap__member-name">{{ personName(p) }}</span>
          <span class="cap__capnum">
            <input
              class="cap__capnum-input mono"
              type="number"
              min="0"
              max="24"
              step="0.5"
              :value="memberHours[p.id] ?? teamHoursPerDay"
              :aria-label="personName(p)"
              @input="(e) => setMemberHours(p.id, (e.target as HTMLInputElement).value)"
            />
            <span class="cap__capnum-unit mono">{{ t('management.capacity.hPerDay') }}</span>
          </span>
        </label>
      </div>

      <div class="cap__stats">
        <article class="cap__stat">
          <span class="cap__stat-label mono">{{ t('management.capacity.stat.capacity') }}</span>
          <strong class="cap__stat-value">{{ hours(report.summary.capacitySeconds) }}<small>{{ t('management.capacity.h') }}</small></strong>
        </article>
        <article class="cap__stat">
          <span class="cap__stat-label mono">{{ t('management.capacity.stat.planned') }}</span>
          <strong class="cap__stat-value">{{ hours(report.summary.plannedSeconds) }}<small>{{ t('management.capacity.h') }}</small></strong>
        </article>
        <article class="cap__stat">
          <span class="cap__stat-label mono">{{ t('management.capacity.stat.logged') }}</span>
          <!-- Worklogs are a second fetch per range: until they land «0 h» would be a claim. -->
          <KSkeleton v-if="worklogsPending" variant="line" width="64px" height="22px" />
          <strong v-else class="cap__stat-value">{{ hours(report.summary.loggedSeconds) }}<small>{{ t('management.capacity.h') }}</small></strong>
        </article>
        <article class="cap__stat" :class="`cap__stat--${bandOf(report.summary.utilization)}`">
          <span class="cap__stat-label mono">{{ t('management.capacity.stat.utilization') }}</span>
          <strong class="cap__stat-value">{{ percentOf(report.summary.utilization) }}</strong>
        </article>
        <button
          type="button"
          class="cap__stat cap__stat--button"
          :class="{ 'cap__stat--warn': report.unscheduled.length || report.overdue.length, 'cap__stat--active': flaggedOnly }"
          v-tip="t('management.capacity.stat.flagsHint')"
          @click="toggleFlagged"
        >
          <span class="cap__stat-label mono">{{ t('management.capacity.stat.flags', { unscheduled: report.unscheduled.length, overdue: report.overdue.length }) }}</span>
          <span class="cap__stat-note">{{ flaggedOnly ? t('management.capacity.showAll') : t('management.capacity.showFlagged') }}</span>
        </button>
      </div>

      <div v-if="!report.summary.loadSeconds && !flaggedOnly" class="cap__blank">
        <p class="cap__blank-text">{{ t('management.capacity.empty') }}</p>
        <p v-if="report.unscheduled.length" class="cap__blank-hint mono">
          {{ t('management.capacity.emptyHint', { count: report.unscheduled.length }) }}
        </p>
      </div>

      <CapacityChart v-else-if="view === 'chart' && !flaggedOnly" :report="report" @toggle="toggleSeries" />

      <div v-else-if="teamTable" class="cap__table-wrap">
        <KTable :columns="teamColumns" :rows="teamRows" :row-key="(r: TeamRow) => r.id">
          <template #cell-person="{ row }">
            <span :class="{ 'cap__dash': row.id === UNASSIGNED, 'cap__strong': row.id === TEAM }">{{ row.name }}</span>
          </template>
          <template v-for="(p, i) in report.periods" :key="p.key" #[`cell-p${i}`]="{ row }">
            <span class="cap__cell mono" :class="`cap__cell--${bandOf(row.cells[i]!.utilization)}`" v-tip="cellTip(row, i)">
              {{ hours(row.cells[i]!.loadSeconds) }}<span class="cap__cell-cap">/{{ hours(row.cells[i]!.capacitySeconds) }}</span>
            </span>
          </template>
          <template #cell-total="{ row }">
            <span class="mono">{{ hours(row.total.loadSeconds) }}/{{ hours(row.total.capacitySeconds) }}</span>
          </template>
          <template #cell-util="{ row }">
            <span class="cap__cell mono" :class="`cap__cell--${bandOf(row.total.utilization)}`">{{ percentOf(row.total.utilization) }}</span>
          </template>
          <template #cell-open="{ row }">
            <span class="mono">{{ row.open }}</span>
          </template>
        </KTable>
      </div>

      <div v-else class="cap__table-wrap">
        <KTable :columns="issueColumns" :rows="issueRows" :row-key="(r: CapacityIssueRow) => r.key">
          <template #cell-key="{ row }">
            <a class="cap__key mono" :href="src.issueUrl(row.key)" target="_blank" rel="noopener">{{ row.key }}</a>
          </template>
          <template #cell-person="{ row }">
            <span :class="{ 'cap__dash': row.person.id === UNASSIGNED }">{{ personName(row.person) }}</span>
          </template>
          <template #cell-status="{ row }">
            <KTag plain>{{ row.statusName }}</KTag>
          </template>
          <template #cell-start="{ row }">
            <span class="mono" :class="{ 'cap__dash': !row.startDate }">{{ row.startDate ? formatIsoDate(row.startDate) : '—' }}</span>
          </template>
          <template #cell-due="{ row }">
            <span class="mono" :class="{ 'cap__dash': !row.dueDate, 'cap__overdue': row.flag === 'overdue' }">{{ row.dueDate ? formatIsoDate(row.dueDate) : '—' }}</span>
          </template>
          <template #cell-remaining="{ row }">
            <span class="mono">{{ hours(row.remainingSeconds) }}{{ t('management.capacity.h') }}</span>
          </template>
          <template #cell-inRange="{ row }">
            <span class="mono">{{ hours(row.inRangeSeconds) }}{{ t('management.capacity.h') }}</span>
          </template>
          <template #cell-flag="{ row }">
            <KTag v-if="row.flag" :class="`cap__flag cap__flag--${row.flag}`">{{ t(`management.capacity.flag.${row.flag}`) }}</KTag>
          </template>
        </KTable>
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
// Team Capacity — the tracker's estimates and worklogs against an 8 h/day baseline, for a date
// range the operator picks. The shell (ManagementPage) renders the heading and the workspace
// gate; this component assumes a workspace and adds one gate of its own: a Jira board or a
// Plane project, because the native board has no estimates and capacity without estimates is
// a blank chart. The source row names the tracker and board the figures come from and, with
// both connected, switches between them (components/capacity/TrackerSource.vue, stores/tracker.ts).
//
// View state only. Every number comes from lib/capacity.ts `capacityReport`, which is also
// what the Менеджмент assistant is handed — so a figure quoted in the chat is a figure on
// this screen.
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import KBtn from 'components/kit/KBtn.vue';
import KChipSelect from 'components/kit/KChipSelect.vue';
import KDateField from 'components/kit/KDateField.vue';
import KSelect, { type KSelectOption } from 'components/kit/KSelect.vue';
import KTable, { type KTableColumn } from 'components/kit/KTable.vue';
import KTabs from 'components/kit/KTabs.vue';
import KTag from 'components/kit/KTag.vue';
import KSkeleton from 'components/kit/KSkeleton.vue';
import { useLoadPhase } from '../composables/useLoadPhase';
import CapacityChart from 'components/capacity/CapacityChart.vue';
import TrackerSource from 'components/capacity/TrackerSource.vue';
import { useAuth } from 'stores/auth';
import { useTrackerSource, type TrackerToken } from 'stores/tracker';
import { useNow } from '../composables/useNow';
import { formatIsoDate } from '../lib/calendar';
import { hours } from '../lib/format';
import { UNASSIGNED } from '../lib/jira-view';
import {
  CAPACITY_PRESETS,
  DEFAULT_HOURS_PER_DAY,
  capacityReport,
  defaultGranularity,
  normalizeRange,
  presetRange,
  sumCells,
  toggleActive,
  todayIso,
  type CapacityCell,
  type CapacityGranularity,
  type CapacityIssueRow,
  type CapacityPerson,
  type CapacityPreset,
  type CapacityRange,
  type CapacityWorklog,
} from '../lib/capacity';
import { capacityStorageKey, readCapacityPrefs, type CapacityPrefs } from '../lib/capacity-prefs';

const props = defineProps<{ workspaceId: string; workspaceName: string }>();

const { t } = useI18n();
const router = useRouter();
const src = useTrackerSource();
const auth = useAuth();
// The report is anchored on today; a minute's tick is enough for a screen measured in days.
const nowMs = useNow(60_000);
const today = computed(() => todayIso(nowMs.value));

const TEAM = '@team';
const ALL = '';
// The chip's own «no preset» option: KChipSelect falls back to the raw model value when it
// finds no matching option, which rendered blank the moment a date edit cleared `preset`.
const CUSTOM = 'custom';

// ── range ─────────────────────────────────────────────────────────────────────

const preset = ref<CapacityPreset | ''>('next2Weeks');
const from = ref('');
const to = ref('');
// '' = follow the range length (defaultGranularity); set once the operator chose.
const granularityChoice = ref<CapacityGranularity | ''>('');

// ── capacity model ──────────────────────────────────────────────────────────────
// The team-wide baseline hours/day, and — in «per member» mode — the per-person overrides
// keyed by accountId. Together they set what one person's day is worth, and so the team's.
const capacityMode = ref<string>('team');
const teamHoursPerDay = ref<number>(DEFAULT_HOURS_PER_DAY);
const memberHours = ref<Record<string, number>>({});
// Legend keys the operator switched off: out of the chart and out of the total alike.
const excluded = ref<Set<string>>(new Set());

const capacityModeOptions = computed(() => [
  { value: 'team', label: t('management.capacity.capMode.team') },
  { value: 'member', label: t('management.capacity.capMode.member') },
]);

function setTeamHours(raw: string): void {
  const n = Number(raw);
  if (raw.trim() !== '' && !Number.isNaN(n)) teamHoursPerDay.value = Math.min(24, Math.max(0, n));
}

function setMemberHours(id: string, raw: string): void {
  const n = Number(raw);
  const next = { ...memberHours.value };
  // An emptied field means «follow the team baseline», so the override is dropped.
  if (raw.trim() === '' || Number.isNaN(n)) delete next[id];
  else next[id] = Math.min(24, Math.max(0, n));
  memberHours.value = next;
}

// A legend click toggles a whole series (one person, or every member folded into «Others»):
// all-off flips them back on, otherwise all off.
function toggleSeries(ids: string[]): void {
  const next = new Set(excluded.value);
  const allOff = ids.every((id) => next.has(id));
  for (const id of ids) {
    if (allOff) next.delete(id);
    else next.add(id);
  }
  excluded.value = next;
}

function applyPreset(p: CapacityPreset): void {
  const r = presetRange(p, today.value);
  from.value = r.from;
  to.value = r.to;
  preset.value = p;
  granularityChoice.value = '';
}

// A typed or picked date is the operator's intent: it ends the preset and releases the
// Days/Weeks override, which is what «until the range changes» means. applyPreset and the
// saved-range restore set the refs directly and keep their own state.
function editDate(which: 'from' | 'to', value: string): void {
  if (which === 'from') from.value = value;
  else to.value = value;
  preset.value = '';
  granularityChoice.value = '';
}

// KChipSelect is generic over its option type; the model is a plain string. '' (no preset,
// i.e. a custom range) reads as the CUSTOM option rather than falling back to the raw '',
// which KChipSelect cannot label.
const presetModel = computed({
  get: () => preset.value || CUSTOM,
  set: (v: string) => {
    // Picking CUSTOM is a no-op: it only names the state the operator is already in.
    if (v !== CUSTOM && (CAPACITY_PRESETS as readonly string[]).includes(v)) applyPreset(v as CapacityPreset);
  },
});
const presetOptions = computed(() => [
  ...CAPACITY_PRESETS.map((value) => ({ value: value as string, label: t(`management.capacity.preset.${value}`) })),
  { value: CUSTOM, label: t('management.capacity.preset.custom') },
]);

const range = computed<CapacityRange | undefined>(() =>
  from.value && to.value ? normalizeRange({ from: from.value, to: to.value }) : undefined,
);

const granularityModel = computed({
  get: () => granularityChoice.value || (range.value ? defaultGranularity(range.value) : 'day'),
  set: (v: string) => {
    granularityChoice.value = v as CapacityGranularity;
  },
});
const granularityTabs = computed(() => [
  { value: 'day', label: t('management.capacity.granularity.day') },
  { value: 'week', label: t('management.capacity.granularity.week') },
]);

watch([from, to, preset, granularityChoice, capacityMode, teamHoursPerDay, memberHours, excluded], () => {
  try {
    localStorage.setItem(
      capacityStorageKey(props.workspaceId, auth.user?.id),
      JSON.stringify({
        from: from.value,
        to: to.value,
        preset: preset.value,
        granularity: granularityChoice.value,
        capacityMode: capacityMode.value === 'member' ? 'member' : 'team',
        teamHoursPerDay: teamHoursPerDay.value,
        memberHours: memberHours.value,
        excluded: [...excluded.value],
      } satisfies CapacityPrefs),
    );
  } catch {
    /* private mode: the preference just does not stick */
  }
});

// ── person / view ─────────────────────────────────────────────────────────────

// A string, not a union: KTabs emits `string`, and a narrower ref fails vue-tsc on v-model.
const view = ref<string>('chart');
const viewTabs = computed(() => [
  { value: 'chart', label: t('management.capacity.view.chart') },
  { value: 'table', label: t('management.capacity.view.table') },
]);
const flaggedOnly = ref(false);

function toggleFlagged(): void {
  flaggedOnly.value = !flaggedOnly.value;
  if (flaggedOnly.value) view.value = 'table';
}


// ── data ──────────────────────────────────────────────────────────────────────

const worklogs = ref<CapacityWorklog[]>([]);
// Which workspace+source+range the worklogs on screen belong to; '' = none yet. The logged figure
// shows a skeleton until it matches the current range, rather than «0 h».
const worklogsFor = ref('');
const worklogsKey = computed(() =>
  range.value ? `${props.workspaceId}|${src.integration?.id ?? ''}|${range.value.from}|${range.value.to}` : '',
);
const worklogsPending = computed(() => !!worklogsKey.value && worklogsFor.value !== worklogsKey.value);
let worklogGeneration = 0;

async function loadWorklogs(): Promise<void> {
  const r = range.value;
  if (!r || !src.integration) return;
  const mine = ++worklogGeneration;
  const key = worklogsKey.value;
  try {
    const rows = await src.fetchWorklogs(r);
    if (mine === worklogGeneration) worklogs.value = rows;
  } catch {
    // The chart still shows the plan; logged time is best-effort until the next tick.
  }
  if (mine === worklogGeneration) worklogsFor.value = key;
}

const phase = useLoadPhase(() => src.integration === undefined || (src.loading && !src.issues.length));

// Tokens for the sessions THIS page opened — see stores/jira.ts and stores/plane.ts. Kept so
// the unmount below closes only its own sessions, never ones an arriving view (the board, or
// another workspace's Team Capacity) has since opened.
let openToken: TrackerToken | undefined;

async function enter(id: string): Promise<void> {
  flaggedOnly.value = false;
  // Another workspace's worklogs must not be summed against this one's issues; a late reply
  // for the old workspace is dropped by the generation bump.
  worklogGeneration++;
  worklogs.value = [];
  worklogsFor.value = '';
  const saved = readCapacityPrefs(props.workspaceId, auth.user?.id);
  // A remembered PRESET is re-resolved against today — «next 2 weeks» saved last Monday
  // means this coming fortnight, not last week's. Only custom dates are kept verbatim. The
  // shape is validated: a hand-edited or future-format blob must not reach presetRange with
  // a preset it does not recognize.
  if (saved?.preset && (CAPACITY_PRESETS as readonly string[]).includes(saved.preset)) applyPreset(saved.preset);
  else if (saved?.from && saved.to) {
    from.value = saved.from;
    to.value = saved.to;
    preset.value = '';
  } else applyPreset('next2Weeks');
  if (saved?.granularity === 'day' || saved?.granularity === 'week') granularityChoice.value = saved.granularity;
  capacityMode.value = saved?.capacityMode === 'member' ? 'member' : 'team';
  teamHoursPerDay.value = typeof saved?.teamHoursPerDay === 'number' ? saved.teamHoursPerDay : DEFAULT_HOURS_PER_DAY;
  memberHours.value = saved?.memberHours && typeof saved.memberHours === 'object' ? { ...saved.memberHours } : {};
  excluded.value = new Set(Array.isArray(saved?.excluded) ? saved.excluded : []);
  openToken = await src.open(id);
  void loadWorklogs();
}

// The first open runs post-mount rather than in an `immediate` watcher: Vue flushes a
// leaving view's onUnmounted AFTER an entering view's setup, so an immediate open() here
// would have its generation bumped moments later by the board's own close() (both views
// share the one useJira() / usePlane() session) and probe() would bail. Mounting is already
// after that flush, so this open sees a settled store.
onMounted(() => {
  if (props.workspaceId) void enter(props.workspaceId);
});
watch(
  () => props.workspaceId,
  (id) => {
    if (id) void enter(id);
  },
);

watch(range, () => void loadWorklogs());
// The source switch: the other tracker's worklogs. A source appearing or vanishing
// (null on either side) is a workspace switch or the first probe, which enter() covers.
watch(
  () => src.kind,
  (now, before) => {
    if (now && before) void loadWorklogs();
  },
);
// The sync tick refreshes issues through realtime; worklogs have no channel, so they are
// re-read when a tick finishes.
watch(
  () => src.syncing,
  (now, before) => {
    if (before && !now) void loadWorklogs();
  },
);

onUnmounted(() => src.close(openToken));

// The unfiltered report feeds the person picker, so the list does not shrink to the one
// person picked.
const teamReport = computed(() =>
  capacityReport(src.issues, worklogs.value, {
    range: range.value ?? { from: today.value, to: today.value },
    today: today.value,
    granularity: granularityModel.value as CapacityGranularity,
    hoursPerDay: teamHoursPerDay.value,
    ...(capacityMode.value === 'member' ? { hoursPerDayByPerson: memberHours.value } : {}),
    excluded: [...excluded.value],
  }),
);
// Whole team, always: the active roster is the operator's selection, applied through
// `excluded` inside `teamReport`. There is no per-person «focus» mode — the dropdown decides
// who counts, and each person still keeps their own row and series below.
const report = teamReport;

function personName(p: CapacityPerson): string {
  return p.id === UNASSIGNED ? t('management.capacity.unassigned') : p.name || p.id;
}

const personOptions = computed<KSelectOption[]>(() => [
  { value: ALL, label: t('management.capacity.wholeTeam') },
  ...teamReport.value.persons.map((p) => ({ value: p.id, label: personName(p) })),
]);
// The dropdown's model is the ACTIVE set — everyone not marked inactive — plus the master
// «whole team» sentinel when nobody is muted, so its own row ticks. Toggling is folded back
// onto `excluded` in `onActiveChange`, the one set that also drives the chart legend.
const personIds = computed(() => teamReport.value.persons.map((p) => p.id));
const allActive = computed(() => personIds.value.every((id) => !excluded.value.has(id)));
const activeIds = computed(() => personIds.value.filter((id) => !excluded.value.has(id)));
const personModel = computed(() => (allActive.value ? [ALL, ...activeIds.value] : activeIds.value));
const personSummary = computed(() => {
  if (allActive.value) return t('management.capacity.wholeTeam');
  const total = personIds.value.filter((id) => id !== UNASSIGNED).length;
  const count = activeIds.value.filter((id) => id !== UNASSIGNED).length;
  return t('management.capacity.selected', { count, total });
});

// Every pick folds back onto `excluded` (see `toggleActive`), the one set the chart legend
// writes too, so the dropdown and the legend stay one source of truth.
function onActiveChange(next: readonly string[]): void {
  excluded.value = toggleActive(personIds.value, excluded.value, ALL, next);
}

// Only active members get a workload knob: an inactive account is out of the capacity maths,
// so a per-day figure for it would set a number that never lands anywhere.
const members = computed(() => teamReport.value.persons.filter((p) => p.id !== UNASSIGNED && !excluded.value.has(p.id)));

// ── presentation ──────────────────────────────────────────────────────────────

// Utilization bands: the same four-step ladder the risk matrix uses, so the colours mean
// the same thing across Менеджмент.
function bandOf(u: number): 'idle' | 'ok' | 'high' | 'over' {
  if (u > 1.2) return 'over';
  if (u > 1) return 'high';
  if (u >= 0.8) return 'ok';
  return 'idle';
}

function percentOf(u: number): string {
  return `${Math.round(u * 100)}%`;
}

type TeamRow = { id: string; name: string; cells: CapacityCell[]; total: CapacityCell; open: number };

const teamTable = computed(() => !flaggedOnly.value);

const teamColumns = computed<KTableColumn[]>(() => [
  { key: 'person', label: t('management.capacity.col.person'), width: '160px' },
  ...report.value.periods.map((p, i) => ({
    key: `p${i}`,
    label: report.value.granularity === 'day' ? formatIsoDate(p.key).slice(0, 5) : formatIsoDate(p.from).slice(0, 5),
    align: 'right' as const,
    mono: true,
  })),
  { key: 'total', label: t('management.capacity.col.total'), align: 'right', width: '92px', mono: true },
  { key: 'util', label: t('management.capacity.col.util'), align: 'right', width: '64px', mono: true },
  { key: 'open', label: t('management.capacity.col.open'), align: 'right', width: '56px', mono: true },
]);

// Only the active roster gets a row, as only it gets a chart series: a muted person is out of
// the «Команда» total, and a row for them would read as part of it. The team row's open count
// follows the same set, so the table adds up to what it shows.
const teamRows = computed<TeamRow[]>(() => {
  const muted = new Set(report.value.excluded);
  const rows = report.value.persons
    .filter((p) => !muted.has(p.id))
    .map((p) => ({
      id: p.id,
      name: personName(p),
      cells: report.value.cells[p.id]!,
      total: sumCells(report.value.cells[p.id]!),
      open: report.value.issues.filter((r) => r.person.id === p.id).length,
    }));
  const open = rows.reduce((s, r) => s + r.open, 0);
  return [...rows, { id: TEAM, name: t('management.capacity.teamTotal'), cells: report.value.totals, total: report.value.summary, open }];
});

function cellTip(row: TeamRow, i: number): string {
  const c = row.cells[i]!;
  const p = report.value.periods[i]!;
  const period = report.value.granularity === 'day' ? formatIsoDate(p.key) : `${formatIsoDate(p.from)} – ${formatIsoDate(p.to)}`;
  return row.id === TEAM
    ? t('management.capacity.tipTeam', { load: hours(c.loadSeconds), cap: hours(c.capacitySeconds), period })
    : t('management.capacity.tip', { name: row.name, load: hours(c.loadSeconds), cap: hours(c.capacitySeconds), period });
}

const issueColumns = computed<KTableColumn[]>(() => [
  { key: 'key', label: t('management.capacity.col.key'), width: '92px', mono: true },
  { key: 'summary', label: t('management.capacity.col.summary') },
  { key: 'person', label: t('management.capacity.col.person'), width: '140px' },
  { key: 'status', label: t('management.capacity.col.status'), width: '110px' },
  { key: 'start', label: t('management.capacity.col.start'), width: '96px' },
  { key: 'due', label: t('management.capacity.col.due'), width: '96px' },
  { key: 'remaining', label: t('management.capacity.col.remaining'), align: 'right', width: '84px' },
  { key: 'inRange', label: t('management.capacity.col.inRange'), align: 'right', width: '84px' },
  { key: 'flag', label: t('management.capacity.col.flag'), width: '110px' },
]);

const issueRows = computed<CapacityIssueRow[]>(() =>
  flaggedOnly.value ? report.value.issues.filter((r) => r.flag) : report.value.issues,
);
</script>

<style scoped lang="scss">
.cap {
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-4);
}

.cap__lead {
  margin: 0;
  font-size: var(--k-fs-sm);
  color: var(--k-muted);
}

.cap__lead-workspace {
  color: var(--k-text);
}

.cap__gate {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--k-sp-3);
  max-width: 460px;
  padding: var(--k-sp-5);
  background: color-mix(in srgb, var(--k-surface2) 30%, transparent);
  border: var(--k-rule-thin) dashed var(--k-line-strong);
  border-radius: var(--k-r-lg);
}

.cap__gate-title {
  font-size: 10px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--k-accent);
}

.cap__gate-text,
.cap__blank-text {
  margin: 0;
  font-size: var(--k-fs-sm);
  color: var(--k-muted);
}

.cap__skeleton {
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-3);
}

.cap__note {
  margin: 0;
  font-size: var(--k-fs-xs);
  color: var(--k-faint);
}

.cap__source {
  display: flex;
  align-items: center;
  min-width: 0;
}

.cap__toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--k-sp-2);

  > :nth-child(1),
  > :nth-child(2) {
    flex: 0 1 150px;
    min-width: 0;
  }

  > :nth-child(4) {
    flex: 0 1 200px;
    min-width: 0;
  }

  > :last-child {
    margin-left: auto;
  }
}

.cap__capbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--k-sp-2) var(--k-sp-3);
}

.cap__capbar-label {
  font-size: 10px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--k-faint);
}

.cap__capnum {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.cap__capnum-input {
  width: 64px;
  font-family: var(--k-font-mono);
  font-size: 13px;
  color: var(--k-text);
  background: var(--k-surface);
  border: 1px solid var(--k-line-strong);
  padding: 6px 8px;
  border-radius: var(--k-r);
  outline: none;
  transition: border-color 0.12s, box-shadow 0.12s;

  &:focus {
    border-color: var(--k-accent);
    box-shadow: inset 0 0 0 1px var(--k-accent);
  }
}

.cap__capnum-unit {
  font-size: var(--k-fs-xs);
  color: var(--k-muted);
}

.cap__members {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  grid-auto-rows: 34px;
  align-content: start;
  gap: var(--k-sp-2) var(--k-sp-4);
  max-height: calc(34px * 2 + var(--k-sp-2) + var(--k-sp-3) * 2 + var(--k-rule-thin) * 2);
  overflow-y: auto;
  padding: var(--k-sp-3);
  background: color-mix(in srgb, var(--k-surface2) 30%, transparent);
  border: var(--k-rule-thin) solid var(--k-line);
  border-radius: var(--k-r-lg);
}

.cap__member {
  display: flex;
  align-items: center;
  gap: var(--k-sp-2);
  min-width: 0;
}

.cap__member-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--k-fs-xs);
  color: var(--k-muted);
}

.cap__error {
  margin: 0;
  padding: var(--k-sp-3);
  font-size: var(--k-fs-sm);
  color: var(--k-text);
  background: color-mix(in srgb, var(--k-accent) 10%, transparent);
  border-left: var(--k-rule-strong) solid var(--k-accent);
}

.cap__stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: var(--k-sp-3);
}

.cap__stat {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: var(--k-sp-3);
  text-align: left;
  background: color-mix(in srgb, var(--k-surface2) 40%, transparent);
  border: var(--k-rule-thin) solid var(--k-line);
  border-radius: var(--k-r-lg);
}

.cap__stat--button {
  appearance: none;
  font: inherit;
  color: inherit;
  cursor: pointer;

  &:hover {
    border-color: var(--k-line-strong);
  }
}

.cap__stat--warn {
  border-color: color-mix(in srgb, var(--k-warning) 50%, transparent);
}

.cap__stat--active {
  border-color: var(--k-accent);
}

.cap__stat--ok .cap__stat-value {
  color: var(--k-success);
}

.cap__stat--high .cap__stat-value {
  color: var(--k-warning);
}

.cap__stat--over .cap__stat-value {
  color: var(--k-danger);
}

.cap__stat-label {
  font-size: 10px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--k-faint);
}

.cap__stat-value {
  font-family: var(--k-font-ui);
  font-size: 24px;
  font-weight: 800;
  letter-spacing: -0.02em;
  line-height: 1.15;
  color: var(--k-text);

  small {
    margin-left: 2px;
    font-size: 12px;
    font-weight: 500;
    color: var(--k-muted);
  }
}

.cap__stat-note {
  font-size: var(--k-fs-xs);
  color: var(--k-muted);
}

.cap__blank {
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-2);
  padding: var(--k-sp-6);
  background: color-mix(in srgb, var(--k-surface2) 30%, transparent);
  border: var(--k-rule-thin) dashed var(--k-line-strong);
  border-radius: var(--k-r-lg);
}

.cap__blank-hint {
  margin: 0;
  font-size: var(--k-fs-xs);
  color: var(--k-faint);
}

.cap__table-wrap {
  overflow-x: auto;
}

.cap__cell {
  display: inline-block;
  padding: 1px 6px;
  border-radius: var(--k-r-sm);
}

.cap__cell-cap {
  color: var(--k-faint);
}

.cap__cell--ok {
  background: color-mix(in srgb, var(--k-success) 18%, transparent);
}

.cap__cell--high {
  background: color-mix(in srgb, var(--k-warning) 22%, transparent);
}

.cap__cell--over {
  background: color-mix(in srgb, var(--k-danger) 30%, transparent);
}

.cap__strong {
  font-weight: 700;
}

.cap__dash {
  color: var(--k-faint);
}

.cap__overdue {
  color: var(--k-danger);
}

.cap__key {
  color: var(--k-text);
  text-decoration: none;

  &:hover {
    text-decoration: underline;
  }
}

.cap__flag--overdue {
  color: var(--k-danger);
}

.cap__flag--unscheduled {
  color: var(--k-warning);
}
</style>
