# «Пульт» on macOS: run the Tailscale app's binary as its CLI

- **Date:** 2026-12-14
- **Branch:** `fix/fix-helm-tailscale-device-detection`
- **Scope:** `apps/api/src/remote/tailscale.ts`, its spec `apps/api/test/remote-tailscale.spec.ts`.
- **Builds on:** `docs/specs/2026-11-24-mobile-remote-control.md` (→ Tailscale) and the fix
  `c00ad0a3` (the app bundle's binary taken before a Homebrew `tailscale`).

## Goal

The operator reported that Kermanych does not see their signed-in Tailscale (this Mac and
`pixel-8-pro` in the tailnet of `sergandr.dev@gmail.com`). It sees only that Tailscale is
installed. Налаштування → Застосунок → «Пульт» shows «Tailscale не запущено або не виконано вхід».
The ask: Kermanych reads the real Tailscale state on macOS, whatever way the app was launched.

## Context (what the code does)

- On macOS `Tailscale.findCli()` takes `/Applications/Tailscale.app/Contents/MacOS/Tailscale`
  first (`c00ad0a3`). Every call (`status --json`, `serve status --json`, `serve --bg …`,
  `serve … off`) runs that binary through `device-proc`'s `run`, with the api's own environment.
- That binary is the Tailscale GUI and its CLI in one. It acts as the CLI only when its
  environment looks like a shell (`TERM`, `SHLVL`, …) or has `TAILSCALE_BE_CLI=1`. Otherwise it
  tries to start the GUI. With the GUI already running, it prints `The Tailscale GUI failed to start:
  Cannot run Tailscale GUI. Another instance is already running.` and exits with 0. With the GUI
  not running (only the network extension up), it starts the GUI and never exits: the call hits
  its 10 s timeout. Either way «Пульт» reads Tailscale as not running.
- The packaged desktop app, opened from the Dock or Finder, adopts only the login shell's `PATH`
  (`apps/ui/src-electron/login-shell-path.ts`), not `TERM` or `SHLVL`. `parseTailscaleStatus`
  reads that GUI text as «not running». So the section shows ✓ installed, ✗ running and ✗ HTTPS,
  and `tailscale serve` would fail the same way.
- In dev (`pnpm dev` from a terminal) `TERM` is set, so the manual test of 2026-11-25
  (plan step 9) passed.

Measured on this Mac (Tailscale 1.106.5, the standalone app), from an environment without
`TERM` or `SHLVL`:

| Call | Output |
| --- | --- |
| `Tailscale status --json` | the GUI text above, exit 0 |
| `TAILSCALE_BE_CLI=1 Tailscale status --json` | JSON: `BackendState: Running`, login `sergandr.dev@gmail.com`, peer `pixel-8-pro` online |
| `SHLVL=1 …` or `TERM=xterm …` | JSON |
| `/usr/local/bin/tailscale` (a `sh` wrapper of the same binary) | JSON, because `sh` sets `SHLVL` |

Tailscale's switch for scripts is `TAILSCALE_BE_CLI=1`. Other tools that call the app's binary
outside a terminal fix it the same way (for example
[estruyf/seshboard#127](https://github.com/estruyf/seshboard/issues/127) and
[get-bb/bb#9266](https://github.com/get-bb/bb/issues/9266)).

## Decisions

1. **Scope: only fix the detection.** The fix lets the existing checklist show «Tailscale
   працює, вхід виконано як <login>» and the real HTTPS state, and lets `serve` work from the
   packaged app. Rejected: also listing the tailnet's devices (for example `pixel-8-pro · online`)
   in the section. It is a new feature (a new `RemoteTailscale` field, a `Peer` parser, UI), and
   nothing in «Пульт» depends on it.
2. **Every `tailscale` call from the api runs with `TAILSCALE_BE_CLI=1`** added to the api's own
   environment, on every platform and whichever CLI `findCli` found. A Homebrew or Linux
   `tailscale` ignores the variable. Under `pkexec` (Linux operator step) the variable is
   dropped, which does not matter there. One rule in `Tailscale` covers status, serve status and
   serve on/off. Rejected:
   - setting `TERM` or `SHLVL`: it depends on Tailscale's heuristic rather than its own switch;
   - preferring `/usr/local/bin/tailscale`: it exists only after «Install CLI» in Tailscale's
     settings, and works only because of `sh`'s `SHLVL`;
   - setting it only for the app bundle path: a second branch for no gain.
3. **A CLI answer that is not JSON stays «not running», with no text shown.** The operator chose
   to leave the failure display alone. Rejected: showing the CLI's last line as the section's
   `error`.

## Out of scope, for the operator

After the fix, this tailnet will still show ✗ «MagicDNS або HTTPS-сертифікати вимкнено».
`tailscale status --json` returns `CertDomains: null`, so HTTPS Certificates are off. They are
turned on in https://login.tailscale.com/admin/dns (README → «Пульт»). That is a real prerequisite
and not this bug.

## Verification

- **Regression test** in `apps/api/test/remote-tailscale.spec.ts`: a fake runner that behaves like
  the app's binary. Without `TAILSCALE_BE_CLI=1` in the environment it is given, it answers the GUI
  text. With it, it answers the status JSON. `Tailscale.status` then reads `running: true` and the
  login. The test fails before the fix and passes after.
- **Smoke on this Mac:** run the real `Tailscale` class against the installed app, from an
  environment without `TERM` or `SHLVL` (as the Dock gives the packaged app). `status()` returns
  `running: true`, `login: sergandr.dev@gmail.com`, `https: false`, and `serveStatus()` returns no
  error. The serve rule is not switched on: that would change the operator's Tailscale config.
- `pnpm --filter @kermanych/api test` for the remote specs, `--maxWorkers=2`.

## Documentation impact

- `docs/specs/2026-11-24-mobile-remote-control.md` → Tailscale → «Find the CLI»: add that the app
  bundle's binary runs with `TAILSCALE_BE_CLI=1`.
- The header comment of `apps/api/src/remote/tailscale.ts` (`findCli`) says why.
- README → «Пульт» does not describe how the CLI is found, so it does not change. `CHANGELOG.md` is
  written per release (no unreleased section), so it does not change in this branch.
