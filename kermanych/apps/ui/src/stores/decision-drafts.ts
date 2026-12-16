// The «Анкета рішень» form as it stands on screen, per request id
// (docs/specs/2026-12-02-decision-questionnaire.md). Held here rather than in the form so the voice
// conversation's «надсилай» sends exactly what the operator sees (decision 9). An untouched form
// keeps no entry: it reads as every question on its recommendation (`decisionDefaults`). A draft
// is forgotten once no session waits on its request any more.
//
// The answers also go to the api (docs/specs/2026-12-16-persist-decision-questionnaire.md), a
// moment after the last change: it hands them back on the session's `pendingUiRequest.draft`, so a
// reloaded window, «Пульт» and a restart of Kermanych open the form as it was left.
//
// Beside the answers, where the operator is in the form
// (docs/specs/2026-12-05-decision-form-layout.md, decision 12): the question that is open and
// the ones opened so far. Leaving the session and coming back returns to the same question.
import { defineStore } from 'pinia';
import { ref, watch } from 'vue';
import { decisionDefaults, decisionWithOption, decisionWithText, readDecisionDraft, type DecisionAnswer, type DecisionQuestion } from '@kermanych/core';
import { api } from '../lib/api';
import { decisionResponse } from '../lib/decision-form';
import { useOrchestrator } from './orchestrator';

type Questionnaire = { id: string; questions: readonly DecisionQuestion[] };
/** `open`: the index of the open question; `seen`: the indexes opened so far, `open` among them. */
type Place = { open: number; seen: readonly number[] };

// A form opens on its first question.
const FIRST: Place = { open: 0, seen: [0] };
// How long the answers rest before they go to the api: a typed comment is one save, not one per key.
const SAVE_DELAY_MS = 500;

export const useDecisionDrafts = defineStore('decision-drafts', () => {
  const orchestrator = useOrchestrator();
  const drafts = ref<Record<string, DecisionAnswer[]>>({});
  const places = ref<Record<string, Place>>({});

  const saves = new Map<string, ReturnType<typeof setTimeout>>();

  // The session waiting on the request: none for a form shown off any session (the kit gallery).
  function sessionOf(req: Questionnaire) {
    return orchestrator.sessions.find((s) => s.pendingUiRequest?.id === req.id);
  }

  function answers(req: Questionnaire): DecisionAnswer[] {
    return drafts.value[req.id] ?? readDecisionDraft(req.questions, sessionOf(req)?.pendingUiRequest?.draft) ?? decisionDefaults(req.questions);
  }

  // Best effort, out of the operator's way: the form on screen is the draft, and a save that fails
  // only means a reload opens on the previous one.
  function save(req: Questionnaire): void {
    const session = sessionOf(req);
    if (!session) return;
    clearTimeout(saves.get(req.id));
    saves.set(
      req.id,
      setTimeout(() => {
        saves.delete(req.id);
        const draft = drafts.value[req.id];
        if (!draft) return;
        api.saveDecisionDraft(session.id, req.id, draft).catch((e: unknown) => {
          console.warn(`[decision-drafts] the form's draft was not saved: ${(e as Error).message}`);
        });
      }, SAVE_DELAY_MS),
    );
  }

  function update(req: Questionnaire, index: number, change: (a: DecisionAnswer) => DecisionAnswer): void {
    const next = [...answers(req)];
    next[index] = change(next[index]!);
    drafts.value[req.id] = next;
    save(req);
  }

  /** `option` undefined picks «Свій варіант». */
  function pick(req: Questionnaire, index: number, option: number | undefined): void {
    update(req, index, (a) => decisionWithOption(a, option));
  }

  function write(req: Questionnaire, index: number, text: string): void {
    update(req, index, (a) => decisionWithText(a, text));
  }

  function response(req: Questionnaire) {
    return decisionResponse(req.id, answers(req));
  }

  function place(req: Questionnaire): Place {
    return places.value[req.id] ?? FIRST;
  }

  function open(req: Questionnaire, index: number): void {
    const { seen } = place(req);
    places.value[req.id] = { open: index, seen: seen.includes(index) ? seen : [...seen, index] };
  }

  // Only a request that stops being pending is forgotten: a form shown off any session (the kit
  // gallery) keeps its draft.
  watch(
    () => orchestrator.sessions.map((s) => s.pendingUiRequest?.id ?? '').join('\n'),
    (ids, before) => {
      const pending = new Set(ids.split('\n'));
      for (const id of before.split('\n')) {
        if (pending.has(id)) continue;
        clearTimeout(saves.get(id));
        saves.delete(id);
        delete drafts.value[id];
        delete places.value[id];
      }
    },
  );

  return { answers, pick, write, response, place, open };
});
