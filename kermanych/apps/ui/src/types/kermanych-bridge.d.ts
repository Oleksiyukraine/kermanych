// Exposed by src-electron/electron-preload.ts via contextBridge. Absent in the browser.
export {};
declare global {
  // The session browser (docs/specs/2026-10-05-embedded-browser.md): one Electron
  // WebContentsView per session, positioned by the renderer over a placeholder element.
  interface KermanychBrowserBounds {
    x: number;
    y: number;
    width: number;
    height: number;
  }
  // The layout width (and, for a view nobody is looking at, height) the page is shown at;
  // null follows the pane.
  type KermanychBrowserViewport = { width: number; height?: number } | null;
  interface KermanychBrowserState {
    sessionId: string;
    url: string;
    title: string;
    loading: boolean;
    canGoBack: boolean;
    canGoForward: boolean;
    // Epoch ms of the agent's last browser tool call on this session, 0 when never.
    agentAt: number;
    // The operator took control: the agent's browser tools refuse until it is handed back.
    agentPaused: boolean;
    viewport: KermanychBrowserViewport;
    // < 1 when the viewport is wider than the pane and the page is drawn scaled down.
    scale: number;
    // The current navigation's main-frame failure (connection refused, DNS, …); null once a
    // page loads. The pane shows it instead of the blank view.
    error: { code: number; description: string; url: string } | null;
    // The page's renderer process died; reload (or navigate) brings it back.
    crashed: boolean;
    // A JavaScript dialog the page is blocked on (answered by the operator or the agent).
    dialog: { type: 'alert' | 'confirm'; message: string } | null;
    // The page asked for HTTP sign-in (basic/digest auth or a proxy); answerAuth replies.
    auth: { id: string; host: string; realm: string; isProxy: boolean } | null;
    // Find in page: the last result (null while the find bar is closed).
    find: { query: string; matches: number; active: number } | null;
  }
  // One element the operator clicked in Design-mode picking.
  interface KermanychBrowserPick {
    url: string;
    // A CSS selector unique in the document at pick time (inside `frame` when set).
    selector: string;
    // The same-origin iframe the element is in (its URL), when not the top document.
    frame?: string;
    tag: string;
    // Visible text, trimmed to a few hundred characters.
    text: string;
    // outerHTML, long attribute values and deep children trimmed (a few KB at most).
    html: string;
    // A curated subset of computed styles (layout, box model, typography, colours).
    styles: Record<string, string>;
    // Viewport-relative CSS pixels at pick time.
    rect: KermanychBrowserBounds;
    // The page's layout viewport and scroll offset at pick time (CSS pixels): breakpoints and
    // position matter for most layout bugs.
    viewport: { width: number; height: number };
    scroll: { x: number; y: number };
    // The click held Shift: the operator wants to keep picking.
    more: boolean;
    // The component that rendered it, when the page is a dev build that exposes it
    // (Vue `__file`, React `_debugSource`, Svelte `__svelte_meta`).
    source?: { file: string; line?: number; component?: string };
    // A cropped PNG of the element; `path` is the same image on disk (a temp file) so a
    // text-only agent (native session) can open it.
    screenshot?: { data: string; mimeType: 'image/png'; path: string };
  }
  // A key press in the page that belongs to the app (the address bar, find, the assistant's
  // ⌘K — docs/specs/2026-11-03-assistant-overlay.md): main forwards it.
  type KermanychBrowserShortcut = 'focus-address' | 'find' | 'assistant';
  // «Увійти як»: 'ok' — the account was typed and the form submitted; 'no-form' — the page (and
  // the login path, when one was given) shows no password field; 'no-page' — nothing is open.
  type KermanychSignInResult = 'ok' | 'no-form' | 'no-page';
  interface KermanychBrowserBridge {
    // Attach the session's view at `bounds` (creating it on first use) and park any other.
    // `ephemeral` (here and below, on calls that may create the view): a «Тестувальник» run's
    // view gets its own in-memory partition instead of the project's persistent one.
    show: (sessionId: string, projectId: string, bounds: KermanychBrowserBounds, ephemeral?: boolean) => void;
    // Park whichever view is shown (it keeps running, invisible). With `freeze`, resolves with a
    // PNG data URL of what it showed, captured just before parking, for the pane to display in
    // its place while an overlay is open; otherwise (or when capture fails) null.
    hide: (opts?: { freeze?: boolean }) => Promise<string | null>;
    // Rejects with the load error; the pane also gets it as `state.error`.
    navigate: (sessionId: string, projectId: string, url: string, ephemeral?: boolean) => Promise<void>;
    // Open the session's live preview at `url` (creating the view on first use). A page on the
    // previous preview's origin keeps its path on the new one; never takes the keyboard.
    openPreview: (sessionId: string, projectId: string, url: string, ephemeral?: boolean) => Promise<void>;
    back: (sessionId: string) => void;
    forward: (sessionId: string) => void;
    reload: (sessionId: string) => void;
    stop: (sessionId: string) => void;
    openDevTools: (sessionId: string) => void;
    // Resolves with the clicked element, or null when cancelled (Esc / cancelPick / navigation).
    // `hint` is the overlay's how-to banner, in the UI language.
    pick: (sessionId: string, hint: string) => Promise<KermanychBrowserPick | null>;
    cancelPick: (sessionId: string) => void;
    // Type a «Тестувальник» account into the page's sign-in form and submit it; a page with no
    // form opens `loginUrl` first when it is given (docs/specs/2026-11-08-synergy-login-and-session-env.md).
    signIn: (sessionId: string, account: { login: string; password: string }, loginUrl: string | null) => Promise<KermanychSignInResult>;
    answerDialog: (sessionId: string, accept: boolean) => Promise<void>;
    // null cancels the sign-in.
    answerAuth: (sessionId: string, id: string, credentials: { username: string; password: string } | null) => void;
    setAgentPaused: (sessionId: string, paused: boolean) => void;
    setViewport: (sessionId: string, projectId: string, viewport: KermanychBrowserViewport, ephemeral?: boolean) => void;
    // Highlight matches of `query` (next/previous with `forward`); empty query or stopFind clears.
    find: (sessionId: string, query: string, forward: boolean) => void;
    stopFind: (sessionId: string) => void;
    // Close the session's page (no-op without one). Its last URL stays, as after an idle close.
    close: (sessionId: string) => void;
    // Current state, or null when the session has no browser yet.
    state: (sessionId: string) => Promise<KermanychBrowserState | null>;
    // The URL the session's browser was last at (kept across restarts and idle closes), or null.
    // `preview`: it is on the origin of the session's last live preview.
    lastUrl: (sessionId: string) => Promise<{ url: string; preview: boolean } | null>;
    // Every state change of every session's browser; returns the unsubscribe.
    onState: (cb: (state: KermanychBrowserState) => void) => () => void;
    // A session's browser was closed (deleted session, idle close, the operator's ✕); its state is gone.
    onClosed: (cb: (sessionId: string) => void) => () => void;
    onShortcut: (cb: (sessionId: string, shortcut: KermanychBrowserShortcut) => void) => () => void;
    // A download the page started finished saving.
    onDownload: (cb: (sessionId: string, file: { name: string; path: string }) => void) => () => void;
  }
  // Automatic updates (docs/specs/2026-10-12-desktop-releases-and-updates.md; the transitions:
  // src-electron/update-state.ts).
  type KermanychUpdateState =
    // Nothing checked yet: the moment before the check at launch.
    | { phase: 'idle' }
    // The updater cannot replace this build (a dev run, Linux outside an AppImage).
    | { phase: 'manual' }
    | { phase: 'checking' }
    // No newer version, as of the ISO time `checkedAt`.
    | { phase: 'current'; checkedAt: string }
    | { phase: 'downloading'; version: string }
    // Downloaded: the next quit installs it, or install() restarts into it now.
    | { phase: 'ready'; version: string }
    // `message` is one short line without a stack; the app's log has the whole error.
    | { phase: 'error'; step: 'check' | 'download'; message: string };
  interface KermanychUpdatesBridge {
    // A packaged build: the only kind that updates and that the cloud's minimum version gates.
    packaged: boolean;
    state: () => Promise<KermanychUpdateState>;
    // Resolves when the check has ended, failed or not: its result is the state.
    check: () => Promise<void>;
    install: () => void;
    // CHANGELOG.md as of tag v<version>; null when it cannot be fetched.
    changelog: (version: string) => Promise<string | null>;
    onState: (cb: (state: KermanychUpdateState) => void) => () => void;
  }
  // «Знімок у сесію» (docs/specs/2026-12-03-screenshot-to-session.md): the global shortcut and the
  // ⌥-flick, and what stands in their way on this machine.
  interface KermanychCaptureState {
    platform: 'mac' | 'linux' | 'other';
    // An Electron accelerator (`CommandOrControl+Shift+2`); null = no shortcut.
    shortcut: string | null;
    // The shortcut could not be registered: another app holds it, or it is not a valid one.
    shortcutError: boolean;
    gesture: boolean;
    // Why the gesture, switched on, does not work: no Accessibility (macOS), a Wayland session,
    // the input hook failed, or a platform without one. null while it works or is off.
    gestureBlock: 'accessibility' | 'wayland' | 'hook' | 'unsupported' | null;
    // macOS only (null elsewhere): the two permissions the feature needs.
    accessibility: 'granted' | 'missing' | null;
    screen: 'granted' | 'denied' | 'not-determined' | 'restricted' | 'unknown' | null;
    // The program that draws the selection; null when none is installed (Linux).
    tool: string | null;
    // Linux: the programs Kermanych looks for, in order (the «install one of» hint).
    tools: string[];
  }
  // A finished capture: the PNG on disk (in the clipboard too) — or none, because Linux has no
  // capture program installed. A cancelled selection sends nothing.
  type KermanychCaptureShot =
    | { ok: true; path: string; bytes: Uint8Array<ArrayBuffer> }
    | { ok: false; reason: 'no-tool'; tools: string[] };
  interface KermanychCaptureBridge {
    state: () => Promise<KermanychCaptureState>;
    set: (patch: { shortcut?: string | null; gesture?: boolean }) => Promise<KermanychCaptureState>;
    // «Дозволити»: the system prompt where there is one, else the Privacy pane.
    request: (permission: 'accessibility' | 'screen') => Promise<KermanychCaptureState>;
    onShot: (cb: (shot: KermanychCaptureShot) => void) => () => void;
  }
  // The app's log file (docs/specs/2026-12-31-app-log-diagnostics.md).
  interface KermanychLogsBridge {
    // Opens the folder in Finder or the file manager; rejects with the system's reason.
    open: () => Promise<void>;
    // The last lines, masked: at most 200 lines and 32 KB.
    tail: () => Promise<string>;
  }
  // The registry's copies (docs/specs/2026-12-31-registry-backups.md).
  interface KermanychBackupsState {
    // ISO time of the newest copy; null while there is none.
    lastAt: string | null;
  }
  interface KermanychBackupsBridge {
    // null for a temporary database, which has no copies.
    state: () => Promise<KermanychBackupsState | null>;
    // Opens their folder in Finder or the file manager; rejects with the system's reason.
    open: () => Promise<void>;
  }
  // Start-up progress main reports to the splash: the local api is starting, then it listens.
  type KermanychBootStatus = 'backend' | 'ready';
  interface Window {
    kermanych?: {
      apiBase: string;
      // Electron only: the per-launch secret the local api requires on POST /auth/session
      // (apps/api/src/auth/ui-proof.ts). Absent in the web build, whose dev origin is trusted.
      uiKey?: string;
      focus: () => void;
      // Electron only (optional like the rest: a stale preload must not break the web path).
      // Resolves once main's local api listens; rejects when it failed to start.
      backendReady?: () => Promise<void>;
      // Every boot status, the latest replayed at once; returns the unsubscribe.
      onBootStatus?: (cb: (status: KermanychBootStatus) => void) => () => void;
      // The applied theme's canvas colour, kept by main as the next launch's window background.
      reportTheme?: (background: string) => void;
      // Electron only, optional for the same stale-preload reason. The UI language, so main's own
      // text (the menu-bar icon, the OAuth return page) follows it.
      setLocale?: (locale: 'uk' | 'en') => void;
      // Electron only. The renderer cannot receive a browser redirect, so main
      // runs a one-shot loopback listener and resolves with the PKCE code.
      // Optional so a stale packaged preload degrades to the browser flow
      // instead of throwing.
      startOAuth?: (authorizeUrl: string) => Promise<{ code: string }>;
      // Electron only. Main renders a standalone HTML document in a hidden, script-less
      // window and resolves with its PDF bytes. Optional for the same stale-preload
      // reason; lib/export-file.ts falls back to the print dialog without it.
      printToPdf?: (html: string) => Promise<Uint8Array>;
      // Electron only, optional for the same stale-preload reason. The Dock icon's number (0 hides
      // it) and one bounce (docs/specs/2026-11-01-dock-attention.md); macOS draws both.
      dock?: { setBadge: (count: number) => void; bounce: () => void };
      // Electron only. Resolves true while macOS refuses this app's pop-up notifications: the app
      // has no Apple team signature. Read once per launch.
      notificationsBlocked?: () => Promise<boolean>;
      // Electron only, optional for the same stale-preload reason. macOS's microphone permission
      // for the voice conversation: asked on first use, false once refused in System Settings.
      voice?: { requestMic: () => Promise<boolean> };
      // Electron only. Optional for the same stale-preload reason; the Браузер tab is hidden
      // without it.
      browser?: KermanychBrowserBridge;
      // Electron only; absent in the browser, where nothing updates.
      updates?: KermanychUpdatesBridge;
      // Electron only, optional for the same stale-preload reason; the «Знімок екрана» settings
      // block is hidden without it.
      capture?: KermanychCaptureBridge;
      // Electron only, optional for the same stale-preload reason. Without it «Відкрити теку
      // журналів» and «Додати діагностику» are hidden.
      logs?: KermanychLogsBridge;
      // Electron only, optional for the same stale-preload reason. Without it the «Копії даних» row
      // is hidden.
      backups?: KermanychBackupsBridge;
    };
  }
}
