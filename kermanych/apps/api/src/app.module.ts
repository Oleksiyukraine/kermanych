import { AccountController } from "./http/account.controller";
import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { AuthController } from "./auth/auth.controller";
import { ProjectsController } from "./http/projects.controller";
import { SessionsController } from "./http/sessions.controller";
import { FsController } from "./http/fs.controller";
import { UsageController } from "./http/usage.controller";
import { SkillsController } from "./http/skills.controller";
import { SkillImportController } from "./http/skill-import.controller";
import { McpController, McpSummaryController } from "./http/mcp.controller";
import { McpService } from "./mcp/mcp.service";
import { ManagementController } from "./http/management.controller";
import { CukController } from "./http/cuk.controller";
import { ModelsController } from "./http/models.controller";
import { NailGameController } from "./http/nail-game.controller";
import { NailGameAiService } from "./nail-game/nail-game-ai.service";
import { RegistryService } from "./registry/registry.service";
import { RegistryBackupService } from "./registry/registry-backup.service";
import { WorktreeService } from "./worktree/worktree.service";
import { SupervisorService } from "./supervisor/supervisor.service";
import { EventsGateway } from "./ws/events.gateway";
import { PreviewService } from "./preview/preview.service";
import { WorktreeSetupService } from "./worktree/worktree-setup.service";
import { EnvFileService } from "./env/env-file.service";
import { UsageService } from "./usage/usage.service";
import { AuthService } from "./auth/auth.service";
import { SupabaseAuthGuard } from "./auth/auth.guard";
import { CloudController } from "./cloud/cloud.controller";
import { CloudSyncService } from "./cloud/cloud-sync.service";
import { HandedSkills, SkillsService } from "./skills/skills.service";
import { SkillImprovementService } from "./skills/skill-improvement.service";
import { ManagementChatService } from "./management/management-chat.service";
import { ReleaseNotesService } from "./management/release-notes.service";
import { CukChatService } from "./cuk/cuk-chat.service";
import { ModelsService } from "./models/models.service";
import { MachineToolsService } from "./runtime/machine-tools.service";
import { RuntimeCheckService } from "./runtime/runtime-check.service";
import { JiraController } from "./http/jira.controller";
import { JiraService } from "./jira/jira.service";
import { LinearController } from "./http/linear.controller";
import { LinearService } from "./linear/linear.service";
import { PlaneController } from "./http/plane.controller";
import { PlaneService } from "./plane/plane.service";
import { SlackController } from "./http/slack.controller";
import { SlackService } from "./slack/slack.service";
import { SlackReleaseNotesService } from "./slack/slack-release-notes.service";
import { DocIndexService } from "./docs/doc-index.service";
import { DocSearchService } from "./docs/doc-search.service";
import { DocsController } from "./http/docs.controller";
import { ManagementMcpController } from "./http/management-mcp.controller";
import { ManagementMcpService } from "./management/management-mcp.service";
import { JiraToolsService } from "./jira/jira-tools.service";
import { PlaneToolsService } from "./plane/plane-tools.service";
import { TerminalService } from "./terminal/terminal.service";
import { TerminalGateway } from "./ws/terminal.gateway";
import { NativeSessionService } from "./native/native-session.service";
import { NativeController } from "./http/native.controller";
import { BrowserMcpController } from "./http/browser-mcp.controller";
import { BrowserMcpService } from "./browser/browser-mcp.service";
import { PortGuideService } from "./port-guide/port-guide.service";
import { MachineController } from "./http/machine.controller";
import { MachineResourcesService } from "./machine/machine-resources.service";
import { WatchdogService } from "./machine/watchdog.service";
import { MinionController } from "./http/minion.controller";
import { TesterController } from "./http/tester.controller";
import { MinionService } from "./minion/minion.service";
import { BranchNameService } from "./supervisor/branch-name.service";
import { VoiceController } from "./http/voice.controller";
import { VoiceService } from "./voice/voice.service";
import { LocalSttService } from "./voice/local-stt.service";
import { DeviceService } from "./device/device.service";
import { DEVICE_API } from "./device/device.contract";
import { DeviceController } from "./http/device.controller";
import { DeviceGateway } from "./ws/device.gateway";
import { SchedulesController } from "./http/schedules.controller";
import { ScheduleService } from "./schedules/schedule.service";
import { AdviceController } from "./http/advice.controller";
import { AdviceService } from "./advice/advice.service";
import { AnalyticsController } from "./analytics/analytics.controller";
import { AnalyticsService } from "./analytics/analytics.service";
import { FindingsController } from "./findings/findings.controller";
import { DelegationsController } from "./http/delegations.controller";
import { DelegationService } from "./delegation/delegation.service";
import { StartupGcService } from "./gc/startup-gc.service";
import { GitSetupService } from "./git/git-setup.service";
import { GitController } from "./http/git.controller";
import { GitAccountController } from "./http/git-account.controller";
import { GitAccountService } from "./git-account/git-account.service";
import { GitCredentialService } from "./git-account/git-credential.service";
import { PrLoopController } from "./http/pr-loop.controller";
import { ReviewCheckController } from "./http/review-check.controller";
import { PrLoopService } from "./pr-loop/pr-loop.service";
import { RemoteController } from "./http/remote.controller";
import { RemoteService } from "./remote/remote.service";
import { TestingController } from "./http/testing.controller";
import { TestingService } from "./testing/testing.service";
import { TestRunRecorder } from "./testing/test-run-recorder";

@Module({
  controllers: [AuthController, ProjectsController, SessionsController, FsController, UsageController, CloudController, SkillsController, SkillImportController, McpController, McpSummaryController, ManagementController, ManagementMcpController, CukController, ModelsController, JiraController, LinearController, PlaneController, SlackController, AccountController, DocsController, NativeController, BrowserMcpController, MachineController, MinionController, TesterController, VoiceController, DeviceController, SchedulesController, AdviceController, AnalyticsController, FindingsController, DelegationsController, GitController, GitAccountController, NailGameController, PrLoopController, ReviewCheckController, RemoteController, TestingController],
  providers: [
    RegistryService, WorktreeService, SupervisorService, PreviewService, EnvFileService, EventsGateway, McpService,
    // «Доручення» (docs/specs/2026-12-24-agent-task-delegation.md): the tasks agents hand to each
    // other. Depends on the supervisor; it knows nothing back.
    DelegationService,
    // Worktree setup (docs/specs/2026-12-02-worktree-setup.md): the `setup` of a new worktree's
    // `.kermanych/worktree.json`, run before the agent's first prompt.
    WorktreeSetupService,
    UsageService,
    AuthService,
    SkillsService,
    // The improve_skill tool's work (docs/specs/2026-11-04-skill-self-improvement.md), and what
    // each launch handed the agent of the library, for its staleness check
    // (docs/specs/2026-11-07-skill-improvement-review.md, decision 3).
    SkillImprovementService,
    HandedSkills,
    // The local omp model catalog (`omp models --json`), read by GET /models and by the
    // supervisor when a running session's model is changed by provider + id.
    ModelsService,
    // The "is omp usable on this machine?" preflight behind GET
    // /account/runtime/check. Distinct from ModelsService on purpose: that one degrades every
    // failure to an empty catalog so a picker always renders, which is precisely the swallowing
    // this check exists to undo.
    RuntimeCheckService,
    // Which of git, omp, claude and codex are on PATH, for the same endpoint.
    MachineToolsService,
    // The Менеджмент assistant. Resolves the scoped workspace's local repo paths
    // (RegistryService), drives its own agent children, and hands each child the tracker
    // tools through ManagementMcpService. It deliberately knows nothing about SupervisorService —
    // this chat has no session, branch or worktree.
    ManagementChatService,
    // The assistant's live tracker tools — Jira's (JiraToolsService over JiraService) and
    // Plane's (PlaneToolsService over PlaneService), each under the acting user's own token —
    // served together as MCP to the chat's children, one bearer secret per child.
    JiraToolsService,
    PlaneToolsService,
    ManagementMcpService,
    // ЦУК, the console behind the avatar (docs/specs/2026-11-04-cuk-control-console.md): one
    // tool-less child per user on the same chat pool as the Менеджмент assistant. Knows only
    // the language preference (RegistryService) and the renice (MachineResourcesService).
    CukChatService,
    // «Гвіздки»'s AI opponents (docs/specs/2026-11-19-nail-game-ai-opponents.md): one tool-less
    // child per opponent per round on the same chat pool, the model checked against ModelsService.
    NailGameAiService,
    // The Release Notes generator: one one-shot omp child per request, reading the bound
    // repo's git history through { RegistryService, WorktreeService }. Like the chat it
    // knows nothing about SupervisorService — a generation has no session and no worktree.
    ReleaseNotesService,
    // Names a new agent's branch from its task (docs/specs/2026-10-26-branch-name-from-task.md):
    // one tool-less one-shot omp child on its fast model. The supervisor depends on it;
    // it knows nothing back.
    BranchNameService,
    // The voice conversation (docs/specs/2026-11-02-voice-conversation.md): the operator's OpenAI
    // key (RegistryService) and the SDP exchange with GPT-Live. The bridge to the agent runs in
    // the window, through the same /sessions endpoints typed text uses.
    VoiceService,
    // Local dictation (docs/specs/2026-11-14-local-voice-dictation.md): the recognition model in
    // ~/.kermanych/models/ and its engine (a whisper-server child or a sherpa-onnx worker),
    // released on quit. Depends on nothing; VoiceController is its only caller.
    LocalSttService,
    // Dependency direction, stated once: CloudSyncService → { SupervisorService,
    // RegistryService, AuthService }. The supervisor never knows the mirror exists — it is
    // a pure `events$` subscriber, like EventsGateway.
    CloudSyncService,
    // The Jira integration engine: per-user tokens (RegistryService), Jira HTTP under the
    // acting user, mirror writes under their JWT (AuthService.cloudClient), and the launch
    // path reusing SupervisorService.createSessionFromTask unchanged.
    JiraService,
    // The Linear integration engine: the Jira precedent for GraphQL — per-user API keys
    // (RegistryService), Linear HTTP under the acting user, mirror writes under their JWT,
    // and the same SupervisorService.createSessionFromTask launch path.
    LinearService,
    // The Plane integration engine: the Jira precedent over Plane's REST v1 — per-user API
    // keys (RegistryService), Plane HTTP under the acting user within Plane's 60-requests-a-
    // minute budget, mirror writes under their JWT, and the same
    // SupervisorService.createSessionFromTask launch path.
    PlaneService,
    // The Slack documentation bot: per-user Slack tokens (RegistryService), Socket Mode
    // connections dialled OUT from this machine (the api binds 127.0.0.1, so Slack cannot
    // call in), retrieval and the integration row under the operator's JWT
    // (AuthService.cloudClient), and a tool-less one-shot child per answer. Opens and
    // closes its sockets on AuthService's token/clear events.
    SlackService,
    // Release notes → Slack under the sender's own name: each member's user token
    // (RegistryService, obtained by OAuth with PKCE) and the channel row under their JWT.
    SlackReleaseNotesService,
    // Documentation RAG indexing: walks the bound checkout's published doc folders
    // (SupervisorService.docsRoot guards), hashes and chunks changed files
    // (@kermanych/core), and hands them to the docs-rag Edge Function under the operator's
    // JWT (AuthService.cloudClient). Triggered by the manual reindex route, and by a Pull or a
    // documentation search when the project is one somebody searches.
    DocIndexService,
    // The agents' `search_documentation` over that index
    // (docs/specs/2027-01-02-agent-docs-search-tool.md), served through BrowserMcpService.
    DocSearchService,
    // The integrated terminal: project-rooted shells (node-pty) that outlive a socket, and
    // their authenticated `/terminal` socket.io namespace.
    TerminalService,
    TerminalGateway,
    // Native sessions: `omp`/`claude` as their own TUI in a TerminalService pty, observed through
    // per-launch hooks (NativeController) and the harness's session file. SupervisorService
    // routes native rows here and subscribes to its events; it never depends back.
    NativeSessionService,
    // The session browser's tools (docs/specs/2026-10-05-embedded-browser.md) as MCP, one
    // bearer per session; the supervisor and NativeSessionService hand its binding to each
    // launch. The browser itself is the desktop app's (`bootstrap({ browser })`).
    BrowserMcpService,
    // «Перенесення фічі» (docs/specs/2026-12-15-feature-port-guide.md): a feature-port session's guide
    // versions and their checks. BrowserMcpService takes them from its tool, the supervisor relays
    // their changes as `port_guide_update`; it depends on neither.
    PortGuideService,
    // The machine resource profile (docs/specs/2026-10-21-machine-resource-profile.md): this
    // machine's limits and consent (RegistryService), and the memory watchdog over the agent
    // trees the supervisor tracks. The supervisor depends on both; neither knows it, so its
    // alerts reach the UI through the supervisor's `events$` like every other event.
    MachineResourcesService,
    WatchdogService,
    // «Посіпака» (docs/specs/2026-10-23-minion-auto-run.md): the poll that takes this user's own
    // auto-run cards, and the machine's cap, pause and activated projects. It drives the
    // supervisor (launchMinion) and counts its runs' results (minionResult$); the supervisor
    // never knows it, and its `minion_update` rides the supervisor's `events$` to the socket.
    MinionService,
    // «Задачі за розкладом» (docs/specs/2026-11-06-scheduled-tasks.md): the local tasks, the
    // minute tick, reminders, and the agent runs — a project run through the supervisor
    // (launchScheduled, scheduleRunEnd$), a run without a project on its own chat pool. The
    // supervisor never knows it; its events ride the supervisor's `events$` to the socket.
    ScheduleService,
    // «Поради» (docs/specs/2026-12-25-cuk-setup-and-feature-advice.md): the daily check of how fully
    // each project is set up, and its cards in «Центр сповіщень». Reads through the git credential,
    // MCP and worktree services; its `advice_update` rides the supervisor's `events$`.
    AdviceService,
    // «Петля після ПР» (docs/specs/2026-11-23-pr-feedback-loop.md): the poll of the watched
    // sessions' pull requests and the rounds it hands to their agents (supervisor.sendLoopFeedback,
    // operatorPrompt$). The supervisor never knows it; its `pr_loop_update` rides `events$`.
    PrLoopService,
    // «Аналітика» (docs/specs/2026-11-07-developer-analytics.md): the activity spans off the
    // supervisor's `events$` and the one-time history import through NativeSessionService's file
    // resolver and parsers. A pure subscriber like CloudSyncService; nothing depends back.
    AnalyticsService,
    // The session's virtual device (docs/specs/2026-11-03-mobile-device-preview.md): clones of the
    // machine's iOS simulators / AVDs, booted for the preview's `device` step. PreviewService,
    // BrowserMcpService and the supervisor depend on the DeviceApi interface under DEVICE_API, so
    // their specs pass a fake; DeviceService knows none of them. Its `/device` socket.io
    // namespace streams the screen and takes the operator's input in both builds.
    DeviceService,
    { provide: DEVICE_API, useExisting: DeviceService },
    DeviceGateway,
    // The startup sweep of what a long uptime leaves on disk: orphaned and interrupted-launch
    // worktrees (RegistryService rows against WorktreeService's git), the older
    // `~/.kermanych/worktrees/` leftovers and native sessions' MCP configs. Runs once, awaited in
    // its onModuleInit, so it ends before the api listens; nothing depends on it.
    StartupGcService,
    // The registry's daily copy (docs/specs/2026-12-31-registry-backups.md); RegistryService makes
    // the one before an update itself, ahead of its schema changes.
    RegistryBackupService,
    // The project wizard's git (docs/specs/2026-11-18-first-run-and-project-wizard.md): folder
    // inspection, a remote's HEAD, and the background clone jobs whose `git_clone` events ride
    // the supervisor's `events$` to the socket. The supervisor never knows it.
    GitSetupService,
    // «Git-акаунти» (docs/specs/2026-12-22-git-account-sign-in.md): the connected accounts and the
    // one resolver of a project's token (its GIT_TOKEN, else the account's).
    GitAccountService,
    GitCredentialService,
    // «Пульт» (docs/specs/2026-11-24-mobile-remote-control.md): the phone's own server on
    // 127.0.0.1 behind `tailscale serve`, its pairing and device keys, the filtered session feed,
    // Web Push and the `remote` keep-awake holder. It drives the supervisor through a whitelist
    // (RemotePhone) and reads AuthService's sign-in; nothing depends back, and its `remote_update`
    // rides the supervisor's `events$` to the socket.
    RemoteService,
    // «Тестування» (docs/specs/2026-12-02-testing-scenarios.md): the runs this machine drives — their
    // chains, preparation, agent (SupervisorService.runTestScenario, or runTestExploration for a run
    // with no scenario, docs/specs/2026-12-06-exploratory-testing.md) and end — and the testing copies
    // they run in. TestRunRecorder holds the live runs and writes the agent's verdicts, so
    // BrowserMcpService records them without depending on the supervisor. Nothing depends back on
    // TestingService; its `test_run_update` rides the supervisor's `events$`.
    TestRunRecorder,
    TestingService,
    // Global by design: the api binds 127.0.0.1 but was previously drivable by
    // anything on the machine, including GET /fs/list (arbitrary local directory
    // enumeration). Opt out per route with @Public(), never per module.
    { provide: APP_GUARD, useClass: SupabaseAuthGuard },
  ],
})
export class AppModule {}
