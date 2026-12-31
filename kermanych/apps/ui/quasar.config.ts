// Quasar App configuration (@quasar/app-vite v2)
// https://legacy-app.quasar.dev/quasar-cli-vite-v2/quasar-config-file

import { defineConfig } from '#q-app/wrappers';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// The one version of the app: electron-builder stamps it into the bundle (app.getVersion(),
// the update feed) and the renderer reads it as process.env.APP_VERSION.
const appDir = fileURLToPath(new URL('.', import.meta.url));
const pkg: unknown = JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8'));
if (!pkg || typeof pkg !== 'object' || !('version' in pkg) || typeof pkg.version !== 'string') {
  throw new Error('apps/ui/package.json has no version');
}
const APP_VERSION = pkg.version;
const ENTITLEMENTS = join(appDir, 'src-electron', 'entitlements.mac.plist');
// The macOS dictation engine (docs/specs/2026-11-14-local-voice-dictation.md, decision 4), built
// from a pinned whisper.cpp by scripts/build-whisper-server.sh into the gitignored
// kermanych/.whisper-build/. The `.dmg` ships it as Contents/Resources/bin/whisper-server, where
// the api looks when packaged.
const WHISPER_BUILD_SCRIPT = join(appDir, 'scripts', 'build-whisper-server.sh');
const WHISPER_SERVER = join(appDir, '..', '..', '.whisper-build', 'bin', 'whisper-server');

// `pnpm dev:app` runs the stock Electron.app from node_modules, so the Dock and the application
// menu name it «Electron»: app.setName() reaches neither. The menu takes CFBundleName from the
// bundle's Info.plist. The Dock tooltip is the bundle's display name, which is its file name
// («Electron») unless the bundle localizes it: Info.plist sets LSHasLocalizedDisplayName, keeps
// CFBundleDisplayName equal to the file name (otherwise macOS takes the bundle for one the user
// renamed and shows the file name), and every <lang>.lproj/InfoPlist.strings names the product.
// The stock bundle is ad-hoc signed with its Info.plist and resources unbound, so the edits break
// no signature. LaunchServices caches bundle names per path, so a changed bundle is re-registered.
const PRODUCT_NAME = 'Kermanych';
const LSREGISTER =
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';
function brandDevElectron() {
  // require('electron') is the path of the binary: <bundle>.app/Contents/MacOS/Electron.
  const electronBinary = createRequire(import.meta.url)('electron') as string;
  const bundle = resolve(dirname(electronBinary), '..', '..');
  const plist = join(bundle, 'Contents', 'Info.plist');
  const plistValues: [key: string, type: string, value: string][] = [
    ['CFBundleName', '-string', PRODUCT_NAME],
    ['CFBundleDisplayName', '-string', basename(bundle, '.app')],
    ['LSHasLocalizedDisplayName', '-bool', 'true'],
  ];
  let changed = false;
  for (const [key, type, value] of plistValues) {
    let current: string | undefined;
    try {
      current = execFileSync('plutil', ['-extract', key, 'raw', plist], { encoding: 'utf8', stdio: 'pipe' }).trim();
    } catch {
      current = undefined; // the stock plist has no LSHasLocalizedDisplayName
    }
    if (current === value) continue;
    execFileSync('plutil', ['-replace', key, type, value, plist]);
    changed = true;
  }
  const strings = `CFBundleName = "${PRODUCT_NAME}";\nCFBundleDisplayName = "${PRODUCT_NAME}";\n`;
  const resources = join(bundle, 'Contents', 'Resources');
  for (const entry of readdirSync(resources)) {
    if (!entry.endsWith('.lproj')) continue;
    const file = join(resources, entry, 'InfoPlist.strings');
    if (existsSync(file) && readFileSync(file, 'utf8') === strings) continue;
    writeFileSync(file, strings);
    changed = true;
  }
  if (changed) execFileSync(LSREGISTER, ['-f', bundle]);
}

export default defineConfig((ctx) => {
  return {
    // app boot files (/src/boot) — order matters. `splash` mounts the start-up loader and needs
    // the tokens and the messages; none of the three talks to the local api. `backend` then holds
    // every later boot until main's local api listens. `telemetry` (product analytics) comes
    // before `supabase`, which identifies the restored user.
    boot: ['tokens', 'i18n', 'telemetry', 'splash', 'backend', 'tip', 'supabase'],

    // global CSS (/src/css)
    css: ['app.scss'],

    // https://github.com/quasarframework/quasar/tree/dev/extras
    extras: [],

    build: {
      typescript: {
        strict: true,
        vueShim: true,
      },

      vueRouterMode: 'hash', // 'hash' | 'history'

      env: { APP_VERSION },

      beforeDev() {
        if (ctx.modeName === 'electron' && process.platform === 'darwin') brandDevElectron();
      },

      // @kermanych/core is a CJS workspace dep consumed via its built dist. Vite prebundles it
      // (optimizeDeps) and converts its CJS named exports (commonjsOptions). Two hazards handled:
      //   • prod (rollup):  commonjsOptions.include converts the dist so named exports survive.
      //   • dev  (esbuild): optimizeDeps.include prebundles it (linked workspace deps are skipped
      //     by default), and force:true re-prebundles on every start so a rebuilt dist — e.g. after
      //     a merge that adds an export like buildChatBlocks — is never masked by a stale optimize
      //     cache. A stale cache lacked the new export, it resolved to undefined, and selecting a
      //     session then threw in render, which surfaced as "clicking a session does nothing".
      extendViteConf(viteConf) {
        viteConf.build ??= {};
        viteConf.build.commonjsOptions = {
          ...viteConf.build.commonjsOptions,
          include: [/node_modules/, /packages[/\\]core[/\\]dist/, /packages[/\\]cloud[/\\]dist/],
        };
        viteConf.optimizeDeps ??= {};
        viteConf.optimizeDeps.include = [
          ...(viteConf.optimizeDeps.include ?? []),
          '@kermanych/core',
          '@kermanych/core/status',
          '@kermanych/cloud',
        ];
        // Dev only: never serve a stale prebundle of the freshly-built core dist.
        if (ctx.dev) viteConf.optimizeDeps.force = true;
      },
    },

    devServer: {
      open: false,
      port: Number(process.env.PORT) || 5317,
    },

    framework: {
      // The base look is driven entirely by @kermanych/tokens + src/css/app.scss,
      // not by Quasar's Material theme, so we don't toggle Quasar's dark mode
      // (it would override the token text color). Custom K* components come later.
      config: {},
      plugins: [],
    },

    animations: [],

    electron: {
      // The app's window, and the one that replaces it when the app could not start.
      preloadScripts: ['electron-preload', 'start-failure-preload'],

      bundler: 'builder',

      // Quasar always runs `<packager> install` inside dist/electron/UnPackaged before
      // packaging. In a pnpm workspace the default `pnpm install --prod` resolves UP to
      // the monorepo ROOT (UnPackaged lives inside it), wipes the root node_modules and
      // reinstalls it with --prod — deleting every devDependency (tsc, vite, quasar,
      // electron-builder) and then crashing #packageFiles (quasar #18139). `--ignore-workspace`
      // alone is not enough here because @kermanych/ui has real `workspace:*` runtime deps
      // that can only be resolved via the workspace, so we make Quasar's forced step inert
      // (`pnpm -v`) and provision the production node_modules ourselves in beforePackaging().
      unPackagedInstallParams: ['-v'],

      builder: {
        appId: 'com.kermanych.app', // never change: the updater matches installs by it
        productName: PRODUCT_NAME,
        // Signed, notarized releases (docs/specs/2026-10-12-desktop-releases-and-updates.md).
        // The release workflow hands electron-builder the Developer ID certificate (CSC_LINK,
        // CSC_KEY_PASSWORD) and an App Store Connect API key (APPLE_API_KEY*). A local
        // `pnpm build:app` signs with a Developer ID identity it finds in the login keychain (none →
        // unsigned; CSC_IDENTITY_AUTO_DISCOVERY=false forces unsigned) and notarizes only when the
        // APPLE_API_* variables are set.
        // The zip is what Squirrel.Mac installs on update; the dmg is for the first install.
        // Apple Silicon only (decision 6).
        mac: {
          target: [
            { target: 'dmg', arch: ['arm64'] },
            { target: 'zip', arch: ['arm64'] },
          ],
          category: 'public.app-category.developer-tools',
          hardenedRuntime: true,
          // The hardened runtime's exceptions, microphone included (entitlements.mac.plist).
          entitlements: ENTITLEMENTS,
          entitlementsInherit: ENTITLEMENTS,
          notarize: true,
          // The text of macOS's microphone prompt for the voice conversation
          // (docs/specs/2026-11-02-voice-conversation.md). Without it macOS refuses the
          // microphone outright; a hardened-runtime build also needs the audio-input entitlement.
          extendInfo: {
            NSMicrophoneUsageDescription: 'Kermanych uses the microphone for voice conversations with your agents.',
          },
          // The binary keeps its 0755 mode through the copy, and the signing step signs it like
          // every other Mach-O in the bundle (an unsigned build keeps the linker's ad-hoc
          // signature, which is all Apple Silicon needs to exec it).
          extraResources: [{ from: WHISPER_SERVER, to: 'bin/whisper-server' }],
        },
        // AppImage is the Linux format electron-updater can replace in place.
        linux: {
          target: [{ target: 'AppImage', arch: ['x64'] }],
          category: 'Development',
        },
        // Writes app-update.yml into the bundle (the feed electron-updater polls) and
        // latest-mac.yml / latest-linux.yml next to the artifacts. The workflow builds with
        // `--publish never` and creates the GitHub Release itself.
        publish: [{ provider: 'github', owner: 'Oleksiyukraine', repo: 'kermanych' }],
        // better-sqlite3's and node-pty's native .node files must live OUTSIDE the asar —
        // Electron cannot dlopen from an archive, and node-pty also execs its spawn-helper
        // from disk (it rewrites the path to app.asar.unpacked itself). Both ship N-API
        // prebuilds (ABI-stable across Node/Electron), so unpacking them suffices;
        // electron-builder's own native rebuild is unnecessary here.
        // serve-sim (the iOS device preview, docs/specs/2026-11-03-mobile-device-preview.md) is a
        // CLI the api runs as Node from disk: its N-API addon and the helper binaries it execs
        // (simax/, simcam/, simduo/) cannot live in an archive, and the CLI's one external import,
        // `ws`, must sit beside it on disk for Node's resolver (ios.driver.ts serveSimPath).
        // sherpa-onnx (the Linux dictation engine, decision 4): sherpa-onnx.node finds its
        // libsherpa-onnx-c-api / libonnxruntime beside itself (RUNPATH $ORIGIN), so the whole
        // platform package must sit unpacked on disk. The glob covers sherpa-onnx-node too, whose
        // loader requires `../sherpa-onnx-<platform>-<arch>/sherpa-onnx.node`. Only the build
        // machine's platform package is installed (an optional dependency filtered by os/cpu), and
        // the release builds each platform on its own runner (.github/workflows/release.yml), so
        // the AppImage gets sherpa-onnx-linux-x64 and the `.dmg` an unused sherpa-onnx-darwin-arm64
        // that the signing step signs like better-sqlite3's prebuild.
        // uiohook-napi (the capture gesture, docs/specs/2026-12-03-screenshot-to-session.md) loads
        // its N-API prebuild from disk through node-gyp-build.
        asarUnpack: [
          '**/node_modules/better-sqlite3/**',
          '**/node_modules/node-pty/**',
          '**/node_modules/serve-sim/**',
          '**/node_modules/ws/**',
          '**/node_modules/sherpa-onnx-*/**',
          '**/node_modules/uiohook-napi/**',
        ],
        npmRebuild: false,
      },

      // The Electron main process externalizes @kermanych/api (see the esbuild bundle),
      // which pulls in NestJS, native better-sqlite3 and @kermanych/{core,cloud} through
      // `workspace:*` deps. `pnpm deploy` is the only thing that flattens that graph into a
      // self-contained node_modules; we then hand it to electron-builder to pack.
      async beforePackaging({ appPaths, unpackagedDir }: { appPaths: { appDir: string }; unpackagedDir: string }) {
        // whisper-server for the mac extraResources above. Here rather than in `build` because
        // only packaging needs it and the script has to run before electron-builder copies the
        // file; it returns at once when the binary already matches the pinned whisper.cpp.
        if (process.platform === 'darwin') {
          execFileSync('bash', [WHISPER_BUILD_SCRIPT], { stdio: 'inherit' });
        }

        const repoRoot = resolve(appPaths.appDir, '..', '..');
        const deployTmp = join(unpackagedDir, '..', 'deploy-tmp');
        rmSync(deployTmp, { recursive: true, force: true });
        mkdirSync(deployTmp, { recursive: true });

        // --legacy: pnpm 10 refuses to deploy non-injected workspaces otherwise.
        // node-linker=hoisted: real files (no symlinks asar cannot follow into the store).
        // --ignore-scripts: the deployed tree needs no lifecycle scripts — better-sqlite3's
        //   N-API prebuilds load as-is under Electron's ABI (see builder.asarUnpack above).
        execFileSync(
          'pnpm',
          [
            '--filter=@kermanych/ui',
            '--prod',
            '--legacy',
            '--config.node-linker=hoisted',
            '--ignore-scripts',
            'deploy',
            deployTmp,
          ],
          { cwd: repoRoot, stdio: 'inherit' },
        );

        const dest = join(unpackagedDir, 'node_modules');
        rmSync(dest, { recursive: true, force: true });
        renameSync(join(deployTmp, 'node_modules'), dest);
        rmSync(deployTmp, { recursive: true, force: true });

        // node-pty 1.1.0's tarball ships prebuilds/<platform>/spawn-helper without the exec
        // bit; every terminal spawn then fails with «posix_spawnp failed». The api restores
        // the bit at runtime too (terminal.service.ts), but an app bundle must not depend on
        // being writable.
        const ptyPrebuilds = join(dest, 'node-pty', 'prebuilds');
        if (existsSync(ptyPrebuilds)) {
          for (const platform of readdirSync(ptyPrebuilds)) {
            const helper = join(ptyPrebuilds, platform, 'spawn-helper');
            if (existsSync(helper)) chmodSync(helper, 0o755);
          }
        }

        // node-pty 1.1 ships no Linux prebuild, and the deploy above ran no install scripts.
        // Compile it in place unless the tree already carries a build (pnpm can restore one
        // from its side-effects cache). N-API, so headers of the build machine's Node suffice
        // for Electron too.
        const ptyDir = join(dest, 'node-pty');
        const ptyPrebuilt = join(ptyPrebuilds, `${process.platform}-${process.arch}`, 'pty.node');
        const ptyBuilt = join(ptyDir, 'build', 'Release', 'pty.node');
        if (existsSync(ptyDir) && !existsSync(ptyPrebuilt) && !existsSync(ptyBuilt)) {
          execFileSync('npx', ['--yes', 'node-gyp', 'rebuild'], { cwd: ptyDir, stdio: 'inherit' });
        }

        // Quasar keeps `workspace:*` specifiers in the generated manifest; rewrite them to
        // '*' so electron-builder's production-dependency scan accepts them (the packages are
        // already present in node_modules from the deploy above).
        const pkgPath = join(unpackagedDir, 'package.json');
        if (existsSync(pkgPath)) {
          const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
            dependencies?: Record<string, string>;
          };
          if (pkg.dependencies) {
            for (const [name, spec] of Object.entries(pkg.dependencies)) {
              if (typeof spec === 'string' && spec.startsWith('workspace:')) {
                pkg.dependencies[name] = '*';
              }
            }
            writeFileSync(pkgPath, JSON.stringify(pkg));
          }
        }
      },
    },
  };
});
