// The message «Надіслати агенту» hands the session's agent: every element the operator pointed
// at in the session browser (docs/specs/2026-10-05-embedded-browser.md, «Picking») or on the
// session's device screen (docs/specs/2026-11-03-mobile-device-preview.md, decision 9), with the
// operator's comments, as ONE text message — plus how the tray survives a renderer reload.
// Pure (the storage and the translator are passed in), so the template and the persistence
// fallbacks are pinned by a spec rather than by clicking through the app.
//
// The template follows the UI language (`browserPicks.*`): the message lands in the operator's
// own chat as their turn, next to the words they typed in that language.
import type { DevicePick, ImageInput } from '@kermanych/core';
import { accountKey } from './account-storage';
import type { Translator } from './i18n-coded';

// One tray entry: what the picker returned plus what the operator typed next to it. A project's
// platform gives its sessions either the browser or the device, so one tray holds one kind; a
// mixed tray (the platform switched under it) still composes, never throws.
export type TrayPick = { id: string; pick: KermanychBrowserPick | DevicePick; comment: string };

// Every session's tray: the picks and the general comment typed above «Надіслати агенту».
export type PicksTray = { picks: Record<string, TrayPick[]>; notes: Record<string, string> };

// Told apart by shape rather than a tag, so a tray saved before device picks existed reads as
// it did.
export function isDevicePick(pick: TrayPick['pick']): pick is DevicePick {
  return 'deviceName' in pick;
}

const PLATFORM_NAMES: Record<DevicePick['platform'], string> = { ios: 'iOS', android: 'Android' };

// Text past this is noise for the agent; the picker already trims, this only caps.
const TEXT_MAX = 300;

function clip(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > TEXT_MAX ? `${flat.slice(0, TEXT_MAX)}…` : flat;
}

// A fence longer than any backtick run inside the HTML, so an HTML snippet that itself
// contains ``` cannot close the block early (CommonMark: a fence closes only on a run at
// least as long as the opener).
function fenceFor(body: string): string {
  const longest = Math.max(0, ...(body.match(/`+/g) ?? []).map((run) => run.length));
  return '`'.repeat(Math.max(3, longest + 1));
}

function sourceLine(src: NonNullable<KermanychBrowserPick['source']>): string {
  const at = src.line != null ? `${src.file}:${src.line}` : src.file;
  return src.component ? `${src.component} — ${at}` : at;
}

// `native`: a native session gets the screenshots' file paths; a managed one gets the crops as
// attached images (picksImages) and the text says which. A tray restored after a storage quota
// error has lost the image bytes (only the temp-file path survived, see savePicksTray), so such
// a crop is named by its path for a managed session too — the agent can still open the file.
// A device crop has no file (the api returns the bytes only): a native session, or one whose
// bytes were dropped, gets no screenshot line — the agent can take one with device_screenshot.
// `comment`: the operator's general comment over the whole tray, written first because it
// frames every element below it. Every worded line comes from `tr`; values ride as named
// params, so a URL, selector or comment is never parsed as message syntax.
export function composePicksMessage(tr: Translator, picks: TrayPick[], opts: { native: boolean; comment?: string | undefined }): string {
  const { t } = tr;
  const device = picks.filter((p) => isDevicePick(p.pick)).length;
  const where = t(`browserPicks.where.${device === 0 ? 'browser' : device === picks.length ? 'device' : 'both'}`);
  const parts: string[] = [t('browserPicks.heading', { where, n: picks.length })];
  const general = opts.comment?.trim();
  if (general) parts.unshift(t('browserPicks.general', { text: general }));
  let image = 0;
  picks.forEach(({ pick, comment }, i) => {
    const lines: string[] = [t('browserPicks.element', { n: i + 1 })];
    const note = comment.trim();
    if (note) lines.push(t('browserPicks.comment', { text: note }));
    if (isDevicePick(pick)) {
      devicePickLines(tr, pick, lines);
      if (!opts.native && pick.screenshot.data) {
        image += 1;
        lines.push(t('browserPicks.screenshotAttached', { n: image }));
      }
      parts.push(lines.join('\n'));
      return;
    }
    lines.push(t('browserPicks.page', { url: pick.url }));
    if (pick.frame) lines.push(t('browserPicks.frame', { url: pick.frame }));
    lines.push(t('browserPicks.selector', { selector: `\`${pick.selector}\` (<${pick.tag.toLowerCase()}>)` }));
    if (pick.source) lines.push(t('browserPicks.component', { source: sourceLine(pick.source) }));
    // Breakpoints and scroll position decide most layout bugs, so the agent gets the window
    // the operator saw and where in it the element sat (CSS pixels, viewport-relative).
    lines.push(t('browserPicks.window', { width: pick.viewport.width, height: pick.viewport.height, x: pick.scroll.x, y: pick.scroll.y }));
    lines.push(positionLine(tr, pick.rect));
    const text = clip(pick.text);
    if (text) lines.push(t('browserPicks.text', { text }));
    const styles = Object.entries(pick.styles).map(([prop, value]) => `${prop}: ${value}`);
    if (styles.length) lines.push(t('browserPicks.styles', { styles: styles.join('; ') }));
    const html = pick.html.trim();
    if (html) {
      const fence = fenceFor(html);
      lines.push('HTML:', `${fence}html`, html, fence);
    }
    if (pick.screenshot) {
      if (!opts.native && pick.screenshot.data) {
        image += 1;
        lines.push(t('browserPicks.screenshotAttached', { n: image }));
      } else lines.push(t('browserPicks.screenshotPath', { path: pick.screenshot.path }));
    }
    parts.push(lines.join('\n'));
  });
  return parts.join('\n\n');
}

function positionLine({ t }: Translator, r: { x: number; y: number; width: number; height: number }): string {
  return t('browserPicks.position', { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) });
}

// The device, the screen it was picked on and the element in the space the device tools take
// (points on iOS, pixels on Android — the space of the screen, the tree and every device tool,
// core `DeviceRuntime`), so the agent can go straight to device_tap / a snapshot.
function devicePickLines(tr: Translator, pick: DevicePick, lines: string[]): void {
  const { t } = tr;
  lines.push(t('browserPicks.device', { name: pick.deviceName, platform: PLATFORM_NAMES[pick.platform] }));
  lines.push(t('browserPicks.screen', { width: pick.screen.width, height: pick.screen.height, units: t(`browserPicks.units.${pick.platform}`) }));
  lines.push(t('browserPicks.point', { x: Math.round(pick.point.x), y: Math.round(pick.point.y) }));
  const el = pick.element;
  if (!el) {
    lines.push(t('browserPicks.noElement'));
    return;
  }
  const label = el.label ? clip(el.label) : '';
  const desc = [label ? `${el.type} «${label}»` : el.type];
  if (el.id) desc.push(`id ${el.id}`);
  const value = el.value ? clip(el.value) : '';
  if (value) desc.push(t('browserPicks.value', { value }));
  if (!el.enabled) desc.push(t('browserPicks.disabled'));
  lines.push(t('browserPicks.elementDesc', { desc: desc.join(', ') }));
  lines.push(positionLine(tr, el.frame));
}

// The images that ride along with the message: the crops, in pick order, for a managed
// session; none for a native one (its harness accepts text only — the paths are in the text).
export function picksImages(picks: TrayPick[], opts: { native: boolean }): ImageInput[] {
  return picks.flatMap(({ pick }) =>
    pick.screenshot?.data && !opts.native ? [{ data: pick.screenshot.data, mimeType: pick.screenshot.mimeType }] : [],
  );
}

// ── Persistence ────────────────────────────────────────────────────────────
// sessionStorage, not localStorage: the tray is work in progress for this window — it has to
// survive a renderer reload (Cmd+R, a Vite HMR full reload), not an app restart, whose
// browsers start over anyway. Per account: the comments are what the operator typed.
export const picksStorageKey = (userId: string | undefined): string => accountKey('kermanych.browser.picks', userId);

// A few crops already run into megabytes of base64, and sessionStorage holds ~5 MB. On a
// quota error the image bytes go first (the temp-file path stays, and the message falls back
// to it); if even that does not fit, the tray stays in memory only. Never throws: the tray in
// memory is the source of truth and a failed save must not break adding a pick.
export function savePicksTray(storage: Storage, userId: string | undefined, tray: PicksTray): void {
  const key = picksStorageKey(userId);
  const write = (value: PicksTray): boolean => {
    try {
      if (!Object.keys(value.picks).length && !Object.keys(value.notes).length) storage.removeItem(key);
      else storage.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  };
  if (write(tray)) return;
  const picks: PicksTray['picks'] = {};
  for (const [sessionId, list] of Object.entries(tray.picks)) {
    picks[sessionId] = list.map((p) => {
      const pick = p.pick;
      if (isDevicePick(pick)) return { ...p, pick: { ...pick, screenshot: { ...pick.screenshot, data: '' } } };
      return pick.screenshot ? { ...p, pick: { ...pick, screenshot: { ...pick.screenshot, data: '' } } } : p;
    });
  }
  if (write({ picks, notes: tray.notes })) return;
  try {
    storage.removeItem(key);
  } catch {
    // Storage unusable altogether: nothing to clean up.
  }
}

// A missing, unreadable or foreign value reads as an empty tray.
export function loadPicksTray(storage: Storage, userId: string | undefined): PicksTray {
  const empty: PicksTray = { picks: {}, notes: {} };
  let raw: string | null;
  try {
    raw = storage.getItem(picksStorageKey(userId));
  } catch {
    return empty;
  }
  if (!raw) return empty;
  try {
    const value = JSON.parse(raw) as Partial<PicksTray> | null;
    if (!value || typeof value !== 'object') return empty;
    return {
      picks: value.picks && typeof value.picks === 'object' ? value.picks : {},
      notes: value.notes && typeof value.notes === 'object' ? value.notes : {},
    };
  } catch {
    return empty;
  }
}
