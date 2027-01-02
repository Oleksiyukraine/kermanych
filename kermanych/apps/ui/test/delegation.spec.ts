import { describe, expect, it } from 'vitest';
import { delegationTextOf, proposedDelegationText, type Delegation, type TranscriptEntry } from '@kermanych/core';
import type { Task } from '@kermanych/cloud';
import { delegationOfCall, delegationsOrder, delegationSeed, filedCard, pullLabel } from '../src/lib/delegation';
import { launchErrorText } from '../src/lib/launch-error';
import { quickTaskInsert } from '../src/lib/task-editor';

// docs/specs/2026-12-24-agent-task-delegation.md

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const delegation = (n: number, over: Partial<Delegation> = {}): Delegation => ({
  id: id(n), sessionId: 'a', status: 'proposed', title: `Task ${n}`, text: 'Do it.', projectIds: ['be', 'fe'], findingIds: [], createdAt: '', updatedAt: '', ...over,
});
type ToolEntry = Extract<TranscriptEntry, { kind: 'tool' }>;
const call = (result?: string): ToolEntry => ({
  kind: 'tool', id: 'x', at: 0, tool: 'delegate_task', status: 'ok', ...(result ? { detail: { lines: [{ t: 'ctx', text: result }], totalLines: 1 } } : {}),
});

describe('the card of a call', () => {
  it('is the delegation its result names, whatever else the session proposed', () => {
    const list = [delegation(1), delegation(2), delegation(3)];
    expect(delegationOfCall(call(proposedDelegationText(id(2))), list)?.title).toBe('Task 2');
    expect(delegationOfCall(call(proposedDelegationText(id(9))), list)).toBeUndefined();
    expect(delegationOfCall(call(), list)).toBeUndefined();
  });
});

describe('the tab', () => {
  it('lists what waits for a decision first, each part newest first', () => {
    const list = [delegation(1), delegation(2, { status: 'merged' }), delegation(3), delegation(4, { status: 'running' }), delegation(5, { status: 'rejected' })];
    expect(delegationsOrder(list).map((d) => d.title)).toEqual(['Task 3', 'Task 1', 'Task 5', 'Task 4', 'Task 2']);
  });
});

describe('launching', () => {
  const origin = { project: 'BE', branch: 'feature/audit', session: 'Audit' };
  const project = { defaultModel: 'opus-5', defaultEffort: 'high' as const };

  it('files a card of mine on the model picked, not on the project’s default', () => {
    const insert = quickTaskInsert('delegation', delegationSeed(delegation(1), { model: 'sonnet-5.5', effort: 'low' }, origin), project, 'me');
    expect(insert).toMatchObject({ projectId: 'be', linkedProjectIds: ['fe'], model: 'sonnet-5.5', effort: 'low', assigneeId: 'me', worktree: true });
    expect(insert.description).toContain('session «Audit»');
  });

  it('keeps «за замовчуванням» picked on purpose', () => {
    const insert = quickTaskInsert('delegation', delegationSeed(delegation(1), { model: '', effort: '' }, origin), project, 'me');
    expect(insert).not.toHaveProperty('model');
    expect(insert).not.toHaveProperty('effort');
  });

  it('records the card as it was filed, and an unedited text reads back unchanged', () => {
    const { description } = quickTaskInsert('delegation', delegationSeed(delegation(1), { model: '', effort: '' }, origin), project, 'me');
    const card = filedCard({ id: 't', projectId: 'be', linkedProjectIds: ['fe'], title: 'Task 1', description, model: 'haiku' } as Task);
    expect(card).toMatchObject({ taskId: 't', projectIds: ['be', 'fe'], model: 'haiku' });
    expect(delegationTextOf(card.description)).toBe('Do it.');
  });

  it('words the refusals of a launch', () => {
    const t = (key: string) => key;
    expect(launchErrorText(t, new Error('project not bound'))).toBe('agents.hints.bind');
    expect(launchErrorText(t, new TypeError('Failed to fetch'))).toBe('taskEditor.launchError.unreachable');
    expect(launchErrorText(t, new Error('branch x exists'))).toBe('branch x exists');
  });
});

describe('pullLabel', () => {
  it('names a pull request as its host does', () => {
    expect(pullLabel('https://github.com/o/r/pull/359')).toBe('#359');
    expect(pullLabel('https://gitlab.com/o/r/-/merge_requests/12')).toBe('!12');
    expect(pullLabel('https://bitbucket.org/o/r/pull-requests/7')).toBe('#7');
    expect(pullLabel('https://git.example/x')).toBe('https://git.example/x');
  });
});
