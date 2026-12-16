// apps/api/src/minion/ask-overlay.ts
// «Посіпака» runs with nobody to answer (docs/specs/2026-10-23-minion-auto-run.md, decision 9):
// omp gets one more `--config` overlay that turns its ask tool off. The text never varies, so
// the file is written once per process and shared by every minion child (staticOverlay).
import { staticOverlay } from "../runtime/static-overlay";

export const NO_ASK_OVERLAY = "ask:\n  enabled: false\n";

// The overlay's path, or undefined when it could not be written. Never throws: the run then
// keeps its ask tool, and the time cap still ends a run that waits on it.
export function noAskOverlay(): Promise<string | undefined> {
  return staticOverlay("minion", "no-ask.config.yml", NO_ASK_OVERLAY);
}
