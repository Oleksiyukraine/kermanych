// apps/api/src/http/sessions.controller.ts
import { BadRequestException, Body, Controller, Delete, Get, NotFoundException, Optional, Param, Patch, Post, Put, Query, Req, StreamableFile } from "@nestjs/common";
import { isDevicePlatform, isNativeHarness, isQaRunScope, isThinkingLevel, parseFindingTarget, shotMimeType } from "@kermanych/core";
import type { BranchPrefix, DocsWriteKind, EvidenceItem, ImageInput, RpcExtensionUIResponse, ThinkingLevel } from "@kermanych/core";
import { readEvidence, readShot } from "../shots/shot-store";
import { SupervisorService } from "../supervisor/supervisor.service";
import { sessionFailure } from "./session-failure";
import { RegistryService } from "../registry/registry.service";
import { PreviewService, type PreviewAppAction } from "../preview/preview.service";
import { EnvFileService } from "../env/env-file.service";
import { PortGuideService } from "../port-guide/port-guide.service";

// A findings failure: an unknown session or finding is a 404, an already-decided one a 400.
function findingFailure(err: unknown): Error {
  const message = err instanceof Error ? err.message : String(err);
  return message === "session not found" || message === "finding not found" ? new NotFoundException(message) : new BadRequestException(message);
}

// Where a word prediction is asked: the whole draft and a caret offset inside it.
function predictionPoint(b: { text?: unknown; cursor?: unknown }): { text: string; cursor: number } {
  if (typeof b?.text !== "string") throw new BadRequestException("text must be a string");
  const cursor = b.cursor;
  if (typeof cursor !== "number" || !Number.isInteger(cursor) || cursor < 0 || cursor > b.text.length)
    throw new BadRequestException("cursor must be an offset within the text");
  return { text: b.text, cursor };
}

@Controller("sessions")
export class SessionsController {
  constructor(
    private sup: SupervisorService,
    private reg: RegistryService,
    private preview: PreviewService,
    private env: EnvFileService,
    // «Перенесення фічі»'s guide versions. Optional and last, so specs construct the controller without it.
    @Optional() private portGuides?: PortGuideService,
  ) {}

  @Get()
  list(@Query("projectId") projectId?: string) {
    return this.reg.listSessions(projectId);
  }

  // A research session («Дослідження», docs/specs/2026-11-16-research-mode.md).
  @Post("chat")
  async createChat(@Body() b: { projectId: string }) {
    try {
      return await this.sup.createChat(b.projectId);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // A literal segment, so it MUST be declared above the `:id` block — Nest matches in
  // declaration order and `:id/...` would otherwise swallow `from-task` (same reason
  // `@Post("chat")` sits above `@Post(":id/promote")`).
  // The task id is the ONLY identity input: who may run it comes from the guard's cached
  // token, never from the request body. `images` are the first prompt's attachments; they
  // stay on this machine and never reach the cloud. `native` launches the task as a native
  // session of that harness (docs/specs/2026-10-05-native-sessions.md). `servers`: the MCP
  // servers a «Розслідування» card's form ticked (docs/specs/2026-12-14-investigation-card.md).
  @Post("from-task")
  async createFromTask(@Body() b: { taskId: string; images?: ImageInput[]; native?: string; servers?: unknown }, @Req() req: { user: { id: string } }) {
    if (b.native !== undefined && !isNativeHarness(b.native)) throw new BadRequestException(`unknown native harness ${JSON.stringify(b.native)}`);
    if (b.servers !== undefined && !(Array.isArray(b.servers) && b.servers.every((s) => typeof s === "string")))
      throw new BadRequestException("servers must be a list of server names");
    try {
      return await this.sup.createSessionFromTask(b.taskId, req.user.id, b.images, b.native, b.servers as string[] | undefined);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // «Синергія» (docs/specs/2026-11-06-synergy.md, decision 5): a prototyping session with no
  // card. A literal segment, above the `:id` block for the same reason as `from-task`. Every
  // field but the project is optional: the topic names it, `page` is the start path of
  // «Змінити сторінку» (a full URL is accepted, its path kept), `base` the fork base.
  @Post("synergy")
  async createSynergy(@Body() b: { projectId?: unknown; topic?: unknown; page?: unknown; base?: unknown; model?: unknown; effort?: unknown }) {
    if (typeof b?.projectId !== "string" || !b.projectId) throw new BadRequestException("projectId is required");
    for (const key of ["topic", "page", "base", "model"] as const)
      if (b[key] !== undefined && typeof b[key] !== "string") throw new BadRequestException(`${key} must be a string`);
    if (b.effort !== undefined && !isThinkingLevel(b.effort)) throw new BadRequestException(`unknown effort level ${JSON.stringify(b.effort)}`);
    try {
      return await this.sup.createSynergy({
        projectId: b.projectId,
        ...(b.topic ? { topic: b.topic as string } : {}),
        ...(b.page ? { page: b.page as string } : {}),
        ...(b.base ? { base: b.base as string } : {}),
        ...(b.model ? { model: b.model as string } : {}),
        ...(b.effort ? { effort: b.effort as ThinkingLevel } : {}),
      });
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // A chat carries everything else the promotion needs (its conversation, its opening ask);
  // the task id is the card the UI has just minted for it.
  @Post(":id/promote")
  async promote(@Param("id") id: string, @Body() b: { taskId: string }) {
    try {
      return await this.sup.promoteChatToAgent(id, b.taskId);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // «Розслідування» (docs/specs/2026-12-14-investigation-card.md, decisions 9 and 10): «Виправити»
  // turns the same row into an agent on a `fix/…` branch; «Знахідка» asks the agent to file its
  // conclusion as a finding.
  @Post(":id/investigation/fix")
  async fixInvestigation(@Param("id") id: string) {
    try {
      return await this.sup.fixInvestigation(id);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  @Post(":id/investigation/finding")
  async investigationFinding(@Param("id") id: string) {
    try {
      await this.sup.fileInvestigationFinding(id);
      return { ok: true };
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // «Перенесення фічі» (docs/specs/2026-12-15-feature-port-guide.md, decisions 4–7): the guide's
  // versions with their checks, «Ще раз» for a failed review, and «Попросити прибрати».
  @Get(":id/port-guides")
  portGuideVersions(@Param("id") id: string) {
    if (!this.reg.getSession(id)) throw new NotFoundException("session not found");
    return this.portGuides?.list(id) ?? [];
  }

  @Post(":id/port-guides/:version/review")
  async portGuideReview(@Param("id") id: string, @Param("version") version: string) {
    if (!this.portGuides) throw new BadRequestException("feature-port guides are not available");
    try {
      return await this.portGuides.rereview(id, guideVersion(version));
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  @Post(":id/port-guides/:version/ask-fix")
  async portGuideAskFix(@Param("id") id: string, @Param("version") version: string) {
    try {
      await this.sup.askPortGuideFix(id, guideVersion(version));
      return { ok: true };
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // The checkpoint strip: the base, the fork point (step 0) and the steps, read from git.
  @Get(":id/synergy/steps")
  async synergySteps(@Param("id") id: string) {
    try {
      return await this.sup.synergyStepsView(id);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // «Повернутися сюди»: `sha` is the fork point or a step's sha; refused while a turn runs.
  @Post(":id/synergy/restore")
  async restoreSynergy(@Param("id") id: string, @Body() b: { sha?: unknown }) {
    if (typeof b?.sha !== "string" || !b.sha) throw new BadRequestException("sha is required");
    try {
      return await this.sup.restoreSynergy(id, b.sha);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // «Імплементувати»: the task id is the card the UI has just filed with the brief, like promote.
  @Post(":id/synergy/implement")
  async implementSynergy(@Param("id") id: string, @Body() b: { taskId?: unknown }) {
    if (typeof b?.taskId !== "string" || !b.taskId) throw new BadRequestException("taskId is required");
    try {
      return await this.sup.implementSynergy(id, b.taskId);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // «Задача →» (docs/specs/2026-11-09-merge-design-into-synergy.md): the screenshots for the card's
  // dialog, then the push its «Створити» makes before filing the card.
  @Get(":id/synergy/screens")
  async synergyScreens(@Param("id") id: string) {
    try {
      return await this.sup.synergyScreens(id);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  @Post(":id/synergy/push")
  async pushSynergy(@Param("id") id: string) {
    try {
      return await this.sup.pushSynergy(id);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // `voice`: the text is a transcript from a voice conversation (docs/specs/2026-11-02-voice-conversation.md).
  @Post(":id/message")
  async message(@Param("id") id: string, @Body() b: { text: string; mode: "prompt" | "follow_up" | "steer"; images?: ImageInput[]; voice?: boolean }) {
    try {
      return await this.sup.sendMessage(id, b.text, b.mode, b.images, { voice: b.voice === true });
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // The composer's effort chip. The level is validated here rather than trusted: it goes on to
  // become an omp argv value / RPC frame field, and omp's own refusal would never reach the UI.
  @Post(":id/effort")
  async effort(@Param("id") id: string, @Body() b: { level: string }) {
    if (!isThinkingLevel(b.level)) throw new BadRequestException(`unknown effort level ${JSON.stringify(b.level)}`);
    try {
      return await this.sup.setEffort(id, b.level);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // Composer word completion (docs/specs/2026-12-14-composer-history-and-word-completion.md):
  // the rest of the word at `cursor`, from the session's running omp child, or null. Sent per
  // keystroke, so it never wakes a dormant session. `cursor` becomes an omp RPC field: a UTF-16
  // offset that must lie within the text.
  @Post(":id/predict-word")
  async predictWord(@Param("id") id: string, @Body() b: { text?: unknown; cursor?: unknown }) {
    const { text, cursor } = predictionPoint(b);
    try {
      return { suffix: await this.sup.predictWord(id, text, cursor) };
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // Whether the suggestion shown at `text`/`cursor` was taken: omp tunes its engine with it.
  @Post(":id/predict-word/feedback")
  predictWordFeedback(@Param("id") id: string, @Body() b: { text?: unknown; cursor?: unknown; suggestion?: unknown; accepted?: unknown }) {
    const { text, cursor } = predictionPoint(b);
    if (typeof b.suggestion !== "string" || !b.suggestion) throw new BadRequestException("suggestion is required");
    if (typeof b.accepted !== "boolean") throw new BadRequestException("accepted must be a boolean");
    this.sup.predictWordFeedback(id, text, cursor, b.suggestion, b.accepted);
    return { ok: true };
  }

  // Model and/or reasoning effort of an existing session. `provider` is required alongside a
  // model because omp's set_model is addressed by provider + id, and the picker always has it
  // from GET /models — a body without it is a caller that guessed.
  @Post(":id/model")
  async setModel(@Param("id") id: string, @Body() b: { model?: string; provider?: string; effort?: ThinkingLevel }) {
    if (b.model && !b.provider) throw new BadRequestException("провайдер моделі не вказано");
    try {
      return await this.sup.setSessionModel(id, b);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  @Post(":id/branch")
  async branch(@Param("id") id: string) {
    try {
      return await this.sup.branchSession(id);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  @Post(":id/review")
  async review(@Param("id") id: string) {
    try {
      return await this.sup.reviewSession(id);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // «Виконати тестування» (docs/specs/2026-11-04-qa-tester-agent.md, decisions 11-12): the created
  // tester child, or a 400 saying why it cannot start now.
  @Post(":id/qa-run")
  async qaRun(@Param("id") id: string, @Body() b: { scope?: unknown } = {}) {
    const scope = b?.scope === undefined ? "all" : b.scope;
    if (!isQaRunScope(scope)) throw new BadRequestException(`invalid scope ${JSON.stringify(scope)}`);
    try {
      return await this.sup.runTester(id, scope);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  @Post(":id/merge")
  async merge(@Param("id") id: string, @Body() b: { summary?: string }) {
    try {
      return await this.sup.mergeDiscussion(id, b.summary);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  @Post(":id/answer")
  async answer(@Param("id") id: string, @Body() b: { res: RpcExtensionUIResponse }) {
    try {
      return await this.sup.answerUi(id, b.res);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // «Анкета рішень» as the operator left it on screen
  // (docs/specs/2026-12-16-persist-decision-questionnaire.md). `saved` is false when the form has
  // closed meanwhile or the answers do not fit it: a late save is not an error.
  @Put(":id/decision-draft")
  saveDecisionDraft(@Param("id") id: string, @Body() b: { requestId?: unknown; answers?: unknown }) {
    if (typeof b?.requestId !== "string") throw new BadRequestException("requestId must be a string");
    return { saved: this.sup.saveDecisionDraft(id, b.requestId, b.answers) };
  }

  @Post(":id/stop")
  async stop(@Param("id") id: string) {
    try {
      await this.sup.stopSession(id);
    } catch (err) {
      throw sessionFailure(err);
    }
    return { ok: true };
  }

  @Get(":id/transcript")
  transcript(@Param("id") id: string) {
    return this.sup.sessionTranscript(id);
  }

  // Deliberately unwrapped: the `try/catch → BadRequestException` the @Post siblings use would
  // swallow the service's GoneException and turn the 410 into a 400, collapsing the UI's
  // "output expired" branch into a generic error.
  @Get(":id/tools/:callId")
  toolDetail(@Param("id") id: string, @Param("callId") callId: string) {
    return this.sup.getToolDetail(id, callId);
  }

  // A screenshot a tool row names (docs/specs/2026-12-18-agent-screenshots.md, decision 9):
  // StreamableFile for the same reason as /raw. A name that is not a shot's, a session id that
  // names no folder, a file that is gone — all 404.
  @Get(":id/shots/:name")
  async shot(@Param("id") id: string, @Param("name") name: string) {
    const bytes = await readShot(id, name).catch(() => null);
    if (!bytes) throw new NotFoundException("screenshot not found");
    return new StreamableFile(bytes, { type: shotMimeType(name), length: bytes.length });
  }

  // The screenshots the session's agent marked as evidence, in marking order: «Задача →» on a
  // design README takes them as the card's images (decision 7).
  @Get(":id/evidence")
  evidence(@Param("id") id: string): { items: EvidenceItem[] } {
    try {
      return { items: readEvidence(id).items };
    } catch {
      throw new NotFoundException("session not found");
    }
  }

  // Unwrapped like toolDetail: getSubagentTranscript throws GoneException for a dormant
  // session, and the UI's "session inactive" branch relies on that 410 reaching it.
  @Get(":id/subagents/:subagentId/transcript")
  subagentTranscript(@Param("id") id: string, @Param("subagentId") subagentId: string) {
    return this.sup.getSubagentTranscript(id, subagentId);
  }

  // The live preview (docs/specs/2026-11-03-session-browser-preview.md). Every refusal — not an
  // agent session, a back-end project, no session directory, a missing or invalid
  // `.kermanych/preview.json` — is a plain 400 message.
  @Get(":id/preview")
  previewInfo(@Param("id") id: string) {
    try {
      return this.preview.info(id);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // Answers at once, normally `starting`; progress arrives as `preview_update`. `platform` and
  // `base` (a base device id) pick a Mobile project's device (docs/specs/2026-11-03-mobile-device-preview.md,
  // decision 6): a different one restarts with a re-clone.
  @Post(":id/preview")
  startPreview(@Param("id") id: string, @Body() b: { restart?: boolean; platform?: unknown; base?: unknown } = {}) {
    if (b?.platform !== undefined && !isDevicePlatform(b.platform)) throw new BadRequestException(`unknown platform ${JSON.stringify(b.platform)}`);
    if (b?.base !== undefined && (typeof b.base !== "string" || !b.base)) throw new BadRequestException("base must be a base device id");
    try {
      return this.preview.start(id, {
        restart: b?.restart === true,
        ...(b?.platform !== undefined ? { platform: b.platform } : {}),
        ...(typeof b?.base === "string" ? { base: b.base } : {}),
      });
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // «Запустити застосунок» (mobile decision 11): the file's app on the running device.
  @Post(":id/preview/app")
  async previewApp(@Param("id") id: string, @Body() b: { action?: unknown } = {}) {
    const action = b?.action;
    if (action !== "launch" && action !== "terminate" && action !== "restart") throw new BadRequestException("action must be launch, terminate or restart");
    try {
      return await this.preview.app(id, action satisfies PreviewAppAction);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  @Delete(":id/preview")
  async stopPreview(@Param("id") id: string) {
    await this.preview.stop(id);
    return { ok: true };
  }

  @Get(":id/preview/logs")
  previewLogs(@Param("id") id: string, @Query("step") step?: string, @Query("since") since?: string) {
    const after = Number(since);
    return this.preview.logs(id, step ?? "", Number.isFinite(after) ? after : 0);
  }

  // «Доручити агенту»: a native session's busy refusal surfaces as the coded error.
  @Post(":id/preview/configure")
  async configurePreview(@Param("id") id: string) {
    try {
      return await this.sup.configurePreview(id);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // «Репозиторій» of the preview row: which repository of a multi-repo session its preview runs
  // from (docs/specs/2026-12-05-multi-repo-tasks.md, decision 7). Stops the running preview.
  @Put(":id/preview/repo")
  async setPreviewRepo(@Param("id") id: string, @Body() b: { projectId?: unknown } = {}) {
    if (typeof b.projectId !== "string" || !b.projectId) throw new BadRequestException("projectId is required");
    try {
      return await this.sup.setPreviewRepo(id, b.projectId);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // «Додати репозиторій» (decision 8): one more project of the workspace joins the session,
  // between its agent's turns. Every refusal is a coded 4xx.
  @Post(":id/repos")
  async addRepo(@Param("id") id: string, @Body() b: { projectId?: unknown } = {}) {
    if (typeof b.projectId !== "string" || !b.projectId) throw new BadRequestException("projectId is required");
    try {
      return await this.sup.addSessionRepo(id, b.projectId);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // Worktree setup (docs/specs/2026-12-02-worktree-setup.md): the file and the latest run, the
  // run's log, «Запустити ще раз» (refused with a code during a turn) and «Налаштувати».
  @Get(":id/worktree-setup")
  async worktreeSetupInfo(@Param("id") id: string) {
    try {
      return await this.sup.worktreeSetupInfo(id);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  @Get(":id/worktree-setup/logs")
  async worktreeSetupLogs(@Param("id") id: string, @Query("since") since?: string) {
    const after = Number(since);
    try {
      return await this.sup.worktreeSetupLogs(id, Number.isFinite(after) ? after : 0);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  @Post(":id/worktree-setup")
  async rerunWorktreeSetup(@Param("id") id: string) {
    try {
      return await this.sup.rerunWorktreeSetup(id);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  @Post(":id/worktree-setup/configure")
  async configureWorktreeSetup(@Param("id") id: string) {
    try {
      return await this.sup.configureWorktreeSetup(id);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // «Змінні» of the preview row (docs/specs/2026-11-04-session-env-and-tester-preview-gate.md,
  // decision 2): the `.env` of the directory the preview runs from — the worktree, or the project
  // checkout of an in-place session — refused with the preview's messages otherwise.
  @Get(":id/env")
  async getEnv(@Param("id") id: string) {
    try {
      return await this.env.read(this.preview.dirOf(id));
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  @Put(":id/env")
  async putEnv(@Param("id") id: string, @Body() b: { set?: Record<string, string>; remove?: string[] } = {}) {
    try {
      return await this.env.write(this.preview.dirOf(id), ".env", { set: b?.set, remove: b?.remove });
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  @Get(":id/finish")
  async finishInfo(@Param("id") id: string) {
    try {
      return await this.sup.finishInfo(id);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // A read, so GET; the path rides in the query, where its slashes need no route gymnastics.
  // `repo`: one repository of a multi-repo session, by project id; without it the path is a
  // «Файли» one (docs/specs/2026-12-05-multi-repo-tasks.md, decision 7).
  @Get(":id/diff")
  async fileDiff(@Param("id") id: string, @Query("path") path?: string, @Query("repo") repo?: string) {
    try {
      return await this.sup.fileDiff(id, path ?? "", repo || undefined);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // The Файли tab: one level of the worktree tree, and one file read-only. GETs with the
  // path in the query, the same shape as :id/diff above.
  @Get(":id/tree")
  async tree(@Param("id") id: string, @Query("path") path?: string) {
    try {
      return await this.sup.sessionTree(id, path ?? "");
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  @Get(":id/file")
  async file(@Param("id") id: string, @Query("path") path?: string, @Query("repo") repo?: string) {
    try {
      return await this.sup.sessionFile(id, path ?? "", repo || undefined);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // «Задача →»: the document with the commit it is at, read from the session's branch once its
  // worktree is retired (docs/specs/2026-12-05-multi-repo-tasks.md, decision 13).
  @Get(":id/doc")
  async doc(@Param("id") id: string, @Query("path") path?: string, @Query("repo") repo?: string) {
    try {
      return await this.sup.sessionDoc(id, path ?? "", repo || undefined);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // Raw bytes for the viewer's preview mode (a PDF has no text body). StreamableFile for the
  // same reason as /projects/:id/docs/raw: a bare Buffer would be JSON-serialized.
  @Get(":id/raw")
  async raw(@Param("id") id: string, @Query("path") path?: string, @Query("repo") repo?: string) {
    let file: { bytes: Buffer; contentType: string } | null;
    try {
      file = await this.sup.sessionRaw(id, path ?? "", repo || undefined);
    } catch (err) {
      throw sessionFailure(err);
    }
    if (!file) throw new NotFoundException("file not found");
    return new StreamableFile(file.bytes, { type: file.contentType, length: file.bytes.length });
  }

  // A design folder's screenshot for a card: :id/raw for a file that leaves this machine, so a
  // symlink to something else is refused (docs/specs/2027-01-02-design-screens-symlink-escape.md).
  @Get(":id/image")
  async image(@Param("id") id: string, @Query("path") path?: string) {
    let file: { bytes: Buffer; contentType: string } | null;
    try {
      file = await this.sup.sessionImage(id, path ?? "");
    } catch (err) {
      throw sessionFailure(err);
    }
    if (!file) throw new NotFoundException("file not found");
    return new StreamableFile(file.bytes, { type: file.contentType, length: file.bytes.length });
  }

  // A failing documentation gate is a plain 400 starting `documentation required:`.
  @Post(":id/finish")
  async finish(@Param("id") id: string) {
    try {
      return await this.sup.finishSession(id);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // The merged-PR check (docs/specs/2026-10-26-pr-merged-close-prompt.md): GitHub failures come
  // back as a PrCheck state, so only an unknown session is a 400.
  @Get(":id/pr")
  async prCheck(@Param("id") id: string) {
    try {
      return await this.sup.prCheck(id);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // «Закрити задачу»: finish without the documentation gate, only once GitHub confirms the
  // merge; otherwise a 400 `pr is not merged`.
  @Post(":id/close-merged")
  async closeMerged(@Param("id") id: string) {
    try {
      return await this.sup.closeMerged(id);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // `skipCheck`: the finish sheet's «без перевірки» (docs/specs/2026-12-22-agent-team-workflow.md, decision 13).
  @Post(":id/pr")
  async pr(@Param("id") id: string, @Body() b: { skipCheck?: unknown } = {}) {
    try {
      return await this.sup.createPullRequest(id, { skipCheck: b?.skipCheck === true });
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  @Post(":id/commit")
  async commit(@Param("id") id: string) {
    try {
      return await this.sup.commitChanges(id);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // «Доповнити документацію»: one Kermanych prompt for exactly the missing documents.
  // `{ sent: false }` when nothing was missing.
  @Post(":id/docs")
  async completeDocs(@Param("id") id: string) {
    try {
      return await this.sup.completeDocs(id);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // «Написати запит на API» / «Написати хендоф»: the agent writes that one document now,
  // mid-task, whatever the project's documentation rules.
  @Post(":id/docs/write")
  async writeDoc(@Param("id") id: string, @Body() b?: { kind?: string }) {
    const kind = b?.kind;
    if (kind !== "apiRequest" && kind !== "handoff") throw new BadRequestException(`unknown document kind ${JSON.stringify(kind)}`);
    try {
      return await this.sup.writeDoc(id, kind satisfies DocsWriteKind);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // «Знахідки» (docs/specs/2026-10-13-agent-findings.md): what the session's agent reported,
  // and the operator's decision on one. Filing itself (board card / Jira issue) happens before
  // `filed` is called, under the operator's own credentials.
  @Get(":id/findings")
  listFindings(@Param("id") id: string) {
    try {
      return this.sup.listFindings(id);
    } catch (err) {
      throw findingFailure(err);
    }
  }

  @Post(":id/findings/:findingId/filed")
  findingFiled(@Param("id") id: string, @Param("findingId") findingId: string, @Body() b: unknown) {
    const target = parseFindingTarget(b);
    if (!target) throw new BadRequestException("body must be { kind: \"board\", taskId }, { kind: \"jira\", key, url } or { kind: \"plane\", key, url }");
    try {
      return this.sup.resolveFinding(id, findingId, { status: "filed", target });
    } catch (err) {
      throw findingFailure(err);
    }
  }

  @Post(":id/findings/:findingId/dismiss")
  dismissFinding(@Param("id") id: string, @Param("findingId") findingId: string) {
    try {
      return this.sup.resolveFinding(id, findingId, { status: "dismissed" });
    } catch (err) {
      throw findingFailure(err);
    }
  }

  // A resolved or dismissed finding, back among the open ones.
  @Post(":id/findings/:findingId/reopen")
  reopenFinding(@Param("id") id: string, @Param("findingId") findingId: string) {
    try {
      return this.sup.reopenFinding(id, findingId);
    } catch (err) {
      throw findingFailure(err);
    }
  }

  @Post(":id/archive")
  async archive(@Param("id") id: string) {
    try {
      await this.sup.setArchived(id, true);
    } catch (err) {
      throw sessionFailure(err);
    }
    return { ok: true };
  }

  @Post(":id/unarchive")
  async unarchive(@Param("id") id: string) {
    try {
      await this.sup.setArchived(id, false);
    } catch (err) {
      throw sessionFailure(err);
    }
    return { ok: true };
  }

  @Post(":id/rename")
  rename(@Param("id") id: string, @Body() b: { name?: string }) {
    try {
      return this.sup.renameSession(id, b.name ?? "");
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  @Post(":id/editor")
  openEditor(@Param("id") id: string) {
    try {
      return this.sup.openInEditor(id);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  @Post(":id/resolve")
  async resolve(@Param("id") id: string) {
    try {
      return await this.sup.resolveConflict(id);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // «Виправити» on a PR that conflicts with its base (docs/specs/2026-12-02-status-line-conflict-fix.md).
  @Post(":id/fix-pr-conflict")
  async fixPrConflict(@Param("id") id: string) {
    try {
      return await this.sup.fixPrConflict(id);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // Non-destructive counterpart to :id/restart — wakes a dormant session so its transcript
  // rehydrates, and leaves a live one (and its running turn) alone.
  @Post(":id/resume")
  async resume(@Param("id") id: string) {
    try {
      return await this.sup.resume(id);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // «Продовжити» of a `stopped` session: wakes it and tells the agent to go on.
  @Post(":id/continue")
  async continueStopped(@Param("id") id: string) {
    try {
      return await this.sup.continueStopped(id);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // «Надіслати ще раз» / «Прибрати» on a message that waited for a slot and was not delivered
  // (docs/specs/2026-12-31-queued-prompt-failure-stall-watchdog.md). A resend that fails again
  // answers with the session still carrying `undelivered`, its new reason inside.
  @Post(":id/undelivered/resend")
  async resendUndelivered(@Param("id") id: string) {
    try {
      return await this.sup.resendUndelivered(id);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  @Post(":id/undelivered/discard")
  discardUndelivered(@Param("id") id: string) {
    try {
      return this.sup.discardUndelivered(id);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  @Post(":id/restart")
  async restart(@Param("id") id: string) {
    try {
      return await this.sup.restartSession(id);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // «Запустити зараз» on a card waiting for an agent slot: starts it past the limit, this once.
  @Post(":id/run-now")
  async runNow(@Param("id") id: string) {
    try {
      return await this.sup.runNow(id);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // «Пауза на ліміті» (docs/specs/2026-12-03-usage-limit-pause.md, decision 6): continue a session
  // paused on the plan's usage limit now, or keep the pause and drop its automatic continue.
  @Post(":id/limit/resume")
  async resumeAfterLimit(@Param("id") id: string) {
    try {
      return await this.sup.continueAfterLimit(id, "operator");
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  @Post(":id/limit/cancel")
  cancelLimitResume(@Param("id") id: string) {
    try {
      return this.sup.cancelLimitResume(id);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  // «Відповідь не потрібна» (docs/specs/2026-12-29-awaiting-reply.md): the agent's question in plain
  // text needs no answer.
  @Post(":id/reply/dismiss")
  dismissReply(@Param("id") id: string) {
    try {
      return this.sup.dismissReply(id);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  @Post(":id/reopen")
  async reopen(@Param("id") id: string) {
    try {
      return await this.sup.reopenSession(id);
    } catch (err) {
      throw sessionFailure(err);
    }
  }

  @Delete(":id")
  async remove(@Param("id") id: string) {
    try {
      await this.sup.deleteSession(id);
    } catch (err) {
      throw sessionFailure(err);
    }
    return { ok: true };
  }
}

// A guide version from the path: a positive integer, else 400.
function guideVersion(raw: string): number {
  const v = Number(raw);
  if (!Number.isInteger(v) || v < 1) throw new BadRequestException("version must be a positive integer");
  return v;
}
