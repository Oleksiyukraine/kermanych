<template>
  <main class="ait">
    <!-- SECTION RAIL — the same two-column idiom Налаштування uses: a rail addressed by the
         URL (`/ai-team/<key>`) so a deep link, Back and the top-nav segment all arrive at the
         same pane with no state of their own. The rows are grouped under two captions, and the
         caption carries the noun (Автоматизація / Навички) so the rows themselves say only what
         is inside each — the sub-line's real job. -->
    <aside class="ait__rail">
      <div class="ait__rail-head">
        <!-- The owner axis, top of the rail like the scope switcher in Налаштування: which of
             the three the operator is editing. `user` is their private overlay, `project` this
             project's specifics, `workspace` the group's shared defaults. -->
        <KTopNav dense :model-value="scope" :options="scopeOptions" @update:model-value="setScope" />
        <!-- The subject in scope, stated above the rows it applies to. Greyed and dot-less
             while nothing is chosen, so the chip reads as an empty slot rather than a label. -->
        <span class="ait__chip" :class="{ 'ait__chip--empty': !owner }">
          <span
            v-if="owner && ownerIcon"
            class="ait__chip-emoji"
            aria-hidden="true"
          >{{ ownerIcon }}</span>
          <span
            v-else-if="owner && ownerColor"
            class="ait__chip-dot"
            :style="{ background: ownerColor }"
            aria-hidden="true"
          ></span>
          <span class="ait__chip-name">{{ ownerName || t('aiTeam.rail.none.' + scope) }}</span>
        </span>
        <p class="ait__hint">{{ t('aiTeam.rail.note.' + scope) }}</p>
      </div>
      <nav class="ait__sections" :aria-label="t('aiTeam.rail.sectionsAria')">
        <template v-for="(s, i) in AI_TEAM_SECTIONS" :key="s.key">
          <!-- The group caption prints once, above the first row of its run. -->
          <p v-if="AI_TEAM_SECTIONS[i - 1]?.group !== s.group" class="ait__cap">
            {{ t('aiTeam.groups.' + s.group) }}
          </p>
          <button
            type="button"
            class="ait__section"
            :class="{ 'ait__section--on': s.key === section.key }"
            :aria-current="s.key === section.key ? 'page' : undefined"
            @click="goSection(s.key)"
          >
            <span class="ait__section-text">
              <span class="ait__section-label">{{ t('aiTeam.sections.' + s.key + '.label') }}</span>
              <span class="ait__section-sub">{{ t('aiTeam.sections.' + s.key + '.sub') }}</span>
            </span>
          </button>
        </template>
      </nav>
    </aside>

    <!-- CONTENT PANE — heading and the section's editor. The panels own their own writes and
         their own «збережено/не збережено» state, so there is no save bar here: unlike
         Налаштування, nothing on this screen queues into one shared draft. -->
    <section class="ait__pane">
      <header class="ait__head">
        <!-- An agent's page (`/ai-team/agents/<id>`): the way back to the list, then the agent's
             mark, name and what it does in one sentence, in the place the section's own heading
             takes on the list. -->
        <div v-if="agent" class="ait__head-text">
          <RouterLink class="ait__crumb" :to="{ name: 'ai-team', params: { section: 'agents' } }">
            ← {{ t('aiTeam.agents.back') }}
          </RouterLink>
          <div class="ait__agent">
            <span class="ait__disc" aria-hidden="true"><KIcon :name="AGENT_ICONS[agent.id] ?? 'minion'" /></span>
            <div class="ait__head-text">
              <h1 class="ait__title">{{ t(agent.labelKey) }}</h1>
              <p class="ait__blurb">{{ t('aiTeam.agents.about.' + agent.id + '.tagline') }}</p>
            </div>
          </div>
        </div>
        <div v-else class="ait__head-text">
          <h1 class="ait__title">{{ t('aiTeam.sections.' + section.key + '.label') }}</h1>
          <p class="ait__blurb">{{ t('aiTeam.sections.' + section.key + '.blurb') }}</p>
        </div>
      </header>

      <div class="ait__body">
        <!-- Хелпери: a read-only reference of the app's chat commands. `DEFAULT_HELPERS` is a
             compile-time constant, so there is no owner to configure and nothing to edit or
             delete — the pane renders the same catalogue for every subject. It is a
             workspace-and-project-level reference; the private user overlay has no place for
             it, so that scope says so rather than repeating a global list. This branch sits
             ABOVE the `!owner` guard on purpose: the catalogue needs no subject selected. -->
        <div v-if="section.key === 'helpers'" class="ait__form ait__form--wide">
          <HelpersCatalogPanel v-if="scope !== 'user'" />
          <div v-else class="ait__blank">
            <span class="ait__blank-eyebrow mono">{{ t('aiTeam.blank.eyebrow') }}</span>
            <p>{{ t('aiTeam.helpersUserScope') }}</p>
          </div>
        </div>
        <!-- The subject IS the access rule: every editor configures ONE owner, so with none
             chosen there is nothing to configure. The message names the scope's own subject. -->
        <div v-else-if="!owner" class="ait__blank">
          <span class="ait__blank-eyebrow mono">{{ t('aiTeam.blank.eyebrow') }}</span>
          <p>{{ t('aiTeam.blank.' + scope) }}</p>
        </div>

        <!-- The `v-if` on owner is the type guard: the panels take a concrete owner, and only
             the narrowing here turns the possibly-undefined subject into one. -->
        <!-- «Агенти» (docs/specs/2026-11-03-ai-team-agent-pages.md): the short list, or one
             agent's page at /ai-team/agents/<id>. The same list in the project and the workspace
             scope; an agent's instruction and skills are edited at the workspace and shown
             read-only, as the project's launch resolves them, at the project. The user scope has
             no agent layer — a stub, not an editor that would save nothing. The page is keyed on
             the agent, so another agent is a fresh page with no draft carried over. -->
        <div v-else-if="section.key === 'agents'" class="ait__form ait__form--wide">
          <div v-if="owner.scope === 'user'" class="ait__blank">
            <span class="ait__blank-eyebrow mono">{{ t('aiTeam.blank.eyebrow') }}</span>
            <p>{{ t('aiTeam.agentsUnavailable') }}</p>
          </div>
          <AiAgentPage
            v-else-if="agent"
            :key="agent.id"
            :def="agent"
            :owner="owner"
            :workspace-id="agentWorkspaceId"
            :workspace-name="agentWorkspaceName"
            @open-workspace="setScope('workspace')"
          />
          <AiAgentsList v-else :owner="owner" :workspace-id="agentWorkspaceId" />
        </div>
        <!-- The read-only «Успадковано» block hangs BELOW the editable list on every scope
             EXCEPT workspace (which is the base and inherits nothing). It shows what a session
             at this scope also gets — system defaults, and for a project its workspace's rows —
             so the operator is not left debugging blind (triggers fire as a union). The block
             hides itself when it has nothing to show (e.g. triggers on the user tab). -->
        <div v-else-if="section.key === 'triggers'" class="ait__form ait__form--wide">
          <TriggersPanel :owner="owner" :owner-name="ownerName" />
          <AiInherited v-if="scope !== 'workspace'" kind="triggers" :scope="scope" :workspace="inheritedWorkspace" />
        </div>
        <div v-else-if="section.key === 'skills'" class="ait__form ait__form--wide">
          <SkillsLibraryPanel :owner="owner" :owner-name="ownerName" :workspace="inheritedWorkspace" />
          <AiInherited v-if="scope !== 'workspace'" kind="skills" :scope="scope" :workspace="inheritedWorkspace" />
        </div>
        <!-- MCP-сервери (docs/specs/2026-11-14-project-mcp-servers.md): they live in a project's
             repository, so only the project scope has something to show. -->
        <div v-else-if="section.key === 'mcp'" class="ait__form ait__form--wide">
          <McpServersPanel v-if="owner.scope === 'project'" :project-id="owner.id" :bound="!!localRow?.localRepoPath" />
          <div v-else class="ait__blank">
            <span class="ait__blank-eyebrow mono">{{ t('aiTeam.blank.eyebrow') }}</span>
            <p>{{ t('aiTeam.mcp.projectOnly') }}</p>
          </div>
        </div>
      </div>
    </section>
  </main>
</template>

<script setup lang="ts">
// The «ШІ-команда» screen. What Kermanych's own agents are told, the rules that fire without
// the model choosing to, and the skill library both of them draw from — one workbench, three
// editors, addressed by the URL like Налаштування so it is deep-linkable and Back-able.
//
// It used to be three rows under Налаштування → Проєкт. It is a top-nav view of its own now:
// the operator reads and edits it as a unit, not as a setting flipped once, and it wanted the
// room a rail-plus-pane gives that a settings sub-section could not.
//
// It used to be three rows under Налаштування → Проєкт, project-scoped only. It is a top-nav
// view of its own now, and it carries the SCOPE axis the manager needed: the same three
// editors at `project` (this project), `workspace` (the group's shared defaults, so a manager
// who works at the workspace level can arm the team once for every project) or `user` (the
// signed-in operator's private overlay). The owner is what the panels read and write; the
// launch resolver merges the three by precedence (user > project > workspace).
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import type { AiOwner, AiScope } from '@kermanych/cloud';
import { useOrchestrator } from 'stores/orchestrator';
import { useProjects } from 'stores/projects';
import { useAuth } from 'stores/auth';
import { AGENT_ICONS, AI_TEAM_SCOPES, AI_TEAM_SECTIONS, aiTeamAgent, aiTeamSection } from '../lib/ai-team';
import KIcon from 'components/kit/KIcon.vue';
import KTopNav from 'components/kit/KTopNav.vue';
import AiAgentsList from 'components/settings/AiAgentsList.vue';
import AiAgentPage from 'components/settings/AiAgentPage.vue';
import TriggersPanel from 'components/settings/TriggersPanel.vue';
import SkillsLibraryPanel from 'components/settings/SkillsLibraryPanel.vue';
import HelpersCatalogPanel from 'components/settings/HelpersCatalogPanel.vue';
import AiInherited from 'components/settings/AiInherited.vue';
import McpServersPanel from 'components/settings/McpServersPanel.vue';

const store = useOrchestrator();
const projects = useProjects();
const auth = useAuth();
const { t } = useI18n();
const route = useRoute();
const router = useRouter();

const section = computed(() => aiTeamSection(route.params.section));
// An agent's page, `/ai-team/agents/<id>` (docs/specs/2026-11-03-ai-team-agent-pages.md,
// decision 2). The second segment means something only under «Агенти»; anywhere else, or naming
// no agent, it is replaced away so the URL says what is on screen — the list, or the section.
const agent = computed(() => (section.value.key === 'agents' ? aiTeamAgent(route.params.item) : undefined));
watch(
  () => [route.params.item, section.value.key, agent.value] as const,
  ([item, key, def]) => {
    if (item && !def) void router.replace({ name: 'ai-team', params: { section: key } });
  },
  { immediate: true },
);

// The owner axis. Local state, not a URL segment: the section is the deep-linkable thing, and
// the scope follows whatever the operator is looking at in the sidebar (a project, its group).
const scope = ref<AiScope>('project');
const scopeOptions = computed(() => AI_TEAM_SCOPES.map((s) => ({ value: s, label: t('aiTeam.scope.' + s) })));
function setScope(s: string): void {
  scope.value = s as AiScope;
}
// A link may still name the scope it means (`?scope=project`, the sidebar's «Посіпака» mark):
// taken once, then replaced away so the URL never contradicts the switcher.
watch(
  () => route.query.scope,
  (s) => {
    if (typeof s !== 'string') return;
    if ((AI_TEAM_SCOPES as readonly string[]).includes(s)) scope.value = s as AiScope;
    const query = { ...route.query };
    delete query.scope;
    void router.replace({ query });
  },
  { immediate: true },
);

// The three subjects, each from the sidebar selection or the session. The LOCAL project row
// carries this machine's name for an unpublished project; the CLOUD row is the source of truth.
const projectId = computed(() => store.selectedProjectId);
const cloudRow = computed(() => (projectId.value ? projects.byId.get(projectId.value) : undefined));
const localRow = computed(() => store.projects.find((p) => p.id === projectId.value));
const workspace = computed(() =>
  store.selectedWorkspaceId ? projects.workspaceById.get(store.selectedWorkspaceId) : undefined,
);
const userId = computed(() => auth.user?.id);

// The owner the panels edit, or undefined when the current scope's subject is not selected —
// which is the blank-invite state.
const owner = computed<AiOwner | undefined>(() => {
  if (scope.value === 'project') return projectId.value ? { scope: 'project', id: projectId.value } : undefined;
  if (scope.value === 'workspace') return workspace.value ? { scope: 'workspace', id: workspace.value.id } : undefined;
  return userId.value ? { scope: 'user', id: userId.value } : undefined;
});
const ownerName = computed(() => {
  if (scope.value === 'project') return cloudRow.value?.name ?? localRow.value?.name ?? '';
  if (scope.value === 'workspace') return workspace.value?.name ?? '';
  const handle = auth.profile?.githubUsername;
  return handle ? `@${handle}` : userId.value ? t('aiTeam.rail.you') : '';
});
const ownerColor = computed(() => {
  if (scope.value === 'project') return cloudRow.value?.color;
  if (scope.value === 'workspace') return workspace.value?.color;
  return undefined;
});

// Only a WORKSPACE carries an emoji marker (projects and users have none); when it has one it
// stands in for the colour dot, matching the sidebar row so the chip shows the same glyph.
const ownerIcon = computed(() => (scope.value === 'workspace' ? workspace.value?.icon : undefined));

// The workspace a PROJECT inherits its skills and triggers from, for the read-only block. Only
// meaningful at the project scope: the workspace tab is the base of the precedence chain, and a
// user-scoped view has no single workspace behind it.
const inheritedWorkspace = computed<AiOwner | undefined>(() =>
  scope.value === 'project' && cloudRow.value?.workspaceId
    ? { scope: 'workspace', id: cloudRow.value.workspaceId }
    : undefined,
);

// The workspace behind the agents a project gets (its rows sit under the project's), and its name
// for the read-only page's source caption. At the workspace scope it is the owner itself.
const agentWorkspaceId = computed(() =>
  scope.value === 'project' ? cloudRow.value?.workspaceId : scope.value === 'workspace' ? workspace.value?.id : undefined,
);
const agentWorkspaceName = computed(() =>
  agentWorkspaceId.value ? projects.workspaceById.get(agentWorkspaceId.value)?.name : undefined,
);

// A rail row always lands on its section's front: the «Агенти» row from an agent's page goes back
// to the list.
function goSection(key: string): void {
  if (key !== section.value.key || route.params.item) void router.push({ name: 'ai-team', params: { section: key } });
}
</script>

<style scoped lang="scss">
.ait {
  display: flex;
  gap: var(--k-sp-3);
  height: 100%; // the work area (MainLayout .shell__workarea), which the terminal panel shares
  min-height: 0;
  padding: var(--k-sp-4);
  background: var(--k-canvas);
  overflow: hidden;
}

// ── RAIL ────────────────────────────────────────────────────────────────────
.ait__rail {
  flex: none;
  width: 280px;
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--k-bg);
  border: var(--k-rule-thin) solid var(--k-line);
  border-radius: var(--k-r-lg);
  overflow: hidden;
}

.ait__rail-head {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-2);
  padding: var(--k-sp-3);
  border-bottom: var(--k-rule-thin) solid var(--k-line);
}

.ait__eyebrow {
  font-size: 10px;
  letter-spacing: 0.22em;
  color: var(--k-faint);
}

.ait__chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  align-self: flex-start;
  max-width: 100%;
  padding: 3px 10px;
  font-size: var(--k-fs-sm);
  color: var(--k-text);
  background: var(--k-surface2);
  border-radius: var(--k-r-pill);

  &--empty {
    color: var(--k-faint);
    background: color-mix(in srgb, var(--k-surface2) 45%, transparent);
  }
}

.ait__chip-dot {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
}

// Stands in the dot's place when the workspace has an emoji: a box the dot's width so the
// name keeps its x, the glyph overflowing symmetrically. line-height:1 holds the centre line.
.ait__chip-emoji {
  flex: none;
  width: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 14px;
  line-height: 1;
}

.ait__chip-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ait__hint {
  margin: 0;
  font-size: var(--k-fs-sm);
  line-height: 1.45;
  color: var(--k-faint);
}

.ait__sections {
  flex: 1;
  min-height: 0;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: var(--k-sp-2);
}

.ait__cap {
  margin: var(--k-sp-3) 0 2px;
  padding: 0 10px;
  font-size: 10px;
  letter-spacing: 0.22em;
  color: var(--k-faint);

  &:first-child {
    margin-top: 0;
  }
}

.ait__section {
  display: flex;
  align-items: center;
  gap: var(--k-sp-2);
  width: 100%;
  padding: var(--k-sp-2) 10px;
  text-align: left;
  background: transparent;
  border: 0;
  border-radius: var(--k-r);
  cursor: pointer;
  transition: background 0.12s;

  &:hover {
    background: color-mix(in srgb, var(--k-surface2) 60%, transparent);
  }

  &:focus-visible {
    outline: 1px solid var(--k-accent);
    outline-offset: 1px;
  }
}

.ait__section--on {
  background: var(--k-surface2);
}

.ait__section-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.ait__section-label {
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-base);
  font-weight: var(--k-fw-medium);
  color: var(--k-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;

  .ait__section--on & {
    font-weight: var(--k-fw-semibold);
    color: var(--k-text);
  }
}

.ait__section-sub {
  font-size: var(--k-fs-xs);
  color: var(--k-faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

// ── PANE ────────────────────────────────────────────────────────────────────
.ait__pane {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--k-bg);
  border: var(--k-rule-thin) solid var(--k-line);
  border-radius: var(--k-r-lg);
  overflow: hidden;
}

.ait__head {
  flex: none;
  display: flex;
  align-items: flex-start;
  gap: var(--k-sp-3);
  padding: var(--k-sp-4) var(--k-sp-6) var(--k-sp-3);
  border-bottom: var(--k-rule-thin) solid var(--k-line);
}

.ait__head-text {
  flex: 1;
  min-width: 0;
}

.ait__title {
  margin: 0;
  font-family: var(--k-font-ui);
  font-size: var(--k-fs-lg);
  font-weight: var(--k-fw-semibold);
  letter-spacing: -0.01em;
  // Quasar's global h1 line-height (6rem) is sized for a display heading, not this one.
  line-height: 1.3;
  color: var(--k-text);
}

.ait__blurb {
  margin: 4px 0 0;
  font-size: var(--k-fs-base);
  line-height: 1.5;
  color: var(--k-faint);
}

// An agent page's header: «← Агенти» above, then the agent's mark in a disc beside its name.
.ait__crumb {
  display: inline-block;
  margin-bottom: var(--k-sp-2);
  font-size: var(--k-fs-sm);
  color: var(--k-muted);
  text-decoration: none;

  &:hover {
    color: var(--k-text);
  }

  &:focus-visible {
    outline: 1px solid var(--k-accent);
    outline-offset: 2px;
  }
}

.ait__agent {
  display: flex;
  align-items: center;
  gap: var(--k-sp-3);
}

// The list row's disc, one step larger: the same mark, now the page's subject.
.ait__disc {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  border-radius: 50%;
  background: color-mix(in srgb, var(--k-accent) 16%, transparent);
  color: var(--k-accent);
  --k-icon-size: var(--k-icon-xl);
}

.ait__body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: var(--k-sp-5) var(--k-sp-6);
}

.ait__form--wide {
  max-width: 860px;
}

.ait__blank {
  display: flex;
  flex-direction: column;
  gap: var(--k-sp-2);
  align-items: flex-start;
  color: var(--k-faint);
}

.ait__blank-eyebrow {
  font-size: 10px;
  letter-spacing: 0.22em;
}
</style>
