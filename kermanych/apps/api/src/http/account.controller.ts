import { BadRequestException, Body, Controller, Get, Post, Put, Query } from "@nestjs/common";
import { isAgentLanguage, isSkillImprovementLevel, SKILL_IMPROVEMENT_LEVELS, type AgentLanguage, type Locale, type LimitPauseSettings, type QuestionnaireSettings, type RestartResumeSettings, type RuntimeReport, type SkillImprovementLevel } from "@kermanych/core";
import { RegistryService } from "../registry/registry.service";
import { MachineToolsService } from "../runtime/machine-tools.service";
import { RuntimeCheckService } from "../runtime/runtime-check.service";

// The signed-in user's per-account settings the launch path reads locally, and whether omp is
// usable on this machine.
@Controller("account")
export class AccountController {
  constructor(
    private registry: RegistryService,
    private checks: RuntimeCheckService,
    private tools: MachineToolsService,
  ) {}

  // Is omp usable on THIS machine? Kermanych's AI functions and «Керманич» sessions all run on
  // it, so a signed-out omp is named up front instead of surfacing later as a session that
  // cannot answer. Read-only: it only tells the operator what to fix (`omp login`), and which of
  // the tools are missing, with the command that installs each. `fresh=1` is the operator's own
  // «Перевірити знову»: the tools go first, because they may re-read the PATH omp is run from.
  @Get("runtime/check")
  async checkRuntime(@Query("fresh") fresh?: string): Promise<RuntimeReport> {
    const tools = await this.tools.list(fresh === "1");
    return { ...(await this.checks.check()), tools };
  }

  @Get("language")
  getLanguage(): { language: AgentLanguage | null } {
    return { language: this.registry.getAuthSession()?.agentLanguage ?? null };
  }

  @Post("language")
  setLanguage(@Body() b: { language?: string }): { language: AgentLanguage } {
    if (!isAgentLanguage(b?.language)) throw new BadRequestException(`unknown language ${JSON.stringify(b?.language)}`);
    const cur = this.registry.getAuthSession();
    if (!cur) throw new BadRequestException("not signed in");
    this.registry.setAuthSession({ ...cur, agentLanguage: b.language });
    return { language: b.language };
  }

  // The skill improvement level (docs/specs/2026-11-06-skill-improvement-reflection.md): the UI
  // writes profiles.skill_improvement_level first, then POSTs here so the improve_skill gate and
  // the reflection step see it. Unknown counts as the cloud column's default.
  @Get("skill-improvement")
  getSkillImprovement(): { level: SkillImprovementLevel } {
    return { level: this.registry.skillImprovementLevel() };
  }

  @Post("skill-improvement")
  setSkillImprovement(@Body() b: { level?: unknown }): { level: SkillImprovementLevel } {
    if (!isSkillImprovementLevel(b?.level))
      throw new BadRequestException(`level must be one of ${SKILL_IMPROVEMENT_LEVELS.join(", ")}, got ${JSON.stringify(b?.level)}`);
    const cur = this.registry.getAuthSession();
    if (!cur) throw new BadRequestException("not signed in");
    this.registry.setAuthSession({ ...cur, skillImprovementLevel: b.level });
    return { level: b.level };
  }

  // «Анкета рішень» on this machine (docs/specs/2026-12-02-decision-questionnaire-switch.md):
  // machine-local, unlike the two above, and read fresh by every spawn, so the switch applies
  // from a session's next start or resume.
  @Get("questionnaire")
  getQuestionnaire(): QuestionnaireSettings {
    return this.registry.getQuestionnaireSettings();
  }

  @Put("questionnaire")
  setQuestionnaire(@Body() b: { enabled?: unknown }): QuestionnaireSettings {
    if (typeof b?.enabled !== "boolean") throw new BadRequestException("enabled must be a boolean");
    this.registry.setQuestionnaireSettings({ enabled: b.enabled });
    return this.registry.getQuestionnaireSettings();
  }

  // «Пауза на ліміті» on this machine (docs/specs/2026-12-03-usage-limit-pause.md, decision 7):
  // machine-local like the questionnaire's, read when a turn pauses on the plan's usage limit and
  // when a native claude starts.
  @Get("limit-pause")
  getLimitPause(): LimitPauseSettings {
    return this.registry.getLimitPauseSettings();
  }

  @Put("limit-pause")
  setLimitPause(@Body() b: { autoResume?: unknown }): LimitPauseSettings {
    if (typeof b?.autoResume !== "boolean") throw new BadRequestException("autoResume must be a boolean");
    this.registry.setLimitPauseSettings({ autoResume: b.autoResume });
    return this.registry.getLimitPauseSettings();
  }

  // «Продовжити після перезапуску» on this machine (docs/specs/2026-12-05-resume-agents-after-restart.md,
  // decision 12): machine-local like the two above, read at start, when the turns the restart cut
  // are collected.
  @Get("restart-resume")
  getRestartResume(): RestartResumeSettings {
    return this.registry.getRestartResumeSettings();
  }

  @Put("restart-resume")
  setRestartResume(@Body() b: { autoResume?: unknown }): RestartResumeSettings {
    if (typeof b?.autoResume !== "boolean") throw new BadRequestException("autoResume must be a boolean");
    this.registry.setRestartResumeSettings({ autoResume: b.autoResume });
    return this.registry.getRestartResumeSettings();
  }

  // The UI's language on this machine: what the api names the sessions and cards it creates in
  // (RegistryService.getUiLocale). The UI puts it on every socket connect and every switch.
  @Put("ui-locale")
  setUiLocale(@Body() b: { locale?: unknown }): { locale: Locale } {
    if (b?.locale !== "uk" && b?.locale !== "en") throw new BadRequestException("locale must be uk or en");
    this.registry.setUiLocale(b.locale);
    return { locale: b.locale };
  }
}
