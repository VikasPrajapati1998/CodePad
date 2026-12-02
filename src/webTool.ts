/**
 * Bob's web tool (main process only): searches (an optional self-hosted SearXNG, else Wikipedia + DuckDuckGo) and
 * reads result pages as plain text. Two transports:
 *  - `plain`: a bounded GET through Electron's net (providers/http.ts helpers) with a fixed `CodePad/<version>` UA, no
 *    cookies or credentials, every redirect hop re-validated (URL rules + DNS private-address check), type/size/time
 *    caps; pages are turned into text in main by webText.ts (no script runs).
 *  - `obscura`: the bundled headless browser as a one-shot child (`obscura fetch <url> --dump text|html|original`),
 *    used only as the second step when the plain answer is a JavaScript shell / nearly empty / a bot challenge and
 *    the binary is verified. A missing Obscura never fails a search: such pages keep their plain text or snippet.
 * This is the only code that may reach arbitrary public web hosts, so every safeguard lives here: the `web.enabled`
 * setting, a native consent per window and session (asked by main, never by the renderer), URL rules plus a DNS
 * pre-check before every request/spawn (Obscura's own SSRF guard stays on), a verified binary (sha256 against its
 * manifest before the first spawn), a clean child environment, no shell, fixed arguments, hard timeouts that kill the
 * process tree, capped output, per-window and global concurrency caps, a per-window rate limit, sanitised text only
 * (HTML is parsed here and never forwarded) and fixed error codes. Queries, URLs and page text are never logged.
 * The SearXNG base URL (main-validated, natively confirmed when set) is the one place a private/LAN host is allowed,
 * for one fixed GET path with no redirects; result URLs from it pass the public-only rules.
 */
import { spawn } from 'child_process';
import type { ChildProcess } from 'child_process';
import crypto from 'crypto';
import * as dns from 'dns/promises';
import fs from 'fs';
import path from 'path';
import { getFetch, ProviderError, readCapped } from './providers/http';
import { extractReadableText, extractTitle, needsBrowser, THIN_TEXT_CHARS } from './webText';
import * as webUrl from './webUrl';

/** Answers the native consent dialog for one window (true = allowed for this session). */
export type ConfirmWeb = (owner: number, maxPages: number) => Promise<boolean>;

/** Options of {@link createWebTool}. */
export interface WebToolOptions {
  /** Current validated settings. */
  getSettings: () => SettingsValues;
  /** Native consent dialog, modal to the window `owner`. */
  confirm: ConfirmWeb;
  /** Directories that may hold the Obscura binary and its manifest.json, most preferred first. */
  binaryDirs: () => string[];
  /** Scratch directory for the per-call working directories (emptied at start and on dispose). */
  tempRoot: () => string;
  /** App version for the plain transport's User-Agent (`CodePad/<version>`). */
  appVersion: string;
  /** Logger: codes only, never queries, URLs or page text. */
  log: { warn(message: string): void };
}

/** The web tool main talks to. Every method validates its raw (renderer) arguments. */
export interface WebTool {
  search(owner: number, rawQuery: unknown, rawOptions: unknown): Promise<CpWebResult>;
  fetch(owner: number, rawTarget: unknown, rawOptions: unknown): Promise<CpWebResult>;
  cancel(owner: number, rawJobId: unknown): boolean;
  status(owner: number): Promise<CpWebStatus>;
  /** Cancels everything and forgets the consents when `web.enabled` was turned off. */
  onSettingsChanged(values: SettingsValues): void;
  /** Cancels a closed window's jobs and forgets its consent and last results. */
  cancelOwner(owner: number): void;
  /** Kills every child process (app quit); synchronous. */
  dispose(): void;
}

type DumpMode = 'text' | 'html' | 'original';
type RunResult = { ok: true; stdout: string } | { ok: false; code: CpWebCode };
type BinaryCheck = { ok: true; exe: string; commit: string } | { ok: false; code: 'binaryMissing' | 'binaryTampered' };
/** What a plain GET expects: a readable page, a JSON API answer or an HTML results page. */
type PlainKind = 'page' | 'json' | 'html';
type PlainResult = { ok: true; body: string; contentType: string } | { ok: false; code: CpWebCode; refused: boolean };
interface PlainRequest {
  kind: PlainKind;
  /** Only for the configured SearXNG base: no public-host/DNS rule, no redirects. */
  privateBase: boolean;
  signal: AbortSignal;
  timeoutMs: number;
  maxBytes: number;
}
/** Results of one search endpoint and whether it ended on a bot challenge. */
interface EndpointOutcome {
  results: CpWebSource[];
  code: CpWebCode | null;
  blocked: boolean;
}

const PAGE_TIMEOUT_MS = 20000;
const SEARCH_TIMEOUT_MS = 15000;
const PLAIN_PAGE_TIMEOUT_MS = 15000;
const PLAIN_SEARCH_TIMEOUT_MS = 12000;
const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const MAX_API_BYTES = 1024 * 1024;
const MAX_REDIRECTS = 5;
const ACCEPT: Readonly<Record<PlainKind, string>> = {
  page: 'text/html,application/xhtml+xml,text/plain;q=0.8',
  json: 'application/json',
  html: 'text/html',
};
const ACCEPTED_TYPE: Readonly<Record<PlainKind, RegExp>> = {
  page: /^(?:text\/html|application\/xhtml\+xml|text\/plain)\b/,
  json: /^application\/(?:[a-z0-9.-]+\+)?json\b/,
  html: /^text\/html\b/,
};
/** Obscura's own navigation timeout (seconds), below the hard kill so it can report a clean timeout. */
const OBSCURA_TIMEOUT_SECS = 14;
const MAX_STDOUT_BYTES = 1.5 * 1024 * 1024;
const MAX_STDERR_BYTES = 8 * 1024;
const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_CHILDREN_PER_WINDOW = 2;
const MAX_CHILDREN = 4;
const MAX_JOBS_PER_WINDOW = 4;
const MIN_SEARCH_INTERVAL_MS = 3000;
const MIN_FETCH_INTERVAL_MS = 1000;
const MIN_BUDGET = 500;
const MAX_BUDGET = 30000;
const DEFAULT_TOTAL_BUDGET = 18000;
const MAX_PAGES = 5;
const MAX_JOB_ID = 2 ** 31;
/** V8 heap cap of the headless browser (its default is 4 GB). */
const V8_FLAGS = '--v8-flags=--max-old-space-size=1024';
const SNIPPET_CHARS = 400;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const clampInt = (value: unknown, min: number, max: number, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.trunc(value))) : fallback;
const failed = (query: string, code: CpWebCode): CpWebResult => ({ ok: false, query, sources: [], note: code });

/** The environment of an Obscura child: nothing inherited (no API keys, proxies, RUST_LOG...), only what the OS needs. */
function childEnv(cwd: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { TEMP: cwd, TMP: cwd, TMPDIR: cwd, HOME: cwd, TZ: 'UTC', LANG: 'C.UTF-8' };
  if (process.platform === 'win32') {
    // Needed by the Windows networking and certificate APIs; no PATH, no user profile variables.
    const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT;
    if (systemRoot) {
      env.SystemRoot = systemRoot;
      env.windir = systemRoot;
    }
    env.USERPROFILE = cwd;
    env.LOCALAPPDATA = cwd;
    env.APPDATA = cwd;
  }
  return env;
}

/** Kills a child and everything it started: taskkill /T on Windows, the process group elsewhere. */
function killTree(child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined || child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  if (process.platform === 'win32') {
    const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT ?? 'C:\\Windows';
    try {
      const killer = spawn(path.join(systemRoot, 'System32', 'taskkill.exe'), ['/pid', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
        shell: false,
      });
      killer.on('error', () => child.kill());
    } catch {
      child.kill();
    }
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    child.kill('SIGKILL');
  }
}

/** SHA-256 (hex) of a file, streamed. */
function hashFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')));
  });
}

/**
 * Checks one candidate directory: the binary must be a regular file, manifest.json must list it and every listed
 * file (plain names only) must match its sha256. Null when the binary is not in this directory.
 */
async function checkBinaryDir(dir: string, exeName: string): Promise<BinaryCheck | null> {
  const exe = path.join(dir, exeName);
  const stat = await fs.promises.lstat(exe).catch(() => null);
  if (!stat) {
    return null;
  }
  if (!stat.isFile()) {
    return { ok: false, code: 'binaryTampered' };
  }
  try {
    const manifestPath = path.join(dir, 'manifest.json');
    const manifestStat = await fs.promises.lstat(manifestPath);
    if (!manifestStat.isFile() || manifestStat.size > MAX_MANIFEST_BYTES) {
      return { ok: false, code: 'binaryTampered' };
    }
    const manifest: unknown = JSON.parse(await fs.promises.readFile(manifestPath, 'utf8'));
    const files = isRecord(manifest) && isRecord(manifest.files) ? manifest.files : null;
    if (!files || typeof files[exeName] !== 'string') {
      return { ok: false, code: 'binaryTampered' };
    }
    for (const [name, expected] of Object.entries(files)) {
      if (typeof expected !== 'string' || !/^[0-9a-f]{64}$/i.test(expected) || name !== path.basename(name) || name === '..' || name === '.') {
        return { ok: false, code: 'binaryTampered' };
      }
      const file = path.join(dir, name);
      const fileStat = await fs.promises.lstat(file);
      if (!fileStat.isFile() || (await hashFile(file)) !== expected.toLowerCase()) {
        return { ok: false, code: 'binaryTampered' };
      }
    }
    const commitField = isRecord(manifest) ? (manifest.obscuraCommit ?? manifest.commit) : undefined;
    const commit = typeof commitField === 'string' && /^[0-9a-f]{7,64}$/i.test(commitField) ? commitField : '';
    return { ok: true, exe, commit };
  } catch {
    return { ok: false, code: 'binaryTampered' };
  }
}

/** Waits for a child-process slot: at most two per window and four in total; FIFO; rejects when `signal` aborts. */
function createLimiter() {
  const running = new Map<number, number>();
  let total = 0;
  const waiting: Array<{ owner: number; signal: AbortSignal; grant: () => void; refuse: () => void }> = [];

  const free = (owner: number): boolean => total < MAX_CHILDREN && (running.get(owner) ?? 0) < MAX_CHILDREN_PER_WINDOW;
  const take = (owner: number): (() => void) => {
    total += 1;
    running.set(owner, (running.get(owner) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      total -= 1;
      const left = (running.get(owner) ?? 1) - 1;
      if (left > 0) {
        running.set(owner, left);
      } else {
        running.delete(owner);
      }
      pump();
    };
  };
  function pump(): void {
    for (let index = 0; index < waiting.length; ) {
      const entry = waiting[index];
      if (entry.signal.aborted) {
        waiting.splice(index, 1);
        entry.refuse();
      } else if (free(entry.owner)) {
        waiting.splice(index, 1);
        entry.grant();
      } else {
        index += 1;
      }
    }
  }
  return {
    acquire(owner: number, signal: AbortSignal): Promise<() => void> {
      if (signal.aborted) {
        return Promise.reject(new Error('cancelled'));
      }
      if (free(owner)) {
        return Promise.resolve(take(owner));
      }
      return new Promise((resolve, reject) => {
        const entry = { owner, signal, grant: () => resolve(take(owner)), refuse: () => reject(new Error('cancelled')) };
        waiting.push(entry);
        signal.addEventListener('abort', pump, { once: true });
      });
    },
  };
}

/**
 * Creates the web tool.
 * @param options Settings, consent dialog, binary locations, scratch directory and logger.
 * @returns The tool.
 */
export function createWebTool(options: WebToolOptions): WebTool {
  const exeName = process.platform === 'win32' ? 'obscura.exe' : 'obscura';
  const limiter = createLimiter();
  /** A fixed, honest client name (never a browser User-Agent). */
  const userAgent = `CodePad/${/^[0-9A-Za-z.+-]{1,40}$/.test(options.appVersion) ? options.appVersion : '0'}`;
  const children = new Set<ChildProcess>();
  /** Running jobs per window: job id -> controller. */
  const jobs = new Map<number, Map<number, AbortController>>();
  const consents = new Set<number>();
  const pendingConsent = new Map<number, Promise<boolean>>();
  const lastSearchAt = new Map<number, number>();
  const lastFetchAt = new Map<number, number>();
  /** URLs of each window's last search, for `web:fetch({ result: n })`. */
  const lastResults = new Map<number, CpWebSource[]>();
  let binary: Promise<BinaryCheck> | null = null;
  /** The `web.searxngUrl` the current consents were given for. */
  let consentedSearxng = options.getSettings()['web.searxngUrl'];
  /** Last binary problem logged (logged once per kind). */
  let warnedCode: string | null = null;
  let anonymousJobId = MAX_JOB_ID;
  let tempReady: Promise<string> | null = null;

  /** Verifies the binary once per session; a failure is checked again on the next call (it may be built meanwhile). */
  function ensureBinary(): Promise<BinaryCheck> {
    if (binary) {
      return binary;
    }
    const check = (async (): Promise<BinaryCheck> => {
      for (const dir of options.binaryDirs()) {
        const result = await checkBinaryDir(dir, exeName);
        if (result) {
          return result;
        }
      }
      return { ok: false, code: 'binaryMissing' };
    })();
    binary = check;
    check.then(
      (result) => {
        if (!result.ok) {
          if (warnedCode !== result.code) {
            warnedCode = result.code;
            options.log.warn(`[web] Obscura is not usable (${result.code}).`);
          }
          binary = null;
        }
      },
      () => {
        binary = null;
      }
    );
    return check;
  }

  /** The scratch root, emptied once per session before its first use. */
  function scratchRoot(): Promise<string> {
    if (tempReady) {
      return tempReady;
    }
    const root = options.tempRoot();
    const ready = fs.promises
      .rm(root, { recursive: true, force: true })
      .catch(() => undefined)
      .then(() => fs.promises.mkdir(root, { recursive: true, mode: 0o700 }))
      .then(() => root);
    tempReady = ready;
    ready.catch(() => {
      tempReady = null;
    });
    return ready;
  }

  /** Refuses private and local hosts by their DNS answer (all addresses). The browser resolves again later (see docs). */
  async function checkResolved(host: string): Promise<CpWebCode | null> {
    if (webUrl.isBlockedIp(host)) {
      return 'blockedHost';
    }
    if (/^[0-9a-f:.]+$/i.test(host) && host.includes(':')) {
      return null;
    }
    try {
      const addresses = await dns.lookup(host, { all: true, verbatim: true });
      if (addresses.length === 0) {
        return 'failed';
      }
      return addresses.some((entry) => webUrl.isBlockedIp(entry.address)) ? 'blockedHost' : null;
    } catch {
      return 'failed';
    }
  }

  /**
   * Runs `obscura fetch` once for an already validated URL: DNS pre-check, slot, fresh working directory, clean
   * environment, fixed arguments, hard timeout, capped stdout/stderr, kill of the process tree on timeout, overflow
   * or cancel. stderr is only classified, never returned.
   */
  async function runObscura(owner: number, checked: webUrl.CheckedUrl, dump: DumpMode, signal: AbortSignal, timeoutMs: number): Promise<RunResult> {
    const blocked = await checkResolved(checked.host);
    if (blocked) {
      return { ok: false, code: blocked };
    }
    const bin = await ensureBinary();
    if (!bin.ok) {
      return { ok: false, code: bin.code };
    }
    const release = await limiter.acquire(owner, signal).catch(() => null);
    if (!release) {
      return { ok: false, code: 'cancelled' };
    }
    let cwd: string | null = null;
    try {
      cwd = await fs.promises.mkdtemp(path.join(await scratchRoot(), 'job-'));
      if (signal.aborted) {
        return { ok: false, code: 'cancelled' };
      }
      const args = [V8_FLAGS, 'fetch', '--dump', dump, '--quiet', '--timeout', String(OBSCURA_TIMEOUT_SECS), '--wait-until', 'load', '--', checked.href];
      return await spawnObscura(bin.exe, args, cwd, signal, timeoutMs);
    } catch {
      return { ok: false, code: 'failed' };
    } finally {
      release();
      if (cwd) {
        fs.promises.rm(cwd, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }

  function spawnObscura(exe: string, args: string[], cwd: string, signal: AbortSignal, timeoutMs: number): Promise<RunResult> {
    return new Promise((resolve) => {
      let child: ChildProcess;
      try {
        child = spawn(exe, args, {
          cwd,
          env: childEnv(cwd),
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
          shell: false,
          // Own process group on macOS/Linux so the whole tree can be killed.
          detached: process.platform !== 'win32',
        });
      } catch {
        resolve({ ok: false, code: 'binaryMissing' });
        return;
      }
      children.add(child);
      const stdout: Buffer[] = [];
      let stdoutBytes = 0;
      let stderr = '';
      let stopped: CpWebCode | null = null;
      let settled = false;
      const stop = (code: CpWebCode): void => {
        if (stopped === null) {
          stopped = code;
          killTree(child);
        }
      };
      const timer = setTimeout(() => stop('timeout'), timeoutMs);
      const onAbort = (): void => stop('cancelled');
      signal.addEventListener('abort', onAbort, { once: true });
      const finish = (result: RunResult): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        children.delete(child);
        resolve(result);
      };
      child.stdout?.on('data', (chunk: Buffer) => {
        stdoutBytes += chunk.length;
        if (stdoutBytes > MAX_STDOUT_BYTES) {
          stop('tooLarge');
          return;
        }
        stdout.push(chunk);
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        if (stderr.length < MAX_STDERR_BYTES) {
          stderr += chunk.toString('utf8').slice(0, MAX_STDERR_BYTES - stderr.length);
        }
      });
      child.on('error', (error: NodeJS.ErrnoException) => {
        finish({ ok: false, code: stopped ?? (error.code === 'ENOENT' || error.code === 'EACCES' ? 'binaryMissing' : 'failed') });
      });
      child.on('close', (exitCode: number | null) => {
        if (stopped !== null) {
          finish({ ok: false, code: stopped });
        } else if (exitCode === 0) {
          finish({ ok: true, stdout: Buffer.concat(stdout).toString('utf8') });
        } else {
          finish({ ok: false, code: webUrl.classifyFailure(exitCode, stderr) });
        }
      });
      if (signal.aborted) {
        stop('cancelled');
      }
    });
  }

  /**
   * The plain transport: a bounded GET. Every hop (the first URL and each redirect target, at most 5) passes the
   * public-only URL rules and the DNS private-address check, except the configured SearXNG base, which is fetched as
   * is with no redirect allowed. No cookies, no credentials, a fixed User-Agent, the expected content type only, a
   * size cap and an overall timeout. The body is returned to main's parsers only.
   */
  async function plainGet(owner: number, href: string, request: PlainRequest): Promise<PlainResult> {
    const release = await limiter.acquire(owner, request.signal).catch(() => null);
    if (!release) {
      return { ok: false, code: 'cancelled', refused: false };
    }
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, request.timeoutMs);
    const onAbort = (): void => controller.abort();
    request.signal.addEventListener('abort', onAbort, { once: true });
    const drop = (response: Response): void => {
      response.body?.cancel().catch(() => undefined);
    };
    try {
      const doFetch = getFetch();
      let current = href;
      for (let hop = 0; ; hop += 1) {
        if (!request.privateBase) {
          const checked = webUrl.checkWebUrl(current);
          if (!checked.ok) {
            return { ok: false, code: checked.code, refused: true };
          }
          const blocked = await checkResolved(checked.host);
          if (blocked) {
            return { ok: false, code: blocked, refused: blocked === 'blockedHost' };
          }
          current = checked.href;
        }
        const response = await doFetch(current, {
          method: 'GET',
          headers: { 'user-agent': userAgent, accept: ACCEPT[request.kind], 'accept-language': 'en' },
          redirect: 'manual',
          credentials: 'omit',
          signal: controller.signal,
        });
        if ((response.status >= 300 && response.status < 400) || response.type === 'opaqueredirect') {
          const location = response.headers.get('location');
          drop(response);
          if (request.privateBase || hop >= MAX_REDIRECTS || !location) {
            return { ok: false, code: 'failed', refused: false };
          }
          try {
            current = new URL(location, current).href;
          } catch {
            return { ok: false, code: 'badUrl', refused: true };
          }
          continue;
        }
        if (response.status === 429) {
          drop(response);
          return { ok: false, code: 'rateLimited', refused: false };
        }
        const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
        const declared = Number(response.headers.get('content-length') ?? '0');
        if (response.status < 200 || response.status >= 300 || !ACCEPTED_TYPE[request.kind].test(contentType)) {
          drop(response);
          return { ok: false, code: 'failed', refused: false };
        }
        if (Number.isFinite(declared) && declared > request.maxBytes) {
          drop(response);
          return { ok: false, code: 'tooLarge', refused: false };
        }
        return { ok: true, body: await readCapped(response, request.maxBytes), contentType };
      }
    } catch (error) {
      if (error instanceof ProviderError && error.code === 'E_TOO_LARGE') {
        return { ok: false, code: 'tooLarge', refused: false };
      }
      return { ok: false, code: request.signal.aborted ? 'cancelled' : timedOut ? 'timeout' : 'failed', refused: false };
    } finally {
      clearTimeout(timer);
      request.signal.removeEventListener('abort', onAbort);
      release();
    }
  }

  /** Whether the Obscura binary is verified (it is checked once per session; never fails a search when missing). */
  async function obscuraAvailable(): Promise<boolean> {
    return (await ensureBinary()).ok;
  }

  /** Registers a job of a window; null when the window has too many or the id is taken. */
  function startJob(owner: number, rawJobId: unknown): { id: number; controller: AbortController } | null {
    const own = jobs.get(owner) ?? new Map<number, AbortController>();
    const id = typeof rawJobId === 'number' && Number.isSafeInteger(rawJobId) && rawJobId > 0 && rawJobId < MAX_JOB_ID ? rawJobId : (anonymousJobId += 1);
    if (own.size >= MAX_JOBS_PER_WINDOW || own.has(id)) {
      return null;
    }
    const controller = new AbortController();
    own.set(id, controller);
    jobs.set(owner, own);
    return { id, controller };
  }

  function endJob(owner: number, id: number): void {
    const own = jobs.get(owner);
    if (own) {
      own.delete(id);
      if (own.size === 0) {
        jobs.delete(owner);
      }
    }
  }

  /** The gate in front of every request: setting, rate limit and the per-window consent (asked here, in main). */
  async function admit(owner: number, kind: 'search' | 'fetch', maxPages: number): Promise<CpWebCode | null> {
    if (!options.getSettings()['web.enabled']) {
      return 'disabled';
    }
    const stamps = kind === 'search' ? lastSearchAt : lastFetchAt;
    const now = Date.now();
    if (now - (stamps.get(owner) ?? 0) < (kind === 'search' ? MIN_SEARCH_INTERVAL_MS : MIN_FETCH_INTERVAL_MS)) {
      return 'rateLimited';
    }
    stamps.set(owner, now);
    if (!consents.has(owner)) {
      let pending = pendingConsent.get(owner);
      if (!pending) {
        pending = options.confirm(owner, maxPages).catch(() => false);
        pendingConsent.set(owner, pending);
        pending.finally(() => pendingConsent.delete(owner)).catch(() => undefined);
      }
      if (!(await pending)) {
        return 'notConsented';
      }
      // The setting may have been turned off while the dialog was open.
      if (!options.getSettings()['web.enabled']) {
        return 'disabled';
      }
      consents.add(owner);
    }
    // A missing or unverified Obscura is not a refusal: search and plain pages work without it.
    return null;
  }

  /**
   * Reads one page as sanitised text within `chars`: plain download + text extraction first; Obscura only when that
   * text is nearly empty or the page is a JavaScript shell and the binary is verified. Without Obscura such a page
   * keeps its plain text (when it is not nearly empty) and gets `needsJavaScript`.
   */
  async function readPage(owner: number, source: CpWebSource, chars: number, signal: AbortSignal): Promise<CpWebSource> {
    const checked = webUrl.checkWebUrl(source.url);
    if (!checked.ok) {
      return { ...source, ok: false, error: checked.code };
    }
    const bin = await ensureBinary();
    const canUseBrowser = bin.ok;
    const tried: webUrl.TransportOutcome[] = [];
    let best = '';
    let via: 'plain' | 'obscura' = 'plain';
    let title = source.title;
    let thin = false;
    let lastCode: CpWebCode | null = null;
    for (let step = webUrl.nextTransport(tried, { obscuraAvailable: canUseBrowser, retryFailed: false }); step !== null && !signal.aborted; step = webUrl.nextTransport(tried, { obscuraAvailable: canUseBrowser, retryFailed: false })) {
      if (step === 'plain') {
        const got = await plainGet(owner, checked.href, { kind: 'page', privateBase: false, signal, timeoutMs: PLAIN_PAGE_TIMEOUT_MS, maxBytes: MAX_PAGE_BYTES });
        if (!got.ok) {
          lastCode = got.code;
          tried.push({ transport: 'plain', result: got.refused ? 'refused' : 'failed' });
          continue;
        }
        const plainText = got.contentType.startsWith('text/plain');
        const text = plainText ? webUrl.sanitizeText(got.body, chars) : extractReadableText(got.body, chars);
        thin = !plainText && needsBrowser(got.body, text);
        if (source.origin === 'page' && !plainText) {
          title = extractTitle(got.body) || title;
        }
        best = text;
        tried.push({ transport: 'plain', result: thin ? 'thin' : 'ok' });
      } else {
        const run = await runObscura(owner, checked, 'text', signal, PAGE_TIMEOUT_MS);
        const text = run.ok ? webUrl.sanitizeText(run.stdout, chars) : '';
        if (text.length > best.length) {
          best = text;
          via = 'obscura';
          thin = false;
        }
        lastCode = run.ok ? lastCode : run.code;
        tried.push({ transport: 'obscura', result: text !== '' ? 'ok' : 'failed' });
      }
    }
    if (signal.aborted) {
      return { ...source, title, ok: false, error: 'cancelled' };
    }
    if (thin) {
      // A JavaScript shell the browser could not render: keep real text only; the code says why the browser was not
      // used (binaryMissing/binaryTampered) or how its run failed.
      const reason: CpWebCode = bin.ok ? (lastCode ?? 'failed') : bin.code;
      const kept = best.length >= THIN_TEXT_CHARS ? best : '';
      return kept === '' ? { ...source, title, ok: false, error: reason } : { ...source, title, ok: true, text: kept, via, error: reason };
    }
    return best === '' ? { ...source, title, ok: false, error: lastCode ?? 'failed' } : { ...source, title, ok: true, text: best, via };
  }

  /** Wikipedia API (plain first, Obscura `--dump original` when the plain request failed and Obscura is verified). */
  async function searchWikipedia(owner: number, query: string, perPage: number, signal: AbortSignal, canUseBrowser: boolean): Promise<EndpointOutcome> {
    const checked = webUrl.checkWebUrl(webUrl.wikipediaApiUrl(query));
    if (!checked.ok) {
      return { results: [], code: 'badQuery', blocked: false };
    }
    const tried: webUrl.TransportOutcome[] = [];
    let code: CpWebCode | null = null;
    for (let step = webUrl.nextTransport(tried, { obscuraAvailable: canUseBrowser, retryFailed: true }); step !== null && !signal.aborted; step = webUrl.nextTransport(tried, { obscuraAvailable: canUseBrowser, retryFailed: true })) {
      const got: RunResult | PlainResult =
        step === 'plain'
          ? await plainGet(owner, checked.href, { kind: 'json', privateBase: false, signal, timeoutMs: PLAIN_SEARCH_TIMEOUT_MS, maxBytes: MAX_API_BYTES })
          : await runObscura(owner, checked, 'original', signal, SEARCH_TIMEOUT_MS);
      if (!got.ok) {
        code = got.code;
        tried.push({ transport: step, result: 'refused' in got && got.refused ? 'refused' : 'failed' });
        continue;
      }
      const body = 'body' in got ? got.body : got.stdout;
      const results: CpWebSource[] = webUrl.parseWikipedia(body, perPage).map((article) => ({
        title: article.title,
        url: article.url,
        host: webUrl.WIKIPEDIA_HOST,
        origin: 'wikipedia',
        snippet: webUrl.capText(article.extract, SNIPPET_CHARS),
        text: article.extract,
        ok: true,
        via: step,
      }));
      return { results, code: null, blocked: false };
    }
    return { results: [], code: signal.aborted ? 'cancelled' : code, blocked: false };
  }

  /**
   * DuckDuckGo HTML endpoint: plain first; an empty or challenge page is retried once with Obscura (rendered HTML)
   * when it is verified. Ends with `blocked` when the last answer was the bot challenge.
   */
  async function searchDuckDuckGo(owner: number, query: string, signal: AbortSignal, canUseBrowser: boolean): Promise<EndpointOutcome> {
    const checked = webUrl.checkWebUrl(webUrl.duckDuckGoUrl(query));
    if (!checked.ok) {
      return { results: [], code: 'badQuery', blocked: false };
    }
    const tried: webUrl.TransportOutcome[] = [];
    let code: CpWebCode | null = null;
    let blocked = false;
    for (let step = webUrl.nextTransport(tried, { obscuraAvailable: canUseBrowser, retryFailed: true }); step !== null && !signal.aborted; step = webUrl.nextTransport(tried, { obscuraAvailable: canUseBrowser, retryFailed: true })) {
      const got: RunResult | PlainResult =
        step === 'plain'
          ? await plainGet(owner, checked.href, { kind: 'html', privateBase: false, signal, timeoutMs: PLAIN_SEARCH_TIMEOUT_MS, maxBytes: MAX_API_BYTES })
          : await runObscura(owner, checked, 'html', signal, SEARCH_TIMEOUT_MS);
      if (!got.ok) {
        code = got.code;
        tried.push({ transport: step, result: 'refused' in got && got.refused ? 'refused' : 'failed' });
        continue;
      }
      const body = 'body' in got ? got.body : got.stdout;
      const parsed = webUrl.parseDuckDuckGo(body, webUrl.MAX_RESULTS);
      blocked = parsed.length === 0 && webUrl.isDuckDuckGoChallenge(body);
      if (parsed.length > 0) {
        const results: CpWebSource[] = parsed.map((result) => ({
          title: result.title,
          url: result.url,
          host: result.host,
          origin: 'duckduckgo',
          snippet: result.snippet || undefined,
          ok: true,
        }));
        return { results, code: null, blocked: false };
      }
      code = blocked ? 'blocked' : 'noResults';
      tried.push({ transport: step, result: 'thin' });
    }
    return { results: [], code: signal.aborted ? 'cancelled' : code, blocked };
  }

  /** The configured SearXNG server (plain GET, fixed path and format, no redirects, JSON only); null when not configured. */
  async function searchSearxng(owner: number, query: string, signal: AbortSignal): Promise<EndpointOutcome | null> {
    const base = webUrl.normalizeSearxngBase(options.getSettings()['web.searxngUrl']);
    if (!base) {
      return null;
    }
    const got = await plainGet(owner, webUrl.searxngSearchUrl(base, query), { kind: 'json', privateBase: true, signal, timeoutMs: PLAIN_SEARCH_TIMEOUT_MS, maxBytes: MAX_API_BYTES });
    if (!got.ok) {
      return { results: [], code: got.code, blocked: false };
    }
    const results: CpWebSource[] = webUrl.parseSearxng(got.body, webUrl.MAX_RESULTS).map((result) => ({
      title: result.title,
      url: result.url,
      host: result.host,
      origin: 'searxng',
      snippet: result.snippet || undefined,
      ok: true,
    }));
    return { results, code: results.length > 0 ? null : 'noResults', blocked: false };
  }

  /**
   * Opens the first `maxPages` sources that have no text yet (Wikipedia extracts already do) and spreads the total
   * budget over them in order, each capped at `perPage`.
   */
  async function readTop(owner: number, sources: CpWebSource[], maxPages: number, perPage: number, budget: number, signal: AbortSignal): Promise<CpWebSource[]> {
    const picked = sources.slice(0, maxPages);
    const read = await Promise.all(
      picked.map((source) => (source.text !== undefined ? Promise.resolve(source) : readPage(owner, source, perPage, signal)))
    );
    let left = budget;
    const capped = read.map((source) => {
      if (source.text === undefined) {
        return source;
      }
      const room = Math.min(perPage, left);
      const text = room >= 100 ? webUrl.capText(source.text, room) : '';
      left -= text.length;
      if (text === '') {
        const { text: _dropped, ...rest } = source;
        return { ...rest, ok: source.snippet !== undefined && source.snippet !== '' };
      }
      return { ...source, text };
    });
    // Sources past maxPages keep only their snippet (a Wikipedia extract becomes a snippet).
    const rest = sources.slice(maxPages).map((source) => {
      const { text, ...plain } = source;
      return { ...plain, snippet: plain.snippet || (text ? webUrl.capText(text, SNIPPET_CHARS) : undefined), ok: true };
    });
    return [...capped, ...rest];
  }

  async function search(owner: number, rawQuery: unknown, rawOptions: unknown): Promise<CpWebResult> {
    const query = webUrl.cleanQuery(rawQuery);
    if (query === null) {
      return failed('', 'badQuery');
    }
    const opts = isRecord(rawOptions) ? rawOptions : {};
    const settings = options.getSettings();
    const maxPages = Math.min(clampInt(opts.maxPages, 0, MAX_PAGES, settings['web.maxPages']), settings['web.maxPages']);
    const perPage = settings['web.maxCharsPerPage'];
    const budget = clampInt(opts.charBudget, MIN_BUDGET, MAX_BUDGET, Math.min(Math.max(1, maxPages) * perPage, DEFAULT_TOTAL_BUDGET));
    const job = startJob(owner, opts.jobId);
    if (!job) {
      return failed(query, 'rateLimited');
    }
    try {
      const refused = await admit(owner, 'search', maxPages);
      if (refused) {
        return failed(query, refused);
      }
      const { signal } = job.controller;
      if (signal.aborted) {
        return failed(query, 'cancelled');
      }
      // Order: the configured SearXNG server; when it is not set, fails or finds nothing, Wikipedia + DuckDuckGo.
      // Endpoint answers are parsed here and never forwarded.
      const issues: CpWebCode[] = [];
      const outcomes: EndpointOutcome[] = [];
      const searx = await searchSearxng(owner, query, signal);
      if (searx) {
        outcomes.push(searx);
        if (searx.code && searx.code !== 'noResults') {
          issues.push(searx.code);
        }
      }
      if (!searx || searx.results.length === 0) {
        const canUseBrowser = await obscuraAvailable();
        outcomes.push(
          ...(await Promise.all([
            searchWikipedia(owner, query, perPage, signal, canUseBrowser),
            searchDuckDuckGo(owner, query, signal, canUseBrowser),
          ]))
        );
      }
      if (signal.aborted) {
        return failed(query, 'cancelled');
      }
      if (outcomes.some((outcome) => outcome.blocked)) {
        issues.push('blocked');
      }
      const sources: CpWebSource[] = [];
      const seen = new Set<string>();
      for (const result of outcomes.flatMap((outcome) => outcome.results)) {
        if (sources.length >= webUrl.MAX_RESULTS) {
          break;
        }
        if (!seen.has(result.url)) {
          seen.add(result.url);
          sources.push(result);
        }
      }
      const uniqueIssues = [...new Set(issues)];
      if (sources.length === 0) {
        // Every endpoint answered without results (or was blocked): noResults; otherwise the first failure.
        const failures = outcomes.map((outcome) => outcome.code).filter((code): code is CpWebCode => code !== null && code !== 'noResults' && code !== 'blocked');
        const note: CpWebCode = failures.length === outcomes.length && failures.length > 0 ? failures[0] : 'noResults';
        return { ok: false, query, sources: [], note, ...(uniqueIssues.length > 0 ? { issues: uniqueIssues } : {}) };
      }
      const read = await readTop(owner, sources, maxPages, perPage, budget, signal);
      if (signal.aborted) {
        return failed(query, 'cancelled');
      }
      lastResults.set(owner, read.map(({ text: _text, ...plain }) => plain));
      return { ok: true, query, sources: read, ...(uniqueIssues.length > 0 ? { issues: uniqueIssues } : {}) };
    } finally {
      endJob(owner, job.id);
    }
  }

  async function fetchOne(owner: number, rawTarget: unknown, rawOptions: unknown): Promise<CpWebResult> {
    const opts = isRecord(rawOptions) ? rawOptions : {};
    let source: CpWebSource;
    if (isRecord(rawTarget)) {
      const index = rawTarget.result;
      const list = lastResults.get(owner) ?? [];
      if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= list.length) {
        return failed('', 'badUrl');
      }
      source = { ...list[index], ok: true };
    } else {
      const checked = webUrl.checkWebUrl(rawTarget);
      if (!checked.ok) {
        return failed('', checked.code);
      }
      source = { title: checked.host, url: checked.href, host: checked.host, origin: 'page', ok: true };
    }
    const settings = options.getSettings();
    const chars = clampInt(opts.charBudget, MIN_BUDGET, MAX_BUDGET, settings['web.maxCharsPerPage']);
    const job = startJob(owner, opts.jobId);
    if (!job) {
      return failed('', 'rateLimited');
    }
    try {
      const refused = await admit(owner, 'fetch', 1);
      if (refused) {
        return failed('', refused);
      }
      if (job.controller.signal.aborted) {
        return failed('', 'cancelled');
      }
      const page = await readPage(owner, source, chars, job.controller.signal);
      if (job.controller.signal.aborted) {
        return failed('', 'cancelled');
      }
      return page.ok ? { ok: true, query: '', sources: [page] } : { ok: false, query: '', sources: [page], note: page.error ?? 'failed' };
    } finally {
      endJob(owner, job.id);
    }
  }

  function cancelOwnerJobs(owner: number): void {
    const own = jobs.get(owner);
    if (own) {
      own.forEach((controller) => controller.abort());
    }
  }

  return {
    search,
    fetch: fetchOne,
    cancel(owner: number, rawJobId: unknown): boolean {
      const controller = typeof rawJobId === 'number' ? jobs.get(owner)?.get(rawJobId) : undefined;
      if (!controller) {
        return false;
      }
      controller.abort();
      return true;
    },
    async status(owner: number): Promise<CpWebStatus> {
      const settings = options.getSettings();
      const enabled = settings['web.enabled'];
      const searxng = Boolean(webUrl.normalizeSearxngBase(settings['web.searxngUrl']));
      const bin = await ensureBinary();
      // Search never depends on Obscura (plain transport); `available` only says whether JavaScript pages can be rendered.
      return bin.ok
        ? { enabled, available: true, searchAvailable: true, searxng, commit: bin.commit || undefined, consented: consents.has(owner) }
        : { enabled, available: false, searchAvailable: true, searxng, code: bin.code, consented: consents.has(owner) };
    },
    onSettingsChanged(values: SettingsValues): void {
      if (!values['web.enabled']) {
        consents.clear();
        [...jobs.keys()].forEach(cancelOwnerJobs);
      }
      // A different search server means a different destination for the queries: ask the consent again.
      if (values['web.searxngUrl'] !== consentedSearxng) {
        consentedSearxng = values['web.searxngUrl'];
        consents.clear();
      }
    },
    cancelOwner(owner: number): void {
      cancelOwnerJobs(owner);
      consents.delete(owner);
      lastResults.delete(owner);
      lastSearchAt.delete(owner);
      lastFetchAt.delete(owner);
    },
    dispose(): void {
      [...jobs.keys()].forEach(cancelOwnerJobs);
      children.forEach((child) => killTree(child));
      children.clear();
      try {
        fs.rmSync(options.tempRoot(), { recursive: true, force: true });
      } catch {
        // A child may still hold its directory on Windows; it is emptied at the next start.
      }
    },
  };
}
