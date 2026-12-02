// The «Анкета рішень» form as it stands on screen, per request id
// (docs/specs/2026-12-02-decision-questionnaire.md). Held here rather than in the form so the voice
// conversation's «надсилай» sends exactly what the operator sees (decision 9). An untouched form
// keeps no entry: it reads as every question on its recommendation (`decisionDefaults`). A draft
// is forgotten once no session waits on its request any more.
import { defineStore } from 'pinia';
import { ref, watch } from 'vue';
import { decisionDefaults, decisionWithOption, decisionWithText, type DecisionAnswer, type DecisionQuestion } from '@kermanych/core';
import { decisionResponse } from '../lib/decision-form';
import { useOrchestrator } from './orchestrator';

type Questionnaire = { id: string; questions: readonly DecisionQuestion[] };

export const useDecisionDrafts = defineStore('decision-drafts', () => {
  const orchestrator = useOrchestrator();
  const drafts = ref<Record<string, DecisionAnswer[]>>({});

  function answers(req: Questionnaire): DecisionAnswer[] {
    return drafts.value[req.id] ?? decisionDefaults(req.questions);
  }

  function update(req: Questionnaire, index: number, change: (a: DecisionAnswer) => DecisionAnswer): void {
    const next = [...answers(req)];
    next[index] = change(next[index]!);
    drafts.value[req.id] = next;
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

  // Only a request that stops being pending is forgotten: a form shown off any session (the kit
  // gallery) keeps its draft.
  watch(
    () => orchestrator.sessions.map((s) => s.pendingUiRequest?.id ?? '').join('\n'),
    (ids, before) => {
      const pending = new Set(ids.split('\n'));
      for (const id of before.split('\n')) if (!pending.has(id)) delete drafts.value[id];
    },
  );

  return { answers, pick, write, response };
});
