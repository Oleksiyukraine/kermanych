// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';
import type { DecisionQuestion, ServerEvent, Session } from '@kermanych/core';

// «Анкета рішень» (docs/specs/2026-12-02-decision-questionnaire.md): the form's answers as the
// operator edits them, and what «Надіслати» sends.

let reduce: ((e: ServerEvent) => void) | undefined;
const saveDecisionDraft = vi.hoisted(() => vi.fn((_id: string, _requestId: string, _answers: unknown) => Promise.resolve({ saved: true })));
vi.mock('../src/lib/api', () => ({ api: { models: () => Promise.resolve([]), saveDecisionDraft } }));
vi.mock('../src/lib/socket', () => ({
  connectSocket: (fn: (e: ServerEvent) => void) => {
    reduce = fn;
    return {};
  },
}));
vi.mock('../src/boot/i18n', () => ({ globalTr: { t: (k: string) => k } }));

import { decisionKey, isSendShortcut } from '../src/lib/decision-form';
import { useDecisionDrafts } from '../src/stores/decision-drafts';
import { useOrchestrator } from '../src/stores/orchestrator';

const questions: DecisionQuestion[] = [
  { id: 'store', header: 'Сховище', question: 'Де?', recommended: 1, options: [{ label: 'Диск', description: 'd' }, { label: 'Пам’ять', description: 'm' }] },
  { id: 'scope', header: 'Обсяг', question: 'Що?', recommended: 0, options: [{ label: 'UI', description: 'u' }, { label: 'API', description: 'a' }] },
];
const req = { type: 'extension_ui_request' as const, id: 'q1', method: 'questionnaire', questions };

function session(patch: Partial<Session> = {}): Session {
  return {
    id: 's1', projectId: 'p1', name: 'Агент', task: 't', worktreePath: '/w', branch: 'b', worktree: true,
    kind: 'agent', status: 'waiting_input', createdAt: '', lastActivityAt: '',
    ...patch,
  } as Session;
}

describe('the questionnaire form', () => {
  beforeEach(() => setActivePinia(createPinia()));

  it('opens on the agent\'s recommendations and sends them as they are', () => {
    const drafts = useDecisionDrafts();
    expect(drafts.answers(req)).toEqual([{ option: 1 }, { option: 0 }]);
    expect(drafts.response(req)).toEqual({ type: 'extension_ui_response', id: 'q1', decisions: [{ option: 1 }, { option: 0 }] });
  });

  it('keeps a comment with the chosen option, also when the pick changes', () => {
    const drafts = useDecisionDrafts();
    drafts.write(req, 0, '  але без міграції ');
    expect(drafts.answers(req)[0]).toEqual({ option: 1, text: '  але без міграції ' });
    drafts.pick(req, 0, 0);
    expect(drafts.response(req).decisions).toEqual([{ option: 0, text: 'але без міграції' }, { option: 0 }]);
  });

  it('answers «Свій варіант» with the field\'s text alone, and an empty one is not an answer', () => {
    const drafts = useDecisionDrafts();
    drafts.pick(req, 1, undefined);
    expect(drafts.response(req).decisions[1]).toEqual({ text: '' });
    drafts.write(req, 1, 'обидва, але по черзі');
    expect(drafts.response(req).decisions[1]).toEqual({ text: 'обидва, але по черзі' });
    // Back to an option: the text becomes its comment.
    drafts.pick(req, 1, 1);
    expect(drafts.response(req).decisions[1]).toEqual({ option: 1, text: 'обидва, але по черзі' });
  });

  it('forgets a draft once its request is no longer pending', async () => {
    const orchestrator = useOrchestrator();
    orchestrator.connect();
    reduce!({ type: 'session_update', session: session({ pendingUiRequest: req }) });
    const drafts = useDecisionDrafts();
    drafts.pick(req, 0, 0);
    reduce!({ type: 'session_update', session: session({ status: 'thinking' }) });
    await nextTick();
    expect(drafts.answers(req)).toEqual([{ option: 1 }, { option: 0 }]);
  });

  // docs/specs/2026-12-16-persist-decision-questionnaire.md: the draft lives on the api too, so a
  // reloaded window and a restart open the form as it was left.
  it('opens on the draft the api kept, and hands the api the edits once they rest', async () => {
    vi.useFakeTimers();
    try {
      const orchestrator = useOrchestrator();
      orchestrator.connect();
      reduce!({ type: 'session_update', session: session({ pendingUiRequest: { ...req, draft: [{ option: 0, text: 'без міграції' }, { text: '' }] } }) });
      const drafts = useDecisionDrafts();
      expect(drafts.answers(req)).toEqual([{ option: 0, text: 'без міграції' }, { text: '' }]);

      saveDecisionDraft.mockClear();
      drafts.write(req, 1, 'о');
      drafts.write(req, 1, 'обидва');
      expect(saveDecisionDraft).not.toHaveBeenCalled();
      await vi.runAllTimersAsync();
      expect(saveDecisionDraft.mock.calls).toEqual([['s1', 'q1', [{ option: 0, text: 'без міграції' }, { text: 'обидва' }]]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('opens on the recommendations when the kept draft does not fit the questions', () => {
    const orchestrator = useOrchestrator();
    orchestrator.connect();
    reduce!({ type: 'session_update', session: session({ pendingUiRequest: { ...req, draft: [{ option: 7 }, { option: 0 }] } }) });
    expect(useDecisionDrafts().answers(req)).toEqual([{ option: 1 }, { option: 0 }]);
  });

  // docs/specs/2026-12-05-decision-form-layout.md, decision 12: where the operator is in the form.
  it('opens on the first question and remembers the open one and the ones opened', () => {
    const drafts = useDecisionDrafts();
    expect(drafts.place(req)).toEqual({ open: 0, seen: [0] });
    drafts.open(req, 1);
    drafts.open(req, 0);
    drafts.open(req, 1);
    expect(drafts.place(req)).toEqual({ open: 1, seen: [0, 1] });
  });

  it('forgets the place with the draft: the next form starts on its first question', async () => {
    const orchestrator = useOrchestrator();
    orchestrator.connect();
    reduce!({ type: 'session_update', session: session({ pendingUiRequest: req }) });
    const drafts = useDecisionDrafts();
    drafts.open(req, 1);
    reduce!({ type: 'session_update', session: session({ status: 'thinking' }) });
    await nextTick();
    expect(drafts.place(req)).toEqual({ open: 0, seen: [0] });
  });

  it('sends on ⌘Enter and Ctrl+Enter only', () => {
    const key = (k: Partial<KeyboardEvent>) => ({ key: 'Enter', metaKey: false, ctrlKey: false, isComposing: false, ...k });
    expect(isSendShortcut(key({ metaKey: true }))).toBe(true);
    expect(isSendShortcut(key({ ctrlKey: true }))).toBe(true);
    expect(isSendShortcut(key({}))).toBe(false);
    expect(isSendShortcut(key({ metaKey: true, isComposing: true }))).toBe(false);
    expect(isSendShortcut(key({ key: 'a', metaKey: true }))).toBe(false);
  });

  // Decision 8: the keys once the focus is inside the form.
  describe('keys', () => {
    const key = (k: string, mods: Partial<KeyboardEvent> = {}) => ({
      key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, ...mods,
    });

    it('picks an option by its digit, «Свій варіант» by the next one, and nothing past it', () => {
      expect(decisionKey(key('1'), 'other', 3)).toEqual({ pick: 0 });
      expect(decisionKey(key('3'), 'control', 3)).toEqual({ pick: 2 });
      expect(decisionKey(key('4'), 'other', 3)).toBe('own');
      expect(decisionKey(key('5'), 'other', 3)).toBeUndefined();
      expect(decisionKey(key('0'), 'other', 3)).toBeUndefined();
    });

    it('leaves digits to the text field, and Shift+Enter there breaks the line', () => {
      expect(decisionKey(key('2'), 'field', 3)).toBeUndefined();
      expect(decisionKey(key('Enter', { shiftKey: true }), 'field', 3)).toBeUndefined();
      expect(decisionKey(key('Enter'), 'field', 3)).toBe('next');
    });

    it('goes on with Enter, except on a button or a link, which take it themselves', () => {
      expect(decisionKey(key('Enter'), 'other', 2)).toBe('next');
      expect(decisionKey(key('Enter'), 'control', 2)).toBeUndefined();
    });

    it('sends on ⌘Enter from anywhere, a button and the field included', () => {
      expect(decisionKey(key('Enter', { metaKey: true }), 'control', 2)).toBe('send');
      expect(decisionKey(key('Enter', { ctrlKey: true }), 'field', 2)).toBe('send');
    });

    it('ignores a digit typed with a modifier or while an IME composes', () => {
      expect(decisionKey(key('1', { metaKey: true }), 'other', 2)).toBeUndefined();
      expect(decisionKey(key('1', { altKey: true }), 'other', 2)).toBeUndefined();
      expect(decisionKey(key('Enter', { isComposing: true }), 'other', 2)).toBeUndefined();
    });
  });
});
