// apps/api/src/runtime/path-refresh.ts
// Every spawn resolves through this process's PATH. The packaged desktop app takes it from the
// login shell before the api starts (apps/ui/src-electron/login-shell-path.ts), so a tool installed
// while the app runs, into a folder its installer has just added to the shell's profile, stays
// invisible until a restart. The desktop app hands that same step in through
// `bootstrap({ refreshPath })`, the way it hands in keep-awake, and «Перевірити знову» runs it. A
// standalone api keeps the PATH of the terminal it was started from.

/** Re-reads the login shell's PATH into `process.env.PATH`; keeps the old one when it cannot. */
export type PathRefresh = () => Promise<void>;

let hook: PathRefresh | undefined;

export function setPathRefresh(fn: PathRefresh | undefined): void {
  hook = fn;
}

export async function refreshPath(): Promise<void> {
  await hook?.();
}
