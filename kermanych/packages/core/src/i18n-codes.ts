// Stable identifiers for server-produced prose the UI localizes. The server still sends
// the human `text`/`message` as a fallback, so a build that does not know a code — or a
// message the UI has no translation for — degrades to the original Ukrainian prose, never
// to a blank row or a bare code. These identifiers let a UI that DOES know the code
// re-render the same notice/error in the user's locale, interpolating `params`.
//
// Every member is backed by a live producer in the api (file:line noted beside it). Extend
// by adding a member here AND its uk/en `notices.*` / `errors.*` message — the completeness
// test in the message catalogs fails otherwise; the exhaustiveness test below keeps each
// array in lockstep with its union.

// Notices — prose RETURNED to the operator as a transcript `notice` entry (supervisor) or a
// `ManagementChatReply.notices` / `.trackerChanges` line (management chat). These never abort a
// turn: they ride alongside a real answer. A turn that FAILS is an `ApiErrorCode`, thrown to
// the controller. `params` documents the values the localized message interpolates; a code
// with no params carries a fixed sentence.
export type NoticeCode =
  // management-chat.service.ts — asides a completed turn appends to its reply:
  | "interactive_request_cancelled" // management-chat.service.ts:255 — an interactive prompt was auto-cancelled (params: { method })
  | "frames_lost" // management-chat.service.ts:291 — some omp frames were dropped (params: { count })
  | "helper_added_instruction" // management-chat.service.ts:165, supervisor.service.ts:1024 — a helper prepended guidance (params: { names, count })
  // supervisor.service.ts — the transcript notices a session turn can append:
  | "skill_added_by_trigger" // supervisor.service.ts:1074 — a trigger injected skills (params: { trigger, skills } — comma-joined names)
  | "trigger_launches_agent" // supervisor.service.ts:1060 — a trigger launches an agent (params: { trigger, agent })
  | "trigger_skill_missing" // supervisor.service.ts:1070 — a trigger's skills were not found (params: { trigger, skills } — comma-joined names)
  | "skill_outside_repo" // supervisor.service.ts — skills a prompt goes without: their SKILL.md is a symlink out of the repository (params: { skills } — comma-joined names)
  | "trigger_agent_launch_failed" // supervisor.service.ts:1101 — a trigger failed to launch its agent (params: { trigger, reason, reasonCode?, reasonParams? } — the failure's own ApiErrorCode and its params as JSON, so the UI words `reason` too)
  | "session_dormant_merged" // supervisor.service.ts:1496 — merged session, reopen to continue (params: none)
  | "session_dormant_inactive" // supervisor.service.ts:1497 — inactive session, message to resume (params: none)
  // supervisor.service.ts — the transcript notices the /compact command appends:
  | "context_compacted" // supervisor.service.ts — /compact succeeded, context was compacted (params: none)
  | "context_compact_failed" // supervisor.service.ts — /compact failed (params: { reason })
  // supervisor.service.ts handToMinion — /minion (docs/specs/2026-11-09-minion-takeover.md):
  | "minion_takeover_started" // the session was handed to «Посіпака» (params: none)
  // supervisor.service.ts takeBackFromMinion — /take, /deep (docs/specs/2026-12-14-minion-needs-decision-handoff.md):
  | "minion_takeback_started" // the operator took the session back from «Посіпака» (params: none)
  | "minion_takeback_deep_started" // … as a «Глибокий аналіз» (params: none)
  // supervisor.service.ts — the base-sync notices (docs/specs/2026-10-14-create-pr-base-sync.md):
  | "base_fetch_failed" // supervisor.service.ts launch — origin/<base> could not be refreshed; forked from the last-known base (params: { base, ref })
  | "pr_behind_base" // supervisor.service.ts after a PR/commit turn — the PR head lacks commits of origin/<base> (params: { base, count })
  // supervisor.service.ts — «Виправити» on a PR conflict (docs/specs/2026-12-02-status-line-conflict-fix.md):
  | "conflict_fix_merged_clean" // fixPrConflict — origin/<base> merged with no conflicts, the branch pushed (params: { base, branch })
  | "conflict_fix_pushed" // checkTurnEnd — the agent finished the merge, the branch pushed (params: { base, branch })
  | "conflict_fix_push_failed" // fixPrConflict / checkTurnEnd — the merge is done but the push failed (params: { branch, reason })
  // supervisor.service.ts — the same two for a linked repository of a cross-repo session (docs/specs/2026-12-02-cross-repo-cards.md):
  | "base_fetch_failed_repo" // launch — the linked repository's origin/<base> could not be refreshed (params: { repo, base, ref })
  | "pr_behind_base_repo" // after a PR/commit turn — the linked repository's PR head lacks commits of origin/<base> (params: { repo, base, count })
  // supervisor.service.ts evidenceNotice — «Знімки агента» (docs/specs/2026-12-18-agent-screenshots.md):
  | "evidence_published" // the marked screenshots reached the pull request (params: { count, url })
  | "evidence_failed" // the host refused them; nothing was published (params: { reason })
  // supervisor.service.ts launch — the rest of the workspace, for reading (docs/specs/2026-12-05-multi-repo-tasks.md, decision 12):
  | "read_repos" // the read-only copies the agent was given, each with its branch and commit (params: { repos })
  | "read_repos_stale" // origin could not be asked for some of them: those copies may be behind (params: { repos })
  // runtime/*-runtime.ts — a runtime child that DIED MID-SESSION, long after its launch was
  // called a success. The launch-time twins of these live in `ApiErrorCode` below: the same
  // machine fault is a thrown error when it stops a session from starting, and a transcript
  // notice when it kills one already running. They are also `Session.errorCode`, set from the
  // runtime's exit cause (supervisor.service.ts wireLive).
  | "omp_not_authenticated" // rpc-session.ts exit cause — the omp CLI is signed out (params: none)
  | "omp_binary_missing" // rpc-session.ts exit cause — omp is not on PATH (params: none)
  | "project_dir_missing" // rpc-session.ts exit cause — the project's folder (omp --cwd) does not exist (params: none)
  // supervisor.service.ts — the machine resource profile (docs/specs/2026-10-21-machine-resource-profile.md):
  | "slot_wait" // supervisor.service.ts — a message is accepted but waits for an agent slot (params: { running, limit })
  | "slot_wait_background" // supervisor.service.ts — the same, while scheduled runs hold some of the running slots (params: { running, limit, background })
  | "message_undelivered" // supervisor.service.ts — a message that waited for a slot could not be delivered (params: { reason })
  | "message_undelivered_images" // … and its images were lost with a restart, so only the text can go again (params: { reason, count })
  | "watchdog_killed" // watchdog.service.ts — the watchdog killed an agent command at critical memory pressure (params: { command, size })
  // supervisor.service.ts — worktree setup (docs/specs/2026-12-02-worktree-setup.md):
  | "worktree_setup_wait" // supervisor.service.ts — a message is accepted but waits for the worktree setup to finish (params: none)
  | "worktree_setup_failed" // supervisor.service.ts — the worktree setup failed; the agent starts anyway (params: { reason, tail } — tail: the last log lines, newline-joined)
  // supervisor.service.ts / messages-to-transcript.ts — «Пауза на ліміті» (docs/specs/2026-12-03-usage-limit-pause.md):
  | "usage_limit_paused" // supervisor.service.ts — the plan's limit stopped the turn; Kermanych continues it at {time} (params: { time })
  | "usage_limit_paused_cap" // supervisor.service.ts — the same, but the automatic continues in a row ran out (params: { time, max })
  | "usage_limit_paused_off" // supervisor.service.ts — the same, with the switch in Settings off (params: { time })
  | "usage_limit_reached" // messages-to-transcript.ts — a reloaded history's limit stop, the limit resetting at {time} (params: { time })
  | "usage_limit_reached_untimed" // messages-to-transcript.ts — the same, the provider naming no reset (params: none)
  | "usage_limit_resumed" // supervisor.service.ts — Kermanych continued the session after the reset (params: { n, max })
  | "usage_limit_resumed_now" // supervisor.service.ts — the operator pressed «Продовжити зараз» (params: none)
  | "usage_limit_cancelled" // supervisor.service.ts — the operator cancelled the automatic continue (params: none)
  // supervisor.service.ts — «Продовжити після перезапуску» (docs/specs/2026-12-05-resume-agents-after-restart.md):
  | "restart_resumed" // supervisor.service.ts — Kermanych continued a turn its own restart cut (params: { n, max })
  | "restart_cut_off" // supervisor.service.ts — a cut turn was not continued: the switch in Settings is off (params: none)
  | "restart_cut_cap" // supervisor.service.ts — a cut turn was not continued: the automatic continues in a row ran out (params: { max })
  | "turn_died" // supervisor.service.ts — the agent's process exited mid-turn, its reason no longer known (params: none)
  | "turn_died_reason" // … with the reason it gave (params: { reason })
  | "turn_failed" // supervisor.service.ts — an error of the model's provider ended the turn, its text not known (params: none)
  | "turn_failed_reason" // … with the provider's words (params: { reason })
  | "turn_restarted" // supervisor.service.ts — the operator restarted the agent mid-turn (params: none)
  | "turn_unfinished" // supervisor.service.ts — an interrupted turn whose session then failed to wake (params: none)
  | "session_continued" // supervisor.service.ts — the operator pressed «Продовжити» on a stopped session (params: none)
  // supervisor.service.ts — «Перевірка перед ПР» (docs/specs/2026-12-22-agent-team-workflow.md):
  | "check_started" // «Ревізор» started on the session's branch (params: none)
  | "check_docs_only" // the branch changes documentation only: no check (params: none)
  | "check_reused" // the branch has not changed since its last check: that one stands (params: none)
  | "check_passed" // no blocker or major finding is left open (params: none)
  | "check_unresolved" // some are (params: { count })
  | "check_skipped" // the operator opened the PR without it (params: none)
  | "check_cancelled" // the operator wrote to the agent, or stopped it, while the check ran (params: none)
  | "check_failed" // the review did not happen (params: { reason })
  | "check_pr_failed" // the check ended, and the PR turn it was started for did not go out (params: { reason })
  | "check_pr_asked" // the agent called open_pull_request on an unchecked branch: the check follows its turn (params: none)
  | "check_pr_ask_failed" // …and what follows that turn did not start (params: { reason })
  | "check_pr_unchecked" // a pull request was recorded with no check before it (params: none)
  // supervisor.service.ts — an open form or step kept through a restart (docs/specs/2026-12-16-persist-decision-questionnaire.md):
  | "restart_questionnaire_kept" // supervisor.service.ts — the restart cut the turn while «Анкета рішень» waited; the form is shown again (params: none)
  | "restart_human_step_kept" // supervisor.service.ts — the same for «Крок для людини» (params: none)
  // supervisor.service.ts — the same form or step, its agent stopped after 15 min of silence
  // (docs/specs/2026-12-17-performance-16gb.md, decision 3):
  | "idle_questionnaire_kept" // supervisor.service.ts — the idle stop ended the child while «Анкета рішень» waited (params: none)
  | "idle_human_step_kept" // supervisor.service.ts — the same for «Крок для людини» (params: none)
  // transcript-reducer.ts — omp's «Tool commands: added …; removed …» notice, one entry per
  // direction: MCP/extension tools mounted or unmounted as bash commands mid-session:
  | "tool_commands_added" // transcript-reducer.ts — tools mounted as commands (params: { names, count } — comma-joined names)
  | "tool_commands_removed" // transcript-reducer.ts — tools unmounted (params: { names, count } — comma-joined names)
  // jira-tools.service.ts — one `ManagementChatReply.trackerChanges` line per Jira write the
  // assistant made through its Jira tools during the turn:
  | "jira_issue_created" // jira-tools.service.ts — jira_create_issue filed an issue (params: { key, summary })
  | "jira_issue_updated" // jira-tools.service.ts — jira_update_issue changed fields (params: { key, fields } — comma-joined names)
  | "jira_issue_transitioned" // jira-tools.service.ts — jira_transition_issue moved an issue (params: { key, status })
  | "jira_issue_deleted" // jira-tools.service.ts — jira_delete_issue removed an issue (params: { key })
  | "jira_comment_added" // jira-tools.service.ts — a comment was added (params: { key })
  | "jira_comment_updated" // jira-tools.service.ts — a comment was edited (params: { key })
  | "jira_comment_deleted" // jira-tools.service.ts — a comment was removed (params: { key })
  | "jira_worklog_added" // jira-tools.service.ts — work was logged (params: { key, time })
  | "jira_link_created" // jira-tools.service.ts — two issues were linked (params: { from, type, to })
  | "jira_link_removed" // jira-tools.service.ts — an issue link was removed (params: { id })
  | "jira_remote_link_added" // jira-tools.service.ts — a web link was attached (params: { key, url })
  | "jira_watcher_added" // jira-tools.service.ts — a watcher was added (params: { key, user })
  | "jira_watcher_removed" // jira-tools.service.ts — a watcher was removed (params: { key, user })
  | "jira_attachment_added" // jira-tools.service.ts — a file was uploaded onto an issue (params: { key, name })
  | "jira_sprint_created" // jira-tools.service.ts — a sprint was created (params: { name })
  | "jira_sprint_updated" // jira-tools.service.ts — a sprint was changed (params: { name })
  | "jira_issues_moved_to_sprint" // jira-tools.service.ts — issues moved into a sprint (params: { keys, sprint } — keys comma-joined)
  | "jira_issues_moved_to_backlog" // jira-tools.service.ts — issues moved to the backlog (params: { keys } — comma-joined)
  | "jira_version_created" // jira-tools.service.ts — a fix version was created (params: { name, project })
  | "jira_version_updated" // jira-tools.service.ts — a fix version was changed (params: { name })
  // plane-tools.service.ts — one `ManagementChatReply.trackerChanges` line per Plane write the
  // assistant made through its Plane tools during the turn:
  | "plane_issue_created" // plane-tools.service.ts — plane_create_issue filed a work item (params: { key, summary })
  | "plane_issue_updated" // plane-tools.service.ts — plane_update_issue changed fields (params: { key, fields } — comma-joined names)
  | "plane_issue_state_changed" // plane-tools.service.ts — plane_set_state moved a work item (params: { key, state })
  | "plane_issue_deleted" // plane-tools.service.ts — plane_delete_issue removed a work item (params: { key })
  | "plane_comment_added" // plane-tools.service.ts — a comment was added (params: { key })
  | "plane_comment_updated" // plane-tools.service.ts — a comment was edited (params: { key })
  | "plane_comment_deleted" // plane-tools.service.ts — a comment was removed (params: { key })
  | "plane_worklog_added" // plane-tools.service.ts — time was logged (params: { key, time })
  | "plane_link_added" // plane-tools.service.ts — a web link was attached (params: { key, url })
  | "plane_attachment_added" // plane-tools.service.ts — a file was uploaded onto a work item (params: { key, name })
  | "plane_cycle_created" // plane-tools.service.ts — a cycle was created (params: { name, project })
  | "plane_issues_added_to_cycle" // plane-tools.service.ts — work items were put into a cycle (params: { keys, cycle } — keys comma-joined)
  | "plane_issue_removed_from_cycle" // plane-tools.service.ts — a work item was taken out of a cycle (params: { key, cycle })
  | "plane_module_created" // plane-tools.service.ts — a module was created (params: { name, project })
  | "plane_issues_added_to_module" // plane-tools.service.ts — work items were added to a module (params: { keys, module } — keys comma-joined)
  | "plane_issue_removed_from_module" // plane-tools.service.ts — a work item was removed from a module (params: { key, module })
  // supervisor.service.ts synergyCheckpointFailed — a «Синергія» turn's step could not be committed (params: { reason })
  | "synergy_checkpoint_failed";

// HTTP errors — Ukrainian prose thrown as an exception and shown to the operator in place
// of a 500. The controller carries `{ code, message, params }` in the response body (see
// `ApiErrorBody`). `params` documents the values the localized message interpolates.
export type ApiErrorCode =
  // remote.service.ts — «Пульт» on this computer: the POST /remote/operator and /remote/pairing
  // refusals, and the reason RemoteState.errorCode names on the status line:
  | "remote_preview_blocked" // remote.service.ts — a preview api never touches Tailscale (params: none)
  | "remote_operator_linux_only" // remote.service.ts setOperator — the operator step exists only on Linux (params: none)
  | "remote_tailscale_missing" // remote.service.ts setOperator — no tailscale CLI (params: none)
  | "remote_pkexec_missing" // remote.service.ts setOperator — no pkexec; the sudo command instead (params: { command })
  | "remote_not_running" // remote.service.ts createPairing — «Пульт» is not on yet (params: none)
  | "remote_ports_taken" // remote.service.ts apply — every port of the range is the operator's (params: { from, to })
  | "remote_serve_consent" // tailscale.ts serveFailure — the tailnet asks to enable Serve and HTTPS (params: { url })
  // device/*.driver.ts — DeviceToolStatus.code (what this machine lacks for a platform) and the
  // clone/boot failures of the preview's device step (PreviewState `failed`.errorCode):
  | "device_ios_not_macos" // ios.driver.ts tools — not a Mac (params: none)
  | "device_xcode_missing" // ios.driver.ts tools — no Xcode (params: { command })
  | "device_simctl_broken" // ios.driver.ts tools — xcrun simctl fails (params: { command })
  | "device_ios_not_arm64" // ios.driver.ts tools — not Apple Silicon (params: none)
  | "device_serve_sim_missing" // ios.driver.ts tools, Helper.start — serve-sim not found (params: { env })
  | "device_serve_sim_env_missing" // ios.driver.ts tools — nothing at the KERMANYCH_SERVE_SIM path (params: { env, path })
  | "device_android_sdk_missing" // android.driver.ts tools, sdk() — no Android SDK (params: { dir })
  | "device_android_emulator_missing" // android.driver.ts tools — the SDK has no emulator (params: { dir })
  | "device_android_adb_missing" // android.driver.ts tools — the SDK has no adb (params: { dir })
  | "device_android_emulator_old" // android.driver.ts tools — the emulator lacks its gRPC proto (params: { dir })
  | "device_avd_missing" // android.driver.ts clone — the base AVD is gone (params: { name })
  | "device_avd_running" // android.driver.ts clone — the base AVD runs, it cannot be copied (params: { name })
  | "device_simulator_missing" // ios.driver.ts clone — the base simulator is gone (params: { name, id })
  | "device_simulator_running" // ios.driver.ts clone — the base simulator is booted (params: { name })
  | "device_none_available" // preview.service.ts pickBase — no platform has a device to run on (params: none)
  // voice/local-stt.service.ts — SttModelStatus.errorCode, the last model download's failure:
  | "stt_download_http" // the model server answered an error status (params: { status, file })
  | "stt_download_corrupt" // the checksum did not match (params: { file })
  | "stt_download_interrupted" // the network dropped mid-download (params: { file })
  // management.controller.ts — request-validation refusals:
  | "conversation_id_missing" // management.controller.ts:61,104 — conversationId absent (params: none)
  | "message_empty" // management.controller.ts:65 — blank message (params: none)
  | "workspace_missing" // management.controller.ts:74 — workspaceId absent (params: none)
  | "section_context_missing" // management.controller.ts:83 — section context absent (params: none)
  | "project_missing" // management.controller.ts — no release-notes source, or one without a projectId (params: none)
  | "project_duplicate" // management.controller.ts — one project named twice in the release-notes sources (params: none)
  | "branch_missing" // management.controller.ts — a release-notes source without a branch (params: none)
  | "period_format_invalid" // management.controller.ts:130 — range is not a YYYY-MM-DD pair (params: none)
  | "period_start_after_end" // management.controller.ts:132 — range start is after its end (params: none)
  | "group_by_invalid" // management.controller.ts — release-notes groupBy is not a known layout (params: { allowed })
  | "authors_invalid" // management.controller.ts — release-notes authors is not a non-empty list of names (params: none)
  | "authors_need_person" // management.controller.ts — release-notes authors sent without groupBy "person" (params: none)
  | "attachments_too_many" // management.controller.ts — more attachments than one turn accepts (params: { count, max })
  | "attachment_too_large" // management.controller.ts — one attachment over the 20 MiB cap (params: { name })
  // management-chat.service.ts — a management turn that fails is thrown to the controller:
  | "omp_launch_timeout" // management-chat.service.ts:218 & release-notes.service.ts:116 — omp did not start in time (params: { seconds })
  | "omp_exited_during_reply" // management-chat.service.ts:266 — the omp child died mid-turn (params: { reason })
  | "assistant_no_reply_timeout" // management-chat.service.ts:277 — no reply within the turn budget (params: { seconds })
  // release-notes.service.ts — generation refusals and dead-child guards:
  | "project_not_in_registry" // release-notes.service.ts:55 — project not in the local registry (params: none)
  | "project_not_bound" // release-notes.service.ts — project not bound on this machine (params: { project })
  | "branch_not_in_repo" // release-notes.service.ts — branch absent from the project's local repo (params: { project, branch })
  | "no_commits_in_range" // release-notes.service.ts — a project has no commits in the requested range (params: { project, branch, from, to })
  | "no_commits_by_authors" // release-notes.service.ts — none of the picked authors committed to any picked project in the range (params: { from, to })
  | "too_many_commits" // release-notes.service.ts — the period's commit subjects overflow the prompt ceiling (params: { count, from, to })
  | "omp_exited_during_generation" // release-notes.service.ts:110 — the omp child died mid-generation (params: { reason })
  | "generation_timeout" // release-notes.service.ts:122 — generation did not finish in time (params: { seconds })
  | "model_no_text" // release-notes.service.ts:139 — the model returned no text (params: none)
  // rpc/rpc-session.ts via supervisor.service.ts — a session that could NOT START because
  // omp on this machine is unusable. Distinct from the NoticeCode twins above: these abort the
  // launch, so the operator gets a thrown error naming the one command that fixes it rather
  // than a session that exists but can never answer.
  | "runtime_omp_not_authenticated" // rpc-session.ts start() — omp CLI signed out (params: none)
  | "runtime_omp_binary_missing" // rpc-session.ts start() — omp not on PATH (params: none)
  | "runtime_project_dir_missing" // rpc-session.ts start() — the project's folder does not exist (params: none)
  // native/native-session.service.ts via supervisor.service.ts — a native session refusing:
  | "native_busy" // a helper prompt while the native harness is mid-turn or waiting on the operator (params: none)
  | "native_starting" // a prompt while the native harness is not ready yet: it starts, or a dialog of its start waits for the operator (params: none)
  | "native_unsupported" // an action only a managed session supports (model, effort, branch, review, images…) (params: none)
  // supervisor.service.ts sessionDoc — a document that is a symlink out of the repository or to a
  // file that is not documentation (docs/specs/2026-12-31-session-doc-symlink-escape.md)
  | "session_doc_refused" // (params: path)
  // supervisor.service.ts sessionImage — the same for a design's screenshot on its way to a card
  // (docs/specs/2027-01-02-design-screens-symlink-escape.md); the form names the file
  | "session_image_refused" // (params: none)
  // supervisor.service.ts — a managed spawn of a row stamped with a runtime other than omp: a
  // leftover of the removed managed claude-code (docs/specs/2026-11-05-remove-managed-claude-code.md)
  | "managed_claude_removed" // (params: none)
  // supervisor.service.ts handToMinion — /minion refused (docs/specs/2026-11-09-minion-takeover.md):
  | "minion_takeover_unsupported" // not an open agent session with a branch, or a design / «Синергія» / scheduled run (params: none)
  | "minion_takeover_running" // the session already runs as «Посіпака» on its own (params: none)
  // supervisor.service.ts takeBackFromMinion — /take, /deep refused (docs/specs/2026-12-14-minion-needs-decision-handoff.md):
  | "minion_takeback_unsupported" // not an open «Посіпака» session (params: none)
  // supervisor.service.ts answerQuestionnaire — «Анкета рішень» (docs/specs/2026-12-02-decision-questionnaire.md):
  | "questionnaire_closed" // the agent no longer waits on this form (answered, replaced by a message, or its child stopped) (params: none)
  | "questionnaire_invalid" // the answers do not cover every question with an option or an own answer (params: none)
  // supervisor.service.ts runHumanStep — «Крок для людини» (docs/specs/2026-12-07-human-step.md):
  | "human_step_closed" // the agent no longer waits on this step, or its command already runs (params: none)
  | "human_step_empty" // the card's command is empty (params: none)
  | "human_step_failed" // the step's pty could not start (params: { reason })
  // supervisor.service.ts resolveLaunchParams — an in-place (non-worktree) launch refused:
  | "inplace_tree_dirty" // the project checkout has uncommitted changes (params: { count, files } — files: the first few paths, comma-joined, `…` when cut)
  | "inplace_already_active" // another in-place agent already owns the project checkout (params: none)
  | "inplace_detached_head" // the project checkout is on no branch (params: none)
  // supervisor.service.ts launchTask — a «Розслідування» card refused (docs/specs/2026-12-14-investigation-card.md, decisions 5–7):
  | "investigation_access" // a ticked MCP server did not answer its check (params: { servers, oauth?, tokens? } — servers: `name: error`, `; `-joined; oauth: the names waiting for a sign-in, `, `-joined; tokens: the servers whose token was rejected, `name=VAR` or `name=` when no variable holds it, `, `-joined; the last two worded by the UI)
  | "investigation_no_servers" // the card's repository has no MCP server, or none was ticked (params: { project })
  | "investigation_native" // an investigation runs in «Керманич» only (params: none)
  // supervisor.service.ts createSessionFromTask — a «Перенесення фічі» card refused (docs/specs/2026-12-15-feature-port-guide.md):
  | "feature_port_native" // a feature port runs in «Керманич» only (params: none)
  // supervisor.service.ts — a «Розбір знахідок» refused (docs/specs/2026-12-30-findings-triage.md):
  | "findings_triage_native" // it runs in «Керманич» only (params: none)
  | "findings_triage_running" // another one of the project is at work (params: none)
  | "findings_triage_elsewhere" // the card's selection of findings is on another machine (params: none)
  // supervisor.service.ts launchTask — a multi-repo card refused (docs/specs/2026-12-05-multi-repo-tasks.md, decisions 2 and 5):
  | "repo_not_bound" // a repository the card names is not bound on this machine (params: { project })
  | "repo_other_workspace" // the card names a project of another workspace, or one the cloud no longer has (params: { project })
  | "session_folder_taken" // the session folder for the branch already holds something (params: { path })
  // supervisor.service.ts addSessionRepo — «Додати репозиторій» refused (decision 8):
  | "repo_add_native" // a native session works in one repository (params: none)
  | "repo_add_no_worktree" // the session works in the project's checkout or is finished (params: none)
  | "repo_add_busy" // a turn, a worktree setup or a tester run is in flight (params: none)
  | "repo_already_added" // the session already works in that repository (params: { project })
  | "repo_branch_taken" // the repository already has the session's branch (params: { project, branch })
  // voice/voice.service.ts — a voice conversation that could not start, or a key check:
  | "voice_key_missing" // no OpenAI key stored and no OPENAI_API_KEY (params: none)
  | "voice_key_invalid" // OpenAI refused the key, 401 (params: none)
  | "voice_no_access" // the key's project cannot use the model, 403/404 (params: { model })
  | "voice_quota" // OpenAI rate limit or quota, 429 (params: none)
  | "voice_network" // OpenAI unreachable (params: none)
  | "voice_upstream" // any other OpenAI refusal (params: { status })
  | "voice_offer_invalid" // the SDP offer is missing or too large (params: none)
  | "voice_voice_invalid" // the voice is not one of VOICE_IDS (params: none)
  // voice/local-stt.service.ts — local dictation (docs/specs/2026-11-14-local-voice-dictation.md):
  | "stt_model_missing" // the recognition model is not (fully) downloaded (params: none)
  | "stt_audio_invalid" // the phrase is not a 16 kHz mono 16-bit WAV within the size cap, or its language is unknown (params: none)
  | "stt_engine_failed" // the local engine could not load or failed on the phrase (params: { reason })
  // http/nail-game.controller.ts — «Гвіздки» with AI opponents (docs/specs/2026-11-19-nail-game-ai-opponents.md):
  | "nail_game_opponents_invalid" // not 1…max distinct model ids (params: { max })
  | "nail_game_model_unknown" // a model this machine's omp does not list (params: { model })
  // supervisor.service.ts rerunWorktreeSetup (docs/specs/2026-12-02-worktree-setup.md, decision 5):
  | "worktree_setup_turn_running" // a rerun while the agent's turn runs (params: none)
  // supervisor.service.ts configureProjectWorktreeSetup (docs/specs/2026-12-03-project-worktree-setup.md):
  | "worktree_setup_card_open" // the project's setup card is still open (params: none)
  // supervisor.service.ts — «Перевірка перед ПР» (docs/specs/2026-12-22-agent-team-workflow.md):
  | "check_running" // a check of this session already runs (params: none)
  | "check_not_running" // «Пропустити» with no check in flight (params: none)
  | "check_nothing" // the branch has no changes to review (params: none)
  | "nail_game_board_invalid" // the board snapshot is malformed (params: none)
  // testing/testing.service.ts — «Тестування» step drafting (docs/specs/2026-12-02-testing-scenarios.md, decision 3):
  | "testing_draft_unreadable" // the model's answer held no steps in the asked-for JSON (params: none)
  // testing/testing.service.ts — «Уточнити кроки за запуском» (docs/specs/2026-12-04-ground-step-drafts.md):
  | "testing_refine_unreadable" // the model's answer held no changes in the asked-for JSON (params: none)
  // testing/testing.service.ts — «Обговорення» of a run (docs/specs/2026-12-14-testing-verdict-dispute.md):
  | "testing_reply_unreadable" // the tester's answer held no reply in the asked-for JSON; the member's message is saved (params: none)
  // supervisor.service.ts fixPrConflict — «Виправити» on a PR conflict refused (docs/specs/2026-12-02-status-line-conflict-fix.md):
  | "pr_conflict_busy" // the agent's turn is running or waits for a slot (params: none)
  | "pr_conflict_dirty" // the worktree has uncommitted changes (params: { count, files } — files: the first few paths, comma-joined, `…` when cut)
  | "pr_conflict_no_base" // no base branch to merge, or origin has none of that name (params: { base })
  | "pr_conflict_fetch_failed" // origin/<base> could not be fetched (params: { base })
  | "pr_conflict_merge_failed" // git merge failed without leaving conflicts (params: { base, reason })
  | "pr_conflict_not_agent" // not an open agent session with a branch and its tree (params: none)
  // supervisor.service.ts runTriggerAgent — a trigger names an agent no trigger can run; carried
  // nested in a `trigger_agent_launch_failed` notice (params: { agent })
  | "trigger_agent_unknown"
  // supervisor.service.ts getToolDetail — a 410: the full output of a tool call left the cache (params: none)
  | "tool_output_gone";

// Runtime mirrors of the unions above. MUST list every member of their type exactly once;
// the exhaustiveness test in test/i18n-codes.spec.ts fails on a drift or a duplicate.
export const NOTICE_CODES = [
  "interactive_request_cancelled",
  "frames_lost",
  "helper_added_instruction",
  "skill_added_by_trigger",
  "trigger_launches_agent",
  "trigger_skill_missing",
  "skill_outside_repo",
  "trigger_agent_launch_failed",
  "session_dormant_merged",
  "session_dormant_inactive",
  "context_compacted",
  "context_compact_failed",
  "minion_takeover_started",
  "minion_takeback_started",
  "minion_takeback_deep_started",
  "base_fetch_failed",
  "pr_behind_base",
  "conflict_fix_merged_clean",
  "conflict_fix_pushed",
  "conflict_fix_push_failed",
  "base_fetch_failed_repo",
  "pr_behind_base_repo",
  "evidence_published",
  "evidence_failed",
  "read_repos",
  "read_repos_stale",
  "omp_not_authenticated",
  "omp_binary_missing",
  "project_dir_missing",
  "slot_wait",
  "slot_wait_background",
  "message_undelivered",
  "message_undelivered_images",
  "watchdog_killed",
  "worktree_setup_wait",
  "worktree_setup_failed",
  "usage_limit_paused",
  "usage_limit_paused_cap",
  "usage_limit_paused_off",
  "usage_limit_reached",
  "usage_limit_reached_untimed",
  "usage_limit_resumed",
  "usage_limit_resumed_now",
  "usage_limit_cancelled",
  "restart_resumed",
  "restart_cut_off",
  "restart_cut_cap",
  "turn_died",
  "turn_died_reason",
  "turn_failed",
  "turn_failed_reason",
  "turn_restarted",
  "turn_unfinished",
  "session_continued",
  "check_started",
  "check_docs_only",
  "check_reused",
  "check_passed",
  "check_unresolved",
  "check_skipped",
  "check_cancelled",
  "check_failed",
  "check_pr_failed",
  "check_pr_asked",
  "check_pr_ask_failed",
  "check_pr_unchecked",
  "restart_questionnaire_kept",
  "restart_human_step_kept",
  "idle_questionnaire_kept",
  "idle_human_step_kept",
  "tool_commands_added",
  "tool_commands_removed",
  "jira_issue_created",
  "jira_issue_updated",
  "jira_issue_transitioned",
  "jira_issue_deleted",
  "jira_comment_added",
  "jira_comment_updated",
  "jira_comment_deleted",
  "jira_worklog_added",
  "jira_link_created",
  "jira_link_removed",
  "jira_remote_link_added",
  "jira_watcher_added",
  "jira_watcher_removed",
  "jira_attachment_added",
  "jira_sprint_created",
  "jira_sprint_updated",
  "jira_issues_moved_to_sprint",
  "jira_issues_moved_to_backlog",
  "jira_version_created",
  "jira_version_updated",
  "plane_issue_created",
  "plane_issue_updated",
  "plane_issue_state_changed",
  "plane_issue_deleted",
  "plane_comment_added",
  "plane_comment_updated",
  "plane_comment_deleted",
  "plane_worklog_added",
  "plane_link_added",
  "plane_attachment_added",
  "plane_cycle_created",
  "plane_issues_added_to_cycle",
  "plane_issue_removed_from_cycle",
  "plane_module_created",
  "plane_issues_added_to_module",
  "plane_issue_removed_from_module",
  "synergy_checkpoint_failed",
] as const satisfies readonly NoticeCode[];

export const API_ERROR_CODES = [
  "remote_preview_blocked",
  "remote_operator_linux_only",
  "remote_tailscale_missing",
  "remote_pkexec_missing",
  "remote_not_running",
  "remote_ports_taken",
  "remote_serve_consent",
  "device_ios_not_macos",
  "device_xcode_missing",
  "device_simctl_broken",
  "device_ios_not_arm64",
  "device_serve_sim_missing",
  "device_serve_sim_env_missing",
  "device_android_sdk_missing",
  "device_android_emulator_missing",
  "device_android_adb_missing",
  "device_android_emulator_old",
  "device_avd_missing",
  "device_avd_running",
  "device_simulator_missing",
  "device_simulator_running",
  "device_none_available",
  "stt_download_http",
  "stt_download_corrupt",
  "stt_download_interrupted",
  "conversation_id_missing",
  "message_empty",
  "workspace_missing",
  "section_context_missing",
  "project_missing",
  "project_duplicate",
  "branch_missing",
  "period_format_invalid",
  "period_start_after_end",
  "group_by_invalid",
  "authors_invalid",
  "authors_need_person",
  "attachments_too_many",
  "attachment_too_large",
  "omp_launch_timeout",
  "omp_exited_during_reply",
  "assistant_no_reply_timeout",
  "project_not_in_registry",
  "project_not_bound",
  "branch_not_in_repo",
  "no_commits_in_range",
  "no_commits_by_authors",
  "too_many_commits",
  "omp_exited_during_generation",
  "generation_timeout",
  "model_no_text",
  "runtime_omp_not_authenticated",
  "runtime_omp_binary_missing",
  "runtime_project_dir_missing",
  "native_busy",
  "native_starting",
  "native_unsupported",
  "session_doc_refused",
  "session_image_refused",
  "managed_claude_removed",
  "minion_takeover_unsupported",
  "minion_takeover_running",
  "minion_takeback_unsupported",
  "questionnaire_closed",
  "questionnaire_invalid",
  "human_step_closed",
  "human_step_empty",
  "human_step_failed",
  "inplace_tree_dirty",
  "inplace_already_active",
  "inplace_detached_head",
  "investigation_access",
  "investigation_no_servers",
  "investigation_native",
  "feature_port_native",
  "findings_triage_native",
  "findings_triage_running",
  "findings_triage_elsewhere",
  "repo_not_bound",
  "repo_other_workspace",
  "session_folder_taken",
  "repo_add_native",
  "repo_add_no_worktree",
  "repo_add_busy",
  "repo_already_added",
  "repo_branch_taken",
  "voice_key_missing",
  "voice_key_invalid",
  "voice_no_access",
  "voice_quota",
  "voice_network",
  "voice_upstream",
  "voice_offer_invalid",
  "voice_voice_invalid",
  "stt_model_missing",
  "stt_audio_invalid",
  "stt_engine_failed",
  "nail_game_opponents_invalid",
  "nail_game_model_unknown",
  "nail_game_board_invalid",
  "worktree_setup_turn_running",
  "worktree_setup_card_open",
  "check_running",
  "check_not_running",
  "check_nothing",
  "testing_draft_unreadable",
  "testing_refine_unreadable",
  "testing_reply_unreadable",
  "pr_conflict_busy",
  "pr_conflict_dirty",
  "pr_conflict_no_base",
  "pr_conflict_fetch_failed",
  "pr_conflict_merge_failed",
  "pr_conflict_not_agent",
  "trigger_agent_unknown",
  "tool_output_gone",
] as const satisfies readonly ApiErrorCode[];

// Compile-time exhaustiveness (checked by `tsc` at build; test/ is not compiled). The
// `satisfies` above rejects an array member absent from its union; these reject a union
// member absent from its array. Either drift makes `tsc -p tsconfig.json` fail.
type AssertNever<T extends never> = T;
type _NoticeExhaustive = AssertNever<Exclude<NoticeCode, (typeof NOTICE_CODES)[number]>>;
type _ApiErrorExhaustive = AssertNever<Exclude<ApiErrorCode, (typeof API_ERROR_CODES)[number]>>;

// The locales the UI ships. The api threads the operator's active locale into the management
// chat prompt (management-prompt.ts) so the answer is written in it; the prompt body stays a
// Ukrainian template and only the "answer in X" directive varies. Release notes do not take
// it: they are always English (release-notes-prompt.ts).
export type Locale = "uk" | "en";

// Interpolation values a localized message reads. Numbers (seconds, count) travel unquoted
// so vue-i18n can format and pluralize them; everything else is prose the message inlines.
export type NoticeParams = Record<string, string | number>;

// A notice as it crosses the wire: the server's Ukrainian `text` is always present as the
// fallback, and `code`/`params` let a UI that knows the code re-render it in the locale.
export type Notice = { text: string; code?: NoticeCode; params?: NoticeParams };

export type ApiErrorParams = Record<string, string | number>;

// The body an HTTP error carries. `message` is the server's Ukrainian sentence — shown
// verbatim when the UI does not know `code` — and `code`/`params` localize it otherwise.
export type ApiErrorBody = { code: ApiErrorCode; message: string; params?: ApiErrorParams };

// Management action-rejections — one line per action block the assistant emitted that did
// NOT validate (`ManagementChatReply.rejected`). Unlike a Notice, a rejection ALWAYS carries
// a code: it is core-produced prose with no omp origin, so every site here is enumerated and
// localizable. The Ukrainian `text` stays the fallback a build without the code shows. Each
// member is backed by a `return { error }` site in management-actions.ts; extend by adding a
// member here AND its uk/en `rejections.*` message (the catalog completeness test fails
// otherwise) — the exhaustiveness assert below keeps the array in lockstep with the union.
export type ManagementRejectionCode =
  // riskPatch — one field of a risk, validated against ./risks and the register's CHECKs:
  | "risk_kind_unknown" // kind is neither threat nor opportunity (params: { value })
  | "risk_category_unknown" // category is not a register category (params: { value, allowed })
  | "risk_response_unknown" // response is not a known strategy (params: { value })
  | "risk_status_unknown" // status is not a register status (params: { value, allowed })
  | "risk_field_blank" // cause/event/consequence sent blank (params: { field })
  | "risk_field_not_text" // a free-text field sent as a non-string (params: { field })
  | "risk_score_range" // a 1–5 score out of range (params: { field, min, max, value })
  | "probability_pct_range" // probabilityPct outside 0–100 (params: { value })
  | "cost_impact_negative" // costImpact negative (params: { value })
  | "risk_date_format" // proximity/actionDue not YYYY-MM-DD (params: { field, value })
  | "risk_response_kind_mismatch" // response does not apply to kind (params: { response, kind, allowed })
  | "risk_closure_note_required" // a terminal status arrived without a closure note (params: { status })
  | "emv_pair_required" // costImpact and probabilityPct must arrive together (params: none)
  | "residual_pair_required" // residualProbability and residualImpact must arrive together (params: none)
  // validateManagementAction — the block as a whole, per kind:
  | "action_not_object" // the block body was not a JSON object (params: none)
  | "unsupported_no_section" // an unsupported block without a section (params: none)
  | "risk_create_no_risk" // a risk.create without its nested risk object (params: none)
  | "risk_create_missing_fields" // a risk.create missing required fields (params: { missing })
  | "risk_response_actions_required" // a non-accept strategy without responseActions (params: { response })
  | "risk_update_no_code" // a risk.update without a register code (params: none)
  | "risk_update_no_patch" // a risk.update without a patch object (params: { code })
  | "risk_update_empty" // a risk.update that changes nothing (params: { code })
  | "risk_delete_no_code" // a risk.delete without a register code (params: none)
  | "risk_export_no_format" // a risk.export without a format (params: { allowed })
  | "risk_export_format_unknown" // a risk.export format the Export dialog does not write (params: { value, allowed })
  | "release_no_project" // a release.notes without a project name (params: none)
  | "release_no_branch" // a release.notes without a branch (params: { project })
  | "release_no_range" // a release.notes without an inclusive range (params: { project })
  | "release_date_format" // a release.notes range bound that is not a date (params: { field, value })
  | "release_range_reversed" // a release.notes range whose start is after its end (params: { from, to })
  | "release_group_by_unknown" // a release.notes groupBy that is not a known layout (params: { value, allowed })
  | "action_kind_unknown" // a block whose kind nobody implemented (params: { value })
  // validateNewTicket / strList / ticketName — one field or shape of a ticket block (also
  // produced by the api's jira_create_issue tool, which gates on validateNewTicket):
  | "field_not_string_list" // a list field arrived as a non-array (params: { field })
  | "field_list_not_all_strings" // a list field held a non-string entry (params: { field, value })
  | "ticket_not_object" // the ticket body was not a JSON object (params: none)
  | "ticket_no_title" // a ticket without a title (params: none)
  | "ticket_title_too_long" // a ticket title longer than the kanban limit (params: { max })
  | "ticket_no_context" // a ticket without its business context (params: { title })
  | "ticket_no_acceptance" // a ticket without any acceptance criterion (params: { title })
  | "ticket_field_invalid" // a nested ticket list field failed validation (params: { title, detail })
  | "ticket_open_question" // a ticket being CREATED carries an unanswered open question (params: { title, value })
  | "field_not_name_string" // a name field arrived as a non-string (params: { field, value })
  // ticket.create — the block as a whole:
  | "ticket_no_project" // a ticket.create without a project name (params: { title })
  | "ticket_prefix_unknown" // a branch prefix nobody offers (params: { value, allowed })
  // ticket.questions — the unfiled-ticket questions block:
  | "ticket_questions_no_target" // a ticket.questions without a forTicket (params: none)
  | "ticket_questions_empty" // a ticket.questions with no questions (params: { forTicket })
  // ticket.assign — the assignee of a card on the own board:
  | "ticket_assign_no_ref" // a ticket.assign that names no card (params: none)
  | "ticket_assign_no_assignee" // a ticket.assign without the assignee field (params: { ticket })
  // todo.* — the Home overview's Action List (create / update / delete):
  | "todo_create_empty" // a todo.create without items (params: none)
  | "todo_item_not_object" // an items row that is not an object (params: none)
  | "todo_item_no_text" // a todo item without text (params: none)
  | "todo_item_kind_unknown" // a todo item whose kind is neither check nor number (params: { value })
  | "todo_index_range" // a todo.update/delete index that is not a whole number ≥ 1 (params: { value })
  | "todo_update_empty" // a todo.update with no patch or an empty one (params: none)
  | "todo_done_type" // a todo.update done that is not a boolean (params: { value })
  // validateCukAction — the ЦУК console's blocks (./cuk-actions):
  | "cuk_place_missing" // a navigate without a place id (params: none)
  | "cuk_select_empty" // a scope.select naming neither a workspace nor a project (params: none)
  | "cuk_session_missing" // a session action without the session ref (params: { kind })
  | "cuk_project_missing" // a task.create / agent.start without a project name (params: { kind })
  | "cuk_task_missing" // a task.create / agent.start without the task text (params: { kind })
  | "cuk_mode_conflict" // a task.create / agent.start asking for both «Глибокий аналіз» and «Маркетолог» (params: { kind })
  | "cuk_message_missing" // a session.message without the message text (params: none)
  // validateCukAction's schedule.* blocks and ./schedules' validators — «Задачі за розкладом»
  // (docs/specs/2026-11-06-scheduled-tasks.md):
  | "schedule_ref_missing" // a schedule.update/pause/resume/run/delete without the task ref (params: { kind })
  | "schedule_name_missing" // a scheduled task without a name (params: none)
  | "schedule_name_too_long" // a name longer than SCHEDULE_NAME_MAX (params: { max })
  | "schedule_text_missing" // a scheduled task without its reminder text / agent task (params: none)
  | "schedule_type_invalid" // a task kind other than reminder|agent, or an unknown schedule type (params: { value })
  | "schedule_when_invalid" // the schedule is absent or not an object (params: { value })
  | "schedule_time_invalid" // a time that is not HH:MM, or an hourly minute outside 0–59 (params: { value })
  | "schedule_days_invalid" // weekly days not a non-empty list of 1–7 (params: none)
  | "schedule_day_invalid" // a monthly day outside 1–31 (params: none)
  | "schedule_every_invalid" // an hourly interval outside 1–12 (params: none)
  | "schedule_at_invalid" // a once date-time that is not YYYY-MM-DDTHH:MM or not a real date (params: { value })
  | "schedule_in_invalid" // «через N хв» outside 1–10080 minutes (params: none)
  | "schedule_agent_only" // a reminder carrying skills/model (params: { field })
  | "schedule_projects_invalid" // a task's projects not a list of ids (params: none)
  | "schedule_projects_workspace" // apps/api schedules — projects of different workspaces in one task (params: none)
  | "schedule_timezone_invalid" // a time zone Intl does not know (params: { value })
  | "schedule_project_unknown" // apps/api schedules — a projectId not in the local registry (params: { value })
  | "schedule_skill_unknown" // apps/api schedules — skill names that resolve nowhere (params: { value } — comma-joined names)
  | "schedule_skill_outside" // apps/api schedules — skills whose SKILL.md is a symlink out of the repository (params: { value } — comma-joined names)
  | "schedule_at_past" // apps/api schedules — a «once» whose date and time has already passed, on create, reschedule or resume (params: { value })
  | "schedule_run_no_result" // apps/api schedules — a reaction on a run that did not finish with a result (params: none)
  // parseManagementReply — the block never parsed as JSON:
  | "block_unreadable"; // the fenced block was not readable JSON (params: { message })

// Runtime mirror of the union above. MUST list every member exactly once.
export const MANAGEMENT_REJECTION_CODES = [
  "risk_kind_unknown",
  "risk_category_unknown",
  "risk_response_unknown",
  "risk_status_unknown",
  "risk_field_blank",
  "risk_field_not_text",
  "risk_score_range",
  "probability_pct_range",
  "cost_impact_negative",
  "risk_date_format",
  "risk_response_kind_mismatch",
  "risk_closure_note_required",
  "emv_pair_required",
  "residual_pair_required",
  "action_not_object",
  "unsupported_no_section",
  "risk_create_no_risk",
  "risk_create_missing_fields",
  "risk_response_actions_required",
  "risk_update_no_code",
  "risk_update_no_patch",
  "risk_update_empty",
  "risk_delete_no_code",
  "risk_export_no_format",
  "risk_export_format_unknown",
  "release_no_project",
  "release_no_branch",
  "release_no_range",
  "release_date_format",
  "release_range_reversed",
  "release_group_by_unknown",
  "action_kind_unknown",
  "field_not_string_list",
  "field_list_not_all_strings",
  "ticket_not_object",
  "ticket_no_title",
  "ticket_title_too_long",
  "ticket_no_context",
  "ticket_no_acceptance",
  "ticket_field_invalid",
  "ticket_open_question",
  "field_not_name_string",
  "ticket_no_project",
  "ticket_prefix_unknown",
  "ticket_questions_no_target",
  "ticket_questions_empty",
  "ticket_assign_no_ref",
  "ticket_assign_no_assignee",
  "todo_create_empty",
  "todo_item_not_object",
  "todo_item_no_text",
  "todo_item_kind_unknown",
  "todo_index_range",
  "todo_update_empty",
  "todo_done_type",
  "cuk_place_missing",
  "cuk_select_empty",
  "cuk_session_missing",
  "cuk_project_missing",
  "cuk_task_missing",
  "cuk_mode_conflict",
  "cuk_message_missing",
  "schedule_ref_missing",
  "schedule_name_missing",
  "schedule_name_too_long",
  "schedule_text_missing",
  "schedule_type_invalid",
  "schedule_when_invalid",
  "schedule_time_invalid",
  "schedule_days_invalid",
  "schedule_day_invalid",
  "schedule_every_invalid",
  "schedule_at_invalid",
  "schedule_in_invalid",
  "schedule_agent_only",
  "schedule_projects_invalid",
  "schedule_projects_workspace",
  "schedule_timezone_invalid",
  "schedule_project_unknown",
  "schedule_skill_unknown",
  "schedule_skill_outside",
  "schedule_at_past",
  "schedule_run_no_result",
  "block_unreadable",
] as const satisfies readonly ManagementRejectionCode[];

type _ManagementRejectionExhaustive = AssertNever<
  Exclude<ManagementRejectionCode, (typeof MANAGEMENT_REJECTION_CODES)[number]>
>;

// A management action-rejection as it crosses the wire. Like `Notice`, the server's
// Ukrainian `text` is the fallback; `code`+`params` let the UI localize. Unlike `Notice`,
// `code` is REQUIRED — every rejection is core-produced and enumerated above.
export type ManagementRejection = { text: string; code: ManagementRejectionCode; params?: NoticeParams };
