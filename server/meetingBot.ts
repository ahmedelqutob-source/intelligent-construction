import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import type { GoogleGenAI, Part } from '@google/genai';
import sparticuzChromium, { inflate as inflateSparticuz, setupLambdaEnvironment } from '@sparticuz/chromium';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import type {
  MeetingBotSettings,
  MeetingBotStatus,
  MeetingBrowserCapabilities,
  MeetingBrowserMode,
  MeetingPlatform,
  MeetingSession,
  MeetingTranscriptSegment,
} from '../src/types/pmo.ts';
import { detectMeetingPlatform, transcodeAudioBufferToMp3 } from './emailProcessing.ts';

let pendingSparticuzSetup: Promise<{
  executablePath: string;
  args: string[];
  env: Record<string, string | undefined>;
}> | null = null;

function isExistingFile(filePath: string | undefined): filePath is string {
  if (!filePath) return false;
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function hasSystemDesktopLibs(): boolean {
  // Windows and macOS always provide native OS desktop/graphics libraries for Chromium
  if (process.platform !== 'linux') return true;
  const libCandidates = [
    '/lib/x86_64-linux-gnu/libglib-2.0.so.0',
    '/usr/lib/x86_64-linux-gnu/libglib-2.0.so.0',
    '/usr/lib64/libglib-2.0.so.0',
    '/lib64/libglib-2.0.so.0',
  ];
  return libCandidates.some((p) => isExistingFile(p));
}

function findChromiumExecutableInCacheDir(cacheDir: string): string | null {
  if (!cacheDir) return null;
  const isWin = process.platform === 'win32';
  const isMac = process.platform === 'darwin';

  const directCandidates = isWin
    ? [
        path.join(cacheDir, 'chrome-win64', 'chrome.exe'),
        path.join(cacheDir, 'chrome-win', 'chrome.exe'),
        path.join(cacheDir, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe'),
      ]
    : isMac
      ? [
          path.join(cacheDir, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
          path.join(cacheDir, 'chrome-mac-x64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
          path.join(cacheDir, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
          path.join(cacheDir, 'chrome-headless-shell-mac-arm64', 'chrome-headless-shell'),
          path.join(cacheDir, 'chrome-headless-shell-mac-x64', 'chrome-headless-shell'),
        ]
      : [
          path.join(cacheDir, 'chrome-linux64', 'chrome'),
          path.join(cacheDir, 'chrome-headless-shell-linux64', 'chrome-headless-shell'),
        ];

  for (const candidate of directCandidates) {
    if (isExistingFile(candidate)) return candidate;
  }

  try {
    const entries = fs
      .readdirSync(cacheDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && (d.name.startsWith('chromium-') || d.name.startsWith('chromium_headless_shell-')))
      .map((d) => d.name)
      .sort((a, b) => {
        const aFull = a.startsWith('chromium-') ? 1 : 0;
        const bFull = b.startsWith('chromium-') ? 1 : 0;
        if (aFull !== bFull) return bFull - aFull;
        return b.localeCompare(a);
      });

    for (const dirName of entries) {
      const subCandidates = isWin
        ? [
            path.join(cacheDir, dirName, 'chrome-win64', 'chrome.exe'),
            path.join(cacheDir, dirName, 'chrome-win', 'chrome.exe'),
            path.join(cacheDir, dirName, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe'),
          ]
        : isMac
          ? [
              path.join(cacheDir, dirName, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
              path.join(cacheDir, dirName, 'chrome-mac-x64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
              path.join(cacheDir, dirName, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
              path.join(cacheDir, dirName, 'chrome-headless-shell-mac-arm64', 'chrome-headless-shell'),
              path.join(cacheDir, dirName, 'chrome-headless-shell-mac-x64', 'chrome-headless-shell'),
            ]
          : [
              path.join(cacheDir, dirName, 'chrome-linux64', 'chrome'),
              path.join(cacheDir, dirName, 'chrome-linux', 'chrome'),
              path.join(cacheDir, dirName, 'chrome-headless-shell-linux64', 'chrome-headless-shell'),
            ];
      for (const candidate of subCandidates) {
        if (isExistingFile(candidate)) return candidate;
      }
    }
  } catch {
    // directory absent or unreadable
  }
  return null;
}

function scanAvailableChromiumBinaries(): string[] {
  const results: string[] = [];
  const addIfExists = (p: string | undefined) => {
    if (isExistingFile(p) && !results.includes(p)) {
      results.push(p);
    }
  };

  addIfExists(process.env.CHROMIUM_EXECUTABLE_PATH);

  try {
    addIfExists(chromium.executablePath());
  } catch {
    // ignore default lookup errors
  }

  const isWin = process.platform === 'win32';
  const isMac = process.platform === 'darwin';

  const cacheRoots = isWin
    ? [
        process.env.PLAYWRIGHT_BROWSERS_PATH || '',
        process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'ms-playwright') : '',
        path.join(os.homedir(), 'AppData', 'Local', 'ms-playwright'),
        path.join(os.homedir(), '.cache', 'ms-playwright'),
      ].filter(Boolean)
    : isMac
      ? [
          process.env.PLAYWRIGHT_BROWSERS_PATH || '',
          path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright'),
          path.join(os.homedir(), '.cache', 'ms-playwright'),
        ].filter(Boolean)
      : [
          process.env.PLAYWRIGHT_BROWSERS_PATH || '',
          '/ms-playwright',
          path.join(os.homedir(), '.cache', 'ms-playwright'),
          '/www-data-home/.cache/ms-playwright',
          '/root/.cache/ms-playwright',
        ].filter(Boolean);

  for (const rootDir of cacheRoots) {
    const found = findChromiumExecutableInCacheDir(rootDir);
    if (found) addIfExists(found);
  }

  const systemCandidates = isWin
    ? [
        path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
        path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      ].filter(Boolean)
    : isMac
      ? [
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
          '/Applications/Chromium.app/Contents/MacOS/Chromium',
        ]
      : [
          '/usr/bin/chromium',
          '/usr/bin/chromium-browser',
          '/usr/bin/google-chrome',
          '/usr/bin/google-chrome-stable',
        ];

  for (const sysExe of systemCandidates) {
    addIfExists(sysExe);
  }

  return results;
}

async function prepareSparticuzChromium() {
  if (!pendingSparticuzSetup) {
    pendingSparticuzSetup = (async () => {
      const binDir = path.join(process.cwd(), 'node_modules', '@sparticuz', 'chromium', 'bin');
      const al2023LibDir = path.join(os.tmpdir(), 'al2023', 'lib');
      const al2023Archive = path.join(binDir, 'al2023.tar.br');
      if (!fs.existsSync(al2023LibDir) && isExistingFile(al2023Archive)) {
        await inflateSparticuz(al2023Archive);
      }
      setupLambdaEnvironment(al2023LibDir);
      const executablePath = await sparticuzChromium.executablePath();
      const filteredArgs = sparticuzChromium.args.filter(
        (arg) =>
          arg !== '--disable-web-security' &&
          arg !== '--single-process' &&
          !arg.startsWith('--headless=')
      );
      return {
        executablePath,
        args: filteredArgs,
        env: {
          ...process.env,
          LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH,
          FONTCONFIG_PATH: process.env.FONTCONFIG_PATH,
        },
      };
    })().catch((err) => {
      pendingSparticuzSetup = null;
      throw err;
    });
  }
  return pendingSparticuzSetup;
}

export function getMeetingBrowserCapabilities(): MeetingBrowserCapabilities {
  const isWin = process.platform === 'win32';
  const isMac = process.platform === 'darwin';
  const hasLinuxDisplay =
    process.platform === 'linux' && Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
  const supportsDesktopBrowser = isWin || isMac || hasLinuxDisplay;

  const envMode = (process.env.MEETING_BOT_MODE || '').trim().toLowerCase();
  const envHeadless = (process.env.MEETING_BOT_HEADLESS || '').trim().toLowerCase();
  let defaultMode: MeetingBrowserMode = 'headless';
  if (
    supportsDesktopBrowser &&
    (envMode === 'desktop' || envMode === 'headed' || envHeadless === 'false' || envHeadless === '0')
  ) {
    defaultMode = 'desktop';
  }

  const profileDir =
    process.env.MEETING_BOT_PROFILE_DIR?.trim() ||
    path.join(process.cwd(), '.pmo-data', 'meeting-browser-profile');

  return {
    platform: process.platform,
    supportsDesktopBrowser,
    profileDir,
    defaultMode,
  };
}

interface LaunchedBrowserContext {
  browser: Browser | null;
  context: BrowserContext;
  isPersistent: boolean;
  effectiveMode: MeetingBrowserMode;
}

interface BrowserLaunchStrategy {
  label: string;
  effectiveMode: MeetingBrowserMode;
  launch: () => Promise<LaunchedBrowserContext>;
}

function getPlatformUserAgent(): string {
  return process.platform === 'win32'
    ? 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
    : process.platform === 'darwin'
      ? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
      : 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
}

function isPersistentProfileBusy(): boolean {
  for (const rt of activeRuntimes.values()) {
    if (rt.isPersistent && !rt.closing) return true;
  }
  return Boolean(activeLoginContext);
}

function buildBrowserLaunchStrategies(options?: {
  mode?: MeetingBrowserMode;
  usePersistentProfile?: boolean;
  preferredBrowser?: 'auto' | 'chrome' | 'msedge' | 'chromium';
}): BrowserLaunchStrategy[] {
  const isLinux = process.platform === 'linux';
  const isWin = process.platform === 'win32';
  const caps = getMeetingBrowserCapabilities();
  const requestedMode: MeetingBrowserMode = options?.mode ?? caps.defaultMode;
  const canUseDesktop = requestedMode === 'desktop' && caps.supportsDesktopBrowser;
  const preferredBrowser = options?.preferredBrowser ?? 'auto';
  const allowPersistent = Boolean(options?.usePersistentProfile) && canUseDesktop && !isPersistentProfileBusy();
  const userAgent = getPlatformUserAgent();

  const baseMediaArgs = [
    ...(isLinux ? ['--no-sandbox', '--disable-dev-shm-usage'] : []),
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
    '--disable-blink-features=AutomationControlled',
    '--disable-background-networking',
  ];
  const headlessExtraArgs = ['--disable-extensions'];
  const strategies: BrowserLaunchStrategy[] = [];

  const createEphemeralLauncher = (
    headless: boolean,
    launchOpts: Parameters<typeof chromium.launch>[0]
  ): (() => Promise<LaunchedBrowserContext>) => {
    return async () => {
      const browser = await chromium.launch({ ...launchOpts, headless });
      const context = await browser.newContext({
        viewport: { width: 1280, height: 720 },
        permissions: ['microphone', 'camera'],
        userAgent,
      });
      return { browser, context, isPersistent: false, effectiveMode: headless ? 'headless' : 'desktop' };
    };
  };

  const createPersistentDesktopLauncher = (
    launchOpts: Omit<Parameters<typeof chromium.launchPersistentContext>[1], 'headless' | 'viewport' | 'permissions' | 'userAgent'>
  ): (() => Promise<LaunchedBrowserContext>) => {
    return async () => {
      fs.mkdirSync(caps.profileDir, { recursive: true });
      const context = await chromium.launchPersistentContext(caps.profileDir, {
        ...launchOpts,
        headless: false,
        viewport: { width: 1280, height: 720 },
        permissions: ['microphone', 'camera'],
        userAgent,
      });
      return { browser: null, context, isPersistent: true, effectiveMode: 'desktop' };
    };
  };

  // =========================================================================
  // REAL DESKTOP BROWSER MODE (Windows / macOS / Linux Desktop)
  // =========================================================================
  if (canUseDesktop) {
    const explicitExe = process.env.CHROMIUM_EXECUTABLE_PATH?.trim();
    const desktopChannels: Array<'chrome' | 'msedge' | 'chromium'> =
      preferredBrowser === 'chrome'
        ? ['chrome', 'msedge', 'chromium']
        : preferredBrowser === 'msedge'
          ? ['msedge', 'chrome', 'chromium']
          : preferredBrowser === 'chromium'
            ? ['chromium', 'chrome', 'msedge']
            : ['chrome', 'msedge', 'chromium'];

    // 1. Explicit executable override in desktop mode
    if (isExistingFile(explicitExe)) {
      if (allowPersistent) {
        strategies.push({
          label: `desktop-profile-custom(${path.basename(explicitExe)})`,
          effectiveMode: 'desktop',
          launch: createPersistentDesktopLauncher({
            executablePath: explicitExe,
            args: baseMediaArgs,
          }),
        });
      }
      strategies.push({
        label: `desktop-custom(${path.basename(explicitExe)})`,
        effectiveMode: 'desktop',
        launch: createEphemeralLauncher(false, {
          executablePath: explicitExe,
          args: baseMediaArgs,
        }),
      });
    }

    // 2. Installed desktop Google Chrome / Microsoft Edge / Playwright Chromium
    for (const channel of desktopChannels) {
      if (allowPersistent) {
        strategies.push({
          label: `desktop-profile-${channel}`,
          effectiveMode: 'desktop',
          launch: createPersistentDesktopLauncher({
            channel,
            args: baseMediaArgs,
          }),
        });
      }
      strategies.push({
        label: `desktop-${channel}`,
        effectiveMode: 'desktop',
        launch: createEphemeralLauncher(false, {
          channel,
          args: baseMediaArgs,
        }),
      });
    }

    // 3. Direct desktop executables found on disk (chrome.exe, msedge.exe, etc.)
    for (const exePath of scanAvailableChromiumBinaries()) {
      if (exePath === explicitExe) continue;
      if (/headless-shell/i.test(path.basename(exePath))) continue;
      strategies.push({
        label: `desktop-local(${path.basename(exePath)})`,
        effectiveMode: 'desktop',
        launch: createEphemeralLauncher(false, {
          executablePath: exePath,
          args: baseMediaArgs,
        }),
      });
    }
  }

  // =========================================================================
  // HEADLESS MODE (Primary on Cloud Linux, and automatic fallback on Desktop)
  // =========================================================================
  const headlessArgs = [...baseMediaArgs, ...headlessExtraArgs];

  if (hasSystemDesktopLibs()) {
    const explicitExe = process.env.CHROMIUM_EXECUTABLE_PATH?.trim();
    if (isExistingFile(explicitExe)) {
      strategies.push({
        label: `custom-exe(${path.basename(explicitExe)})`,
        effectiveMode: 'headless',
        launch: createEphemeralLauncher(true, {
          executablePath: explicitExe,
          args: headlessArgs,
        }),
      });
    }

    if (!isLinux) {
      try {
        const managedExe = chromium.executablePath();
        if (isExistingFile(managedExe)) {
          strategies.push({
            label: 'playwright-chromium-full',
            effectiveMode: 'headless',
            launch: createEphemeralLauncher(true, {
              channel: 'chromium',
              args: headlessArgs,
            }),
          });
          strategies.push({
            label: 'playwright-chromium-default',
            effectiveMode: 'headless',
            launch: createEphemeralLauncher(true, {
              args: isWin ? [...headlessArgs, '--disable-gpu'] : headlessArgs,
            }),
          });
        }
      } catch {
        // ignore if managed binary is not installed yet
      }

      const headlessChannels: Array<'msedge' | 'chrome'> =
        preferredBrowser === 'chrome' ? ['chrome', 'msedge'] : ['msedge', 'chrome'];
      for (const channel of headlessChannels) {
        strategies.push({
          label: `channel-${channel}`,
          effectiveMode: 'headless',
          launch: createEphemeralLauncher(true, {
            channel,
            args: headlessArgs,
          }),
        });
      }

      for (const exePath of scanAvailableChromiumBinaries()) {
        if (exePath === explicitExe) continue;
        strategies.push({
          label: `local-exe(${path.basename(exePath)})`,
          effectiveMode: 'headless',
          launch: createEphemeralLauncher(true, {
            executablePath: exePath,
            args: isWin ? [...headlessArgs, '--disable-gpu', '--no-sandbox'] : headlessArgs,
          }),
        });
      }
    } else {
      try {
        const managedExe = chromium.executablePath();
        if (isExistingFile(managedExe)) {
          strategies.push({
            label: 'playwright-managed-linux',
            effectiveMode: 'headless',
            launch: createEphemeralLauncher(true, {
              args: headlessArgs,
            }),
          });
        }
      } catch {
        // ignore
      }

      for (const exePath of scanAvailableChromiumBinaries()) {
        if (exePath === explicitExe) continue;
        strategies.push({
          label: `linux-exe(${path.basename(exePath)})`,
          effectiveMode: 'headless',
          launch: createEphemeralLauncher(true, {
            executablePath: exePath,
            args: headlessArgs,
          }),
        });
      }
    }
  }

  // Linux fallback: self-contained serverless Chromium (@sparticuz/chromium)
  if (isLinux) {
    strategies.push({
      label: 'sparticuz-chromium',
      effectiveMode: 'headless',
      launch: async () => {
        const sparticuzCfg = await prepareSparticuzChromium();
        const browser = await chromium.launch({
          headless: true,
          executablePath: sparticuzCfg.executablePath,
          env: sparticuzCfg.env,
          args: [...sparticuzCfg.args, ...headlessArgs],
        });
        const context = await browser.newContext({
          viewport: { width: 1280, height: 720 },
          permissions: ['microphone', 'camera'],
          userAgent,
        });
        return { browser, context, isPersistent: false, effectiveMode: 'headless' };
      },
    });
  }

  return strategies;
}

let activeLoginContext: BrowserContext | null = null;

export async function openMeetingProfileLoginBrowser(options?: {
  preferredBrowser?: 'auto' | 'chrome' | 'msedge' | 'chromium';
  startUrl?: string;
}): Promise<{ profileDir: string; browserLabel: string; startUrl: string }> {
  const caps = getMeetingBrowserCapabilities();
  if (!caps.supportsDesktopBrowser) {
    throw new Error(
      'Real desktop browser sign-in requires running this app locally on Windows or macOS (cloud Linux servers have no desktop screen).'
    );
  }
  if (isPersistentProfileBusy()) {
    throw new Error(
      'The persistent meeting browser profile is currently open (either in an active meeting or another sign-in window). Close it first and try again.'
    );
  }

  const startUrl =
    options?.startUrl && /^https:\/\//i.test(options.startUrl)
      ? options.startUrl
      : 'https://teams.microsoft.com/';
  const preferred = options?.preferredBrowser ?? 'auto';
  const channels: Array<'chrome' | 'msedge' | 'chromium'> =
    preferred === 'chrome'
      ? ['chrome', 'msedge', 'chromium']
      : preferred === 'msedge'
        ? ['msedge', 'chrome', 'chromium']
        : preferred === 'chromium'
          ? ['chromium', 'chrome', 'msedge']
          : ['chrome', 'msedge', 'chromium'];

  fs.mkdirSync(caps.profileDir, { recursive: true });
  const errors: string[] = [];

  for (const channel of channels) {
    try {
      const ctx = await chromium.launchPersistentContext(caps.profileDir, {
        channel,
        headless: false,
        viewport: null,
        permissions: ['microphone', 'camera'],
        args: ['--disable-blink-features=AutomationControlled'],
      });
      activeLoginContext = ctx;
      ctx.on('close', () => {
        if (activeLoginContext === ctx) activeLoginContext = null;
      });
      const page = ctx.pages()[0] || (await ctx.newPage());
      await page.goto(startUrl, { waitUntil: 'commit', timeout: 25000 }).catch(() => undefined);
      return { profileDir: caps.profileDir, browserLabel: channel, startUrl };
    } catch (err) {
      errors.push(`${channel}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  throw new Error(`Could not open desktop browser for sign-in (${errors.join(' | ')}).`);
}

interface ActiveBotRuntime {
  sessionId: string;
  browser: Browser | null;
  context: BrowserContext;
  isPersistent: boolean;
  page: Page;
  audioChunks: Buffer[];
  chunkCounter: number;
  pollInterval?: ReturnType<typeof setInterval>;
  maxDurationTimer?: ReturnType<typeof setTimeout>;
  closing: boolean;
}

const activeRuntimes = new Map<string, ActiveBotRuntime>();

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) {
    return true;
  }
  const ipVer = net.isIP(h);
  if (ipVer === 4) {
    const parts = h.split('.').map(Number);
    if (parts[0] === 10) return true;
    if (parts[0] === 127) return true;
    if (parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
  }
  if (ipVer === 6) {
    if (h === '::1' || h === '::' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80:')) {
      return true;
    }
  }
  return false;
}

export function validateAndNormalizeMeetingUrl(rawUrl: string): {
  valid: boolean;
  normalizedUrl: string;
  platform: MeetingPlatform;
  error?: string;
} {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { valid: false, normalizedUrl: '', platform: 'Other', error: 'Invalid meeting URL format.' };
  }

  if (parsed.protocol !== 'https:') {
    return { valid: false, normalizedUrl: '', platform: 'Other', error: 'Only HTTPS meeting links are permitted.' };
  }

  if (parsed.username || parsed.password) {
    return { valid: false, normalizedUrl: '', platform: 'Other', error: 'Credentials inside meeting URLs are not permitted.' };
  }

  if (isPrivateOrLoopbackHost(parsed.hostname)) {
    return { valid: false, normalizedUrl: '', platform: 'Other', error: 'Private or internal network addresses are blocked.' };
  }

  const platform = detectMeetingPlatform(parsed.toString());
  if (!platform) {
    return {
      valid: false,
      normalizedUrl: '',
      platform: 'Other',
      error:
        'Meeting URL host is not on the supported online meeting platform list (Zoom, Microsoft Teams, Google Meet, Webex, Jitsi / 8x8, Whereby).',
    };
  }

  // Rewrite Zoom desktop launch links (/j/<id>) to web client (/wc/join/<id>) so Chromium never hangs on custom scheme dialog
  if (platform === 'Zoom' && /^\/j\/(\d+)/i.test(parsed.pathname)) {
    const meetingDigits = /^\/j\/(\d+)/i.exec(parsed.pathname)?.[1];
    if (meetingDigits) {
      parsed.pathname = `/wc/join/${meetingDigits}`;
    }
  }

  return {
    valid: true,
    normalizedUrl: parsed.toString(),
    platform,
  };
}

const IN_PAGE_AUDIO_CAPTURE_SCRIPT = `
(() => {
  // Prevent meeting launcher pages (e.g. Teams / Zoom desktop launchers) from closing the headless tab
  try {
    window.close = () => {};
  } catch {}

  // Only hook audio in the top-level meeting document; initializing AudioContext inside hidden iframes
  // during initial redirect hops can exceed Chromium's AudioContext limit or crash headless renderers.
  if (window !== window.top) return;
  if (window.__pmoAudioHooked) return;
  window.__pmoAudioHooked = true;

  let ctx = null;
  let dest = null;
  let recorder = null;
  let flushTimer = null;
  const connectedStreams = new WeakSet();
  const connectedElements = new WeakSet();

  function ensureAudioPipeline() {
    if (ctx && dest) return true;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return false;
      ctx = new AudioCtx();
      dest = ctx.createMediaStreamDestination();
      startSegmentLoop();
      return true;
    } catch {
      return false;
    }
  }

  function hookStream(stream) {
    if (!stream || connectedStreams.has(stream)) return;
    try {
      const audioTracks = stream.getAudioTracks();
      if (!audioTracks || audioTracks.length === 0) return;
      if (!ensureAudioPipeline()) return;
      connectedStreams.add(stream);
      const src = ctx.createMediaStreamSource(new MediaStream(audioTracks));
      src.connect(dest);
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    } catch {}
  }

  function hookMediaElement(el) {
    if (!el || connectedElements.has(el)) return;
    connectedElements.add(el);
    try {
      if (el.srcObject) hookStream(el.srcObject);
    } catch {}
  }

  // Intercept WebRTC remote audio tracks (lazily creates AudioContext only once real audio arrives)
  const OrigRTC = window.RTCPeerConnection;
  if (OrigRTC) {
    window.RTCPeerConnection = function (...args) {
      const pc = new OrigRTC(...args);
      pc.addEventListener('track', (ev) => {
        if (ev.track && ev.track.kind === 'audio') {
          if (ev.streams && ev.streams[0]) {
            hookStream(ev.streams[0]);
          } else {
            hookStream(new MediaStream([ev.track]));
          }
        }
      });
      return pc;
    };
    window.RTCPeerConnection.prototype = OrigRTC.prototype;
  }

  // Poll DOM media elements for srcObject streams after page load
  setInterval(() => {
    try {
      if (document.readyState === 'loading') return;
      document.querySelectorAll('audio, video').forEach((el) => {
        if (el.srcObject) hookStream(el.srcObject);
        hookMediaElement(el);
      });
      if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
    } catch {}
  }, 2000);

  function startSegmentLoop() {
    if (recorder || !dest || typeof MediaRecorder === 'undefined') return;
    try {
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : 'audio/webm';
      recorder = new MediaRecorder(dest.stream, { mimeType });
      recorder.ondataavailable = async (ev) => {
        if (!ev.data || ev.data.size < 800) return;
        try {
          const buf = await ev.data.arrayBuffer();
          const bytes = new Uint8Array(buf);
          let binary = '';
          const chunkSize = 0x8000;
          for (let i = 0; i < bytes.length; i += chunkSize) {
            binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
          }
          const b64 = btoa(binary);
          if (typeof window.__pmoPushAudioChunk === 'function') {
            window.__pmoPushAudioChunk(b64, ev.data.type || 'audio/webm');
          }
        } catch {}
      };
      recorder.start();
      flushTimer = setInterval(() => {
        if (recorder && recorder.state === 'recording') {
          recorder.stop();
          setTimeout(() => {
            if (window.__pmoKeepRecording && ctx) {
              try {
                recorder.start();
              } catch {}
            }
          }, 120);
        }
      }, 20000);
    } catch {}
  }

  window.__pmoKeepRecording = true;
  window.__pmoStopAudioCapture = () => {
    window.__pmoKeepRecording = false;
    if (flushTimer) clearInterval(flushTimer);
    if (recorder && recorder.state === 'recording') {
      try { recorder.stop(); } catch {}
    }
  };
})();
`;

async function inspectMeetingPageState(page: Page, platform: MeetingPlatform): Promise<{
  status?: MeetingBotStatus;
  detail?: string;
}> {
  const bodyText = await page
    .evaluate(() => (document.body ? document.body.innerText.slice(0, 4000) : ''))
    .catch(() => '');
  const lower = bodyText.toLowerCase();

  if (
    /captcha|verify you are human|unusual traffic|robot check/i.test(lower) ||
    /sign in to join|sign in required|you must sign in|login to join/i.test(lower)
  ) {
    return {
      status: 'Blocked (Login/CAPTCHA)',
      detail: `${platform} requires authenticated account sign-in or CAPTCHA verification that cannot be bypassed by an unauthenticated guest bot.`,
    };
  }

  if (
    /this meeting has ended|meeting has been ended|you left the meeting|call ended|thanks for joining/i.test(lower)
  ) {
    return {
      status: 'Completed',
      detail: `${platform} indicated the meeting has ended.`,
    };
  }

  if (
    /waiting for the host|host will let you in|asking to be let in|someone in the meeting should let you in|waiting room|let you in soon|wait until someone lets you in|wait for someone to let you in|know you're waiting|waiting to be admitted|someone will let you in|let people in the meeting know|we've let people in the meeting know|when the meeting starts, we'll let people know/i.test(
      lower
    )
  ) {
    return {
      status: 'Waiting in Lobby',
      detail: `Bot is in the ${platform} waiting room/lobby awaiting host admission.`,
    };
  }

  if (
    /you can't join this call|couldn't join|invalid meeting|meeting id is not valid|does not exist/i.test(lower)
  ) {
    return {
      status: 'Failed',
      detail: `${platform} rejected the join request (invalid or expired meeting link).`,
    };
  }

  // Detect active meeting UI markers
  if (
    platform === 'Jitsi / WebRTC' &&
    (/leave the meeting|toggle microphone|participants|raise hand/i.test(lower) ||
      (await page.locator('[aria-label*="Leave" i], [data-testid*="hangup" i]').count().catch(() => 0)) > 0)
  ) {
    return {
      status: 'Admitted & Recording',
      detail: 'Connected inside Jitsi room; capturing WebRTC audio & screen frames.',
    };
  }

  if (
    platform === 'Zoom' &&
    ((await page.locator('#wc-footer, button[aria-label*="Leave" i], button:has-text("Leave")').count().catch(() => 0)) > 0)
  ) {
    return {
      status: 'Admitted & Recording',
      detail: 'Admitted to Zoom Web client; capturing audio & screen frames.',
    };
  }

  if (
    platform === 'Microsoft Teams' &&
    ((await page.locator('button[aria-label*="Leave" i], #hangup-button').count().catch(() => 0)) > 0)
  ) {
    return {
      status: 'Admitted & Recording',
      detail: 'Admitted to Teams Web meeting; capturing audio & screen frames.',
    };
  }

  if (
    platform === 'Google Meet' &&
    ((await page.locator('button[aria-label*="Leave call" i]').count().catch(() => 0)) > 0)
  ) {
    return {
      status: 'Admitted & Recording',
      detail: 'Admitted to Google Meet call; capturing audio & screen frames.',
    };
  }

  return {};
}

async function performPlatformJoinSteps(
  page: Page,
  platform: MeetingPlatform,
  botName: string,
  onProgress?: (detail: string) => void
) {
  // Teams / Zoom / Meet SPAs can take 12-25s of client redirects before rendering prejoin inputs
  const nameSelectors = [
    'input[data-tid="prejoin-display-name-input"]',
    'input[aria-label="Your name"]',
    'input[placeholder*="Type your name" i]',
    'input[placeholder*="your name" i]',
    'input[placeholder*="Enter your name" i]',
    'input[placeholder*="name" i]',
    '#input-for-name',
    'input[data-testid="prejoin.inputName"]',
  ];
  const joinSelectors =
    platform === 'Microsoft Teams'
      ? [
          'button[data-tid="prejoin-join-button"]',
          '[data-testid="prejoin.joinMeeting"]',
          'button:has-text("Join now")',
          'button:has-text("Ask to join")',
        ]
      : [
          'button[data-tid="prejoin-join-button"]',
          '[data-testid="prejoin.joinMeeting"]',
          'button.preview-join-button',
          'button:has-text("Join meeting")',
          'button:has-text("Join now")',
          'button:has-text("Ask to join")',
          'button:has-text("Join")',
        ];

  let enteredPrejoin = false;
  let clickedTeamsWeb = false;
  for (let round = 0; round < 16; round++) {
    if (page.isClosed()) break;
    await page.waitForTimeout(2200);
    if (page.isClosed()) break;

    // Dismiss cookie banners if visible
    for (const selector of [
      'button:has-text("Accept")',
      'button:has-text("Accept All")',
      'button:has-text("Got it")',
      'button:has-text("Agree")',
    ]) {
      const btn = page.locator(selector).first();
      if ((await btn.count().catch(() => 0)) > 0 && (await btn.isVisible().catch(() => false))) {
        await btn.click({ timeout: 1500 }).catch(() => undefined);
      }
    }

    if (platform === 'Microsoft Teams') {
      let clickedWebLauncher = false;
      for (const sel of [
        'button:has-text("Continue on this browser")',
        'a:has-text("Continue on this browser")',
        'button:has-text("Join on the web instead")',
        '[data-tid="joinOnWeb"]',
      ]) {
        const el = page.locator(sel).first();
        if ((await el.count().catch(() => 0)) > 0 && (await el.isVisible().catch(() => false))) {
          await el.click({ timeout: 3000 }).catch(() => undefined);
          clickedWebLauncher = true;
          if (!clickedTeamsWeb) {
            clickedTeamsWeb = true;
            onProgress?.('Selected "Continue on this browser" on Microsoft Teams launcher; loading web pre-join screen...');
          }
          break;
        }
      }
      // Wait for Teams web client redirect before scanning for pre-join inputs
      if (clickedWebLauncher) {
        continue;
      }
    }

    let filledName = false;
    for (const nameSel of nameSelectors) {
      const input = page.locator(nameSel).first();
      if ((await input.count().catch(() => 0)) > 0 && (await input.isVisible().catch(() => false))) {
        await input.fill(botName).catch(() => undefined);
        await page.waitForTimeout(500);
        filledName = true;
        break;
      }
    }

    let clickedJoin = false;
    for (const joinSel of joinSelectors) {
      const btn = page.locator(joinSel).first();
      if ((await btn.count().catch(() => 0)) > 0 && (await btn.isVisible().catch(() => false))) {
        await btn.click({ timeout: 3000 }).catch(() => undefined);
        await page.waitForTimeout(2500);
        clickedJoin = true;
        break;
      }
    }

    if (filledName || clickedJoin) {
      enteredPrejoin = true;
      onProgress?.(
        `Submitted display name "${botName}" and clicked Join on ${platform}; awaiting lobby admission or active audio...`
      );
      break;
    }

    // Stop polling early if already blocked or inside lobby/meeting
    const earlyCheck = await inspectMeetingPageState(page, platform).catch(() => ({ status: undefined }));
    if (earlyCheck.status) break;
  }

  if (!enteredPrejoin && !page.isClosed()) {
    await page.waitForTimeout(1000);
  }
}

export async function startMeetingBotSession(params: {
  session: MeetingSession;
  settings?: Partial<MeetingBotSettings>;
  ai: GoogleGenAI | null;
  generateWithRetry: (ai: GoogleGenAI, req: any) => Promise<any>;
  saveMedia: (id: string, media: { buffer: Buffer; mimeType: string; fileName?: string }) => void;
  nowTimestamp: () => string;
  onStateChanged: () => void;
  onAutoFinalize: (sessionId: string) => Promise<void>;
}): Promise<void> {
  const { session, settings, ai, generateWithRetry, saveMedia, nowTimestamp, onStateChanged, onAutoFinalize } = params;

  if (activeRuntimes.has(session.id)) return;

  const validated = validateAndNormalizeMeetingUrl(session.joinUrl);
  if (!validated.valid) {
    session.status = 'Failed';
    session.statusDetail = validated.error || 'Invalid meeting link.';
    onStateChanged();
    return;
  }

  const caps = getMeetingBrowserCapabilities();
  const requestedMode: MeetingBrowserMode = session.browserMode ?? settings?.browserMode ?? caps.defaultMode;
  const effectiveDesktopAvailable = requestedMode === 'desktop' && caps.supportsDesktopBrowser;
  session.browserMode = effectiveDesktopAvailable ? 'desktop' : 'headless';

  session.status = 'Joining';
  session.startedAt = nowTimestamp();
  session.statusDetail = effectiveDesktopAvailable
    ? `Opening real desktop browser (${settings?.preferredBrowser && settings.preferredBrowser !== 'auto' ? settings.preferredBrowser : 'Chrome/Edge'}) to join ${validated.platform} as "${session.botDisplayName}"...`
    : requestedMode === 'desktop' && !caps.supportsDesktopBrowser
      ? `Real desktop browser mode requires running locally on Windows/macOS; launching headless Chromium on this server to join ${validated.platform}...`
      : `Launching headless Chromium to join ${validated.platform} as "${session.botDisplayName}"...`;
  onStateChanged();

  let launched: LaunchedBrowserContext | null = null;
  const closeLaunched = async (target: LaunchedBrowserContext | null) => {
    if (!target) return;
    if (target.browser) {
      await target.browser.close().catch(() => undefined);
    } else {
      await target.context.close().catch(() => undefined);
    }
  };

  try {
    let runtime!: ActiveBotRuntime;
    let page!: Page;

    const strategies = buildBrowserLaunchStrategies({
      mode: requestedMode,
      usePersistentProfile: settings?.usePersistentProfile ?? true,
      preferredBrowser: settings?.preferredBrowser ?? 'auto',
    });
    if (strategies.length === 0) {
      throw new Error(
        'No Chromium, Google Chrome, or Microsoft Edge binary was found. Run "npx playwright install chromium" or set CHROMIUM_EXECUTABLE_PATH in .env.'
      );
    }

    const attemptErrors: string[] = [];
    let navigated = false;

    for (const strategy of strategies) {
      let crashNote = '';
      try {
        launched = await strategy.launch();
        session.browserMode = launched.effectiveMode;
        const { browser, context, isPersistent } = launched;

        if (browser) {
          browser.on('disconnected', () => {
            if (!crashNote) crashNote = 'browser disconnected unexpectedly';
          });
        } else {
          context.on('close', () => {
            if (!crashNote) crashNote = 'desktop browser window closed';
          });
        }

        // Block OS desktop app-launcher custom URI schemes (msteams:, zoommtg:, webex:) so Windows/macOS
        // never triggers an external protocol prompt or closes the meeting tab during launcher redirects.
        await context.route('**/*', (route) => {
          const reqUrl = route.request().url();
          if (/^(msteams|ms-teams|msteams-teams|zoommtg|zoomus|webex|cisco-webex):/i.test(reqUrl)) {
            return route.abort();
          }
          return route.continue();
        });

        page = isPersistent && context.pages().length > 0 ? context.pages()[0] : await context.newPage();
        page.on('crash', () => {
          crashNote = 'page renderer crashed';
        });
        page.on('close', () => {
          if (!crashNote) crashNote = 'page target closed';
        });

        await page.addInitScript(IN_PAGE_AUDIO_CAPTURE_SCRIPT);

        runtime = {
          sessionId: session.id,
          browser,
          context,
          isPersistent,
          page,
          audioChunks: [],
          chunkCounter: 0,
          closing: false,
        };
        activeRuntimes.set(session.id, runtime);

        await page.exposeFunction('__pmoPushAudioChunk', async (base64Data: string, mimeType: string) => {
          if (runtime.closing || !base64Data) return;
          try {
            const buf = Buffer.from(base64Data, 'base64');
            if (buf.length < 1000) return;
            runtime.audioChunks.push(buf);
            const idx = ++runtime.chunkCounter;

            if (!ai) return;
            const mp3 = await transcodeAudioBufferToMp3(buf, '.webm');
            const audioBuf = mp3 || buf;
            const audioMime = mp3 ? 'audio/mp3' : mimeType || 'audio/webm';

            const resp = await generateWithRetry(ai, {
              model: 'gemini-3.5-transcribe',
              contents: {
                parts: [
                  { inlineData: { mimeType: audioMime, data: audioBuf.toString('base64') } },
                  {
                    text: `Transcribe any spoken words from segment #${idx} of online meeting "${session.title}". If the segment only contains silence or background noise with zero speech, respond with exactly SILENT.`,
                  },
                ],
              },
            });
            const spoken = String(resp?.text || '').trim();
            if (spoken && !/^silent\.?$/i.test(spoken)) {
              const seg: MeetingTranscriptSegment = {
                id: `SEG-${idx}-${Date.now().toString().slice(-4)}`,
                timestamp: nowTimestamp(),
                chunkIndex: idx,
                text: spoken,
              };
              session.transcriptSegments.push(seg);
              if (session.status !== 'Admitted & Recording') {
                session.status = 'Admitted & Recording';
                session.statusDetail = `Receiving & transcribing live meeting audio (${session.transcriptSegments.length} segments captured).`;
              }
              onStateChanged();
            }
          } catch (err) {
            console.warn(`Audio chunk ${session.id} transcription skipped:`, err instanceof Error ? err.message : err);
          }
        });

        // Navigate with waitUntil: 'commit' so multi-hop redirectors (like Teams launcher.html) never abort
        // waiting for domcontentloaded, then softly settle DOM load.
        await page.goto(validated.normalizedUrl, {
          waitUntil: 'commit',
          timeout: 35000,
        });
        await page.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => undefined);

        if (page.isClosed()) {
          throw new Error(`Target page closed immediately after navigation (${crashNote || 'closed by page'}).`);
        }

        navigated = true;
        break;
      } catch (navErr) {
        const msg = navErr instanceof Error ? navErr.message : String(navErr);
        const detail = crashNote ? `${msg} [${crashNote}]` : msg;
        attemptErrors.push(`${strategy.label}: ${detail}`);
        console.warn(`Meeting bot launch/navigation attempt [${strategy.label}] failed:`, detail);

        activeRuntimes.delete(session.id);
        await closeLaunched(launched);
        launched = null;
      }
    }

    if (!navigated) {
      throw new Error(
        `All browser launch attempts failed (${attemptErrors.join(' | ')}).`
      );
    }

    await performPlatformJoinSteps(page, validated.platform, session.botDisplayName || 'PMO Director Twin', (detail) => {
      session.statusDetail = detail;
      onStateChanged();
    });

    const takeSnapshot = async () => {
      if (runtime.closing) return;
      try {
        const jpeg = await page.screenshot({ type: 'jpeg', quality: 65 });
        const snapId = `mtg_snap_${session.id}`;
        saveMedia(snapId, { buffer: jpeg, mimeType: 'image/jpeg', fileName: `${session.id}.jpg` });
        session.lastSnapshotUrl = `/api/media/${snapId}?t=${Date.now()}`;
        session.lastSnapshotAt = nowTimestamp();

        const inspected = await inspectMeetingPageState(page, validated.platform);
        if (inspected.status) {
          session.status = inspected.status;
          session.statusDetail = inspected.detail || session.statusDetail;
          if (inspected.status === 'Completed' || inspected.status === 'Failed' || inspected.status === 'Blocked (Login/CAPTCHA)') {
            onStateChanged();
            void onAutoFinalize(session.id);
            return;
          }
        }
        onStateChanged();
      } catch {
        // page may already be closing
      }
    };

    await takeSnapshot();
    runtime.pollInterval = setInterval(() => {
      void takeSnapshot();
    }, 15000);

    // Safety cap: max 90 minutes per active meeting browser session
    runtime.maxDurationTimer = setTimeout(() => {
      void onAutoFinalize(session.id);
    }, 90 * 60 * 1000);
  } catch (err) {
    await closeLaunched(launched);
    activeRuntimes.delete(session.id);
    session.status = 'Failed';
    session.endedAt = nowTimestamp();
    session.statusDetail = `Meeting bot failed to join: ${err instanceof Error ? err.message : String(err)}`;
    onStateChanged();
  }
}

export async function stopMeetingBotRuntime(params: {
  session: MeetingSession;
  saveMedia: (id: string, media: { buffer: Buffer; mimeType: string; fileName?: string }) => void;
  nowTimestamp: () => string;
}): Promise<{ finalScreenshotPart?: Part; combinedTranscript: string }> {
  const { session, saveMedia, nowTimestamp } = params;
  const runtime = activeRuntimes.get(session.id);

  let finalScreenshotPart: Part | undefined;
  if (runtime) {
    runtime.closing = true;
    if (runtime.pollInterval) clearInterval(runtime.pollInterval);
    if (runtime.maxDurationTimer) clearTimeout(runtime.maxDurationTimer);

    try {
      await runtime.page.evaluate(() => {
        if (typeof (window as any).__pmoStopAudioCapture === 'function') {
          (window as any).__pmoStopAudioCapture();
        }
      }).catch(() => undefined);
      await runtime.page.waitForTimeout(800);

      const jpeg = await runtime.page.screenshot({ type: 'jpeg', quality: 65 }).catch(() => null);
      if (jpeg) {
        const snapId = `mtg_snap_${session.id}`;
        saveMedia(snapId, { buffer: jpeg, mimeType: 'image/jpeg', fileName: `${session.id}.jpg` });
        session.lastSnapshotUrl = `/api/media/${snapId}?t=${Date.now()}`;
        session.lastSnapshotAt = nowTimestamp();
        finalScreenshotPart = {
          inlineData: { mimeType: 'image/jpeg', data: jpeg.toString('base64') },
        };
      }
    } catch {
      // ignore teardown errors
    }

    if (runtime.audioChunks.length > 0) {
      const combinedWebm = Buffer.concat(runtime.audioChunks);
      const mp3 = await transcodeAudioBufferToMp3(combinedWebm, '.webm');
      const recBuf = mp3 || combinedWebm;
      const recMime = mp3 ? 'audio/mp3' : 'audio/webm';
      const recId = `mtg_rec_${session.id}`;
      saveMedia(recId, {
        buffer: recBuf,
        mimeType: recMime,
        fileName: `${session.id}.${mp3 ? 'mp3' : 'webm'}`,
      });
      session.recordingAudioUrl = `/api/media/${recId}`;
    }

    if (runtime.browser) {
      await runtime.browser.close().catch(() => undefined);
    } else {
      await runtime.context.close().catch(() => undefined);
    }
    activeRuntimes.delete(session.id);
  }

  if (session.status !== 'Blocked (Login/CAPTCHA)' && session.status !== 'Failed' && session.status !== 'Cancelled') {
    session.status = 'Completed';
  }
  session.endedAt = session.endedAt || nowTimestamp();

  const combinedTranscript = session.transcriptSegments
    .map((s) => `[${s.timestamp}] ${s.text}`)
    .join('\n');

  return { finalScreenshotPart, combinedTranscript };
}

export function getActiveMeetingBotCount(): number {
  return activeRuntimes.size;
}
