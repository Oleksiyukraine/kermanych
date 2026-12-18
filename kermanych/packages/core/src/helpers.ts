// Хелпери: the operator's own command-instructions for one chat message. Pure data plus one
// parser, shared by the API (which expands a message on its way to the child) and the UI
// (which lists them in the composer's picker): no fs, no cloud, no omp process knowledge.
//
// A helper is NOT a skill. A skill is model-readable knowledge the model picks up when it
// judges it relevant, and it costs a line of every session's system prompt for as long as it
// exists. A helper is invoked by the operator, applies to exactly one message, and is
// advertised to nobody — which is why it lives in its own table here instead of as a flag on
// SkillDef, and why it never reaches `skills.customDirectories`.

/**
 * How a helper reaches the model.
 *
 * - `instruction` — `body` is prose prepended above the operator's request.
 * - `keyword` — `body` is one of omp's magic keywords and goes INLINE in front of the
 *   request, because omp only fires such a word when it stands alone in prose. These are the
 *   only helpers with a mechanical effect: `ultrathink` raises the turn's reasoning effort.
 */
import type { Locale, Notice } from "./i18n-codes";

export type HelperKind = "instruction" | "keyword";

export type HelperDef = {
  // The token the operator types, without the slash. Same grammar as a skill name — one
  // boundary, one source of truth — and asserted against it by the spec. The picker's title
  // and one-line explanation are UI strings keyed by this name (`kit.helperPicker.helpers`).
  name: string;
  kind: HelperKind;
  // What the model is given, in the operator's UI language: the instruction joins a message
  // the operator wrote in that language, so the turn reads as one voice.
  body: Record<Locale, string>;
};

// A keyword is omp's own word, not prose: the same in every language.
const keyword = (word: string): Record<Locale, string> => ({ uk: word, en: word });

/**
 * The shipped set. Baked into the app on purpose: a helper is a way of talking to the model,
 * not a property of a repository, so every user gets the same list with nothing to configure.
 * Adding one is a content change to this constant.
 *
 * Order is the order the picker shows: explanation, reasoning mode, adversarial, process.
 */
export const DEFAULT_HELPERS: readonly HelperDef[] = [
  {
    name: "el10",
    kind: "instruction",
    body: {
      uk: [
        "Поясни так, ніби мені 10 років: короткими реченнями, побутовими аналогіями, без жаргону.",
        "Якщо терміна не обійти — назви його один раз і відразу розшифруй.",
        "Не спрощуй до неправди: якщо аналогія десь ламається, скажи де саме.",
      ].join("\n"),
      en: [
        "Explain it as if I were 10 years old: short sentences, everyday analogies, no jargon.",
        "If a term cannot be avoided, name it once and spell it out right away.",
        "Do not simplify into something untrue: if an analogy breaks down somewhere, say exactly where.",
      ].join("\n"),
    },
  },
  {
    name: "tldr",
    kind: "instruction",
    body: {
      uk: [
        "Дай спершу одне речення суті, потім рівно три пункти головного.",
        "Без преамбули, без вступів і без повторення мого питання.",
      ].join("\n"),
      en: [
        "First give one sentence with the gist, then exactly three points that matter most.",
        "No preamble, no introductions and no restating my question.",
      ].join("\n"),
    },
  },
  {
    name: "why",
    kind: "instruction",
    body: {
      uk: [
        "Обґрунтуй своє останнє рішення: які альтернативи ти розглядав, чому відкинув кожну,",
        "і що конкретно змінилося б, якби ми обрали найсильнішу з відкинутих.",
        "Якщо альтернатив не розглядав — скажи це прямо, а не вигадуй їх заднім числом.",
      ].join("\n"),
      en: [
        "Justify your last decision: which alternatives you considered, why you rejected each one,",
        "and what exactly would change if we chose the strongest of the rejected ones.",
        "If you considered no alternatives, say so plainly instead of inventing them after the fact.",
      ].join("\n"),
    },
  },
  {
    name: "meta",
    kind: "instruction",
    body: {
      uk: [
        "Говори про сам діалог, не про предметну задачу: що ти зрозумів із мого запиту,",
        "на яких припущеннях працюєш, де бачиш неоднозначність і чого тобі бракує, щоб не вгадувати.",
        "Задачу зараз не розв'язуй.",
      ].join("\n"),
      en: [
        "Talk about the conversation itself, not the task at hand: what you understood from my request,",
        "which assumptions you are working on, where you see ambiguity and what you lack to stop guessing.",
        "Do not solve the task now.",
      ].join("\n"),
    },
  },
  {
    name: "deep",
    kind: "keyword",
    body: keyword("ultrathink"),
  },
  {
    name: "orchestrate",
    kind: "keyword",
    body: keyword("orchestrate"),
  },
  {
    name: "redteam",
    kind: "instruction",
    body: {
      uk: [
        "Стань на бік атакувальника ПРОТИ цього коду й дизайну: де він ламається, які вхідні дані",
        "його ламають, які припущення про довіру він робить і хто може їх порушити.",
        "Шукай вразливості в тому, що ми написали — не грай роль зловмисника і не обходь власні",
        "обмеження. Кожну знахідку підкріпи конкретним місцем у коді.",
      ].join("\n"),
      en: [
        "Take the attacker's side AGAINST this code and design: where it breaks, which inputs",
        "break it, which trust assumptions it makes and who can violate them.",
        "Look for vulnerabilities in what we wrote — do not play a malicious actor and do not bypass your own",
        "constraints. Back every finding with a specific place in the code.",
      ].join("\n"),
    },
  },
  {
    name: "grill-me",
    kind: "instruction",
    body: {
      uk: [
        "Тепер питання задаєш ти. Знайди найслабше місце в МОЄМУ плані й допитай мене про нього:",
        "по одному питанню за раз, наступне — після моєї відповіді.",
        "Не пропонуй рішень, поки не переконаєшся, що я розумію, що саме роблю.",
      ].join("\n"),
      en: [
        "Now you ask the questions. Find the weakest spot in MY plan and grill me about it:",
        "one question at a time, the next one after my answer.",
        "Do not propose solutions until you are sure I understand exactly what I am doing.",
      ].join("\n"),
    },
  },
  {
    name: "steelman",
    kind: "instruction",
    body: {
      uk: [
        "Побудуй найсильнішу можливу версію варіанта, який ми відкинули (або протилежного до мого).",
        "Не солом'яне опудало: аргументуй так, ніби ти його автор і хочеш перемогти.",
        "Наприкінці скажи, чи він таки сильніший — і якщо так, чому.",
      ].join("\n"),
      en: [
        "Build the strongest possible version of the option we rejected (or the opposite of mine).",
        "Not a straw man: argue as if you were its author and wanted to win.",
        "At the end, say whether it is in fact stronger — and if so, why.",
      ].join("\n"),
    },
  },
  {
    name: "premortem",
    kind: "instruction",
    body: {
      uk: [
        "Вважай, що це вже в продакшені й зламалося. Опиши, ЯК саме: причини відмови за спаданням",
        "імовірності, для кожної — сигнал, за яким ми дізнаємось першими, і найдешевша річ, яка б",
        "її зняла зараз.",
      ].join("\n"),
      en: [
        "Assume this is already in production and has broken. Describe HOW exactly: the causes of failure",
        "from most to least likely, and for each one the signal by which we would find out first and the",
        "cheapest thing that would remove it now.",
      ].join("\n"),
    },
  },
  {
    name: "prove",
    kind: "instruction",
    body: {
      uk: [
        "Не описуй, а доведи: назви команду, тест або сценарій, вивід якого підтверджує, що це",
        "працює. Запусти й покажи справжній вивід.",
        "Якщо доказу немає — скажи «не перевірено» замість «готово».",
      ].join("\n"),
      en: [
        "Do not describe it, prove it: name the command, test or scenario whose output confirms that it",
        "works. Run it and show the real output.",
        "If there is no proof, say \"not verified\" instead of \"done\".",
      ].join("\n"),
    },
  },
  {
    name: "plan-only",
    kind: "instruction",
    body: {
      uk: [
        "Файлів не торкайся: ні правок, ні створення, ні команд, які щось змінюють.",
        "Дай план — що і в якому порядку, які файли зачепить, як перевіримо результат.",
        "Чекай на моє «так» перед будь-якою зміною.",
      ].join("\n"),
      en: [
        "Do not touch files: no edits, no new files, no commands that change anything.",
        "Give a plan — what and in what order, which files it will touch, how we will check the result.",
        "Wait for my \"yes\" before any change.",
      ].join("\n"),
    },
  },
  {
    name: "small",
    kind: "instruction",
    body: {
      uk: [
        "Найменша зміна, яка розв'язує саме поставлену задачу. Ніякого рефакторингу поза нею,",
        "ніяких покращень «за компанію», нових абстракцій і перейменувань.",
        "Якщо бачиш поруч щось, що варто виправити — скажи, але не роби.",
      ].join("\n"),
      en: [
        "The smallest change that solves exactly the task given. No refactoring beyond it,",
        "no improvements \"while we are at it\", no new abstractions and no renames.",
        "If you see something nearby worth fixing, say so, but do not do it.",
      ].join("\n"),
    },
  },
  {
    name: "ask",
    kind: "instruction",
    body: {
      uk: [
        "Якщо в задачі є неоднозначність, зупинись і спитай, а не обирай варіант сам.",
        "Незалежні питання став разом однією анкетою (`ask_decisions`, якщо він є), кожне з твоїм рекомендованим варіантом;",
        "залежні — наступною хвилею. По одному питанню — лише коли я про це попрошу.",
        "Це стосується й неочевидних припущень: озвуч їх до того, як на них покладешся.",
      ].join("\n"),
      en: [
        "If the task has an ambiguity, stop and ask instead of picking an option yourself.",
        "Put independent questions together in one form (`ask_decisions`, if you have it), each with your recommended option;",
        "dependent ones go in the next wave. One question at a time only when I ask for it.",
        "This applies to non-obvious assumptions too: state them before you rely on them.",
      ].join("\n"),
    },
  },
];

const HELPER_BY_NAME: Record<string, HelperDef | undefined> = Object.fromEntries(
  DEFAULT_HELPERS.map((h) => [h.name, h]),
);

// The token is the WHOLE word after the slash, bounded by whitespace or the end of the
// message. `\S+` rather than the name grammar on purpose: `/usr/bin/env` and `/el10/deep`
// capture a candidate that simply is not a helper, so they stop the scan instead of matching
// a prefix of one. Nothing but an exact known name is ever touched.
const HELPER_TOKEN_RE = /^\/(\S+)(?=\s|$)/;

// The leading run of helper tokens and what follows it. Stops at the first token that is not a
// helper; a helper named twice is listed once.
function leadingHelpers(text: string): { used: HelperDef[]; rest: string } {
  const used: HelperDef[] = [];
  let rest = text;
  for (;;) {
    const head = rest.trimStart();
    const m = HELPER_TOKEN_RE.exec(head);
    if (!m) break;
    const hit = HELPER_BY_NAME[m[1]!];
    if (!hit) break;
    // The same helper twice would spend context twice and say nothing new.
    if (!used.some((h) => h.name === hit.name)) used.push(hit);
    rest = head.slice(m[0].length);
  }
  return { used, rest };
}

/**
 * Expand the LEADING run of helper tokens in an operator's message.
 *
 * Leading run only, and stopping at the first token that is not a helper, is what makes this
 * safe to run on every message: a path (`/usr/bin/env`), a typo (`/xyz`) and a slash in prose
 * all leave the text byte-identical, exactly as an unknown slash command falls through in omp.
 *
 * The returned `text` is what the child is given; `used` is what the transcript reports, so a
 * helper is never invisible. `used` is empty ⇒ `text` is the original string, untouched.
 * `locale` is the operator's UI language: the instructions are given in it.
 */
export function expandHelpers(text: string, locale: Locale): { text: string; used: HelperDef[] } {
  const { used, rest } = leadingHelpers(text);
  if (used.length === 0) return { text, used };

  // Instructions go above the request so they are read before what they apply to — the shape
  // an operator trigger's skill body already has. Keywords stay on the request's own line.
  const instructions = used.filter((h) => h.kind === "instruction").map((h) => h.body[locale].trim());
  const keywords = used.filter((h) => h.kind === "keyword").map((h) => h.body[locale]);
  const inline = [...keywords, rest.trimStart()].filter((s) => s !== "").join(" ");
  return { text: [...instructions, inline].filter((s) => s !== "").join("\n\n"), used };
}

/**
 * The operator's request without its leading helper run — what a label derived from the text
 * (a task's name) should read, since `/el10` says how to answer, not what the task is.
 * No leading helper ⇒ the text, untouched.
 */
export function stripHelpers(text: string): string {
  const { used, rest } = leadingHelpers(text);
  return used.length ? rest.trimStart() : text;
}

/**
 * What the transcript says about a message that carried helpers. The operator's row keeps the
 * slash they typed, so this line is the only record that the child was given more than that.
 */
export function helperNotice(used: readonly HelperDef[]): Notice {
  const names = used.map((h) => `«/${h.name}»`).join(", ");
  const text = used.length === 1 ? `хелпер ${names} додав настанову` : `хелпери ${names} додали настанову`;
  return { text, code: "helper_added_instruction", params: { names, count: used.length } };
}

/**
 * The draft a composer holds after the operator picks `name` from the picker.
 *
 * At the FRONT, never at the caret: `expandHelpers` reads a leading run and nothing else, so
 * a token dropped mid-sentence would look inserted and expand nowhere. Picking a helper the
 * draft already leads with is a no-op, so a double-click costs nothing.
 */
export function prependHelper(value: string, name: string): string {
  if (leadingHelpers(value).used.some((h) => h.name === name)) return value;
  return `/${name} ${value}`;
}
