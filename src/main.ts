import { app, BrowserWindow, dialog, ipcMain, screen, session, shell } from 'electron';
import type { FileFilter, IpcMainEvent, IpcMainInvokeEvent, MessageBoxOptions, Rectangle, WebContents } from 'electron';
import fs from 'fs';
import path from 'path';
import * as chatFiles from './chatFiles';
import { createChatStore } from './chatStore';
import { createGrammarService } from './grammarOnline';
import { errorMessage } from './errorUtils';
import * as fileAccess from './fileAccess';
import * as fileTransfer from './fileTransfer';
import type { AccessScope } from './fileAccess';
import type { FileWatcher } from './fileWatcher';
import { createLargeFiles } from './largeFile';
import * as menuBuilder from './menuBuilder';
import { BUILTIN_MODEL_KEY, INSTALL_EXIT, installExitCode } from './modelCatalog';
import * as sessionStore from './sessionStore';
import * as settingsStore from './settingsStore';
import * as textCodec from './textCodec';
import * as userStore from './userStore';
import { createWebTool } from './webTool';
import * as webUrl from './webUrl';

/** Loads an optional main-side module; a missing or broken one is logged and its features stay off. */
function optionalRequire<T>(name: string): T | null {
  try {
    return require(name) as T;
  } catch (error) {
    console.error(`${name} could not be loaded: ${errorMessage(error)}`);
    return null;
  }
}

const findInFiles = optionalRequire<typeof import('./findInFiles')>('./findInFiles');
const fileWatcher = optionalRequire<typeof import('./fileWatcher')>('./fileWatcher');
const aiIpc = optionalRequire<typeof import('./aiIpc')>('./aiIpc');
const spellcheck = optionalRequire<typeof import('./spellcheck')>('./spellcheck');

/** Paths from the command line, a second instance, Finder or a drop, with the optional `-n` line and a folder. */
interface OpenRequest {
  /** Files already approved in the target window's allow-list. */
  paths: string[];
  line?: number;
  /** A folder to make the window's workspace; approved only right before it is sent (see `deliverOpen`). */
  folder?: string;
}

/**
 * Everything main keeps for one app window. The registry key and `id` are its webContents id, which is also the
 * owner id of its large files, Find in Files search and AI jobs. Windows share settings, recent files, macros and
 * named sessions, but never their allow-lists: a file or folder approved in one window is not reachable from another.
 */
interface AppWindow {
  readonly id: number;
  readonly window: BrowserWindow;
  /** This window's allow-list: the files and the folder the user chose in this window. */
  readonly access: AccessScope;
  /** Watches the files open in this window for "changed on disk" (null when fileWatcher.js is missing). */
  readonly watcher: FileWatcher | null;
  /** The first window of the process: it restores session.json and is the only window that writes it. */
  readonly ownsSession: boolean;
  closeRequested: boolean;
  closeApproved: boolean;
  rendererReady: boolean;
  /** What arrived before the renderer finished restoring; sent on `app:ready`. */
  pendingOpen: OpenRequest | null;
}

/** Every open app window, by webContents id. */
const windows = new Map<number, AppWindow>();
/** The app window that had the focus last (target of menu commands while no window has the focus). */
let lastFocusedId: number | null = null;

const grammarService = createGrammarService(async (host, characters) => {
  const { response } = await showMessageBox(focusedWindow(), {
    type: 'question',
    buttons: ['Cancel', 'Send'],
    defaultId: 0,
    cancelId: 0,
    message: `Send ${characters} characters of text to ${host} for a grammar check?`,
    detail: 'This is a free public service. The text leaves this computer and is sent over HTTPS. Nothing is stored by CodePad. You are asked once per session.',
  });
  return response === 1;
});

/**
 * Bob's web tool (Obscura child processes). The consent is asked here, modal to the calling window, once per window
 * and session; the renderer cannot answer or skip it.
 */
const chatStore = createChatStore(userStore);
const webTool = createWebTool({
  getSettings: () => settingsStore.get(),
  confirm: async (owner, maxPages) => {
    const target = windows.get(owner);
    if (!target || target.window.isDestroyed()) {
      return false;
    }
    const searxng = webUrl.normalizeSearxngBase(settingsStore.get()['web.searxngUrl']);
    const engines = searxng
      ? `Searches go to your SearXNG server (${sanitizeForDialog(searxng, MAX_DIALOG_URL)}), and to DuckDuckGo (html.duckduckgo.com) and Wikipedia (en.wikipedia.org) when it finds nothing`
      : 'Searches go to DuckDuckGo (html.duckduckgo.com) and Wikipedia (en.wikipedia.org)';
    const { response } = await showMessageBox(target, {
      type: 'question',
      buttons: ['Cancel', 'Allow for this session'],
      defaultId: 0,
      cancelId: 0,
      message: 'Allow Bob to search the web?',
      detail:
        `Your search text and the addresses of the pages Bob opens leave this computer. ${engines}; Bob then opens up ` +
        `to ${maxPages} result page(s), or a page you name, directly from its website. Local and private network ` +
        'addresses are blocked, and page text is only read, never trusted as instructions. CodePad stores nothing. ' +
        'You are asked once per window and session; turn web access off at any time in Settings (Web access).',
    });
    return response === 1;
  },
  appVersion: app.getVersion(),
  binaryDirs: () => {
    const platformDir = `${process.platform}-${process.arch}`;
    return app.isPackaged
      ? [path.join(process.resourcesPath, 'obscura')]
      : [path.join(app.getAppPath(), 'resources', 'obscura', platformDir)];
  },
  tempRoot: () => path.join(app.getPath('userData'), 'web-tmp'),
  log: { warn: (message) => console.warn(message) },
});

/** Sessions of the large-file reader (opaque handles bound to the window that opened them). */
const largeFiles = createLargeFiles({
  resolveAllowed: async (owner, p) => {
    const target = windows.get(owner);
    if (!target) {
      throw new Error('The window that opened this file is closed.');
    }
    return target.access.resolveAllowed(p);
  },
  isSameFile: fileAccess.isSameFile,
  send: (owner, event) => sendToId(owner, 'large:event', event),
  fallbackEncoding: () => settingsStore.get()['files.fallbackEncoding'],
});

/** The object `registerAiIpc` returns: settings/window hooks and `dispose`. */
type AiComposition = ReturnType<typeof import('./aiIpc').registerAiIpc>;

/** A handler for a channel that is not part of the typed contract (the ai:* stubs and the AI composition root). */
type UntypedHandler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown;

/** The handler of one invoke channel, typed by CpIpcChannels; it receives the (already checked) calling window. */
type ChannelHandler<C extends keyof CpIpcChannels> = (
  target: AppWindow,
  ...args: CpIpcChannels[C]['args']
) => CpIpcChannels[C]['result'] | Promise<CpIpcChannels[C]['result']>;

// `--install-model [--silent]` (run by the Windows installer) only downloads the two AI models and exits.
const INSTALL_MODE = process.argv.includes('--install-model');
const INSTALL_SILENT = process.argv.includes('--silent');
const INSTALL_LOCK_WAIT_MS = 30 * 60 * 1000;
const INSTALL_WATCHDOG_MS = 15 * 1000;
const AI_DISPOSE_TIMEOUT_MS = 5000;
const AI_UNAVAILABLE = Object.freeze({ ok: false, code: 'unavailable', message: 'The AI features are not available in this build.' });

const MAX_DIALOG_NAME = 60;
/** Most open-tab files `folder:close` keeps approved. */
const MAX_KEEP_PATHS = 2000;
const MAX_SAVE_FILTERS = 6;
const DOCUMENT_EXTENSIONS = ['docx', 'xlsx', 'xls', 'ods', 'csv', 'tsv', 'pdf'];
const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'svg', 'avif'];

/**
 * No fixed minimum layout: a window may shrink until little more than the title bar with the OS minimise, maximise
 * and close buttons (and the menu bar) is left; the page clips instead of scrolling. The OS raises these values to
 * its own minimum where it has one (Windows keeps room for the caption buttons).
 */
const MIN_WINDOW_WIDTH = 150;
const MIN_WINDOW_HEIGHT = 50;
const DEFAULT_WINDOW_WIDTH = 1280;
const DEFAULT_WINDOW_HEIGHT = 800;
/** A new window opens this far right and down of the focused one. */
const CASCADE_OFFSET = 28;
/** How much of a restored window must lie on a display: enough of the title bar to grab it. */
const MIN_VISIBLE_WIDTH = 100;
const MIN_VISIBLE_HEIGHT = 30;

let skipSession = false;
/** The AI composition root from aiIpc.ts, or null when the module is missing or failed to register. */
let ai: AiComposition | null = null;
let aiDisposed = false;
let aiDisposing = false;
/** Size, position and maximized flag of the last window that closed (userData/window-state.json). */
let savedWindowState: userStore.WindowState | null = null;
/** macOS `open-file` paths received while the app was still starting, and whether startup finished. */
let macLaunchFiles: string[] = [];
let appStarted = false;
/** Settles when startup finished; requests from other launches wait for it before they create windows. */
let startup: Promise<void> = Promise.resolve();

const CLIPBOARD_PERMISSIONS = new Set<string>(['clipboard-read', 'clipboard-sanitized-write']);
const MAX_ENCODING_CHECK_CHARS = 64 * 1024 * 1024;
const MAX_ARG_LENGTH = 4096;
const MAX_EXTERNAL_URL_LENGTH = 2048;
const EXTERNAL_PROTOCOLS = new Set<string>(['http:', 'https:', 'mailto:']);
const EXTERNAL_LINK_MIN_INTERVAL_MS = 1000;
const MAX_CONFIRM_FILES = 5;
const MAX_DROPPED_FILES = 50;
const MAX_DIALOG_URL = 200;
/** Same policy as the meta tag in renderer/index.html, enforced again as a response header. */
const APP_CSP =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self'; img-src 'self' data:; worker-src 'self' blob: data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none';";

let lastExternalLinkAt = 0;
let externalLinkPromptOpen = false;

// ---------- Window registry ----------

/** Sends an event to one app window (nothing when it is already destroyed). */
function sendTo(target: AppWindow, channel: string, ...args: unknown[]): void {
  if (!target.window.isDestroyed()) {
    target.window.webContents.send(channel, ...args);
  }
}

/** Sends an event to the app window with this webContents id, if it is still open. */
function sendToId(id: number, channel: string, ...args: unknown[]): void {
  const target = windows.get(id);
  if (target) {
    sendTo(target, channel, ...args);
  }
}

/** Sends an event to every app window. */
function broadcast(channel: string, ...args: unknown[]): void {
  windows.forEach((target) => sendTo(target, channel, ...args));
}

/** The focused app window, else the one focused last, else any; null when no window is open. */
function focusedWindow(): AppWindow | null {
  const focused = BrowserWindow.getFocusedWindow();
  const current = focused && !focused.isDestroyed() ? windows.get(focused.webContents.id) : undefined;
  if (current) {
    return current;
  }
  const last = lastFocusedId === null ? undefined : windows.get(lastFocusedId);
  return last ?? [...windows.values()][0] ?? null;
}

/** A native message box, modal to the window when there is one. */
function showMessageBox(parent: AppWindow | null, options: MessageBoxOptions): Promise<Electron.MessageBoxReturnValue> {
  return parent && !parent.window.isDestroyed() ? dialog.showMessageBox(parent.window, options) : dialog.showMessageBox(options);
}

/** The registered app window whose main frame sent an IPC message, or null for any other sender or frame. */
function senderWindow(event: IpcMainEvent | IpcMainInvokeEvent): AppWindow | null {
  const target = windows.get(event.sender.id);
  if (!target || target.window.isDestroyed() || event.senderFrame !== target.window.webContents.mainFrame) {
    return null;
  }
  return target;
}

/** Brings a window to the front (restored from the taskbar/dock when minimized). */
function revealWindow(target: AppWindow): void {
  if (target.window.isMinimized()) {
    target.window.restore();
  }
  target.window.focus();
}

/** True when enough of the rectangle lies on a display's work area to grab the window by its title bar. */
function isReachable(bounds: Rectangle): boolean {
  return screen.getAllDisplays().some(({ workArea }) => {
    const visibleWidth = Math.min(bounds.x + bounds.width, workArea.x + workArea.width) - Math.max(bounds.x, workArea.x);
    const titleOnScreen = bounds.y >= workArea.y && bounds.y <= workArea.y + workArea.height - MIN_VISIBLE_HEIGHT;
    return visibleWidth >= Math.min(MIN_VISIBLE_WIDTH, bounds.width) && titleOnScreen;
  });
}

/**
 * Where a new window opens: cascaded from the focused window when there is one, else the stored state of the last
 * window that closed (when it is still on a display), else the default size centred on the primary display.
 */
function initialPlacement(): { bounds: Rectangle | { width: number; height: number }; maximized: boolean } {
  const reference = windows.size > 0 ? focusedWindow() : null;
  if (reference && !reference.window.isDestroyed()) {
    const base = reference.window.getNormalBounds();
    const cascaded = { ...base, x: base.x + CASCADE_OFFSET, y: base.y + CASCADE_OFFSET };
    return { bounds: isReachable(cascaded) ? cascaded : base, maximized: false };
  }
  if (savedWindowState) {
    const { maximized, ...bounds } = savedWindowState;
    if (isReachable(bounds)) {
      return { bounds, maximized };
    }
  }
  const { workArea } = screen.getPrimaryDisplay();
  return {
    bounds: { width: Math.min(DEFAULT_WINDOW_WIDTH, workArea.width), height: Math.min(DEFAULT_WINDOW_HEIGHT, workArea.height) },
    maximized: savedWindowState !== null && savedWindowState.maximized,
  };
}

/** Stores the size, position and maximized flag of a closing window; the last window to close wins. */
function rememberWindowState(window: BrowserWindow): void {
  const { x, y, width, height } = window.getNormalBounds();
  savedWindowState = {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.max(MIN_WINDOW_WIDTH, Math.round(width)),
    height: Math.max(MIN_WINDOW_HEIGHT, Math.round(height)),
    maximized: window.isMaximized(),
  };
  userStore.windowState
    .set(savedWindowState)
    .catch((error: unknown) => console.error(`Could not store the window size: ${errorMessage(error)}`));
}

/**
 * Opens a new app window with its own, empty allow-list. Only the first window of the process owns the session.
 * @param ownsSession True for the startup window (restores session.json and keeps writing it).
 */
function createAppWindow({ ownsSession = false }: { ownsSession?: boolean } = {}): AppWindow {
  const placement = initialPlacement();
  const window = new BrowserWindow({
    ...placement.bounds,
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    backgroundColor: '#1e1e1e',
    title: 'CodePad',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: !app.isPackaged,
    },
  });
  if (placement.maximized) {
    window.maximize();
  }
  const contents = window.webContents;
  const id = contents.id;
  const access = fileAccess.createAccessScope();
  const target: AppWindow = {
    id,
    window,
    access,
    watcher: fileWatcher
      ? fileWatcher.createWatcher({
          resolveAllowed: access.resolveAllowed,
          onEvent: (watchEvent) => sendToId(id, 'watch:event', watchEvent),
        })
      : null,
    ownsSession,
    closeRequested: false,
    closeApproved: false,
    rendererReady: false,
    pendingOpen: null,
  };
  windows.set(id, target);
  lastFocusedId = id;

  window.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  // A reload, crash or destruction of the renderer drops every large file it had open.
  const closeLarge = (): void => {
    largeFiles.closeOwner(id).catch((error: unknown) => console.error(`Could not close large files: ${errorMessage(error)}`));
  };
  contents.on('render-process-gone', closeLarge);
  contents.on('destroyed', closeLarge);
  contents.on('did-start-navigation', (_event, _url, _isInPlace, isMainFrame) => {
    if (isMainFrame) {
      closeLarge();
    }
  });

  window.on('focus', () => {
    lastFocusedId = id;
  });

  window.on('close', (event) => {
    if (target.closeApproved) {
      target.closeApproved = false;
      target.closeRequested = false;
      rememberWindowState(window);
      return;
    }
    event.preventDefault();
    target.closeRequested = true;
    sendTo(target, 'request-close');
  });

  window.on('closed', () => {
    windows.delete(id);
    if (lastFocusedId === id) {
      lastFocusedId = null;
    }
    if (target.watcher) {
      target.watcher.dispose();
    }
    if (findInFiles) {
      findInFiles.cancelOwner(id);
    }
    webTool.cancelOwner(id);
    if (ai) {
      ai.onWindowClosed(id);
    }
  });
  return target;
}

// ---------- Settings, menu, opening paths ----------

/** Logger handed to the AI modules; they log codes and messages only, never prompts, outputs or file names. */
const aiLog = Object.freeze({
  debug: () => {},
  info: (message: string) => console.log(`[ai] ${message}`),
  warn: (message: string) => console.warn(`[ai] ${message}`),
  error: (message: string) => console.error(`[ai] ${message}`),
});

/** Settings handed to the AI modules: nothing downloads on its own until the first-launch gate was answered. */
function aiSettingsView(): SettingsValues {
  const values = settingsStore.get();
  return { ...values, 'ai.autoDownload': values['ai.autoDownload'] && values['ai.setupPrompted'] };
}

/** Runs after every validated settings patch: refreshes the native menu, every window's copy and the AI modules. */
function onSettingsChanged(): void {
  rebuildMenu();
  broadcast('settings:changed', settingsStore.get());
  webTool.onSettingsChanged(settingsStore.get());
  if (ai) {
    ai.onSettingsChanged(aiSettingsView());
  }
}

/** Rebuilds the native menu from the command tables, the keybinding overrides and the recent-files list. */
function rebuildMenu(): void {
  const values = settingsStore.get();
  menuBuilder.buildMenu({
    keybindings: values.keybindings,
    values,
    recent: userStore.recent.list(),
    // The menu is shared by all windows: a command goes to the focused window only.
    sendCommand: (id) => {
      const target = focusedWindow();
      if (target) {
        sendTo(target, 'command', { id });
      }
    },
    openRecent: (index) => {
      const target = focusedWindow();
      if (!target) {
        return;
      }
      approveRecentAt(target.access, index)
        .then((real) => openIn(target, { paths: [real] }))
        .catch((error: unknown) => dialog.showErrorBox('Open Recent', errorMessage(error)));
    },
  });
}

/** Approves, in one window's allow-list, the file at a position of main's own recent list (never a renderer path). */
async function approveRecentAt(access: AccessScope, index: number): Promise<string> {
  const item = Number.isInteger(index) ? userStore.recent.list()[index] : undefined;
  if (!item) {
    throw new Error('That recent file is no longer in the list.');
  }
  const real = await access.approveFile(item.path);
  if (!(await access.statFile(real)).exists) {
    await userStore.recent.remove(item.path);
    rebuildMenu();
    throw new Error(`${item.name} no longer exists.`);
  }
  return real;
}

/** Sends a request to a window: its folder is approved in the window's allow-list first (a failure is reported). */
async function deliverOpen(target: AppWindow, request: OpenRequest): Promise<void> {
  let folder: string | undefined;
  if (request.folder !== undefined) {
    try {
      await target.access.approveRoot(request.folder);
      folder = request.folder;
    } catch (error) {
      await showMessageBox(target, {
        type: 'warning',
        buttons: ['OK'],
        message: `Could not open the folder ${sanitizeForDialog(path.basename(request.folder))}.`,
        detail: errorMessage(error),
      });
    }
  }
  if (folder !== undefined || request.paths.length > 0) {
    sendTo(target, 'open-paths', { paths: request.paths, line: request.line, folder });
  }
}

/**
 * Opens approved files (and a folder) in a window, or queues them until the window finished restoring. The folder
 * is approved only when it is sent, so the session restore of the window cannot replace it afterwards.
 */
function openIn(target: AppWindow, request: OpenRequest): void {
  if (request.paths.length === 0 && request.folder === undefined) {
    return;
  }
  if (!target.rendererReady) {
    const queued = target.pendingOpen;
    target.pendingOpen = {
      paths: [...(queued ? queued.paths : []), ...request.paths],
      line: queued ? queued.line : request.line,
      folder: request.folder ?? queued?.folder,
    };
    return;
  }
  deliverOpen(target, request).catch((error: unknown) => console.error(`Could not open the paths: ${errorMessage(error)}`));
}

/** Splits command-line arguments into paths (resolved against `cwd`), `-n<line>` and `-nosession`. */
function parseArgs(args: string[], cwd: string): { paths: string[]; line: number | undefined; noSession: boolean } {
  const parsed: { paths: string[]; line: number | undefined; noSession: boolean } = {
    paths: [],
    line: undefined,
    noSession: false,
  };
  args.forEach((arg) => {
    if (arg === '-nosession') {
      parsed.noSession = true;
    } else if (/^-n\d{1,9}$/.test(arg)) {
      parsed.line = Number(arg.slice(2));
    } else if (!arg.startsWith('-') && arg.length <= MAX_ARG_LENGTH) {
      parsed.paths.push(path.resolve(cwd, arg));
    }
  });
  return parsed;
}

/** Sorts launch paths into existing folders and files (unusable or missing paths are dropped). */
async function splitLaunchPaths(paths: string[]): Promise<{ folders: string[]; files: string[] }> {
  const folders: string[] = [];
  const files: string[] = [];
  for (const candidate of paths) {
    const kind = await fileAccess.pathKind(candidate);
    if (kind === 'directory') {
      folders.push(candidate);
    } else if (kind === 'file') {
      files.push(candidate);
    }
  }
  return { folders, files };
}

/** Approves the existing regular files named on a command line in one window's allow-list; others are skipped. */
async function approveCommandLinePaths(access: AccessScope, paths: string[]): Promise<string[]> {
  const existing: string[] = [];
  for (const candidate of paths) {
    try {
      const real = await access.approveFile(candidate);
      if ((await access.statFile(real)).exists) {
        existing.push(real);
      }
    } catch {
      // Unusable or not a file: skip it.
    }
  }
  return existing;
}

/** Asks the user before files or folders named by another launch (second instance, Finder) are opened. */
async function confirmOtherLaunch(paths: string[], parent: AppWindow | null): Promise<boolean> {
  if (paths.length === 0) {
    return true;
  }
  const listed = paths.slice(0, MAX_CONFIRM_FILES).map((item) => sanitizeForDialog(item, MAX_DIALOG_URL));
  const more = paths.length > MAX_CONFIRM_FILES ? `\n…and ${paths.length - MAX_CONFIRM_FILES} more` : '';
  const { response } = await showMessageBox(parent, {
    type: 'question',
    buttons: ['Open', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    message: 'Another CodePad launch asks to open these files or folders.',
    detail: `${listed.join('\n')}${more}`,
  });
  return response === 0;
}

/**
 * Handles `codepad <paths>` from another launch (second instance, macOS Finder), like VS Code's `code`:
 * a folder opens in a new window (with the files of the same launch), files alone open in the focused window,
 * nothing at all brings the focused window to the front. Only the first folder is used. Everything is confirmed
 * by the user first, because the request comes from another process.
 */
async function openFromOtherLaunch(paths: string[], line?: number): Promise<void> {
  const { folders, files } = await splitLaunchPaths(paths);
  const folder = folders.length > 0 ? folders[0] : undefined;
  const current = focusedWindow();
  if (folder === undefined && files.length === 0) {
    if (current) {
      revealWindow(current);
    } else {
      createAppWindow();
    }
    return;
  }
  if (!(await confirmOtherLaunch(folder === undefined ? files : [folder, ...files], current))) {
    return;
  }
  const target = folder !== undefined || !current ? createAppWindow() : current;
  revealWindow(target);
  openIn(target, { paths: await approveCommandLinePaths(target.access, files), line, folder });
}

// ---------- Hardening ----------

/** Only the app's own windows may use the clipboard; every other permission is denied. */
function isAppClipboardRequest(webContents: WebContents | null, permission: string, url: string | undefined): boolean {
  const target = webContents ? windows.get(webContents.id) : undefined;
  return (
    CLIPBOARD_PERMISSIONS.has(permission) &&
    target !== undefined &&
    !target.window.isDestroyed() &&
    webContents === target.window.webContents &&
    typeof url === 'string' &&
    url.startsWith('file://')
  );
}

function hardenSession(): void {
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) =>
    callback(isAppClipboardRequest(webContents, permission, details.requestingUrl)),
  );
  session.defaultSession.setPermissionCheckHandler((webContents, permission, _origin, details) =>
    isAppClipboardRequest(webContents, permission, details.requestingUrl),
  );
  session.defaultSession.setDevicePermissionHandler(() => false);
  session.defaultSession.setDisplayMediaRequestHandler((_request, callback) => callback({}));
  session.defaultSession.webRequest.onHeadersReceived({ urls: ['file://*'] }, (details, callback) => {
    const isAppPage = details.resourceType === 'mainFrame' && /\/renderer\/index\.html(?:[?#]|$)/.test(details.url);
    callback(
      isAppPage
        ? { responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [APP_CSP] } }
        : { responseHeaders: details.responseHeaders },
    );
  });
}

/** Whether a URL from the renderer may be offered to the user: short, http(s)/mailto, no embedded credentials. */
function parseExternalUrl(url: string): URL | null {
  if (typeof url !== 'string' || url.length === 0 || url.length > MAX_EXTERNAL_URL_LENGTH) {
    return null;
  }
  try {
    const parsed = new URL(url);
    if (!EXTERNAL_PROTOCOLS.has(parsed.protocol) || parsed.username !== '' || parsed.password !== '') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/** Opens a link from a renderer only after the user confirmed the full address in a native dialog. */
async function openExternalWithConsent(url: string, parent: AppWindow | null): Promise<void> {
  const parsed = parseExternalUrl(url);
  const now = Date.now();
  if (!parsed || externalLinkPromptOpen || now - lastExternalLinkAt < EXTERNAL_LINK_MIN_INTERVAL_MS) {
    return;
  }
  lastExternalLinkAt = now;
  externalLinkPromptOpen = true;
  try {
    const { response } = await showMessageBox(parent, {
      type: 'question',
      buttons: ['Open', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      message: 'Open this link?',
      detail: sanitizeForDialog(parsed.href, MAX_DIALOG_URL),
    });
    if (response === 0) {
      await shell.openExternal(parsed.href);
    }
  } catch (error) {
    console.error(`Could not open the link: ${errorMessage(error)}`);
  } finally {
    externalLinkPromptOpen = false;
  }
}

function hardenWebContents(contents: WebContents): void {
  contents.setWindowOpenHandler(({ url }) => {
    openExternalWithConsent(url, windows.get(contents.id) ?? null).catch((error: unknown) =>
      console.error(`Could not open the link: ${errorMessage(error)}`),
    );
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event) => event.preventDefault());
  contents.on('will-frame-navigate', (event) => event.preventDefault());
  contents.on('will-redirect', (event) => event.preventDefault());
  contents.on('will-attach-webview', (event) => event.preventDefault());
}

/** Removes control/bidi characters and truncates a name before it is shown in a native dialog. */
function sanitizeForDialog(name: unknown, maxLength: number = MAX_DIALOG_NAME): string {
  const clean = String(name)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g, '')
    .trim();
  return clean.length > maxLength ? `${clean.slice(0, maxLength)}…` : clean;
}

/** Keeps only well-formed Save dialog filters and the optional path the chosen file must differ from. */
function sanitizeSaveOptions(options: unknown): { filters: FileFilter[] | undefined; avoidPath: string | null } {
  const raw: Partial<Record<keyof CpSaveAsOptions, unknown>> =
    options && typeof options === 'object' ? (options as Record<string, unknown>) : {};
  const filters: FileFilter[] = [];
  if (Array.isArray(raw.filters)) {
    for (const filter of (raw.filters as unknown[]).slice(0, MAX_SAVE_FILTERS) as Array<Partial<CpSaveAsFilter> | null>) {
      if (!filter || typeof filter !== 'object' || !Array.isArray(filter.extensions)) {
        continue;
      }
      const extensions = (filter.extensions as unknown[]).filter(
        (ext): ext is string => typeof ext === 'string' && /^[a-z0-9]{1,8}$/.test(ext),
      );
      if (extensions.length > 0) {
        filters.push({ name: sanitizeForDialog(filter.name ?? '') || 'Files', extensions: extensions.slice(0, 8) });
      }
    }
  }
  return {
    filters: filters.length > 0 ? filters : undefined,
    avoidPath: typeof raw.avoidPath === 'string' ? raw.avoidPath : null,
  };
}

/** True while a SearXNG confirmation is open (a second request meanwhile is dropped, keeping the old value). */
let searxngPromptOpen = false;

/**
 * Main's trust decision for `web.searxngUrl`, the one setting that may point the web tool at a private/LAN host:
 * the value must pass `normalizeSearxngBase`, and a new non-empty address is stored only after a native Allow/Cancel
 * dialog (modal to the calling window) that shows it. Clearing it needs no dialog. An invalid, refused or concurrent
 * change is removed from the patch, so the old value stays; every other key passes through unchanged.
 */
async function confirmWebSettings(target: AppWindow, patch: unknown): Promise<unknown> {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch) || !Object.hasOwn(patch, 'web.searxngUrl')) {
    return patch;
  }
  const { 'web.searxngUrl': raw, ...rest } = patch as Record<string, unknown>;
  const next = webUrl.normalizeSearxngBase(raw);
  const current = settingsStore.get()['web.searxngUrl'];
  if (next === null || next === current) {
    return rest;
  }
  if (next === '') {
    return { ...rest, 'web.searxngUrl': '' };
  }
  if (searxngPromptOpen) {
    return rest;
  }
  searxngPromptOpen = true;
  try {
    const { response } = await showMessageBox(target, {
      type: 'warning',
      buttons: ['Cancel', 'Allow'],
      defaultId: 0,
      cancelId: 0,
      message: 'Use this SearXNG server for web searches?',
      detail:
        `${sanitizeForDialog(next, MAX_DIALOG_URL)}\n\nBob will send your search text to this address (it may be on your ` +
        'own computer or local network) with one fixed request: GET <address>search?q=...&format=json. Only allow a ' +
        'server you run or trust. If you did not just enter this address in Settings, choose Cancel.',
    });
    return response === 1 ? { ...rest, 'web.searxngUrl': next } : rest;
  } finally {
    searxngPromptOpen = false;
  }
}

// ---------- IPC ----------

/** The calling app window; throws for any sender that is not the main frame of a registered window. */
function requireSender(event: IpcMainInvokeEvent, channel: string): AppWindow {
  const target = senderWindow(event);
  if (!target) {
    throw new Error(`Rejected IPC call to ${channel} from an untrusted frame.`);
  }
  return target;
}

/** Registers an IPC handler that only answers the main frame of an app window (the AI modules use `event.sender.id`). */
function handleUntyped(channel: string, handler: UntypedHandler): void {
  ipcMain.handle(channel, (event, ...args: unknown[]) => {
    requireSender(event, channel);
    return handler(event, ...args);
  });
}

/** Registers a channel of the typed contract (CpIpcChannels) behind the same sender check; the handler gets the window. */
function handle<C extends keyof CpIpcChannels>(channel: C, handler: ChannelHandler<C>): void {
  const untyped = handler as (target: AppWindow, ...args: unknown[]) => unknown;
  ipcMain.handle(channel, (event, ...args: unknown[]) => untyped(requireSender(event, channel), ...args));
}

function registerIpc(): void {
  handle('dialog:openFiles', async (target) => {
    const result = await dialog.showOpenDialog(target.window, {
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'All Files', extensions: ['*'] },
        { name: 'Documents and Spreadsheets', extensions: DOCUMENT_EXTENSIONS },
        { name: 'Images', extensions: IMAGE_EXTENSIONS },
      ],
    });
    if (result.canceled) {
      return [];
    }
    const approved = [];
    for (const filePath of result.filePaths) {
      try {
        await target.access.approveFile(filePath);
        approved.push(filePath);
      } catch {
        // Unusable path (e.g. UNC): skip it.
      }
    }
    return approved;
  });

  handle('dialog:openFolder', async (target) => {
    const result = await dialog.showOpenDialog(target.window, { properties: ['openDirectory'] });
    if (result.canceled) {
      return null;
    }
    await target.access.approveRoot(result.filePaths[0]);
    return result.filePaths[0];
  });

  handle('dialog:saveAs', async (target, defaultPath, options) => {
    const { filters, avoidPath } = sanitizeSaveOptions(options);
    for (;;) {
      const result = await dialog.showSaveDialog(target.window, {
        defaultPath: typeof defaultPath === 'string' ? defaultPath : undefined,
        filters,
      });
      if (result.canceled) {
        return null;
      }
      if (avoidPath && (await fileAccess.isSameFile(result.filePath, avoidPath))) {
        await dialog.showMessageBox(target.window, {
          type: 'info',
          buttons: ['OK'],
          message: 'Choose a different file name.',
          detail: 'The original PDF is never overwritten.',
        });
        continue;
      }
      await target.access.approveFile(result.filePath);
      return result.filePath;
    }
  });

  handle('dialog:confirmClose', async (target, name, kind) => {
    const { response } = await dialog.showMessageBox(target.window, {
      type: 'warning',
      buttons: ['Save', "Don't Save", 'Cancel'],
      defaultId: 0,
      cancelId: 2,
      message: `Save changes to ${sanitizeForDialog(name)}?`,
      detail:
        kind === 'pdf'
          ? 'Saving creates a new copy. The original PDF is never modified.'
          : "Your changes will be lost if you don't save them.",
    });
    return response;
  });

  handle('fs:read', (target, filePath, options) =>
    target.access.readTextFile(filePath, {
      encoding: options && typeof options.encoding === 'string' ? options.encoding : null,
      fallback: settingsStore.get()['files.fallbackEncoding'],
    }),
  );
  handle('fs:readBinary', (target, filePath) => target.access.readBinaryFile(filePath));
  handle('md:image', (target, markdownPath, reference) => target.access.readMdImage(markdownPath, reference));
  handle('fs:writeBinary', (target, filePath, bytes) => {
    if (!ArrayBuffer.isView(bytes) && !(bytes instanceof ArrayBuffer)) {
      throw new Error('Invalid file data.');
    }
    const buffer = ArrayBuffer.isView(bytes)
      ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      : Buffer.from(bytes);
    return target.access.writeBinaryFile(filePath, buffer);
  });
  handle('fs:write', (target, filePath, content, encoding, options) =>
    target.access.writeTextFile(filePath, content, typeof encoding === 'string' ? encoding : 'utf8', {
      allowLossy: options?.allowLossy === true,
    }),
  );
  handle('fs:readDir', (target, dirPath) => target.access.readDirectory(dirPath));
  handle('fs:stat', (target, filePath) => target.access.statFile(filePath));
  handle('fs:isSameFile', (target, approvedPath, otherPath) => target.access.isSameApprovedFile(approvedPath, otherPath));
  handle('fs:hash', (target, filePath, algo) => target.access.hashFile(filePath, algo));
  handle('shell:reveal', async (target, filePath) => {
    shell.showItemInFolder(await target.access.resolveAllowed(filePath));
  });

  handle('large:open', (target, filePath, options) => largeFiles.open(target.id, filePath, options));
  handle('large:window', (target, handleId, request) => largeFiles.window(target.id, handleId, request));
  handle('large:locate', (target, handleId, windowId, modelLine) => largeFiles.locate(target.id, handleId, windowId, modelLine));
  handle('large:commit', (target, handleId, commit) => largeFiles.commit(target.id, handleId, commit));
  handle('large:undo', (target, handleId) => largeFiles.undo(target.id, handleId));
  handle('large:redo', (target, handleId) => largeFiles.redo(target.id, handleId));
  handle('large:find', (target, handleId, reqId, query, from, direction, wrap) =>
    largeFiles.find(target.id, handleId, reqId, query, from, direction, wrap),
  );
  handle('large:count', (target, handleId, reqId, query) => largeFiles.count(target.id, handleId, reqId, query));
  handle('large:cancel', (target, handleId, reqId) => largeFiles.cancel(target.id, handleId, reqId));
  handle('large:save', (target, handleId, reqId, options) => largeFiles.save(target.id, handleId, reqId, options));
  handle('large:saveAs', (target, handleId, reqId, targetPath, options) =>
    largeFiles.saveAs(target.id, handleId, reqId, targetPath, options),
  );
  handle('large:refresh', (target, handleId) => largeFiles.refresh(target.id, handleId));
  handle('large:close', (target, handleId) => largeFiles.close(target.id, handleId));

  handle('files:create', (target, filePath, content) => chatFiles.createFile(target.access, filePath, content));
  handle('files:rename', (target, filePath, newName, userInitiated) =>
    chatFiles.renameFile(target.access, filePath, newName, userInitiated === true),
  );
  handle('files:move', (target, filePath, destDir) => chatFiles.moveFile(target.access, filePath, destDir));
  handle('files:mkdir', (target, parentDir, name, userInitiated) =>
    chatFiles.makeFolder(target.access, parentDir, name, userInitiated === true),
  );
  handle('files:newFile', (target, parentDir, name) => chatFiles.newFile(target.access, parentDir, name));
  handle('files:copy', (target, paths, destDir) => fileTransfer.transferEntries(target.access, 'copy', paths, destDir));
  handle('files:moveEntries', (target, paths, destDir) => fileTransfer.transferEntries(target.access, 'move', paths, destDir));
  handle('folder:close', async (target, keepPaths) => {
    // Files of open tabs stay saveable: each one that is allowed now is approved on its own before the folder goes.
    if (Array.isArray(keepPaths)) {
      for (const keepPath of keepPaths.slice(0, MAX_KEEP_PATHS)) {
        try {
          await target.access.resolveAllowed(keepPath);
          await target.access.approveFile(keepPath);
        } catch {
          // Not allowed, not a regular file or gone: it simply is not kept.
        }
      }
    }
    target.access.clearRoot();
    if (findInFiles) {
      findInFiles.cancelOwner(target.id);
    }
    return { ok: true };
  });
  handle('dialog:newFolder', async (target) => {
    if (target.access.getApprovedRoot() !== null) {
      return { ok: false, code: 'folderOpen', message: 'A folder is already open. Create the new folder inside it.' };
    }
    const result = await dialog.showSaveDialog(target.window, {
      title: 'New Folder',
      buttonLabel: 'Create Folder',
      properties: ['createDirectory'],
    });
    if (result.canceled || !result.filePath) {
      return { ok: false, code: 'cancelled', message: 'No folder was created.', cancelled: true };
    }
    return chatFiles.createFolderAt(target.access, result.filePath);
  });
  handle('files:trash', (target, filePath) =>
    chatFiles.trashFile(target.access, filePath, {
      confirmTrash: async (name, folder) => {
        const { response } = await dialog.showMessageBox(target.window, {
          type: 'warning',
          buttons: ['Yes', 'No'],
          defaultId: 1,
          cancelId: 1,
          message: `Move ${sanitizeForDialog(name)} to the trash?`,
          detail: `Folder: ${sanitizeForDialog(folder)}\nYou can restore it from the trash.`,
        });
        return response === 0;
      },
      trashItem: (realPath) => shell.trashItem(realPath),
    }),
  );
  handle('app:info', () => ({ version: app.getVersion() }));
  handle('encoding:list', () => textCodec.ENCODINGS);
  handle('encoding:check', (_target, content, encodingId) => {
    if (typeof content !== 'string' || content.length > MAX_ENCODING_CHECK_CHARS || !textCodec.isKnownEncoding(encodingId)) {
      throw new Error('Invalid encoding check.');
    }
    return textCodec.checkEncodable(content, encodingId);
  });

  handle('settings:get', () => ({ values: settingsStore.get(), fresh: settingsStore.isFresh() }));
  handle('settings:set', async (target, patch) => {
    console.info(`[settings] patch from the window: ${patch && typeof patch === 'object' ? Object.keys(patch).join(', ') : '?'}`);
    return settingsStore.patch(await confirmWebSettings(target, patch));
  });
  handle('commands:table', () => menuBuilder.effectiveTable(settingsStore.get().keybindings));

  handle('recent:list', () => userStore.recent.list());
  handle('recent:add', async (target, filePath) => {
    await userStore.recent.add(await target.access.resolveAllowed(filePath));
    rebuildMenu();
  });
  handle('recent:approveAt', (target, index) => approveRecentAt(target.access, index));
  handle('recent:clear', async () => {
    await userStore.recent.clear();
    rebuildMenu();
  });

  handle('macros:get', () => userStore.macros.get(menuBuilder.isKnownCommand));
  handle('macros:set', (_target, list) => userStore.macros.set(list, menuBuilder.isKnownCommand));

  // session.json belongs to the window that owns the session; other windows neither restore nor overwrite it.
  handle('session:save', (target, snapshot) => (target.ownsSession ? sessionStore.save(target.access, snapshot) : []));
  handle('session:load', (target) => {
    if (!target.ownsSession) {
      return null;
    }
    if (skipSession) {
      skipSession = false;
      return null;
    }
    return sessionStore.load(target.access);
  });
  handle('sessions:list', () => sessionStore.listNamed());
  handle('sessions:save', (target, name, snapshot) => sessionStore.saveNamed(target.access, name, snapshot));
  handle('sessions:load', (target, id) => sessionStore.loadNamed(target.access, id));
  handle('sessions:delete', (_target, id) => sessionStore.deleteNamed(id));

  handle('window:setFullScreen', (target, value) => target.window.setFullScreen(value === true));
  handle('window:setAlwaysOnTop', (target, value) => target.window.setAlwaysOnTop(value === true));
  handle('window:new', () => {
    createAppWindow();
  });
  handle('window:info', (target) => ({ ownsSession: target.ownsSession }));

  handle('search:start', (target, options) => {
    if (!findInFiles) {
      throw new Error('Find in Files is not available.');
    }
    const values = settingsStore.get();
    const { searchId } = findInFiles.start(options, {
      owner: target.id,
      root: target.access.getApprovedRoot(),
      send: (searchEvent: CpSearchEvent) => sendTo(target, 'search:event', searchEvent),
      limits: { maxResults: values['search.maxResults'], maxFileKB: values['search.maxFileKB'] },
      fallbackEncoding: values['files.fallbackEncoding'],
    });
    return { searchId };
  });
  handle('search:cancel', (target, searchId) => findInFiles !== null && findInFiles.cancel(target.id, searchId));

  handle('watch:add', async (target, filePath) => {
    if (!target.watcher || !settingsStore.get()['files.watch']) {
      return { ok: false };
    }
    try {
      return { ok: await target.watcher.add(filePath) };
    } catch {
      return { ok: false };
    }
  });
  handle('watch:remove', (target, filePath) => {
    if (target.watcher) {
      target.watcher.remove(filePath);
    }
    return { ok: true };
  });

  handle('grammar:check', (_target, text) => grammarService.check(text));
  handle('spell:check', (_target, words) => (spellcheck ? spellcheck.check(words) : { misspelled: [] }));
  handle('spell:addWord', (_target, word) => (spellcheck ? spellcheck.addWord(word) : { ok: false }));

  // Web tool: every call is checked in webTool.ts (setting, consent, URL/DNS rules, rate limit) for the calling window.
  handle('web:search', (target, query, options) => webTool.search(target.id, query, options));
  handle('web:fetch', (target, webTarget, options) => webTool.fetch(target.id, webTarget, options));
  handle('web:cancel', (target, jobId) => webTool.cancel(target.id, jobId));
  handle('web:status', (target) => webTool.status(target.id));

  // Saved Bob conversations: user level (shared by all windows), validated and signed in chatStore.ts.
  handle('chats:list', () => chatStore.list());
  handle('chats:load', (_target, id) => chatStore.load(id));
  handle('chats:save', (_target, session) => chatStore.save(session));
  handle('chats:delete', (_target, id) => chatStore.remove(id));

  ipcMain.on('app:ready', (event) => {
    const target = senderWindow(event);
    if (!target || target.rendererReady) {
      return;
    }
    target.rendererReady = true;
    const pending = target.pendingOpen;
    target.pendingOpen = null;
    if (pending) {
      deliverOpen(target, pending).catch((error: unknown) => console.error(`Could not open the paths: ${errorMessage(error)}`));
    }
  });

  ipcMain.on('app:closeCancelled', (event) => {
    const target = senderWindow(event);
    if (target) {
      target.closeRequested = false;
    }
  });

  // The preload reports the real paths of a trusted user drop; the drop itself is the user's consent, so no dialog.
  ipcMain.on('fs:dropped', (event, paths: unknown) => {
    const target = senderWindow(event);
    if (!target || !Array.isArray(paths)) {
      return;
    }
    const candidates = (paths as unknown[])
      .slice(0, MAX_DROPPED_FILES)
      .filter((item): item is string => typeof item === 'string' && item.length <= MAX_ARG_LENGTH && path.isAbsolute(item));
    approveCommandLinePaths(target.access, candidates)
      .then((approved) => openIn(target, { paths: approved }))
      .catch((error: unknown) => console.error(`Could not open the dropped files: ${errorMessage(error)}`));
  });

  ipcMain.on('app:closeApproved', (event) => {
    const target = senderWindow(event);
    if (!target || !target.closeRequested) {
      return;
    }
    target.closeRequested = false;
    target.closeApproved = true;
    target.window.close();
  });
}

/** Answers every `ai:*` channel with an "unavailable" result, so the renderer never hits a missing channel. */
function registerAiStubs(): void {
  const unavailableModel = { code: 'unavailable', message: AI_UNAVAILABLE.message };
  const stubs: Record<string, UntypedHandler> = {
    'ai:getStatus': () => ({
      model: { state: 'error', modelId: null, bytes: 0, total: 0, bytesPerSec: 0, etaSec: 0, external: false, error: unavailableModel },
      engine: { state: 'error', error: AI_UNAVAILABLE.message, gpu: null, threads: null, modelId: null },
      enabled: false,
      summary: { running: false, jobId: null },
    }),
    'ai:model:download': () => AI_UNAVAILABLE,
    'ai:model:pause': () => AI_UNAVAILABLE,
    'ai:model:resume': () => AI_UNAVAILABLE,
    'ai:model:cancel': () => AI_UNAVAILABLE,
    'ai:model:delete': () => AI_UNAVAILABLE,
    'ai:model:checkConnection': () => ({ online: false, error: 'unavailable' }),
    'ai:suggest': (_event, request) => ({ reqId: request && (request as { reqId?: unknown }).reqId, text: null }),
    'ai:suggest:cancel': () => true,
    'ai:summarize': () => AI_UNAVAILABLE,
    'ai:summarize:cancel': () => true,
    'ai:rewrite:start': () => AI_UNAVAILABLE,
    'ai:rewrite:cancel': () => true,
    'ai:chat:start': () => AI_UNAVAILABLE,
    'ai:chat:cancel': () => true,
    // The built-in model's budget (aiIpc.ts LOCAL_CHAT_LIMITS, aiProtocol.ts TEXT_JOB_CONTEXT_TOKENS).
    'ai:chat:limits': () => ({ contextTokens: 4096, maxOutputTokens: 1024, maxFileChars: 4500, local: true }),
    'ai:summaryCache:clear': () => ({ removed: 0 }),
    'ai:learn:record': () => false,
    'ai:learn:info': () => ({ enabled: false, lines: [AI_UNAVAILABLE.message] }),
    'ai:learn:instructions': () => [],
    'ai:learn:clear': () => ({ cleared: false }),
    'ai:learn:details': () => ({
      enabled: false,
      features: { suggest: false, chat: false, rewrite: false, summary: false },
      phrases: [],
      wishes: [],
      custom: { chat: '', grammar: '', restructure: '' },
      learned: { chat: '', grammar: '', restructure: '' },
    }),
    'ai:learn:remove': () => false,
    'ai:learn:setCustom': () => false,
    'ai:learn:resetHints': () => ({ reset: false }),
    'ai:summarize:retryDefault': () => ({ ok: false, ...unavailableModel }),
    'ai:models:list': () => ({ ok: true, models: [] }),
    'ai:models:pull:cancel': () => true,
  };
  ['add', 'update', 'remove', 'setEnabled', 'setActive', 'setKey', 'test', 'consent', 'pull'].forEach((name) => {
    stubs[`ai:models:${name}`] = () => ({ ok: false, ...unavailableModel });
  });
  Object.entries(stubs).forEach(([channel, handler]) => {
    ipcMain.removeHandler(channel);
    handleUntyped(channel, handler);
  });
}

/** Registers the ai:* IPC through aiIpc.ts; falls back to the stub handlers when it is missing or broken. */
function registerAi(): void {
  if (aiIpc && typeof aiIpc.registerAiIpc === 'function') {
    try {
      const registered = aiIpc.registerAiIpc({
        handle: handleUntyped,
        broadcast,
        sendTo: sendToId,
        getSettings: aiSettingsView,
        patchSettings: (patch: unknown) => settingsStore.patch(patch),
        userDataDir: app.getPath('userData'),
        appVersion: app.getVersion(),
        userStore,
        log: aiLog,
      });
      ai = registered;
      return;
    } catch (error) {
      console.error(`The AI features could not start: ${errorMessage(error)}`);
    }
  }
  registerAiStubs();
}

/** Disposes the AI modules once (jobs cancelled, worker killed, download paused); never blocks quitting for long. */
function disposeAi(): void {
  if (!ai || aiDisposed || aiDisposing) {
    return;
  }
  aiDisposing = true;
  const timeout = new Promise<void>((resolve) => setTimeout(resolve, AI_DISPOSE_TIMEOUT_MS));
  Promise.race([ai.dispose(), timeout])
    .catch((error: unknown) => console.error(`The AI features did not shut down cleanly: ${errorMessage(error)}`))
    .finally(() => {
      aiDisposed = true;
      app.quit();
    });
}

/** Window shown by `--install-model` (not silent): a small progress dialog with its own preload. */
function createInstallWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 460,
    height: 230,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    backgroundColor: '#1e1e1e',
    title: 'CodePad',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preloadInstall.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: !app.isPackaged,
    },
  });
  window.removeMenu();
  window.once('ready-to-show', () => window.show());
  window.loadFile(path.join(__dirname, 'renderer', 'install', 'model-install.html'));
  return window;
}

/** The fields of a model status that the progress window needs. */
function installProgress(status: CpAiModelStatus): CpInstallProgress {
  const { state, bytes, total, bytesPerSec, etaSec, external, error } = status;
  return { state, bytes, total, bytesPerSec, etaSec, external, error };
}

/** The `code` of a thrown value when it carries one (a ModelError of the downloader). */
function errorCodeOf(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string') {
    return error.code;
  }
  return undefined;
}

/**
 * Downloads the AI model for the installer. Resolves with the process exit code:
 * 0 ready, 2 cancelled, 3 offline, 4 integrity, 5 disk space, 6 locked by another process for too long, 1 other
 * (see `installExitCode`).
 */
async function installModel(): Promise<number> {
  const modelDownloader = optionalRequire<typeof import('./modelDownloader')>('./modelDownloader');
  if (!modelDownloader) {
    return INSTALL_EXIT.OTHER;
  }
  const modelsDir = path.join(app.getPath('userData'), 'models');
  await fs.promises.mkdir(modelsDir, { recursive: true, mode: 0o700 });
  const manager = modelDownloader.createModelManager({ modelsDir, appVersion: app.getVersion(), modelKey: BUILTIN_MODEL_KEY, log: aiLog });
  let installWindow: BrowserWindow | null = null;
  let cancelled = false;
  let finished = false;
  let externalSince = 0;
  let watchdog: NodeJS.Timeout | null = null;
  const isAlive = (): boolean => installWindow !== null && !installWindow.isDestroyed();
  const cancel = (): void => {
    cancelled = true;
    manager.cancel().catch((error: unknown) => console.error(`Could not cancel the model download: ${errorMessage(error)}`));
  };
  const onCancelMessage = (event: Electron.IpcMainEvent): void => {
    if (installWindow && isAlive() && event.senderFrame === installWindow.webContents.mainFrame) {
      cancel();
    }
  };
  try {
    if (await manager.resolve()) {
      return INSTALL_EXIT.OK;
    }
    if (!INSTALL_SILENT) {
      const created = createInstallWindow();
      installWindow = created;
      created.webContents.on('did-finish-load', () =>
        created.webContents.send('install:progress', installProgress(manager.status())),
      );
      created.on('closed', () => {
        if (!finished) {
          cancel();
        }
      });
      ipcMain.on('install:cancel', onCancelMessage);
      manager.onStatus((status) => {
        if (installWindow && isAlive()) {
          installWindow.webContents.send('install:progress', installProgress(status));
        }
      });
    }
    // Another process (the app itself) may hold the download; give up after 30 minutes of waiting on it.
    const lockedTooLong = new Promise<number>((resolve) => {
      watchdog = setInterval(() => {
        if (!manager.status().external) {
          externalSince = 0;
        } else if (externalSince === 0) {
          externalSince = Date.now();
        } else if (Date.now() - externalSince >= INSTALL_LOCK_WAIT_MS) {
          resolve(INSTALL_EXIT.LOCKED);
        }
      }, INSTALL_WATCHDOG_MS);
    });
    const download = manager.start().then(
      () => INSTALL_EXIT.OK,
      (error: unknown) => {
        console.error(`The model download failed (${errorMessage(error)}).`);
        return installExitCode(errorCodeOf(error));
      },
    );
    const code = await Promise.race([download, lockedTooLong]);
    return cancelled && code !== INSTALL_EXIT.OK ? INSTALL_EXIT.CANCELLED : code;
  } finally {
    finished = true;
    if (watchdog) {
      clearInterval(watchdog);
    }
    ipcMain.removeListener('install:cancel', onCancelMessage);
    await manager.dispose().catch(() => {});
    if (installWindow && isAlive()) {
      installWindow.destroy();
    }
  }
}

/**
 * macOS hands Finder "Open With"/double-click files (and folders dropped on the Dock icon) to the running app (or
 * the one being launched) through `open-file`. Paths that arrive while the app is launching count as command-line
 * paths; later ones come from another process and are handled like a second instance (confirmation, a folder opens
 * a new window). Events of one Finder action are batched into one dialog.
 */
function registerMacOpenFile(): void {
  let batch: string[] = [];
  let timer: NodeJS.Timeout | null = null;
  const flush = (): void => {
    const paths = batch;
    batch = [];
    timer = null;
    openFromOtherLaunch(paths).catch((error: unknown) => console.error(`Could not open the files from Finder: ${errorMessage(error)}`));
  };
  app.on('open-file', (event, filePath) => {
    event.preventDefault();
    if (typeof filePath !== 'string' || filePath.length > MAX_ARG_LENGTH || !path.isAbsolute(filePath)) {
      return;
    }
    if (!appStarted) {
      if (macLaunchFiles.length < MAX_DROPPED_FILES) {
        macLaunchFiles.push(filePath);
      }
      return;
    }
    if (batch.length < MAX_DROPPED_FILES) {
      batch.push(filePath);
    }
    if (!timer) {
      timer = setTimeout(flush, 150);
    }
  });
}

/** `--install-model`: no single-instance lock, no main window, no other IPC; exits with the code from installModel. */
function runInstallMode(): void {
  app.on('web-contents-created', (_event, contents) => hardenWebContents(contents));
  app.whenReady().then(async () => {
    hardenSession();
    let code: number = INSTALL_EXIT.OTHER;
    try {
      code = await installModel();
    } catch (error) {
      console.error(`The model installation failed: ${errorMessage(error)}`);
    }
    app.exit(code);
  });
}

/**
 * Startup of the normal app: the first window owns the session; command-line files and the first command-line
 * folder open in it after its session was restored.
 */
async function startApp(): Promise<void> {
  hardenSession();
  try {
    await settingsStore.load({ isKnownCommand: menuBuilder.isKnownCommand, onChange: onSettingsChanged });
    await userStore.recent.load(fileAccess.isUsablePath);
    savedWindowState = await userStore.windowState.get(MIN_WINDOW_WIDTH, MIN_WINDOW_HEIGHT);
  } catch (error) {
    console.error(`Could not load the saved settings: ${errorMessage(error)}`);
  }
  registerIpc();
  registerAi();
  rebuildMenu();
  const primary = createAppWindow({ ownsSession: true });
  const { paths, line, noSession } = parseArgs(process.argv.slice(app.isPackaged ? 1 : 2), process.cwd());
  skipSession = noSession;
  const { folders, files } = await splitLaunchPaths([...paths, ...macLaunchFiles]);
  macLaunchFiles = [];
  openIn(primary, {
    paths: await approveCommandLinePaths(primary.access, files),
    line,
    folder: folders.length > 0 ? folders[0] : undefined,
  });
  appStarted = true;
}

if (INSTALL_MODE) {
  runInstallMode();
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // One process for every window: another `codepad ...` launch hands its arguments and folder to this process.
  app.on('second-instance', (_event, argv, workingDirectory) => {
    const { paths, line } = parseArgs(argv.slice(app.isPackaged ? 1 : 2), workingDirectory);
    startup
      .then(() => openFromOtherLaunch(paths, line))
      .catch((error: unknown) => console.error(`Could not open the paths from the second instance: ${errorMessage(error)}`));
  });

  if (process.platform === 'darwin') {
    registerMacOpenFile();
  }

  app.on('web-contents-created', (_event, contents) => hardenWebContents(contents));
  app.on('before-quit', (event) => {
    if (findInFiles) {
      findInFiles.cancelAll();
    }
    webTool.dispose();
    largeFiles.dispose().catch((error: unknown) => console.error(`Could not close large files: ${errorMessage(error)}`));
    if (ai && !aiDisposed) {
      // Quitting resumes once the AI worker and download have shut down.
      event.preventDefault();
      disposeAi();
    }
  });

  startup = app.whenReady().then(startApp);

  app.on('window-all-closed', () => app.quit());
}
