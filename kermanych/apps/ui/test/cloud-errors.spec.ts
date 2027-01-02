import { describe, expect, it, vi } from 'vitest';
import { isMoveRefusal, launchFieldsRefusalText, moveRefusalText } from '../src/lib/cloud-errors';

vi.mock('../src/boot/i18n', () => ({ globalTr: { t: (k: string) => k } }));

// What the cloud client throws: the server's message alone, without its code.
const MOVE_IN = 'project_move_in_managers_only';
const LAUNCH_FIELDS = 'project_launch_fields_managers_only';
const WITH_CHECK = 'new row violates row-level security policy for table "projects"';
const NO_ROWS = ['JSON object requested, multiple (or no) rows returned', 'Cannot coerce the result to a single JSON object'];

describe('a refused move', () => {
  it('into a workspace the user does not manage says who may bring the project in', () => {
    expect(isMoveRefusal(MOVE_IN)).toBe(true);
    expect(moveRefusalText(MOVE_IN)).toBe('errors.move_in_refusal');
  });

  it('between workspaces the user is not in keeps its own sentence', () => {
    for (const raw of [WITH_CHECK, ...NO_ROWS]) {
      expect(isMoveRefusal(raw), raw).toBe(true);
      expect(moveRefusalText(raw), raw).toBe('errors.move_refusal');
    }
  });

  it('is neither a refused launch field nor any other failure', () => {
    expect(isMoveRefusal(LAUNCH_FIELDS)).toBe(false);
    expect(isMoveRefusal('Failed to fetch')).toBe(false);
  });
});

describe('a refused launch field', () => {
  it('has a sentence of its own, and no other refusal gets it', () => {
    expect(launchFieldsRefusalText(LAUNCH_FIELDS)).toBe('errors.launch_fields_refusal');
    for (const raw of [MOVE_IN, WITH_CHECK, ...NO_ROWS]) expect(launchFieldsRefusalText(raw), raw).toBeUndefined();
  });
});
