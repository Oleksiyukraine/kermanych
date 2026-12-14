# «Пульт»: an AI hint next to «Перевірити знову»

- **Date:** 2026-12-14
- **Branch:** `feature/fix-remote-tailscale-device-visibility`
- **Builds on:** `docs/specs/2026-11-24-mobile-remote-control.md` (the section, the checks) and
  `docs/specs/2026-12-14-tailscale-app-cli-mode.md` (the case that prompted this).

## Goal

A colleague's «Пульт» showed «Tailscale не запущено або не виконано вхід» while the Tailscale app
showed both devices online. The checklist said only that a check failed, not why, and finding
the reason took a code investigation. The operator asks for an AI icon next to «Перевірити знову»
in Налаштування → Застосунок → «Пульт». Pressing it makes Kermanych explain the problem simply and
briefly and suggest a fix where it can.

## Context

- `apps/ui/src/components/settings/RemoteSection.vue`: the switch, the phase line with
  «Перевірити знову» (`POST /remote/recheck`), the Tailscale checklist with a fixed hint per failed
  check, pairing and the paired phones.
- `RemoteService` (`apps/api/src/remote/remote.service.ts`) reduces Tailscale to four booleans
  (`installed`, `running`, `https`, `operator`) and an `error` line. What the CLI actually said
  (the macOS app's GUI text, a timeout, `BackendState: NeedsLogin`, Tailscale's own `Health`
  warnings, whether the phone is in the tailnet at all) is dropped, so the fixed hints cannot tell
  these cases apart.
- One-question model calls already exist: `runOneShot` (`apps/api/src/runtime/one-shot.ts`), used
  tool-less from the home directory by the Slack bot and the branch namer, with the fast model
  pair `FAST_MODEL` / `FAST_THINKING` (`apps/api/src/assistant/models.ts`).

## Decisions

1. **One icon button beside «Перевірити знову»** (`KIconButton` with a new `sparkles` `KIcon`),
   tooltip «ШІ: що не так і як виправити». Not `KAiMark`: that badge means «an agent session
   starts», and here no session starts.
2. **The hint rechecks first.** `POST /remote/hint` runs the same checks as `recheck` (and serve,
   while on), then asks the model about the fresh state. The answer never explains a state the
   screen no longer shows.
3. **The model gets facts beyond the checklist:** which CLI was used, whether `tailscale status
   --json` answered JSON, other text, nothing in time or an error, the CLI's last lines when it
   was not JSON, the version, `BackendState`, `Health`, MagicDNS, and the other devices of the
   tailnet as `{ os, online, sameUser }`. It also gets the platform, the phase, the `error` line,
   the four checks, whether a tailnet name and a URL exist, and how many phones are paired.
4. **No names, addresses or logins leave the computer:** no hostnames, tailnet names, IPs,
   emails or the `ts.net` name. Two exceptions, because they are the evidence: the CLI's non-JSON
   text (capped at 6 lines / 600 characters) and the section's own `error` line (serve's failure),
   which the operator already sees on screen.
5. **One tool-less one-shot, `FAST_MODEL` at `FAST_THINKING`, from the home directory,** with
   30 s to start and 60 s to answer. The operator waits on the button. Failures (no `omp`, a
   timeout) are the one-shot's coded errors and show as the usual error toast.
6. **The answer is short and in the UI's language** (`uk` / `en` from the request): what is wrong
   in plain words, then at most a few concrete steps, naming the section's own buttons and the
   Tailscale console page. It may say what to check when the facts do not settle it, and it must
   not invent facts. When everything is ready it says so in one sentence and what to check on the
   phone.
7. **The answer shows inline under the phase line,** rendered as markdown (`renderMarkdown`, raw
   HTML off), with a close button. It stays until closed or replaced by the next hint. It is
   not stored anywhere.

Rejected:

- Letting the model run fixes (start Tailscale, open the console): the operator asked for advice;
  every fix here is either one click in the section already or needs the operator's own sign-in.
- More fixed hints per failure: they cannot cover the CLI's free text or Tailscale's `Health`
  warnings, which is where the colleague's case was.

## Changes

- `packages/core/src/remote.ts`: `RemoteHintRequest { locale }`, `RemoteHint { state, text }`.
- `apps/api/src/remote/tailscale.ts`: `TailscaleDiagnosis`, the pure `diagnoseStatus` (raw CLI
  answer → diagnosis, no names) and `Tailscale.diagnose(cli)`.
- `apps/api/src/remote/remote-hint.ts` (new): `remoteHintFacts` (state + diagnosis → the facts
  sent, no names) and `remoteHintPrompt`.
- `apps/api/src/remote/remote.service.ts`: `hint(locale)`; `RemoteDeps.ask` swaps the model call
  in the specs.
- `apps/api/src/http/remote.controller.ts`: `POST /remote/hint`.
- `apps/ui`: `api.remoteHint`, `useRemote().hint`, the icon button and the answer block in
  `RemoteSection.vue`, the `sparkles` icon, i18n `settings.remote.hint.*` (uk, en).
- `kermanych/README.md` → «Пульт»: one paragraph on the hint.

## Verification

- `vitest run test/remote-tailscale.spec.ts test/remote-service.spec.ts` (apps/api): 39/39 pass.
  New: `diagnoseStatus` keeps the state, warnings and devices without names, IPs or logins, keeps
  the GUI's words, and reads a hang as a timeout; `RemoteService.hint` rechecks before it asks
  (the CLI turning to GUI text since the last check reaches the prompt), sends neither the login
  nor the tailnet name, and asks in the requested language.
- `tsc --noEmit` (apps/api) and `vue-tsc --noEmit` (apps/ui): no errors.
- Live preview on this Mac (Tailscale signed in, «Пульт» off): the ✦ button spun, and after ~5 s
  the hint showed under the phase line. It said that all checks pass and «Пульт» is only switched
  off, gave three steps («Увімкнути пульт», approve Serve/HTTPS if asked, «Підключити телефон»),
  and noted that the same-account iPhone is offline in the tailnet. ✕ closed it. No console errors.

Not verified: the hint on a computer where the CLI answers with the GUI text or hangs (covered by
the specs only), on Linux, and in English in the live UI.

## Documentation impact

- `kermanych/README.md` → «Пульт»: what the AI icon does and what it sends to the model.
