# Changelog

What changed in each release of the Kermanych desktop app. The newest version is at the top.
The release workflow publishes a version's section as its GitHub Release notes, and the app
shows it as «What's new». Write each section for the people who use the app, in English.
Name controls and features by their English UI names.

## 1.8.0 — 2026-12-24

### New

- «Check before PR»: «Create PR», and a «Minion» run that reports ready, first have the
  «Reviewer» agent check the changes. The agent fixes what it finds in one round, and the PR
  gets the review. The check never holds a PR back: «Skip the check» is in the status line,
  «Without the check» in the finish sheet, and the switch is in Settings → Git → «Check before
  PR».
- «Git accounts»: sign in to GitHub, gitlab.com or Bitbucket once on this machine, instead of
  pasting a token into every project. Projects without a `GIT_TOKEN` work through the account.
  A project's `GIT_TOKEN` still works and wins. The project wizard offers the sign-in and lists
  the account's repositories.
- Agent screenshots show as thumbnails under their step in «Log»; click one to open it full
  size. Agents can also attach screenshots with captions to the pull request.
- «Secrets locked»: values from the project's `.env`, the Git token, MCP keys and test account
  passwords reach the AI provider only as placeholders. The session card shows a lock with the
  count. Values that are already in the code, and weak passwords, stay visible, and the lock
  says why.
- «Document» in the task form picks documents from the workspace's projects, several per card.
  A document another card already took is dimmed and named. «Task →» in a session also works
  after the merge.
- «@ File» has a «Computer» tab: reference any file or folder on this machine, or type or paste
  a path.
- «Feature port»: a new task mode. The agent studies a feature in one project and writes an
  anonymised guide to building it in another. Each version gets an «Anonymity check» and can
  become a task in any workspace.
- «Schedule»: create and edit scheduled tasks with «+» in «Notification center» → «Schedule».
  A scheduled task can run for several projects of one workspace in one session.
- An open «Decision questionnaire» or «Step for a human» survives a restart or update of
  Kermanych, with your unsent answers. The agent no longer asks again.
- Kermanych's own instructions to the agent («Create PR», resumes after a restart and others)
  fold to one line in «Log». «Show the instruction» opens the full text.
- Usage statistics: Kermanych sends which features are used and where errors happen, to help us
  improve it. It is on by default; turn it off in Settings → App → «General» → «Send usage
  statistics».

### Improvements

- Faster and lighter on 16 GB Macs: less stutter while agents work, and idle agents and
  chats stop after 15 minutes and start again with your next message. «Machine resources» has
  new limits.
- «Task type»: the task form picks the card's mode in one list instead of four checkboxes.
- «Decision questionnaire» has «None of these», which takes you to the message box. A message
  you write replaces the form.
- The sidebar's MCP icon opens the project's MCP servers. The «Minion» mark shows on every
  project and opens its settings.
- «AI team» → «MCP servers» names a missing command (such as `uvx`) and how to install it.
  «Check» now catches a rejected Supabase token, and says «Access keys not checked» when it
  cannot test a server's keys.
- Project settings offer «Connect a folder…» in every section that needs the project's folder.
- The project wizard offers tokens of other projects in one searchable list, «Token from another
  project».
- «Choose your AI provider» lists the providers one under another and is easier to read.

### Fixes

- The English interface no longer shows Ukrainian text, starting with the «KCC» header.
- «Continue» on a stopped session continues the agent. Before, it did nothing.
- The task form no longer freezes the app for a few seconds when it opens.
- «Pull» in the footer no longer fails on the first click.
- When you write a message instead of answering a «Decision questionnaire», the agent answers in
  text instead of with another form.
- A Claude Code, omp or Codex session notices a PR the agent opened itself, and its card moves
  to review instead of staying stopped.
- After a restart, «Log» opens with your task as you typed it, without Kermanych's directives.
- A scheduled run whose reply the AI provider cut off keeps the whole reply and its notes.
- «Changes» no longer shows an error right after a restart, and the preview of a finished
  session says «Session finished: nothing left to preview».
- Deleting a «Testing» run also deletes its agent session from disk.
- The update banner has a visible background again.

## 1.7.0 — 2026-12-15

### New

- «Investigation»: a new task mode for questions like «what happened to this record or
  incident». Before it starts, Kermanych checks that the agent can reach your data through the
  project's MCP servers. The agent only reads, works without a branch, and ends with a timeline,
  the cause, the evidence and a verdict. «Fix» turns the investigation into a fix on a
  branch.
- «Testing»: a finished run has an «Discussion» tab, and each step has «Dispute». Any
  project member can explain why a verdict is wrong. The tester agent then changes the verdict or
  explains why it keeps it, and the run's status follows.
- A «Minion» run that stopped on «Decision needed» is no longer a dead end. «Continue with
  me» (`/take`) or «Deep analysis» (`/deep`) continue the same session with you.
- Prompt history in every composer: ↑ at the start of the text brings back earlier prompts, ↓ at
  the end goes forward, and Ctrl+R searches them. In an agent's composer, Kermanych suggests the
  next word in grey text: Tab or → takes it.
- A «⋮» menu, or a right click, on sidebar workspace and project rows. It holds new task, open in
  editor or Finder, copy the path, Pull, terminal, files and settings, with keyboard shortcuts.
- Click an attached or pasted image to open it full size, with zoom and ← / → between images.
- Drag the CT character anywhere in the window. It remembers the spot and turns to face the
  window when it stands in the right half.
- «Remote» settings: the ✦ button next to «Check again» explains in a few lines what blocks
  remote access and how to fix it.

### Improvements

- «Findings» lists open vulnerabilities first, in their own block, and the tab shows how many
  there are (⚠). An open finding that matches one already filed is marked «similar filed».
- «Where: Board / Jira / Plane» is in every new task form, not only for findings and test runs.
- «Add a repository…» is disabled while the agent works, and says why. After you add a
  repository, the session opens «Log».

### Fixes

- «Remote» on macOS now sees a signed-in Tailscale. Before, it could show «Tailscale is not running
  or not signed in» or hang when Kermanych was opened from the Dock.
- Scheduled agent runs no longer fail when the Mac is asleep at their time. They start once the
  machine is fully awake and online, and one stuck launch no longer holds up the others.

## 1.6.0 — 2026-12-09

### New

- «Testing»: a new tab where you keep your app's key user flows as saved test scenarios. An
  agent walks a scenario in the live app, gives each step a verdict and lists the problems it
  saw, and you can file a task from the result. «Split into steps» drafts the steps from the
  app and your test accounts. «Explore the app» lets the agent explore the app as a new
  user and write the scenario itself. Test accounts and other testing settings live on this tab.
- A task can span several repositories of one workspace. The agent works on all of them in one
  session, gets read-only copies of the workspace's other repositories, and you can add a
  repository to a running session. Such a task is listed once, under its workspace.
- GitLab and Bitbucket Cloud work beside GitHub. Agents open PRs there, and «PR feedback loop» and
  «Fix» work with them. You can also sign in with GitLab or Bitbucket when your sign-in
  service allows it.
- «Decision questionnaire»: an agent can ask several independent questions in one form, with its
  recommendation preselected. The form shows a list of the decisions with one question open.
  Turn it off in Settings → «AI provider».
- «Step for a human»: when an agent needs you to run a command (for example `terraform apply`), it
  hands it to you, you run it in Kermanych, and the agent gets the output.
- «Findings» tab on «Board»: the findings of every agent in one inbox, with filters, one finding
  per problem instead of duplicates.
- One task form everywhere you create or edit a task: «New task», «Board», a document, a
  finding, «Synergy» and a test run.
- Worktree setup: Kermanych runs your project's setup command (for example `npm ci`) in a new
  worktree before the agent starts. Configure it in the project's settings. Progress and errors
  show in the status line, with «Run again».
- When the plan's usage limit stops an agent, the session pauses and continues by itself after
  the limit resets.
- After you quit, update or restart Kermanych, the agents whose turn was cut continue on their
  own. Turn it off in Settings → «AI provider» → «Continue after restart».
- «Capture into the session»: capture an area of the screen from any app straight into the agent's message
  with ⇧⌘2 (Ctrl+Shift+2 on Linux) or a quick ⌥ mouse flick.
- «Marketer»: a new task mode that analyses how people use your product, reading the project's
  own PostHog or Google Analytics.
- «Fix» in the status line when a PR conflicts with its base branch. Kermanych merges the
  base itself, or hands the conflicts to the conflict-resolving agent.
- Agents can sign in to the preview with the project's test accounts, without asking you.
- The sidebar shows which MCP servers each project's sessions get. Hover the plug icon beside the
  «Minion» icon.
- A scheduled run's notification lists the run's findings, with «Create a task» and
  «Dismiss».

### Improvements

- Stop an agent with the button in the chat composer instead of the ⋯ menu.
- Your messages get an agent slot before «Schedule» runs, and scheduled runs never take every
  slot.
- «Notification center» shows the selected project by default. «All» shows every project.
- Team Capacity and the Home tiles say which tracker (Jira or Plane) and which board they read.
- The MCP server list includes servers already merged into the base branch, even before you pull.
- «Reviewer» checks for typical AI mistakes, and «Create PR» warns when a branch changes more
  than 400 lines.
- Agents follow updated built-in skills, with the lessons agents recorded over the last month.
- Agent card marks are icons only, with their names on hover.
- Request headers in the chat log are highlighted on hover.
- The sign-in screen shows one quote per launch instead of a new one on every loader.

### Fixes

- «Board» shows new cards again. Before, a large workspace missed its newest cards.
- A model picked for a sleeping session is used when the session wakes.
- «Finish the session» works when the session's worktree is already gone.
- The status line keeps a finished turn on «Agent» until a PR is opened.
- CI shows in «PR feedback loop» for a git token that cannot read checks or commit statuses.
- The agent's terminal takes typing again after the computer sleeps.
- «Remote» notifies you when an agent asks its question in text and ends its turn.
- «Analytics» counts the time an agent waits for your answer after its turn.
- Services an agent started stop when you finish or delete its session.
- The sidebar no longer shows a red error dot for a «Synergy» prototype.

## 1.5.0 — 2026-11-25

### New

- «Remote» lets you follow and steer this computer's agents from your phone, through your own
  Tailscale network. Turn it on in Settings → «App» → «Remote» and pair the phone with a
  QR code. On the phone you can read a session, answer an agent's question, send a message or a
  photo, and stop an agent. When you are away, it notifies you that an agent needs you.
- New users get a welcome screen that leads to a first workspace and project. The new project
  wizard («+» in the sidebar) checks your git token and clones a repository or uses a folder you
  already have. It also connects an existing project on this computer.
- After an agent opens a PR, Kermanych watches it and sends the agent failed checks and new
  review comments to fix. After 3 rounds in a row it pauses and asks you. Choose «auto» or
  «manual» per project in the project's Git settings.
- A status line under the session tabs and on each agent card shows where the work is:
  Task → Agent → PR → CI → Review → Merge, with the action it needs. ⌃ folds it to thin bars.
- A scheduled task remembers its earlier runs. A run reads the notes the last run left, which
  results you marked «Taken into work» or «Not interested», and the findings already reported, so it
  does not repeat itself. The task shows the notes, and «Clear the notes» clears them.
- «Break room» in the header has «Nails», a one-minute break game with a leaderboard.
  Play alone, against AI models, or online with colleagues from your workspace.
- Voice dictation (🎤 or ⌥D) works in the KCC and Management composers.
- A scheduled task's notification opens its details in CT. From there you can delete the
  notification or create a task from it.

### Improvements

- «Schedule» in CT shows the tasks of the selected workspace, plus reminders and tasks without a
  project.
- In «New task», the branch type is picked at the start of the «Branch» field.
- When an MCP server adds or removes its tools, the agent's log shows one row of server pills
  instead of a long list of tool names.
- «Tester» runs faster. It uses a fast model by default, and you can pick the model and
  effort per project on its page.
- Management can work on one answer for up to an hour. Before, it stopped after 4 minutes.
- «Notification center» tries again on its own when it cannot reach the cloud.

### Fixes

- «Run» no longer spins forever when a git fetch hangs, for example after the computer
  slept.
- A file link in an agent's log opens the file. Before, it left the window on the start-up
  screen.
- Dictation no longer sends «Music», or a click, as a message when you said nothing.

## 1.4.0 — 2026-11-17

### New

- The avatar window (⌘K) is now «CT», the central terminal. KCC, «Research» and Management
  are tall strips in it: click one to switch. Switching keeps your drafts and scroll
  position, and a strip pulses while its assistant answers out of sight.
- «Research» replaces the «Chat» page and lives in «CT». It is an agent that reads your
  projects and the web but does not change code. «Continue as an agent» turns a research into a
  task or a deep analysis in one of your projects. Old chats are archived.
- «Notification center» has a new «Updates» tab with the notes of every Kermanych version. Click
  a version to read all its notes.
- «AI team → MCP servers» is redesigned. Servers are grouped by whether agents can use them,
  and each problem comes with a button that fixes it. «Add server» opens a catalog of 15
  popular servers, such as Playwright, GitHub, Linear, Sentry and Supabase.

### Fixes

- When a project's folder is missing on this computer, the app now says so and asks you to bind
  the folder again. Before, it asked you to install omp.
- The Plane token link in «Integrations» opens Plane's token page instead of a project.

## 1.3.1 — 2026-11-15

### New

- KCC answers faster. KCC and Management show the answer while it is being written, and
  Management shows what it is looking at. Stop an answer with «■» in place of the send button,
  or with Esc.
- While the app starts and while you sign in, the word KERMANYCH gathers from pixels, with a
  random engineer's quote under it.

### Improvements

- The app checks for a new version every hour instead of every 4 hours, so updates reach you
  sooner.

### Fixes

- Pressing 🎤 no longer freezes the window.
- In a new session, a Next.js app in the live preview picks up the agent's edits again. You no
  longer have to reload or restart the preview.
- Web pages open in your browser can no longer read your agents' sessions from the app's local
  service.

## 1.3.0 — 2026-11-15

### New

- Text you have not sent yet stays where you typed it: in an agent's chat, a task form, an
  issue comment. It survives switching to another agent, closing the form and restarting the
  app, and is cleared when you send or save. Agents, cards and chats with unsent text show ✎.
- Voice dictation runs on your computer instead of OpenAI. It is free and needs no OpenAI key.
  Download the speech model once in Settings → «Voice». It works in «Synergy», in task forms,
  and in «Agents» and «Chat».
- In «Agents» and «Chat», the 🎤 ▾ menu picks dictation or a Live conversation. You can now
  interrupt a Live conversation by speaking.
- «AI team → MCP servers» shows the project's MCP servers. You can add, edit, delete and
  test them there, and fill in the values they need. Secrets go to the project's `.env`.
- «Send feedback» sends a bug report or an idea, with screenshots, to the maintainers. Open
  it from the icon in the header or from Settings → «General».

### Fixes

- Half-typed text no longer moves to the next agent, or to the next Jira issue's comment.
- Long notifications stay compact. «Pull» now shows a one-line result instead of git's full
  output.
- Creating a task from a finding, a document or «Synergy» no longer shows empty project and
  assignee lists after the app started without a network.

## 1.2.0 — 2026-11-05

- First public release: a signed and notarized macOS app (Apple Silicon) and a Linux AppImage.
- The app updates itself. It downloads a new version in the background, installs it when you
  quit, and shows what is new in it.
- Agents and terminals find `omp`, `claude` and `git` also when you open the app from Finder,
  the Dock or the application menu.
