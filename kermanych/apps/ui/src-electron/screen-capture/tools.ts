// Which program draws the area selection (docs/specs/2026-12-03-screenshot-to-session.md,
// decision 7). macOS has one: `screencapture -i`, the ⌘⇧4 crosshair. Linux has none in common,
// so the first one installed wins, in an order that fits the session: the desktop's own tool
// first (GNOME, KDE), then the portable ones, `grim`+`slurp` only on Wayland and `maim` only on
// X11. Pure — the environment and the PATH lookup are passed in.

export type CaptureTool = {
  // Shown in Settings («Знімок екрана») and in the «nothing installed» hint.
  name: string;
  bin: string;
  args: string[];
  // `file`: the tool writes the PNG at the path it was given; `stdout`: it prints the PNG.
  output: 'file' | 'stdout';
};

export type CaptureEnv = {
  platform: NodeJS.Platform;
  wayland: boolean;
  // XDG_CURRENT_DESKTOP, e.g. `ubuntu:GNOME`, `KDE`.
  desktop: string;
  has: (bin: string) => boolean;
};

// The order the Linux candidates are tried in; also the list the Settings hint names.
export const LINUX_TOOLS = ['gnome-screenshot', 'spectacle', 'flameshot', 'grim + slurp', 'maim'] as const;

function linuxTool(name: (typeof LINUX_TOOLS)[number], file: string): CaptureTool {
  switch (name) {
    case 'gnome-screenshot':
      return { name, bin: 'gnome-screenshot', args: ['-a', '-f', file], output: 'file' };
    case 'spectacle':
      // -r region, -b no window, -n no notification, -o the file.
      return { name, bin: 'spectacle', args: ['-r', '-b', '-n', '-o', file], output: 'file' };
    case 'flameshot':
      return { name, bin: 'flameshot', args: ['gui', '-r'], output: 'stdout' };
    case 'grim + slurp':
      // The geometry slurp prints goes to grim; the file is a positional argument of the script,
      // never part of its text. slurp exits non-zero on Esc, which ends the chain.
      return { name, bin: 'sh', args: ['-c', 'g=$(slurp) && grim -g "$g" "$1"', 'sh', file], output: 'file' };
    case 'maim':
      return { name, bin: 'maim', args: ['-s', file], output: 'file' };
  }
}

function linuxOrder(env: CaptureEnv): (typeof LINUX_TOOLS)[number][] {
  const desktop = env.desktop.toLowerCase();
  const own: (typeof LINUX_TOOLS)[number][] = desktop.includes('kde')
    ? ['spectacle']
    : desktop.includes('gnome')
      ? ['gnome-screenshot']
      : [];
  const rest = LINUX_TOOLS.filter((n) => !own.includes(n) && (env.wayland ? n !== 'maim' : n !== 'grim + slurp'));
  return [...own, ...rest];
}

// The tool that captures into `file` here, or null when none is installed (or the platform has
// no capture at all).
export function captureTool(env: CaptureEnv, file: string): CaptureTool | null {
  if (env.platform === 'darwin') {
    // -i interactive (Space toggles window mode, Esc cancels), -x no shutter sound.
    return { name: 'screencapture', bin: '/usr/sbin/screencapture', args: ['-i', '-x', file], output: 'file' };
  }
  if (env.platform !== 'linux') return null;
  const name = linuxOrder(env).find((n) => (n === 'grim + slurp' ? env.has('grim') && env.has('slurp') : env.has(n)));
  return name ? linuxTool(name, file) : null;
}
