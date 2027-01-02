// apps/ui/src/i18n/en/agent-about.ts
// «AI team → Agents → <agent>»: the «How it works» texts (docs/specs/2026-11-03-ai-team-agent-pages.md, decision 5).
import type { agentAbout as uk } from '../uk/agent-about';

export const agentAbout: typeof uk = {
  minion: {
    tagline: 'Picks up cards allowed to auto-run and works them on its own',
    when: 'There is no button: once a minute the Minion looks for your backlog cards of type “Auto-run (Minion)” and takes one when a slot is free. A trigger cannot run it.',
    steps:
      'Opens its own session in its own worktree; the ask tool is off, so it cannot ask the operator.\nChecks whether the card still applies.\nMakes the smallest change; if it would touch an API, schema, migration or dependency, it stops and asks for a decision.\nChecks the work against the acceptance criteria, runs the checks and commits without pushing or opening a PR.\nIt has 2 hours for the work, 30 minutes to end the turn once it has reported its result, and then 30 minutes for each turn: the answer to the Reviewer, the documentation, the PR. Then it is asked to wrap up, and 10 minutes later the turn is stopped.',
    inputs: {
      task: 'The card name, plus its description when it differs from the name.',
    },
    adds: 'A requirement to report a verdict at the end: ready, not needed or needs a decision. For cards from a Finding, a line about the finding type. Also the rules on commit co-authorship and keeping docs up to date.',
    ends: 'Ready: the Reviewer checks the changes first, and the Minion answers its findings once; then Kermanych opens the PR itself and the session moves to In review. If the Reviewer left a blocker open, the PR still opens and the card waits for you marked “needs a decision” — that is not a failure. Not needed: the card closes. Needs a decision or failed: the session waits for you with the reason. After two failures in a row the Minion pauses.',
  },
  marketer: {
    tagline: 'Analyses how people use the product, or sets tracking up',
    when: '“New task” ▾ → “Marketer”, or the “Marketer” checkbox in the launcher; also CUK (“set up analytics in …”). The mode is stored on the card, so any launch of it — from the backlog, the Board or by a teammate — runs this agent. Not together with deep analysis or auto-run. A trigger cannot run it.',
    steps:
      'Reads docs/analytics/tracking-plan.md: the product, the audience, the key funnels and goals, the events.\nWhen there is no plan, no tracking or broken tracking, it follows the analytics-setup skill: drafts the plan from the code, asks you only about goals, audience and the tool (PostHog or Google Analytics), installs the SDK, adds the events and the analytics MCP server to .mcp.json, and opens a PR.\nWhen there is data, it follows the product-analytics skill: reads it through the project’s MCP server (aggregates only, no personal data) and compares it with the plan and the code.\nIt writes the report in its answer and files each proposal as a separate Finding.',
    inputs: {
      task: 'The card name, plus its description when it differs from the name.',
      platform: 'What the project ships: a web front end, a back end or a mobile app (from the project settings).',
      analytics: 'The analytics MCP servers (PostHog, Google Analytics) the MCP files at the repository root define, or that there are none.',
    },
    adds: 'The product-analytics and analytics-setup skills after the assigned ones, plus the rules on commit co-authorship and keeping docs up to date.',
    ends: 'An analysis ends with a report in the session and Findings you turn into cards. A setup ends with a PR, like any task.',
  },
  investigator: {
    tagline: 'Finds out what happened to a record or an incident: data and code, no branch',
    when: '“New task” ▾ → “Investigation”, or the “Investigation” checkbox in the task form. The mode is stored on the card, so any launch of it — from the backlog, the Board or by a teammate — goes through this agent. It starts from the form only, once every ticked MCP server of the repository answers on this machine. Not with the other modes; neither the Minion nor a trigger runs it.',
    steps:
      'Works in the project folder as it is: no worktree, no branch, only read, grep, glob and web_search plus the repository’s MCP servers.\nKnows which branch the folder is on and how far it is from the base the environment runs.\nFollowing the investigation skill, forms hypotheses and gathers evidence from the data and the code, reading only.\nAnswers with a conclusion: the record’s timeline, the cause with a link to the code, the evidence, the verdict.',
    inputs: {
      servers: 'The MCP servers you ticked in “Data access”, with their tools — Kermanych checked them before the launch.',
      checkout: 'The project folder’s branch and commit, and how many commits it is behind or ahead of the base.',
      task: 'The card name, plus its description when it differs from the name.',
    },
    adds: 'The investigation skill after the assigned ones. No commit or documentation rules: an investigation writes nothing.',
    ends: 'With a conclusion in the session. “Fix” turns the same session into a fix/… branch with the full toolset; “Finding” files the conclusion as a finding; ✓ finishes with no commits or PR.',
  },
  'port-guide': {
    tagline: 'Writes an anonymous guide to build the same feature in another project',
    when: '“New task” ▾ → “Feature port”, or the “Feature port” checkbox in the task form; the task text says which feature to carry over. The mode is stored on the card, so any launch of it — from the backlog, the Board or by a teammate — goes through this agent. Kermanych mode only. Not with the other modes; neither the Minion nor a trigger runs it.',
    steps:
      'Works in the project folder as it is: no worktree, no branch, only read, grep, glob and web_search; it reads the code of the workspace’s other bound projects too.\nKnows which branch the folder is on and how far it is from the base.\nFollowing the feature-port-guide skill, studies the feature’s specs and code, asking you through the decision form what to cover when needed.\nWrites the guide in fixed sections without any name of the client, product, project, repository, domain or person, and hands every version over with the submit_port_guide tool.\nKermanych searches each version for the workspace’s names and asks a fast model for any other trace of the source; you see the matches under the guide.',
    inputs: {
      checkout: 'The project folder’s branch and commit, and how many commits it is behind or ahead of the base.',
      task: 'The card name, plus its description when it differs from the name.',
    },
    adds: 'The feature-port-guide skill after the assigned ones. No commit or documentation rules: a feature port writes nothing to the repository.',
    ends: 'With the guide in the Log. Your remarks go as ordinary messages, and the agent answers with a new version. “Create a task →” under the latest version opens the task form for any project with the guide and Deep analysis; ✓ finishes with no commits or PR.',
  },
  promote: {
    tagline: 'Moves a research into work with full access',
    when: 'The “▶” button of the Research panel in the avatar window (“Continue as an agent” → “New task”). A trigger can also run it. For a Deep analysis the agent gets that instruction instead.',
    steps:
      'Creates a card for the work.\nStops the read-only research.\nForks the same conversation into a new worktree on a new branch with the full toolset.\nSends the instruction to implement what was discussed.',
    inputs: {
      branch: 'The new branch created for the worktree.',
    },
    adds: 'The rules on commit co-authorship and keeping docs up to date.',
    ends: 'The session becomes an ordinary agent and appears on the Agents page. If the launch fails, the chat is restored as it was.',
  },
  synergy: {
    tagline: 'Changes the running app with you, one request at a time, in seconds',
    when: 'The “+ New feature” or “+ Change a page” button on the Synergy page: a topic or a start path, base branch, model and effort, then “Start”. The agent waits for your first request. A trigger cannot run it.',
    steps:
      'Opens a session on a synergy/… branch in its own worktree and starts the preview, on the start path if one was given.\nRuns a fast model (Sonnet, low effort by default) with only read, edit, write, grep, glob, the session browser and the preview tools: no shell, no subagents.\nMakes the smallest frontend change per request in the real app code; data it lacks is stubbed and marked synergy-mock.\nEvery request carries the page you look at and the elements you pointed at with ◎.\nAfter each turn Kermanych commits a step; “Go back here” restores any step with a new commit.',
    adds: 'This instruction goes into the system prompt on every launch and resume. No skills, no triggers, no docs rule.',
    ends: 'The session stays open. “Implement” hands the prototype to a regular agent; “Discard” deletes the session, worktree and branch.',
  },
  'synergy-implement': {
    tagline: 'Builds a Synergy prototype properly: backend, tests, i18n, docs',
    when: 'The “Implement” button on the Synergy page, once there is at least one change. A trigger cannot run it.',
    steps:
      'Files a card for you with the chronology of your requests.\nStops the prototyping agent and starts a fresh one in the same worktree and branch, on the project’s default model, without the prototyping conversation.\nThe agent reads the branch diff and every synergy-mock, keeps what you agreed on and replaces the stubs with real code.\nIt writes tests and docs, runs the checks and commits.',
    inputs: {
      branch: 'The session branch, synergy/….',
      base: 'The base branch the prototype forked from.',
      brief: 'The start page and your requests in order, without the rolled-back steps; the card’s description too.',
    },
    adds: 'The rules on commit co-authorship and keeping docs up to date, as for any agent.',
    ends: 'The session leaves Synergy and works on the Agents page like any agent: PR and “Finish” as usual.',
  },
  review: {
    tagline: 'Checks a session’s changes with fresh eyes before the PR and hands its findings back to the doer',
    when: 'By itself, every time you press “Create PR”, the agent sets out to open the PR itself, or the Minion reports ready: the check first, then the PR. Switched off per project in Project settings → Git → Check before PR (this machine only). By hand: the “⚖ Reviewer” item in the session menu on the Agents page (⌘D), when the agent is idle and there are changes; no PR opens after that check. A trigger can also run it. A branch that changes only documents is not checked.',
    steps:
      'Computes the branch changes against the base, including uncommitted and new files.\nOpens a separate session with none of the doer’s memory, in the same worktree, with read-only tools, on the doer’s model and effort.\nSends it the task, the branches and the changes.\nThe Reviewer reads the code, changes nothing and asks nothing; it reports its verdict and findings with the `report_review` tool.\nKermanych hands the findings to the doer at once, one time: a blocker or a major one it fixes or disputes with evidence, a minor one it fixes or leaves with a reason.\nThe same Reviewer checks the answers to blockers and major findings (`report_recheck`): fixed, not fixed, dispute accepted or rejected. Nobody checks the minor ones again.',
    inputs: {
      task: 'The task of the session under review.',
      base: 'The session’s base branch.',
      branch: 'The session branch.',
      diff: 'The branch changes against the base, including uncommitted ones.',
    },
    adds: 'How to report: the verdict and findings only with the `report_review` tool, ten at most, each with its file, consequence, evidence and confidence; nobody answers questions; problems outside the branch’s changes go to `report_finding`. It applies even when the instruction was edited.',
    ends: 'The “Check” stage in the session’s status line: ✓ when no serious finding is left, ✗ when some are; a click lists every finding with its state and opens the Reviewer’s session. Before a PR the result goes into the PR description as a “## Review” section, open findings first. The check never holds a PR back: if the Reviewer crashed, gave no verdict or ran past 30 minutes, the PR opens with a note. Your message to the doer, or ■, cancels the check; “Skip” opens the PR without it. The state of a minor finding is the doer’s word and is labelled so; one that was left can be kept with “To Findings”.',
  },
  tester: {
    tagline: 'Walks the card’s QA checklist in the live browser or on the device and gives each item a verdict',
    when: 'The “Run” button in the “Testing” step of the finish sheet, or “Run testing” on the session’s QA tab, while the agent is idle. Needs a session started from a card and a set-up preview; a web project also needs the desktop app, a Mobile project can be tested in the web build too. A back-end project cannot be tested. A trigger cannot run it.',
    steps:
      'Opens a separate “testing: …” session in the same worktree, with read-only tools, the browser (the doer’s device in a Mobile project) and the doer’s preview.\nClears the old verdicts of the items it will check; when there is no checklist yet, composes one first and saves it to the card.\nStarts or opens the preview in a clean browser of its own and signs in with a test account. In a Mobile project it restarts the doer’s preview with the app’s data cleared, and the doer cannot drive the device meanwhile.\nWalks the items in order, as a user would, and records a verdict after each; takes a screenshot of every failure.\nChanges no code and commits nothing.',
    inputs: {
      loginPath: 'The sign-in page from this project’s testing settings; in a Mobile project, a deep link to the sign-in screen.',
      task: 'The task of the session under test.',
      accounts: 'The project’s test accounts on this machine: names, logins and notes — no passwords.',
      notes: 'The notes for the tester from the project’s testing settings.',
      items: 'The QA checklist items to check, with their ids — or the ask to compose a checklist first.',
    },
    adds: 'The reporting rules: a verdict per item through report_qa_result, a screenshot for every failure, passwords only through browser_type_credential (device_type_credential on a device), change nothing. Speed rules: a known flow, not an investigation; an action and its check in one step. The qa-tester skill when there is no checklist yet. The run starts on Claude Sonnet 5.5 at a low effort unless the project’s tester settings choose another model.',
    ends: '✓ / ✗ / ⏸ verdicts beside the items on the QA tab and on the card. “⤴ Hand over to the doer” sends the failed items to the doer and closes the session; “Discard” closes it without a message.',
  },
  'scenario-tester': {
    tagline: 'Walks a saved test scenario in the live app step by step and records the outcome of each step',
    when: 'The “Run” button on the “Testing” page: the scenario runs either on a fresh testing copy of a branch or in an open agent session while that agent is idle. Needs a set-up preview; a web project also needs the desktop app. A back-end project cannot be tested. A trigger cannot run it.',
    steps:
      'Prepares the target: for a branch it resets the testing copy to a fresh `origin/<branch>` and restarts its preview; for a session it starts the session’s preview when it is not running.\nOpens a separate “test: …” session, shown only on the “Testing” page, with read-only tools, the browser (the device in a Mobile project) and the preview, in a clean browser of its own.\nWalks the steps in order, as a user would, and records each outcome: passed, failed or blocked, with a note; Kermanych takes the screenshot of a failed step itself.\nWhen a nested scenario fails, Kermanych marks the rest of the main steps blocked; the “After the run” steps always run.\nChanges no code and commits nothing.',
    inputs: {
      loginPath: 'The sign-in page from this project’s testing settings; in a Mobile project, a deep link to the sign-in screen.',
      scenario: 'The scenario’s title and description.',
      target: 'What is tested: a branch (and its commit) or an agent session with its branch.',
      accounts: 'The project’s test accounts on this machine: names, logins and notes — no passwords.',
      notes: 'The notes for the tester from the project’s testing settings.',
      steps: 'The scenario’s steps with their ids: the action and the expected result; nested scenarios expanded as groups, the “After the run” block apart.',
    },
    adds: 'The reporting rules: an outcome per step through report_step_result, a screenshot for every failure, side problems (a console error, a broken layout, a slow page) through report_test_problem. The `[kermanych-test]` mark in the name of everything the agent creates, so test data is easy to find and remove. The “After the run” block always runs, also after a failure. It asks no questions and waits for no answer: whatever stops it becomes the reason of a blocked step, and it goes on. It edits no files and commits nothing; passwords only through browser_type_credential (device_type_credential on a device). The model, effort, accounts and notes come from the “Tester” settings page; without them, Claude Sonnet 5.5 at a low effort.',
    ends: '✓ / ✗ / ⏸ outcomes beside the run’s steps on the “Testing” page, its problems and the agent’s summary. Failed steps and problems can be filed as a task on the board, in Jira or in Plane; Kermanych closes the agent’s session itself.',
  },
  'exploratory-tester': {
    tagline: 'Walks the live app by itself like a person who sees it for the first time, builds one user flow and records its steps',
    when: 'The “Explore the app” button on the “Testing” page: the exploration runs either on a fresh testing copy of a branch or in an open agent session while that agent is idle. It needs no scenario — only, if you like, what to look at. Needs a set-up preview; a web project also needs the desktop app. A back-end project cannot be explored. A trigger cannot run it.',
    steps:
      'Prepares the target the way a scenario run does: resets the branch’s testing copy and restarts its preview, or starts the session’s preview.\nOpens a separate “exploration: …” session, shown only on the “Testing” page, in a clean browser of its own (on the device in a Mobile project).\nLooks around the app as a new user: follows the menus and buttons it sees, with no direct addresses and no peeking into the code.\nPicks one flow that the saved scenarios and earlier explorations do not cover, walks it and after each action records a step: what the user did, what the app showed and whether that was right.\nRecords what a newcomer would stumble over, removes what it created and gives the flow a title and a description.\nChanges no code and commits nothing.',
    inputs: {
      loginPath: 'The sign-in page from this project’s testing settings; in a Mobile project, a deep link to the sign-in screen.',
      target: 'What is explored: a branch (and its commit) or an agent session with its branch.',
      focus: 'What the operator asked it to look at — or that the agent chooses itself.',
      accounts: 'The project’s test accounts on this machine: names, logins and notes — no passwords.',
      notes: 'The notes for the tester from the project’s testing settings.',
      flows: 'What is covered already: the project’s saved scenarios and the titles of the flows earlier explorations built.',
    },
    adds: 'The recording rules: each step of the flow through record_flow_step (the action, what the app showed, the outcome; a screenshot for a failure), the title and description through describe_flow, anything else a user would trip over through report_test_problem. One flow, at most 40 steps; a step names the kind of value to type, not the value typed. The `[kermanych-test]` mark in the name of everything it creates. It leaves other data alone: it deletes and changes only what this run created, sends no messages, invitations or payments to real people, and does not change the account it signed in with. The steps that clean up after it are marked apart and become the “After the run” block. It asks no questions, edits no files and commits nothing; passwords only through browser_type_credential (device_type_credential on a device). The model, accounts and notes come from the testing settings; the effort, when none is chosen there, is medium.',
    ends: 'The steps with ✓ / ✗ / ⏸ outcomes, the problems and the agent’s summary on the “Testing” page, in the “Explorations” group. “Save as a scenario” opens the editor with the recorded steps; failed steps and problems can be filed as a task on the board, in Jira or in Plane. Kermanych closes the agent’s session itself.',
  },
  'pull-request': {
    tagline: 'Commits, pushes the branch and opens a pull request',
    when: 'The “Create PR” button in the finish sheet, while the branch has no PR. Also started by a trigger, by the Minion after a ready verdict, and after a turn in which the agent tried to open the PR of an unchecked branch itself.',
    steps:
      'First the Reviewer checks the changes and the doer answers its findings (see the Reviewer agent); “Without the check” in the finish sheet or “Skip” in the status line opens the PR at once.\nSends a message to the agent that did the work, in its own session.\nIt brings in the base branch with `git merge` (no rebase, no force-push) and resolves conflicts.\nCommits and pushes the branch, taking the token from the worktree .env.\nOpens the PR and replies with the link.',
    inputs: {
      branch: 'The session branch.',
      conventions: 'The project’s PR conventions, or if none: Conventional Commits and a body with Summary and Testing sections.',
      baseLine: 'Which branch the PR targets: the session’s base or the default branch.',
    },
    adds: 'The base-branch sync step; when the branch changes more than 400 lines (lockfiles not counted), its size and a request for a «## Size» section in the PR body on how to split the change; after the check, the finished «## Review» section, which the agent puts into the PR body unchanged; for the Minion, a [Minion] prefix in the PR title; for card sessions, a request to write a tester checklist. At the very end, a look back over the session for skill lessons (improve_skill), while «Improve skills» is not off.',
    ends: 'As soon as a PR link appears in the reply it is saved and the session moves to In review. The branch and worktree stay.',
  },
  commit: {
    tagline: 'Commits and pushes new changes to a branch that already has a PR',
    when: 'The “Commit” button in the finish sheet, once the branch has a PR. A trigger cannot run it.',
    steps:
      'Sends a message to the agent in its own session.\nIt brings in the base branch with `git merge` and resolves conflicts.\nCommits and pushes, taking the token from the worktree .env; it opens no new PR.\nIf there is nothing to commit, it says so.',
    inputs: {
      branch: 'The session branch.',
      conventions: 'The project’s commit conventions, or Conventional Commits if none.',
    },
    adds: 'The base-branch sync step. At the very end, a look back over the session for skill lessons (improve_skill), while «Improve skills» is not off.',
    ends: 'After the turn the session goes back to In review.',
  },
  'resolve-conflict': {
    tagline: 'Resolves merge conflicts, keeping both sides',
    when: 'The “Resolve automatically” button in the finish sheet, when there are conflicts, and “Fix” in the status line — when a turn stopped mid-merge or the PR conflicts with its base branch (Kermanych then merges origin/<base> first). A trigger can also run it.',
    steps:
      'Sends a message to the session’s agent while the worktree is mid-merge.\nIt edits each conflicted file and removes the markers, keeping both sides.\nStages the files and completes the merge with a commit.',
    inputs: {
      files: 'The list of conflicted files, one per line.',
    },
    adds: '',
    ends: 'Progress shows in the normal session feed. Once the merge is done, the session returns to In review (if it has a PR) or Done. When “Fix” on a PR conflict called it, Kermanych pushes the branch after the turn that completes the merge.',
  },
  finish: {
    tagline: 'Closes the session: removes the worktree, keeps the branch for the PR',
    when: 'The “✓” button on the Agents page opens the finish sheet; there, “Finish”. Disabled while there are conflicts or docs are missing. A trigger cannot run it.',
    steps:
      'No model is used; Kermanych does it all.\nCommits unsaved work as session work and the session name.\nStops the agent, the preview and any unfinished Minion run.\nRemoves the worktree; nothing is merged anywhere.',
    inputs: {},
    adds: '',
    ends: 'The card moves to Done. The branch stays for the PR, and “↻ Restore” brings the worktree back.',
  },
  summary: {
    tagline: 'Asks the session for a short summary: what is done and what is next',
    when: 'The “≡” button in the message box, when the agent is idle. A trigger cannot run it.',
    steps:
      'There is no instruction of its own and no separate agent.\nSends a fixed request into the same session: what is done, where things stand, what is next, change nothing.\nThat session’s own model answers.',
    inputs: {},
    adds: '',
    ends: 'The summary appears as the agent’s next reply in the feed.',
  },
};
