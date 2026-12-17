// apps/api/src/remote/remote-hint.ts
// «Пульт»'s AI hint (docs/specs/2026-12-14-remote-ai-hint.md): the icon next to «Перевірити
// знову» asks a fast model to say, simply and briefly, what stands in the way and what to do.
// This module is the pure half: the facts the model gets (decisions 3–4: more than the four
// checks, no names, addresses or logins) and the prompt around them. RemoteService runs it.
import type { Locale, RemoteState } from "@kermanych/core";
import type { TailscaleDiagnosis } from "./tailscale";

export type RemoteHintFacts = {
  platform: string;
  enabled: boolean;
  phase: RemoteState["phase"];
  /** The section's own error line (serve's failure, the preview's refusal). */
  error?: string;
  checks: { installed: boolean; running: boolean; https: boolean; operator: boolean };
  /** A `<host>.<tailnet>.ts.net` name came back — the name itself is not sent. */
  hasTailnetName: boolean;
  hasUrl: boolean;
  pairedPhones: number;
  /** The CLI's own answer; absent when no CLI was found. */
  tailscale?: TailscaleDiagnosis & { cli: string };
};

/** The state and the diagnosis, reduced to what the model may see. */
export function remoteHintFacts(state: RemoteState, diagnosis: (TailscaleDiagnosis & { cli: string }) | undefined): RemoteHintFacts {
  const { installed, running, https, operator } = state.tailscale;
  return {
    platform: state.platform,
    enabled: state.enabled,
    phase: state.phase,
    ...(state.error ? { error: state.error } : {}),
    checks: { installed, running, https, operator },
    hasTailnetName: !!state.tailscale.dnsName,
    hasUrl: !!state.url,
    pairedPhones: state.devices.length,
    ...(diagnosis ? { tailscale: diagnosis } : {}),
  };
}

// The section's own words, so the steps name what the operator sees on screen — the feature's
// name too, or an English answer would echo the Ukrainian one.
const UI_WORDS: Record<Locale, { language: string; name: string; recheck: string; enable: string; pair: string; grant: string }> = {
  uk: { language: "Ukrainian", name: "«Пульт»", recheck: "Перевірити знову", enable: "Увімкнути пульт", pair: "Підключити телефон", grant: "Надати дозвіл" },
  en: { language: "English", name: "the remote", recheck: "Check again", enable: "Turn on the remote", pair: "Connect a phone", grant: "Grant permission" },
};

export function remoteHintPrompt(facts: RemoteHintFacts, locale: Locale): string {
  const w = UI_WORDS[locale];
  return [
    `You help the operator of Kermanych, a desktop app, get ${w.name} working: a phone remote that reaches this computer's agents through the operator's Tailscale network.`,
    "",
    `How ${w.name} works:`,
    "- Kermanych runs the `tailscale` CLI. On macOS it uses the Tailscale app's own binary, /Applications/Tailscale.app/Contents/MacOS/Tailscale, before a Homebrew one: a Homebrew `tailscale` talks only to Homebrew's own tailscaled, not to the app. Kermanych runs the app's binary with TAILSCALE_BE_CLI=1; without it, outside a terminal, that binary acts as the GUI («Cannot run Tailscale GUI», or it never answers).",
    "- Checks: Tailscale installed; running and signed in (`BackendState` is `Running`); MagicDNS and HTTPS Certificates both on in the Tailscale admin console, https://login.tailscale.com/admin/dns; on Linux, this user is Tailscale's operator (`sudo tailscale set --operator=$USER`, or the section's button).",
    `- When the switch «${w.enable}» is on and the checks pass, Kermanych runs \`tailscale serve --bg --https=<port>\` on one of the ports 8443–8453 to a local server. The first time, Tailscale may ask to approve Serve and HTTPS in the browser through a login.tailscale.com link.`,
    `- The phone needs the Tailscale app, signed in to the same account as this computer, with the VPN switched on. Then «${w.pair}» shows a QR code to open on the phone. A phone signed in to another account is refused.`,
    `- After fixing something the operator presses «${w.recheck}».`,
    "",
    "Facts about this computer, collected just now (JSON):",
    "```json",
    JSON.stringify(facts, null, 2),
    "```",
    "",
    "Answer rules:",
    `- Write in ${w.language}, plainly, for someone who is not a network engineer.`,
    "- Be brief: first one or two sentences on what is wrong and why, then at most four short numbered steps to fix it, naming the exact place to click (the section's buttons, the Tailscale app, the admin console page).",
    `- Use only the facts above and the rules of ${w.name}. Do not invent device names, versions or causes. When the facts do not settle the cause, say what to check and how.`,
    `- If everything is ready, say so in one sentence and what to check on the phone; if ${w.name} is simply off, say to turn on «${w.enable}».`,
    "- Markdown is fine (bold, a numbered list, links). No greeting, no headings, no closing offer of more help.",
  ].join("\n");
}
