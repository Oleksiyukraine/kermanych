// PROTOTYPE, dev only: docs/design/2026-12-02-testing. Deleted after implementation.
// Realistic data for the «Тестування» page states; nothing here calls a backend.

export type ProtoVerdict = 'passed' | 'failed' | 'blocked' | 'skipped' | 'running' | 'pending';

export type ProtoStep =
  | { kind: 'action'; n: string; text: string; expected: string; verdict?: ProtoVerdict; note?: string; shot?: boolean; blockedBy?: string }
  | { kind: 'group'; n: string; title: string; verdict?: ProtoVerdict; children: ProtoStep[] };

export type ProtoScenario = {
  id: string;
  title: string;
  steps: number;
  refs: number;
  last?: { verdict: 'passed' | 'failed' | 'running' | 'queued'; when: string; target: string; who: string };
};

export const scenarios: ProtoScenario[] = [
  { id: 'login', title: 'Залогінитись', steps: 3, refs: 0, last: { verdict: 'passed', when: '12 хв тому', target: 'dev', who: 'Олексій' } },
  { id: 'product', title: 'Товар: створити, активувати, деактивувати', steps: 6, refs: 1, last: { verdict: 'failed', when: '5 хв тому', target: 'dev', who: 'Олексій' } },
  { id: 'order', title: 'Замовлення: оформити з кошика', steps: 7, refs: 1, last: { verdict: 'passed', when: 'вчора', target: 'feature/cart-v2', who: 'Марія' } },
  { id: 'profile', title: 'Профіль: змінити аватар', steps: 4, refs: 1 },
];

export const scenarioText =
  'Залогінитись як адмін → відкрити «Товари» → створити товар з ціною 199 → активувати його і перевірити, що він є на вітрині → деактивувати → перевірити, що зник з вітрини.';

// The scenario «Товар» as saved (editor and read view).
export const productSteps: ProtoStep[] = [
  {
    kind: 'group',
    n: '1',
    title: 'Залогінитись',
    children: [
      { kind: 'action', n: '1.1', text: 'Відкрити сторінку /login', expected: 'Форма входу з полями «Email» і «Пароль»' },
      { kind: 'action', n: '1.2', text: 'Увійти як «Адмін»', expected: 'Відкрився дашборд, у шапці — імʼя користувача' },
      { kind: 'action', n: '1.3', text: 'Перевірити, що є пункт меню «Товари»', expected: 'Пункт видно в бічному меню' },
    ],
  },
  { kind: 'action', n: '2', text: 'Відкрити «Товари» → «Новий товар»', expected: 'Порожня форма товару' },
  { kind: 'action', n: '3', text: 'Створити товар з ціною 199 ₴', expected: 'Товар зʼявився в списку зі статусом «Чернетка»' },
  { kind: 'action', n: '4', text: 'Активувати товар', expected: 'Статус «Активний», товар є на вітрині' },
  { kind: 'action', n: '5', text: 'Деактивувати товар', expected: 'Статус «Неактивний», товар зник з вітрини' },
];

export const productCleanup: ProtoStep[] = [{ kind: 'action', n: '6', text: 'Видалити створений товар', expected: 'Товару немає в списку' }];

// A live run, mid-way.
export const runningSteps: ProtoStep[] = [
  {
    kind: 'group',
    n: '1',
    title: 'Залогінитись',
    verdict: 'passed',
    children: [
      { kind: 'action', n: '1.1', text: 'Відкрити сторінку /login', expected: '', verdict: 'passed', note: 'Форма є.' },
      { kind: 'action', n: '1.2', text: 'Увійти як «Адмін»', expected: '', verdict: 'passed', note: 'Дашборд відкрито за 1,2 с.' },
      { kind: 'action', n: '1.3', text: 'Перевірити, що є пункт меню «Товари»', expected: '', verdict: 'passed', note: 'Є.' },
    ],
  },
  { kind: 'action', n: '2', text: 'Відкрити «Товари» → «Новий товар»', expected: '', verdict: 'passed', note: 'Форма порожня.' },
  { kind: 'action', n: '3', text: 'Створити товар з ціною 199 ₴', expected: '', verdict: 'running' },
  { kind: 'action', n: '4', text: 'Активувати товар', expected: '', verdict: 'pending' },
  { kind: 'action', n: '5', text: 'Деактивувати товар', expected: '', verdict: 'pending' },
];
export const runningCleanup: ProtoStep[] = [{ kind: 'action', n: '6', text: 'Видалити створений товар', expected: '', verdict: 'pending' }];

// A finished, failed run.
export const doneSteps: ProtoStep[] = [
  {
    kind: 'group',
    n: '1',
    title: 'Залогінитись',
    verdict: 'passed',
    children: [
      { kind: 'action', n: '1.1', text: 'Відкрити сторінку /login', expected: '', verdict: 'passed', note: 'Форма є.' },
      { kind: 'action', n: '1.2', text: 'Увійти як «Адмін»', expected: '', verdict: 'passed', note: 'Дашборд відкрито.' },
      { kind: 'action', n: '1.3', text: 'Перевірити, що є пункт меню «Товари»', expected: '', verdict: 'passed', note: 'Є.' },
    ],
  },
  { kind: 'action', n: '2', text: 'Відкрити «Товари» → «Новий товар»', expected: '', verdict: 'passed', note: 'Форма порожня.' },
  {
    kind: 'action',
    n: '3',
    text: 'Створити товар з ціною 199 ₴',
    expected: 'Товар зʼявився в списку зі статусом «Чернетка»',
    verdict: 'passed',
    note: 'Створено «[kermanych-test] Товар 2026-12-02 14:03».',
  },
  {
    kind: 'action',
    n: '4',
    text: 'Активувати товар',
    expected: 'Статус «Активний», товар є на вітрині',
    verdict: 'failed',
    note: 'Після «Активувати» статус став «Активний», але на вітрині /shop товару немає навіть після перезавантаження. У консолі: 500 від GET /api/storefront/products.',
    shot: true,
  },
  { kind: 'action', n: '5', text: 'Деактивувати товар', expected: '', verdict: 'passed', note: 'Статус «Неактивний».' },
];
export const doneCleanup: ProtoStep[] = [{ kind: 'action', n: '6', text: 'Видалити створений товар', expected: '', verdict: 'passed', note: 'Видалено.' }];

export const problems = [
  { id: 'p1', title: 'Повільне завантаження «Товари»', details: 'Список із 40 товарів відкривається 6–7 с; запит GET /api/products займає 5,8 с.', shot: false },
  { id: 'p2', title: 'Обрізана назва в картці товару', details: 'Довга назва виходить за межі картки на ширині 1280.', shot: true, filed: 'ACME-412' },
];

export const runs = [
  { id: 'r5', verdict: 'failed', when: 'сьогодні, 14:03', target: 'гілка dev', commit: 'a41c9e2', who: 'Олексій', counts: '5 ✓ · 1 ✗', problems: 2, duration: '3 хв 40 с' },
  { id: 'r4', verdict: 'passed', when: 'сьогодні, 11:20', target: 'сесія «Кошик v2»', commit: '9b03d11', who: 'Олексій', counts: '6 ✓', problems: 0, duration: '3 хв 12 с' },
  { id: 'r3', verdict: 'stopped', when: 'вчора, 18:44', target: 'гілка dev', commit: 'e7f2a90', who: 'Марія', counts: '2 ✓ · 4 не виконано', problems: 0, duration: '1 хв 02 с' },
  { id: 'r2', verdict: 'error', when: 'вчора, 10:05', target: 'гілка feature/cart-v2', commit: '', who: 'Марія', counts: 'превʼю не запустилось', problems: 0, duration: '—' },
  { id: 'r1', verdict: 'passed', when: '28 лист., 16:30', target: 'гілка dev', commit: '51aa0c7', who: 'Олексій', counts: '6 ✓', problems: 0, duration: '4 хв 01 с' },
] as const;

export const log = [
  { who: 'agent', text: 'Превʼю запущено. Відкриваю /login.' },
  { who: 'tool', text: 'browser_type_credential · «Адмін» · password' },
  { who: 'tool', text: 'report_step_result · 1.2 · passed' },
  { who: 'tool', text: 'browser_click · «Новий товар»' },
  { who: 'agent', text: 'Заповнюю форму товару: назва «[kermanych-test] Товар 2026-12-02 14:03», ціна 199.' },
] as const;
