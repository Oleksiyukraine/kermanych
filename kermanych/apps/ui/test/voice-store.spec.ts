// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, disposePinia, getActivePinia, setActivePinia } from 'pinia';
import { VOICE_SILENCE_HANGUP_MS, type ServerEvent, type Session, type TranscriptEntry } from '@kermanych/core';
import type { LiveEvent, VoiceConnectionHandlers } from '../src/lib/voice-connection';

// The voice conversation's bridge (docs/specs/2026-11-02-voice-conversation.md) with GPT-Live's
// data channel scripted: what the store sends to the agent, and what it tells GPT-Live to say.

const sendMessage = vi.fn();
const answerUi = vi.fn();
let reduce: ((e: ServerEvent) => void) | undefined;
vi.mock('../src/lib/api', () => ({
  api: {
    sendMessage: (...args: unknown[]) => sendMessage(...args),
    answerUi: (...args: unknown[]) => answerUi(...args),
    voiceSession: () => Promise.resolve({ id: 'live_1', sdp: 'answer' }),
    models: () => Promise.resolve([]),
    saveDecisionDraft: () => Promise.resolve({ saved: true }),
  },
}));
vi.mock('../src/lib/socket', () => ({
  connectSocket: (fn: (e: ServerEvent) => void) => {
    reduce = fn;
    return {};
  },
}));
vi.mock('../src/boot/i18n', () => ({ globalTr: { t: (k: string) => k } }));
vi.mock('../src/stores/auth', async () => {
  const { reactive } = await import('vue');
  const auth = reactive({ language: 'uk', user: { id: 'a' } });
  return { useAuth: () => auth };
});

const sent: Record<string, unknown>[] = [];
let handlers: VoiceConnectionHandlers | undefined;
const close = vi.fn();
const setOutputMuted = vi.fn();
vi.mock('../src/lib/voice-connection', () => ({
  connectVoice: async (_exchange: unknown, h: VoiceConnectionHandlers) => {
    handlers = h;
    return { send: (e: Record<string, unknown>) => sent.push(e), setMicEnabled: () => {}, micLevel: () => 0, setGate: () => {}, setOutputMuted, close };
  },
  micErrorWords: (e: unknown) => e,
}));

import { useAuth } from '../src/stores/auth';
import { useDecisionDrafts } from '../src/stores/decision-drafts';
import { useOrchestrator } from '../src/stores/orchestrator';
import { useVoice } from '../src/stores/voice';

const live = (e: LiveEvent) => handlers!.onEvent(e);
const sentOf = (type: string) => sent.filter((e) => e.type === type);

function session(patch: Partial<Session> = {}): Session {
  return {
    id: 's1', projectId: 'p1', name: 'Агент', task: 't', worktreePath: '/w', branch: 'b', worktree: true,
    kind: 'agent', status: 'done', createdAt: '', lastActivityAt: '',
    ...patch,
  } as Session;
}
// `ago`: history written before the conversation began.
const entry = (kind: 'user_text' | 'assistant_text', id: string, text: string, ago = 0): TranscriptEntry => ({ kind, id, at: Date.now() - ago, text });

async function talking() {
  const store = useOrchestrator();
  store.connect();
  reduce!({ type: 'session_update', session: session() });
  reduce!({ type: 'transcript_reset', sessionId: 's1', entries: [entry('user_text', 'u0', 'старе', 60_000), entry('assistant_text', 'a0', 'стара відповідь', 60_000)] });
  const voice = useVoice();
  await voice.start('s1');
  live({ type: 'session.started' });
  return { store, voice };
}

describe('the voice store bridges GPT-Live and the agent', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    sendMessage.mockReset().mockResolvedValue(undefined);
    answerUi.mockReset().mockResolvedValue(undefined);
    sent.length = 0;
    close.mockReset();
    setOutputMuted.mockReset();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    // A finished case's store would go on following `auth.user`.
    disposePinia(getActivePinia()!);
  });

  it('sends what the operator said as a voice message, in the mode typed text would take', async () => {
    await talking();
    live({ type: 'session.input_transcript.delta', delta: 'Додай ', start_ms: 100, end_ms: 500 });
    live({ type: 'session.delegation.created', offset_ms: 900, delegation: { id: 'del_1', target: 'client' } });
    // The phrase's last words arrive after the delegation event.
    live({ type: 'session.input_transcript.delta', delta: 'тест', start_ms: 600, end_ms: 900 });
    await vi.advanceTimersByTimeAsync(800);

    expect(sendMessage).toHaveBeenCalledWith('s1', 'Додай тест', 'follow_up', [], true);
    expect(sentOf('session.thinking.append')[0]).toMatchObject({ delegation_id: 'del_1' });
  });

  it('has GPT-Live retell the reply once the turn ends, under the delegation that started it — and never an older one', async () => {
    await talking();
    live({ type: 'session.input_transcript.delta', delta: 'що далі?', start_ms: 100, end_ms: 500 });
    live({ type: 'session.delegation.created', offset_ms: 600, delegation: { id: 'del_1', target: 'client' } });
    await vi.advanceTimersByTimeAsync(800);

    reduce!({ type: 'session_update', session: session({ status: 'thinking' }) });
    reduce!({ type: 'transcript_append', sessionId: 's1', entry: { kind: 'user_text', id: 'u1', at: Date.now(), text: 'що далі?', via: 'voice' } });
    reduce!({ type: 'transcript_append', sessionId: 's1', entry: entry('assistant_text', 'a1', 'Далі тести.') });
    reduce!({ type: 'session_update', session: session({ status: 'done' }) });

    const said = sentOf('session.commentary.append');
    expect(said).toEqual([{ type: 'session.commentary.append', delegation_id: 'del_1', content: 'Далі тести.' }]);
  });

  it('reads the agent\'s question and answers it with the option the operator named', async () => {
    await talking();
    const req = { type: 'extension_ui_request' as const, id: 'q1', method: 'select', title: 'Як робимо?', options: ['Швидко', 'Надійно'] };
    reduce!({ type: 'session_update', session: session({ status: 'waiting_input', pendingUiRequest: req }) });
    expect(sentOf('session.commentary.append').at(-1)?.content).toContain('2) Надійно');

    live({ type: 'session.input_transcript.delta', delta: 'давай другий', start_ms: 100, end_ms: 500 });
    live({ type: 'session.delegation.created', offset_ms: 600, delegation: { id: 'del_2', target: 'client' } });
    await vi.advanceTimersByTimeAsync(800);

    expect(answerUi).toHaveBeenCalledWith('s1', { type: 'extension_ui_response', id: 'q1', value: 'Надійно' });
    expect(sendMessage).not.toHaveBeenCalled();
  });

  describe('a questionnaire (docs/specs/2026-12-02-decision-questionnaire.md, decision 9)', () => {
    const req = {
      type: 'extension_ui_request' as const, id: 'q2', method: 'questionnaire',
      questions: [
        { id: 'a', header: 'Сховище', question: 'Де?', recommended: 0, options: [{ label: 'Пам’ять', description: 'm' }, { label: 'Диск', description: 'd' }] },
        { id: 'b', header: 'Обсяг', question: 'Що?', recommended: 1, options: [{ label: 'UI', description: 'u' }, { label: 'API', description: 'a' }] },
      ],
    };
    async function asked() {
      await talking();
      reduce!({ type: 'session_update', session: session({ status: 'waiting_input', pendingUiRequest: req }) });
    }
    async function say(words: string) {
      live({ type: 'session.input_transcript.delta', delta: words, start_ms: 100, end_ms: 500 });
      live({ type: 'session.delegation.created', offset_ms: 600, delegation: { id: 'del_q', target: 'client' } });
      await vi.advanceTimersByTimeAsync(800);
    }

    it('reads it, then «надсилай» sends the form as it stands on screen', async () => {
      await asked();
      expect(sentOf('session.commentary.append').at(-1)?.content).toContain('Recommended: Пам’ять');
      const drafts = useDecisionDrafts();
      drafts.pick(req, 0, 1);
      drafts.write(req, 0, 'але без міграції');
      await say('надсилай');

      expect(answerUi).toHaveBeenCalledWith('s1', {
        type: 'extension_ui_response', id: 'q2', decisions: [{ option: 1, text: 'але без міграції' }, { option: 1 }],
      });
      expect(sendMessage).not.toHaveBeenCalled();
    });

    it('sends any other phrase to the agent as a message', async () => {
      await asked();
      await say('а що означає друге питання?');

      expect(sendMessage).toHaveBeenCalledWith('s1', 'а що означає друге питання?', expect.anything(), [], true);
      expect(answerUi).not.toHaveBeenCalled();
    });
  });

  it('says the agent failed and then ends the conversation', async () => {
    const { voice } = await talking();
    reduce!({ type: 'session_update', session: session({ status: 'thinking' }) });
    reduce!({ type: 'session_update', session: session({ status: 'error', error: 'omp впав' }) });

    expect(sentOf('session.commentary.append').at(-1)?.content).toContain('omp впав');
    await vi.advanceTimersByTimeAsync(8000);
    await vi.advanceTimersByTimeAsync(3000);
    expect(voice.phase).toBe('idle');
    expect(close).toHaveBeenCalled();
  });

  it('hangs up after the silence window, but not while the agent works', async () => {
    const { voice } = await talking();
    reduce!({ type: 'session_update', session: session({ status: 'thinking' }) });
    await vi.advanceTimersByTimeAsync(VOICE_SILENCE_HANGUP_MS + 1000);
    expect(voice.phase).toBe('live');

    reduce!({ type: 'session_update', session: session({ status: 'done' }) });
    await vi.advanceTimersByTimeAsync(VOICE_SILENCE_HANGUP_MS + 1000);
    expect(sentOf('session.close')).toHaveLength(1);
  });

  it('hangs up while only the background is heard (docs/specs/2026-11-04-voice-background-noise.md)', async () => {
    await talking();
    for (let at = 0; at <= VOICE_SILENCE_HANGUP_MS; at += 30_000) {
      live({ type: 'session.input_transcript.delta', delta: 'прогноз погоди ', start_ms: at, end_ms: at + 2000 });
      await vi.advanceTimersByTimeAsync(30_000);
    }
    expect(sentOf('session.close')).toHaveLength(1);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  // Barge-in (docs/specs/2026-11-14-local-voice-dictation.md, decision 7): a long retelling goes to
  // GPT-Live one chunk at a time, so the operator can cut it off by speaking.
  // Long enough that no two paragraphs fit one COMMENTARY_CHUNK_CHARS chunk together.
  const paragraph = (word: string) => `${word} `.repeat(150).trim();
  const longReply = [paragraph('один'), paragraph('два'), paragraph('три')].join('\n\n');
  const said = () => sentOf('session.commentary.append').map((e) => e.content);
  function agentReplies(text: string) {
    reduce!({ type: 'session_update', session: session({ status: 'thinking' }) });
    reduce!({ type: 'transcript_append', sessionId: 's1', entry: { kind: 'user_text', id: 'u1', at: Date.now(), text: 'розкажи', via: 'voice' } });
    reduce!({ type: 'transcript_append', sessionId: 's1', entry: entry('assistant_text', 'a1', text) });
    reduce!({ type: 'session_update', session: session({ status: 'done' }) });
  }

  it('sends the next retelling chunk only after GPT-Live has said the previous one', async () => {
    await talking();
    agentReplies(longReply);
    expect(said()).toEqual([paragraph('один')]);

    live({ type: 'session.output_transcript.delta', delta: 'Один, ' });
    await vi.advanceTimersByTimeAsync(500);
    live({ type: 'session.output_transcript.delta', delta: 'один, ' });
    await vi.advanceTimersByTimeAsync(500);
    expect(said()).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(300);
    expect(said()).toEqual([paragraph('один'), paragraph('два')]);

    // A chunk GPT-Live never starts saying does not stall the rest.
    await vi.advanceTimersByTimeAsync(8000);
    expect(said()).toEqual([paragraph('один'), paragraph('два'), paragraph('три')]);
  });

  it('mutes GPT-Live and drops the rest of the retelling when the operator speaks over it, then unmutes', async () => {
    await talking();
    agentReplies(longReply);
    live({ type: 'session.output_transcript.delta', delta: 'Один, ' });
    await vi.advanceTimersByTimeAsync(200);

    live({ type: 'session.input_transcript.delta', delta: 'стоп, ', start_ms: 100, end_ms: 400 });
    expect(setOutputMuted.mock.calls).toEqual([[true]]);

    // Still talking: GPT-Live stays muted.
    await vi.advanceTimersByTimeAsync(500);
    live({ type: 'session.input_transcript.delta', delta: 'інше питання', start_ms: 400, end_ms: 900 });
    await vi.advanceTimersByTimeAsync(500);
    expect(setOutputMuted.mock.calls).toEqual([[true]]);

    await vi.advanceTimersByTimeAsync(400);
    expect(setOutputMuted.mock.calls).toEqual([[true], [false]]);

    await vi.advanceTimersByTimeAsync(20_000);
    expect(said()).toEqual([paragraph('один')]);
  });

  // docs/specs/2027-01-02-isolate-account-data-on-switch.md: the microphone must not go on under
  // whoever signs in next.
  it('ends with the account that started it, not with its refreshed token', async () => {
    const { voice } = await talking();
    const auth = useAuth() as unknown as { user: { id: string } | null };
    auth.user = { id: 'a' };
    expect(voice.phase).toBe('live');
    auth.user = null;
    expect(voice.phase).toBe('ending');
    expect(sentOf('session.close')).toHaveLength(1);
    live({ type: 'session.input_transcript.delta', delta: 'ще слова', start_ms: 100, end_ms: 500 });
    live({ type: 'session.delegation.created', offset_ms: 900, delegation: { id: 'del_9', target: 'client' } });
    await vi.advanceTimersByTimeAsync(3000);
    expect(voice.phase).toBe('idle');
    expect(sendMessage).not.toHaveBeenCalled();
  });
});
