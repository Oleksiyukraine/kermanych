// apps/api/src/schedules/wake-gate.ts
// Whether the machine is awake enough to launch a scheduled agent
// (docs/specs/2026-12-14-defer-scheduled-runs-until-wake.md). A sleeping Mac runs the app in
// short dark wakes (DarkWake, Power Nap): a few seconds with no network, then asleep again. A
// launch there failed at once with `fetch failed`, or hung until the next wake. So after a
// sleep the gate stays closed until the machine has stayed awake for a while and the cloud
// answers; only then does the tick launch agents, as catch-ups inside decision 8's window.
//
// The sleep is seen two ways, and either is enough:
// - The minute timer's beat (decision 1): Node's timers run on a monotonic clock that stops
//   while the machine sleeps, on macOS and on Linux alike, so the first beat after a sleep comes
//   long after the previous one by the wall clock.
// - The desktop app's power events (Electron's powerMonitor `suspend` / `resume`), handed in
//   through `bootstrap({ power })`, the way keep-awake is (minion/keep-awake.ts). They catch a
//   sleep shorter than the beat's gap. On macOS `resume` comes in a dark wake too (Chromium maps
//   it to IOKit's `kIOMessageSystemWillPowerOn`), so it never opens the gate by itself; on Linux
//   without systemd-logind there are none. A standalone api has none either.
import { SCHEDULE_TICK_MS } from "@kermanych/core";

export type PowerEvent = "suspend" | "resume";

// The desktop app's subscription: it calls `listener` on every power event, for good.
export type PowerSource = (listener: (e: PowerEvent) => void) => void;

const listeners = new Set<(e: PowerEvent) => void>();

// Every listener hears every event; the desktop app sets the source once.
export function emitPowerEvent(e: PowerEvent): void {
  for (const l of listeners) l(e);
}

export function setPowerSource(source: PowerSource | undefined): void {
  source?.(emitPowerEvent);
}

export function onPowerEvent(fn: (e: PowerEvent) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// Two beats further apart than this by the wall clock: the process was frozen in between.
export const SLEEP_GAP_MS = 2 * SCHEDULE_TICK_MS;
// Awake this long after the last wake before the gate asks the cloud: a dark wake lasts seconds,
// and the beat after it comes only after the next wake.
export const WAKE_SETTLE_MS = SCHEDULE_TICK_MS / 2;

export class WakeGate {
  private lastBeat: number;
  // While closed: the last moment the machine was seen awake before it slept.
  private asleepFrom?: number;
  // While closed: when it was last seen waking. Undefined between a suspend and the next wake.
  private wokeAt?: number;
  private probing = false;
  // The latest sleep the gate closed for, from the last moment seen awake to the opening.
  private slept?: { from: number; to: number };

  // `reachable` answers whether the cloud responds at all; it never throws.
  constructor(
    private readonly reachable: () => Promise<boolean>,
    now = Date.now(),
  ) {
    this.lastBeat = now;
  }

  get open(): boolean {
    return this.asleepFrom === undefined;
  }

  suspend(now = Date.now()): void {
    this.asleepFrom ??= now;
    this.wokeAt = undefined;
  }

  resume(now = Date.now()): void {
    this.asleepFrom ??= this.lastBeat;
    this.wokeAt = now;
  }

  // The minute timer's beat. `true` when it opened the gate.
  async beat(now = Date.now()): Promise<boolean> {
    const gap = now - this.lastBeat;
    this.lastBeat = now;
    if (gap > SLEEP_GAP_MS) {
      this.asleepFrom ??= now - gap;
      this.wokeAt = now;
      return false;
    }
    if (this.open || this.probing) return false;
    // A suspend with no sleep after it (the system refused, or no resume came): awake from now.
    this.wokeAt ??= now;
    const woke = this.wokeAt;
    if (now - woke < WAKE_SETTLE_MS) return false;
    this.probing = true;
    let up: boolean;
    try {
      up = await this.reachable();
    } finally {
      this.probing = false;
    }
    // Slept or woke again while the cloud was asked: that wake is the one to settle.
    if (!up || this.open || this.wokeAt !== woke) return false;
    this.slept = { from: this.asleepFrom!, to: now };
    this.asleepFrom = undefined;
    this.wokeAt = undefined;
    return true;
  }

  // Whether the machine was asleep at `at`: it falls inside the latest sleep the gate closed for.
  sleptThrough(at: number): boolean {
    return this.slept !== undefined && this.slept.from <= at && at <= this.slept.to;
  }

  // Whether the machine slept after `since`: the gate is closed now, or the latest sleep ended later.
  sleptSince(since: number): boolean {
    return !this.open || (this.slept !== undefined && this.slept.to > since);
  }
}
