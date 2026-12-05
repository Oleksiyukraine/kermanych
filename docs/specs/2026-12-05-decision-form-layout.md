# «Анкета рішень»: a list of decisions with one question open

- **Date:** 2026-12-05
- **Branch:** `feature/improve-batch-questions-layout`
- **Origin:** a «Глибокий аналіз» card: «Нова фіча, віддавати список всіх питань одразу. Задумка
  хороша. Але реалізація погана. Секції з питаннями дуже великі (+ багато тексту), важко все це
  читати і одразу відповідати — дуже велике когнітивне навантаження. Але я все ж таки думаю, що це
  проблема не в змісті, а в формі.»
- **Builds on:** `docs/specs/2026-12-02-decision-questionnaire.md` (its decisions 4–6 and 10
  describe the form this document replaces), `2026-12-02-decision-questionnaire-switch.md`.
- **How it was decided:** the interview stopped after the first form. The operator asked for the
  agent's own view, then delegated the decisions («зроби цю задачу сам … питай тільки коли є щось
  реально критичне»). Nothing below needed a question: every decision is a change of the form on
  this branch and can be undone.

## Goal

An agent's independent questions still arrive together and are still answered in one go. The form
must stop being a wall: the operator sees what is asked and what the agent recommends at a
glance, reads one question at a time, and never has to hunt for where the form starts.

## Context (measured)

**The forms agents send.** Journals `~/.omp/agent/sessions/*/*.jsonl` since the feature shipped
(2026-12-02): 42 valid `ask_decisions` calls, 113 questions.

- Questions per form: 1 — 18 forms, 2 — 5, 3 — 3, 4 — 6, 5 — 8, 6 — 2. Options per question: 2 —
  64, 3 — 47, 4 — 2.
- `question`: median 256 characters, p90 465, max 1300. An option's `description`: median 141,
  p90 243. `header`: median 23. None of the 113 questions holds a line break or a list.
- 57 of 113 questions and 86 of 277 descriptions hold `` `code` `` in backticks.
- 194 of 277 labels start with the agent's own number («1 · Тут лише крок 1»): the operator's
  library copy of `deep-analysis` tells agents to number options.
- Answers (the tool results): of 68 answered questions 55 kept the recommendation, 9 took another
  option, 4 were an own answer; 3 carried a comment. 7 of 44 calls were closed by a composer
  message instead.

**The form today** (`apps/ui/src/components/kit/KDecisionForm.vue`), measured in the live preview
with the six-question form from the operator's screenshot put on a session of «Агенти» at a
1280×800 window:

- The log is 643×439 px. The form is **2916 px** tall, 6.6 heights of the log.
- **It opens on its last line.** The log follows its end (`KPanel.vue`: a `MutationObserver` calls
  `scrollToBottom` while `stick`), so the operator first sees the last question's options and
  «Надіслати»; the form's first line is 2494 px above
  (`docs/design/2026-12-05-decision-form-layout/screens/before-arrival@1280.png`).
- Every question is fully open at once. A replica of the form's CSS over the 24 multi-question
  forms of the journals gives, at a 643 px log, a height of 1652 / 2175 / 2748 px (median / p90 /
  max); at 1100 px (the width of the operator's screenshot) 1493 / 1877 / 2252 px.
- The hierarchy is upside down: `header` is 10.5 px muted mono, the `question` paragraph is the
  largest and brightest text of the form, the options are smaller and muted. At 1100 px a line of
  that paragraph runs to about 140 characters.
- Backticks are printed as they are (`{{ q.question }}`), while the log renders the same agent's
  prose as Markdown.
- A «Свій варіант» row and an always-open two-line field stand under every question; they were
  used in 7 of 68 answers.
- «Пульт» (`apps/remote/src/components/QuestionForm.vue`) stacks the same questions inside a box
  of `55dvh`.

## Decisions

1. **The content and the tool's contract stay; the form changes.** `ask_decisions`' arguments and
   limits, the `/answer` payload, the result the agent reads, the api and the voice bridge are
   untouched.
   *Rejected:* a separate `context` field with length limits on `question`, `context` and
   `description` (the first proposal of this analysis). `header` already names the decision and can
   title the question; a new field reaches the validation, «Пульт», the voice and every running
   child that holds the old schema; and a length limit answers with a tool error to cut text the
   operator calls fine.
2. **A list of decisions and one open question.** The form lists its questions, one row each: the
   number, the `header` and the chosen option's label. One question is open at a time: its header
   as a title, the question text, the options. The list is the whole form at a glance («список
   всіх питань одразу»), the open question is the one thing to read. A form of one question (18 of
   42) shows the question alone.
   *Rejected:*
   - everything open but denser (the text clamped to two lines, options side by side): 1954 px for
     the sample at 780 px, still three screens;
   - an accordion (the open question between its neighbours' rows): the rows after it leave the
     screen, the list is never seen whole, and the place to read moves down a row with every step;
   - a stepper under a row of header chips: at 640 px six chips wrap into three lines and show no
     answers;
   - the list alone on arrival, nothing open: every reason is behind a click, and beside a wide
     list the question pane would open empty.
3. **One markup, two arrangements by the form's own width** (a container query, as `KStatusLine`
   and `KBrowserPane` do): from 860 px the list stands left (230–300 px) and the question right;
   narrower, the list stands above the question; under 460 px a row puts the answer on a second
   line. No script knows which arrangement is on.
   Prototype over the same 24 multi-question forms, the tallest question of each open: 673 / 792 /
   850 px at 643 px and 495 / 556 / 623 px at 1100 px.
4. **What a row tells.** The number's circle is hollow for a question not opened yet, filled for
   an opened one, accent for the open one. The answer is muted with «рек.» while it is the
   agent's recommendation; a changed pick reads in the text colour with «змінено», an own answer
   shows its text with «свій», a comment adds «коментар». So the operator's own edits stand out
   of six rows of recommendations.
5. **The open question reads like the agent's prose in the log.** Title 15 px semibold; the
   `question` rendered as Markdown; each option with its number in a key badge in place of the
   radio dot (the native radio stays for the keyboard and for assistive technology), the label
   semibold, «рекомендовано», the description as inline Markdown; the text column is at most
   720 px wide.
   The form has its own `markdown-it` instance: raw HTML off, images off, and only explicit
   `http(s)` links become links.
   *Rejected:* plain text with code spans only — the pricing links `deep-analysis` asks options to
   carry stay unclickable; the log's renderer as it is — it turns `deploy.sh` and
   `tracking-plan.md` into `http://` links (of the 16 texts of the journals' forms where it finds
   a link, 8 hold nothing but such file names), and a relative link needs the log's file handling
   or it navigates the app.
   «Пульт» keeps plain text: the phone renders nothing an agent writes through `v-html`
   (`apps/remote/src/lib/text.ts`).
6. **«Свій варіант» and the comment take one line.** After the options: the last radio «Свій
   варіант» as a borderless row, and «+ коментар» on the same line. The text field appears when
   «Свій варіант» is chosen, when «+ коментар» is pressed, or while it holds text. What the text
   means is unchanged (decision 5 of the first document): a comment on the chosen option, or the
   whole answer under «Свій варіант».
   *Rejected:* one control with a «замість варіантів» switch — a second control for the same two
   meanings.
7. **One action bar, always in reach.** The form's last line sticks to the bottom of the log
   while the form is in view. Left: «Переглянуто 2 з 6 · решта піде з рекомендацією», or the
   warning that a «Свій варіант» has no text and in which question. Right: «Далі» (absent on the
   last question) and «Надіслати». «Надіслати» still sends the form as it stands, so on an
   untouched form it accepts every recommendation in one click (decision 6 of the first document).
   *Rejected:* «Далі» inside the question — under a long question it is below the fold; a «Назад»
   button — the rows go anywhere.
8. **Keyboard, once the focus is inside the form.** <kbd>1</kbd>–<kbd>4</kbd> pick an option, the
   next digit picks «Свій варіант» and puts the caret in its field; <kbd>Enter</kbd> opens the
   next question and, on the last one, moves the focus to «Надіслати»; in the field
   <kbd>Enter</kbd> goes on too and <kbd>Shift+Enter</kbd> breaks the line, as in the composer;
   <kbd>⌘Enter</kbd> / <kbd>Ctrl+Enter</kbd> sends, as before. Opening a question puts the focus
   on its chosen option.
   The form does **not** take the focus when it appears.
   *Rejected:* focus on arrival — 7 of 44 forms were answered with a composer message, and the
   first keys of such a message would land in the form; moving on by itself after a pick — it
   leaves no moment for a comment.
9. **The log shows a form from its first line.** When a form appears (or the operator opens a
   session whose form waits) the log puts the form's first line at the top of the view, which is
   the log's end whenever the form fits. While a form waits the log does not pull itself to the
   end on its own; opening a question brings that question's first line into view.
   *Rejected:* following the end as now — a form taller than the log opens on its last line.
10. **«Пульт» gets the same structure,** stacked: the rows, one open question, the same single
    line for «Свій варіант» and the comment, the action bar stuck to the bottom of its box.
11. **The tool's description says how the form shows the fields,** and nothing about how much to
    write: the form numbers the options itself, so labels carry no number of their own (a skill's
    «number the options» is for questions asked in plain text); the header names the decision and
    stands in the list beside the chosen label; `question` and `description` are shown as
    Markdown with their line breaks.
    *Rejected:* stripping a leading «1 ·» from labels in the form — it hides the two instructions
    disagreeing instead of settling them.
12. **Where the form stands in the draft.** Which question is open and which were opened live
    beside the answers in `stores/decision-drafts.ts`, per request, and are forgotten with them:
    leaving a session and coming back returns to the same question.
13. **The voice conversation is unchanged**: it reads each header, question and recommendation,
    and «надсилай» sends the draft.

## Changes

- **core** `decision-questionnaire.ts`: `decisionSummary(question, answer)` (how a row reads) and
  `decisionInvalidIndex(questions, answers)` (the first question that cannot be sent), shared by
  the desktop form and «Пульт». `decision-tool.ts`: the description and the `header` / `label` /
  `question` field notes of decision 11.
- **ui**
  - `KDecisionForm.vue`: the list, the open question, the action bar, the keyboard.
  - `stores/decision-drafts.ts`: the open question and the opened ones per request.
  - `lib/decision-form.ts`: what a key does in the form.
  - `lib/markdown.ts`: the form's renderer (decision 5).
  - `KPanel.vue`: decision 9.
  - `i18n/{uk,en}`: the form's strings; the «Kit» gallery's sample becomes a long form.
- **remote** `QuestionForm.vue`, `lib/i18n.ts`: decision 10.
- **docs** `kermanych/README.md`: the «Анкета рішень» paragraph.

## Documentation impact

`kermanych/README.md`, «Анкета рішень»: how the form looks and is answered (the list, one open
question, the keys, «Далі»).
