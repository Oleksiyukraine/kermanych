import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// By path: the package does not export its internals, and what is under test is our patch of them
// (patches/@quasar__app-vite@2.3.0.patch).
// @ts-expect-error plain JS without types
import { readFileEnv } from '../node_modules/@quasar/app-vite/lib/utils/env.js';

const FILE_KEY = 'VITE_KERMANYCH_ENV_SPEC';
const DERIVED_KEY = 'VITE_KERMANYCH_ENV_SPEC_DERIVED';
const SHELL_KEY = 'KERMANYCH_ENV_SPEC_SHELL';

let appDir: string;

function read(): Record<string, string> {
  return readFileEnv({
    ctx: {
      appPaths: { appDir },
      modeName: 'electron',
      dev: true,
      cacheProxy: { getRuntime: (_key: string, init: () => unknown) => init(), setRuntime: () => {} },
    },
    quasarConf: { build: {} },
  }).fileEnv;
}

beforeEach(() => {
  appDir = mkdtempSync(join(tmpdir(), 'quasar-env-'));
  writeFileSync(join(appDir, '.env'), `${FILE_KEY}=phc_ours\n${DERIVED_KEY}=\${${SHELL_KEY}}/x\n`);
  vi.stubEnv(SHELL_KEY, 'from-shell');
});
afterEach(() => {
  vi.unstubAllEnvs();
  delete process.env[FILE_KEY];
  delete process.env[DERIVED_KEY];
  rmSync(appDir, { recursive: true, force: true });
});

// `quasar dev -m electron` spawns Electron with its own process.env, and the api inside Electron
// hands that to every live preview and agent: a client's project then ran with our PostHog key.
describe('the app’s .env files in quasar dev', () => {
  it('reach the build but not the environment child processes inherit', () => {
    expect(read()).toEqual({ [FILE_KEY]: 'phc_ours', [DERIVED_KEY]: 'from-shell/x' });
    expect(process.env[FILE_KEY]).toBeUndefined();
    expect(process.env[DERIVED_KEY]).toBeUndefined();
  });

  it('still give way to a variable the shell set', () => {
    vi.stubEnv(FILE_KEY, 'phc_shell');
    expect(read()[FILE_KEY]).toBe('phc_shell');
    expect(process.env[FILE_KEY]).toBe('phc_shell');
  });
});
