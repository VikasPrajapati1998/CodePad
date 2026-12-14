/*
 * The preload API (`window.codepad`, built by src/preload.ts) and the IPC channel contract behind it.
 * `CpIpcChannels` maps every invoke channel to its arguments and result; src/preload.ts types its `invoke`
 * helper with it and src/main.ts types `handle()` with it, so both sides are checked against this file.
 * All names are global (this file is an ambient script, shared by the main and renderer projects).
 */

// ---------- Files and dialogs ----------

interface CpSaveAsFilter {
  name?: string;
  /** Lower-case extensions without the dot (1 to 8 letters/digits). */
  extensions: string[];
}

interface CpSaveAsOptions {
  filters?: CpSaveAsFilter[];
  /** The chosen file must differ from this path (used so a PDF never overwrites its original). */
  avoidPath?: string | null;
}

interface CpReadTextOptions {
  /** Forces decoding with this encoding id instead of detecting it. */
  encoding?: string | null;
}

interface CpReadTextTooLarge {
  path: string;
  tooLarge: true;
  size: number;
  binary?: undefined;
  content?: undefined;
}
interface CpReadTextBinary {
  path: string;
  binary: true;
  size: number;
  tooLarge?: undefined;
  content?: undefined;
}
interface CpReadTextOk {
  path: string;
  encoding: string;
  content: string;
  /** True when the decoded text contains U+FFFD (wrong guess or damaged bytes). */
  replaced: boolean;
  mtimeMs: number;
  size: number;
  tooLarge?: undefined;
  binary?: undefined;
}
type CpReadTextResult = CpReadTextTooLarge | CpReadTextBinary | CpReadTextOk;

interface CpReadBinaryTooLarge {
  path: string;
  size: number;
  tooLarge: true;
  bytes?: undefined;
  mtimeMs?: undefined;
}
interface CpReadBinaryOk {
  path: string;
  size: number;
  mtimeMs: number;
  bytes: Uint8Array;
  tooLarge?: undefined;
}
type CpReadBinaryResult = CpReadBinaryTooLarge | CpReadBinaryOk;

/** Why the Markdown preview could not show a local image (fixed codes, no paths). */
type CpMdImageCode = 'invalid' | 'remote' | 'type' | 'denied' | 'missing' | 'too-large' | 'unreadable';
type CpMdImageResult = { ok: true; dataUrl: string; mime: string } | { ok: false; code: CpMdImageCode };

interface CpWriteOptions {
  /** Write even when characters cannot be represented in the encoding. */
  allowLossy?: boolean;
}

interface CpFileStamp {
  mtimeMs: number;
  size: number;
}

type CpWriteTextResult =
  | ({ ok: true } & CpFileStamp)
  | { ok: false; lossy: true; firstBad: number; badChar: string };

interface CpDirEntry {
  name: string;
  path: string;
  isDirectory: boolean;
}

interface CpStatResult {
  exists: boolean;
  isFile: boolean;
  mtimeMs: number;
  size: number;
}

interface CpHashResult {
  hex: string;
  size: number;
}

interface CpAppInfo {
  version: string;
}

// ---------- Encodings ----------

interface CpEncodingInfo {
  id: string;
  label: string;
  group: string;
  bom: boolean;
}

interface CpEncodableCheck {
  lossy: boolean;
  /** UTF-16 index of the first unrepresentable character, -1 when lossless. */
  firstBad: number;
  badChar: string;
  count: number;
}

// ---------- Settings and commands ----------

interface CpSettingsState {
  values: SettingsValues;
  /** True until the first patch when no settings file existed (drives the localStorage migration). */
  fresh: boolean;
}

/** One entry of the command table as the renderer sees it (keybinding overrides applied, roles left out). */
interface CpCommandInfo {
  id: string;
  title: string;
  menu: string;
  accelerator: string;
  defaultAccelerator: string;
  when: 'any' | 'text';
  palette: boolean;
  /** Whether the command works on a large-file tab; omitted: 'ok' for `when: 'any'`, 'off' for `when: 'text'`. */
  large?: 'ok' | 'off';
}

// ---------- Recent files, macros ----------

interface CpRecentItem {
  path: string;
  openedAt: number;
  name: string;
}

type CpMacroStep =
  | { t: 'type'; text: string }
  | { t: 'key'; key: string }
  | { t: 'cmd'; id: string; args?: Record<string, unknown> };

interface CpMacro {
  name: string;
  steps: CpMacroStep[];
}

// ---------- Sessions ----------

type CpTabKind = 'text' | 'docx' | 'sheet' | 'pdf' | 'image';

/** A tab as stored in (and restored from) a session. Text-only fields are absent on document tabs. */
interface CpSessionTab {
  kind: CpTabKind;
  /** Opaque, module-defined unsaved edits of a document tab (null when none or dropped for size). */
  state: Record<string, unknown> | null;
  stateTooLarge: boolean;
  path: string | null;
  name: string;
  pinned: boolean;
  color: number;
  active: boolean;
  encoding?: string;
  eol?: 'lf' | 'crlf' | 'cr' | null;
  language?: string | null;
  autoDetect?: boolean;
  /** null: the tab matches the file on disk; a string: unsaved text to restore. */
  content?: string | null;
  viewState?: Record<string, unknown> | null;
  readOnly?: boolean;
  monitor?: boolean;
  bookmarks?: number[];
  /** Large-file tabs only: the top visible line (anchor) and the cursor relative to it. `content` is always null for them. */
  large?: CpSessionLarge;
}

/** Where a large-file tab was scrolled to; every number is a non-negative safe integer. */
interface CpSessionLarge {
  byte: number;
  sub: number;
  cursorLine: number;
  cursorColumn: number;
}

/** What the renderer sends to save a session; main validates every field and drops what it does not accept. */
interface CpSessionSnapshot {
  tabs: Array<Partial<CpSessionTab>>;
}

/** A restorable session returned by main (paths re-approved by main only when the signature was valid). */
interface CpSessionRestore {
  root: string | null;
  tabs: CpSessionTab[];
  /** 'ok' or 'failed' (bad signature: paths and folder were dropped). */
  integrity: 'ok' | 'failed';
}

interface CpNamedSession {
  id: string;
  name: string;
  savedAt: number;
  tabCount: number;
}

// ---------- Find in Files and file watching ----------

interface CpSearchStartOptions {
  query: string;
  isRegex?: boolean;
  matchCase?: boolean;
  wholeWord?: boolean;
  extended?: boolean;
  dotAll?: boolean;
  /** Name globs (letters, digits and _ . * ? -). */
  include?: string[];
  /** Folder/file names to skip. */
  exclude?: string[];
  includeHidden?: boolean;
  maxResults?: number;
  maxFileKB?: number;
  /** Relative folder inside the opened folder. */
  subPath?: string;
}

interface CpSearchMatch {
  line: number;
  col: number;
  length: number;
  preview: string;
  previewStart: number;
}

interface CpSearchFileMatches {
  path: string;
  rel: string;
  matches: CpSearchMatch[];
}

interface CpSearchTotals {
  filesScanned: number;
  filesMatched: number;
  matchCount: number;
  skippedBinary: number;
  skippedLarge: number;
  truncated: boolean;
  cancelled: boolean;
  elapsedMs: number;
}

/** Messages of the Find in Files worker, before main adds the `searchId`. */
type CpSearchWorkerMessage =
  | { type: 'progress'; filesScanned: number; matchCount: number }
  | { type: 'matches'; files: CpSearchFileMatches[] }
  | { type: 'done'; totals: CpSearchTotals }
  | { type: 'error'; message: string };

/** Events delivered through `codepad.search.onEvent`. */
type CpSearchEvent = CpSearchWorkerMessage & { searchId: string };

interface CpWatchEvent {
  path: string;
  kind: 'changed' | 'deleted' | 'renamed';
  mtimeMs: number;
  size: number;
}

// ---------- Other main -> renderer events ----------

interface CpCommandEvent {
  id: string;
}

interface CpOpenPathsEvent {
  /** Already approved by main. */
  paths: string[];
  line?: number;
  /** A folder from the command line, already approved by main as this window's workspace; shown before the files. */
  folder?: string;
}

/** What main tells a window about itself (`window:info`). */
interface CpWindowInfo {
  /** True for the window that restored session.json and keeps writing it; other windows ask before losing unsaved work. */
  ownsSession: boolean;
}

// ---------- AI ----------

/** `{ok:false}` result of a model operation: code and short message only. */
interface CpAiFailure {
  ok: false;
  code: string;
  message: string;
}
type CpAiResult<T extends object = object> = ({ ok: true } & T) | CpAiFailure;

interface CpAiModelError {
  code: string;
  message: string;
}

interface CpAiModelStatus {
  state: 'checking' | 'missing' | 'downloading' | 'verifying' | 'paused' | 'offline' | 'ready' | 'error';
  modelId: string | null;
  bytes: number;
  total: number;
  bytesPerSec: number;
  etaSec: number | null;
  /** Another process holds the download. */
  external: boolean;
  error: CpAiModelError | null;
}

interface CpAiEngineState {
  /** 'off' (not loaded), 'loading', 'ready', 'busy' (a summary runs) or 'error'. */
  state: 'off' | 'loading' | 'ready' | 'busy' | 'error';
  error: string | null;
  gpu: boolean | null;
  threads: number | null;
  modelId: string | null;
}

interface CpAiStatus {
  model: CpAiModelStatus;
  engine: CpAiEngineState;
  enabled: boolean;
  summary: { running: boolean; jobId: number | null };
}

type CpAiModelKind = 'builtin' | 'gguf-file' | 'ollama-registry' | 'huggingface' | 'anthropic' | 'openai-compatible';

/** A selectable summary model as listed by main (no secrets, no paths). */
interface CpAiModelEntry {
  id: string;
  kind: CpAiModelKind;
  label: string;
  modelName: string;
  baseUrl: string;
  enabled: boolean;
  builtin: boolean;
  active: boolean;
  hasKey: boolean;
  keyHint: string;
  consent: boolean;
  contextTokens: number;
  state: 'ready' | 'disabled' | 'needsKey' | 'needsConsent' | 'missingFile';
}

interface CpAiSuggestRequest {
  reqId: number;
  prefix: string;
  suffixLine: string;
  /** Text after the cursor line, to the end of the enclosing block (capped); only used to avoid repeating it. */
  suffix: string;
  /** Import lines (code) or front matter plus nearest heading (prose) above the prefix window. */
  header: string;
  /** Enclosing declarations above the prefix window (code only). */
  scope: string;
  languageId: string;
  multiline: boolean;
}

interface CpAiSuggestResult {
  reqId: number;
  text: string | null;
}

interface CpAiSummarizeRequest {
  text: string;
  name: string;
  scope: 'file' | 'selection';
}

/** Result of `ai.summarize`: progress and the final text arrive as `summary` events with the `jobId`. */
type CpAiSummarizeResult =
  | { tooLarge: true; max: number }
  | { empty: true }
  | { busy: true }
  | { jobId: number; cached: boolean };

interface CpAiRewriteRequest {
  text: string;
  name: string;
  mode: 'grammar' | 'restructure';
  /** Restructure only, at most 500 characters. */
  instruction?: string;
  languageId: string;
}

interface CpAiChatTurn {
  role: 'user' | 'assistant';
  /** At most 4000 characters. */
  content: string;
}

/**
 * `output: 'answer'` is a reply for the transcript; `'file'` is the complete new content of a file and nothing else.
 * Failures (`busy`, `empty`, `tooLarge`, `invalid`) come back as `{ok:false, code, message}`.
 */
interface CpAiChatRequest {
  /** 1 to 2000 characters. */
  instruction: string;
  /** At most 120 characters. */
  fileName?: string;
  /** The current file, at most 60000 characters; a local model reads a head and tail excerpt of it. */
  fileText?: string;
  /** The last messages, oldest first, at most 8. */
  history?: CpAiChatTurn[];
  output: 'answer' | 'file' | 'write';
  /** Web sources built with `CodePadWebContext.build` (at most 24000 characters); adds the untrusted-data rule to the prompt. */
  webContext?: string;
}

/** What the renderer reports for personal learning; main ignores everything while `ai.learning` is off. */
type CpAiLearnEvent =
  /** `reqId` is the id of an `ai:suggest` result; `chars` is the length of a partly accepted suggestion. */
  | { kind: 'suggest'; outcome: 'shown' | 'accepted'; reqId: number; chars?: number }
  | { kind: 'chat'; rating: 'up' | 'down'; answerChars: number }
  | { kind: 'rewrite'; mode: 'grammar' | 'restructure'; outcome: 'applied' | 'discarded'; instruction?: string }
  /** Rates the most recent summary; main knows which format it used. */
  | { kind: 'summary'; rating: 'up' | 'down' };

/** Readable summary of what the AI learned (no stored text). */
interface CpAiLearnInfo {
  enabled: boolean;
  lines: string[];
}

/** Everything the learning manager lists (see aiLearning.ts). */
interface CpAiLearnDetails {
  enabled: boolean;
  features: { suggest: boolean; chat: boolean; rewrite: boolean; summary: boolean };
  phrases: Array<{ language: string; context: string; text: string; accepted: number; shown: number }>;
  wishes: Array<{ text: string; count: number }>;
  /** The user's own sentence per prompt ('' when none), at most 150 characters. */
  custom: { chat: string; grammar: string; restructure: string };
  /** The sentence learned from feedback alone per prompt ('' when nothing was learned yet). */
  learned: { chat: string; grammar: string; restructure: string };
}

/** What the active chat model can take, for sizing document parts (`ai:chat:limits`). */
interface CpAiChatLimits {
  /** Context window in tokens of the model that will answer. */
  contextTokens: number;
  /** Largest answer in tokens. */
  maxOutputTokens: number;
  /** Largest file text main passes on in one request (longer text is cut to an excerpt). */
  maxFileChars: number;
  /** True for the built-in or another local model. */
  local: boolean;
}

interface CpAiModelSpec {
  kind: Exclude<CpAiModelKind, 'builtin' | 'ollama-registry'>;
  label?: string;
  modelName?: string;
  baseUrl?: string;
  contextTokens?: number;
  enabled?: boolean;
}

interface CpAiModelPatch {
  label?: string;
  modelName?: string;
  baseUrl?: string;
  contextTokens?: number;
}

interface CpAiPullRequest {
  /** Ollama `name:tag`, for example llama3.1:8b. */
  modelName: string;
  label?: string;
  contextTokens?: number;
}

interface CpAiPullProgress {
  state: 'downloading' | 'verifying' | 'done' | 'cancelled' | 'error';
  bytes?: number;
  total?: number;
  bytesPerSec?: number;
  etaSec?: number | null;
  /** Set with state 'done'. */
  modelId?: string;
  /** Set with state 'error'. */
  code?: string;
  message?: string;
}

/** Events of an `ai.chat` job, like rewrite events; phase 'done' carries the whole answer (or whole new file) in `text`. */
interface CpAiChatEvent {
  type: 'chat';
  jobId: number;
  /** 'partial' streams the answer so far (in `text`, the whole text up to now, not a delta). */
  phase: 'loading' | 'progress' | 'partial' | 'consentRequired' | 'modelFailed' | 'done' | 'error' | 'cancelled';
  current?: number;
  total?: number;
  /** Set with phase 'done' (the cleaned answer) and 'partial' (the raw text generated so far). */
  text?: string;
  /** Set with phase 'done', for example that only an excerpt of the file was read. */
  warnings?: string[];
  /** consentRequired / modelFailed. */
  modelId?: string | null;
  label?: string;
  code?: string;
  message?: string;
}

type CpAiEvent =
  | { type: 'model'; status: CpAiModelStatus }
  | { type: 'engine'; state: CpAiEngineState }
  | { type: 'models'; models: CpAiModelEntry[] }
  | {
      type: 'summary';
      jobId: number;
      /** extract | map | reduce | final | verify | done | cancelled | error | consentRequired | modelFailed. */
      phase: string;
      current?: number;
      total?: number;
      markdown?: string;
      cached?: boolean;
      /** consentRequired / modelFailed. */
      modelId?: string | null;
      label?: string;
      code?: string;
      message?: string;
    }
  | {
      type: 'rewrite';
      jobId: number;
      phase: 'loading' | 'progress' | 'consentRequired' | 'modelFailed' | 'done' | 'error' | 'cancelled';
      current?: number;
      total?: number;
      /** Set with phase 'done': the full new text. */
      text?: string;
      warnings?: string[];
      changes?: number;
      /** consentRequired / modelFailed. */
      modelId?: string | null;
      label?: string;
      code?: string;
      message?: string;
    }
  | CpAiChatEvent
  | { type: 'pull'; id: string; progress: CpAiPullProgress };

// ---------- Chat file operations ----------

/** A refused or failed `files:*` operation; `message` is meant for the user. */
interface CpFileOpFailure {
  ok: false;
  code: string;
  message: string;
  /** Set when the user answered No in the delete confirmation. */
  cancelled?: boolean;
}
type CpFileOpResult<T extends object = object> = ({ ok: true } & T) | CpFileOpFailure;

/** Outcome for one source of `files:copy` / `files:moveEntries`; `skipped` counts links left out of a copied folder. */
type CpTransferItem = { from: string; ok: true; path: string; skipped?: number } | (CpFileOpFailure & { from: string });

// ---------- Spelling ----------

interface CpSpellMisspelling {
  word: string;
  /** At most 5; empty when main skipped them for speed (ask again with that single word). */
  suggestions: string[];
}

/** One finding of the online grammar check; `offset`/`length` are UTF-16 units of the text that was sent. */
interface CpGrammarMatch {
  offset: number;
  length: number;
  message: string;
  ruleId: string;
  replacements: string[];
}

type CpGrammarResult =
  | { ok: true; matches: CpGrammarMatch[] }
  | { ok: false; code: 'cancelled' | 'offline' | 'rateLimit' | 'tooLarge' | 'empty' | 'failed'; message: string };

interface CpSpellCheckResult {
  misspelled: CpSpellMisspelling[];
}

// ---------- Web tool (Bob's web search, main-side Obscura runs) ----------

/** Fixed error codes of the web tool; nothing else (no stderr, no server text) crosses IPC. */
type CpWebCode =
  | 'disabled' | 'notConsented' | 'binaryMissing' | 'binaryTampered' | 'badUrl' | 'blockedHost' | 'badQuery'
  | 'timeout' | 'tooLarge' | 'failed' | 'rateLimited' | 'cancelled' | 'noResults'
  /** DuckDuckGo answered with its bot challenge (suggest configuring a SearXNG server). */
  | 'blocked';

/** One web source. `text` is sanitised plain text (never HTML), capped by the budget; `snippet` comes from the search page. */
interface CpWebSource {
  title: string;
  /** Validated http(s) URL (credentials and fragment removed). */
  url: string;
  host: string;
  /** Where it came from: a SearXNG result, a Wikipedia article extract, a DuckDuckGo result, or a page opened by `web:fetch`. */
  origin: 'searxng' | 'wikipedia' | 'duckduckgo' | 'page';
  snippet?: string;
  text?: string;
  /**
   * False when this page could not be read (`error` says why); the snippet may still be there. True with `error`
   * set means degraded: a JavaScript page that kept only its plain text because the browser was unavailable
   * (`binaryMissing`/`binaryTampered`) or its run failed.
   */
  ok: boolean;
  error?: CpWebCode;
  /** How the text was obtained: plain download + text extraction in main, or the headless browser. */
  via?: 'plain' | 'obscura';
}

/** Result of `web:search` and `web:fetch`. `ok: false` comes with `note` and usually no sources. */
interface CpWebResult {
  ok: boolean;
  /** The cleaned query ('' for `web:fetch`). */
  query: string;
  sources: CpWebSource[];
  note?: CpWebCode;
  /** Non-fatal problems of a search (e.g. `blocked`: DuckDuckGo challenged the request; `failed`: SearXNG did not answer). */
  issues?: CpWebCode[];
}

interface CpWebSearchOptions {
  /** Pages to open and read after the search, 0-5 (0 = snippets and Wikipedia extracts only); never more than `web.maxPages`. */
  maxPages?: number;
  /** Total characters of page text over all sources, 500-30000 (fit it to `ai:chat:limits`); default min(maxPages x web.maxCharsPerPage, 18000). */
  charBudget?: number;
  /** Caller-chosen id (positive safe integer, unique among this window's running jobs) for `web:cancel`. */
  jobId?: number;
}

interface CpWebFetchOptions {
  /** Characters of page text, 500-30000; default `web.maxCharsPerPage`. */
  charBudget?: number;
  jobId?: number;
}

/** `{ result: n }` opens source `n` (0-based) of this window's last `web:search`; a string is a URL the user typed. */
type CpWebFetchTarget = string | { result: number };

/** One message or card of a saved Bob conversation (texts and names only; web-source cards are never stored). */
interface CpChatEntry {
  role: 'user' | 'assistant';
  /** Milliseconds since 1970. */
  at: number;
  title?: string;
  text: string;
  turn?: { tool: string; target?: string; mode?: 'Read Mode' | 'Edit Mode'; refs?: string[] };
  buttons?: string[];
  clicked: string[];
  rating?: 'helpful' | 'not helpful';
}

/** One question or answer the model sees as the conversation so far. */
interface CpChatMemory {
  role: 'user' | 'assistant';
  content: string;
}

/** What the renderer sends to save a conversation; `id` is missing for a new one (main creates it). */
interface CpChatSessionInput {
  id?: string;
  title: string;
  createdAt?: number;
  log: CpChatEntry[];
  history: CpChatMemory[];
}

/** A saved conversation, kept per user in `userData/chats/<id>.json` (signed). */
interface CpChatSession {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  log: CpChatEntry[];
  history: CpChatMemory[];
}

/** One row of the conversation list. */
interface CpChatSummary {
  id: string;
  title: string;
  updatedAt: number;
  messages: number;
}

/** Result of `chats:save`: `limit` = too many saved conversations, `invalid` = refused content, `io` = disk error. */
type CpChatSaveResult = { ok: true; id: string; updatedAt: number } | { ok: false; code: 'invalid' | 'limit' | 'io' };

interface CpWebStatus {
  /** The `web.enabled` setting. */
  enabled: boolean;
  /** The Obscura binary is present and matched its manifest (checked once per app session). JavaScript-heavy pages need it. */
  available: boolean;
  /** Search works without Obscura (plain HTTPS to the search endpoints); always true. */
  searchAvailable: boolean;
  /** A SearXNG server is configured (`web.searxngUrl`) and valid. */
  searxng: boolean;
  /** Why it is not available. */
  code?: 'binaryMissing' | 'binaryTampered';
  /** Vendored Obscura commit from the manifest (when available). */
  commit?: string;
  /** Whether this window already allowed web access in this session. */
  consented: boolean;
}

// ---------- Large files (main-side sessions behind opaque handles) ----------
// CpLargeAnchor, CpLargeSeek and CpLargeReadOnlyReason are declared in large-core.d.ts.

type CpLargeCode =
  | 'ENOENT' | 'EACCES' | 'EPERM' | 'EEXIST' | 'EIO'
  | 'badHandle' | 'limit' | 'binary' | 'invalid' | 'stale' | 'busy' | 'tooLarge'
  | 'readOnly' | 'changed' | 'noSpace' | 'lossy' | 'cancelled';
/** `message` is meant for the user and never names a path. */
type CpLargeResult<T extends object = object> = ({ ok: true } & T) | { ok: false; code: CpLargeCode; message: string };
type CpLargeDiskKind = 'same' | 'appended' | 'replaced' | 'modified' | 'deleted';
type CpLargeTarget =
  | { to: 'start' } | { to: 'end' }
  | { to: 'anchor'; anchor: CpLargeAnchor }
  | { to: 'line'; line: number }                      // 1-based doc line (edits included)
  | { to: 'byte'; byte: number }
  | { to: 'permille'; permille: number }              // 0..1000
  | { to: 'relative'; windowId: number; modelLine: number };
interface CpLargeWindowRequest { reqId: number; target: CpLargeTarget; place: 'top' | 'center' }
interface CpLargeIndexInfo {
  bytes: number; lines: number; done: boolean; totalLines: number | null; estimatedLines: number;
}
interface CpLargeWindow {
  windowId: number; revision: number;
  text: string;                                        // '\n' breaks
  byteStart: number; byteEnd: number;
  firstLine: number; firstLineExact: boolean;
  continuation: number[]; segmentBytes: number[];
  anchorModelLine: number;
  atStart: boolean; atEnd: boolean;
  readOnly: CpLargeReadOnlyReason | null;
  index: CpLargeIndexInfo;
}
interface CpLargeOpenOk {
  handle: string; size: number; mtimeMs: number;
  encoding: string; replaced: boolean; eol: 'lf' | 'crlf' | 'cr'; seek: CpLargeSeek;
  window: CpLargeWindow;
}
interface CpLargeFindQuery { text: string; matchCase: boolean; wholeWord: boolean; regex: boolean }   // text 1..1000 chars
interface CpLargeMatch { anchor: CpLargeAnchor; line: number; lineExact: boolean; column: number; length: number }
type CpLargeEvent = { handle: string } & (
  | ({ type: 'index' } & CpLargeIndexInfo)
  | { type: 'progress'; reqId: number; job: 'find' | 'count' | 'save' | 'line'; permille: number }
  | { type: 'disk'; kind: CpLargeDiskKind; size: number; mtimeMs: number }
  | { type: 'closed'; code: CpLargeCode });
/** A save refused because characters cannot be represented in the encoding (nothing was written). */
interface CpLargeLossy { ok: false; code: 'lossy'; message: string; firstBad: number; badChar: string }
type CpLargeSaveResult = CpLargeResult<CpFileStamp> | CpLargeLossy;
interface CpLargeSaveOptions { allowLossy: boolean; overwriteReplaced: boolean }
interface CpLargeCommit { windowId: number; revision: number; text: string }

// ---------- Channel contract ----------

interface CpChannel<A extends unknown[], R> {
  args: A;
  result: R;
}

interface CpIpcChannels {
  'dialog:openFiles': CpChannel<[], string[]>;
  'dialog:openFolder': CpChannel<[], string | null>;
  'dialog:saveAs': CpChannel<[defaultPath?: string, options?: CpSaveAsOptions], string | null>;
  /** Result: 0 Save, 1 Don't Save, 2 Cancel. */
  'dialog:confirmClose': CpChannel<[name: string, kind?: string], number>;
  'fs:read': CpChannel<[path: string, options?: CpReadTextOptions], CpReadTextResult>;
  'fs:readBinary': CpChannel<[path: string], CpReadBinaryResult>;
  /** Image a markdown file refers to: only the markdown tab's path and the reference text are sent; main decides. */
  'md:image': CpChannel<[markdownPath: string, reference: string], CpMdImageResult>;
  'fs:writeBinary': CpChannel<[path: string, bytes: ArrayBufferView | ArrayBuffer], CpFileStamp>;
  'fs:write': CpChannel<
    [path: string, content: string, encoding?: string, options?: CpWriteOptions],
    CpWriteTextResult
  >;
  'fs:readDir': CpChannel<[path: string], CpDirEntry[]>;
  'fs:stat': CpChannel<[path: string], CpStatResult>;
  'fs:isSameFile': CpChannel<[approvedPath: string, otherPath: string], boolean>;
  'fs:hash': CpChannel<[path: string, algo: string], CpHashResult>;
  'shell:reveal': CpChannel<[path: string], void>;
  'app:info': CpChannel<[], CpAppInfo>;
  'encoding:list': CpChannel<[], readonly CpEncodingInfo[]>;
  'encoding:check': CpChannel<[content: string, encodingId: string], CpEncodableCheck>;
  'settings:get': CpChannel<[], CpSettingsState>;
  'settings:set': CpChannel<[patch: Partial<SettingsValues>], SettingsValues>;
  'commands:table': CpChannel<[], CpCommandInfo[]>;
  'recent:list': CpChannel<[], CpRecentItem[]>;
  'recent:add': CpChannel<[path: string], void>;
  /** Approves the file at a position of main's own list and resolves with its real path. */
  'recent:approveAt': CpChannel<[index: number], string>;
  'recent:clear': CpChannel<[], void>;
  'macros:get': CpChannel<[], CpMacro[]>;
  'macros:set': CpChannel<[list: CpMacro[]], CpMacro[]>;
  /** Result: indexes of tabs whose unsaved document state could not be stored. */
  'session:save': CpChannel<[snapshot: CpSessionSnapshot], number[]>;
  'session:load': CpChannel<[], CpSessionRestore | null>;
  'sessions:list': CpChannel<[], CpNamedSession[]>;
  'sessions:save': CpChannel<[name: string, snapshot: CpSessionSnapshot], { id: string }>;
  'sessions:load': CpChannel<[id: string], CpSessionRestore | null>;
  'sessions:delete': CpChannel<[id: string], void>;
  'window:setFullScreen': CpChannel<[value: boolean], void>;
  'window:setAlwaysOnTop': CpChannel<[value: boolean], void>;
  /** Opens a new, empty app window in this process. */
  'window:new': CpChannel<[], void>;
  'window:info': CpChannel<[], CpWindowInfo>;
  'search:start': CpChannel<[options: CpSearchStartOptions], { searchId: string }>;
  'search:cancel': CpChannel<[searchId: string], boolean>;
  'watch:add': CpChannel<[path: string], { ok: boolean }>;
  'watch:remove': CpChannel<[path: string], { ok: true }>;
  /** Up to 2000 words of at most 64 characters each. */
  /** Sends the text (at most 20000 characters) to the free LanguageTool service after a native confirmation in main. */
  'grammar:check': CpChannel<[text: string], CpGrammarResult>;
  'spell:check': CpChannel<[words: string[]], CpSpellCheckResult>;
  'spell:addWord': CpChannel<[word: string], { ok: boolean }>;
  /** Wikipedia + DuckDuckGo search, then reads the top pages; main asks the native consent once per window and session. */
  'web:search': CpChannel<[query: string, options?: CpWebSearchOptions], CpWebResult>;
  /** Reads one page (a typed URL, validated in main, or a result of the last search) as text. */
  'web:fetch': CpChannel<[target: CpWebFetchTarget, options?: CpWebFetchOptions], CpWebResult>;
  /** Cancels one job of this window (true when it was running). */
  'web:cancel': CpChannel<[jobId: number], boolean>;
  'web:status': CpChannel<[], CpWebStatus>;
  /** Saved Bob conversations of this user, newest first. */
  'chats:list': CpChannel<[], CpChatSummary[]>;
  /** One saved conversation; null when it is missing or fails its signature. */
  'chats:load': CpChannel<[id: string], CpChatSession | null>;
  /** Creates or updates a conversation. */
  'chats:save': CpChannel<[session: CpChatSessionInput], CpChatSaveResult>;
  'chats:delete': CpChannel<[id: string], boolean>;

  'ai:getStatus': CpChannel<[], CpAiStatus>;
  'ai:model:download': CpChannel<[], CpAiResult>;
  'ai:model:pause': CpChannel<[], CpAiResult>;
  'ai:model:resume': CpChannel<[], CpAiResult>;
  'ai:model:cancel': CpChannel<[], CpAiResult>;
  'ai:model:delete': CpChannel<[], CpAiResult>;
  'ai:model:checkConnection': CpChannel<[], { online: true } | { online: false; error?: string }>;
  'ai:suggest': CpChannel<[request: CpAiSuggestRequest], CpAiSuggestResult>;
  'ai:suggest:cancel': CpChannel<[reqId: number], boolean>;
  'ai:summarize': CpChannel<[request: CpAiSummarizeRequest], CpAiSummarizeResult>;
  'ai:summarize:cancel': CpChannel<[jobId: number], boolean>;
  'ai:summaryCache:clear': CpChannel<[], { removed: number }>;
  'ai:summarize:retryDefault': CpChannel<[jobId: number], CpAiResult>;
  'ai:rewrite:start': CpChannel<[request: CpAiRewriteRequest], CpAiResult<{ jobId: number }>>;
  'ai:rewrite:cancel': CpChannel<[jobId: number], boolean>;
  'ai:chat:start': CpChannel<[request: CpAiChatRequest], CpAiResult<{ jobId: number }>>;
  'ai:chat:cancel': CpChannel<[jobId: number], boolean>;
  /** The budget of the model a chat started now would use. */
  'ai:chat:limits': CpChannel<[], CpAiChatLimits>;
  'ai:learn:record': CpChannel<[event: CpAiLearnEvent], boolean>;
  'ai:learn:info': CpChannel<[], CpAiLearnInfo>;
  /** Restructure wishes this user applied before (empty while learning is off). */
  'ai:learn:instructions': CpChannel<[], string[]>;
  /** Main asks Yes/No in a native box, then erases everything learned. */
  'ai:learn:clear': CpChannel<[], { cleared: boolean }>;
  'ai:learn:details': CpChannel<[], CpAiLearnDetails>;
  /** Deletes one listed item; `text` must match the item at `index` (false when the list changed meanwhile). */
  'ai:learn:remove': CpChannel<[kind: 'phrase' | 'wish', index: number, text: string], boolean>;
  /** Sets the user's own sentence for a prompt; '' removes it. */
  'ai:learn:setCustom': CpChannel<[key: 'chat' | 'grammar' | 'restructure', text: string], boolean>;
  /** Main asks Yes/No in a native box, then forgets ratings and Apply/discard counts (phrases and wishes stay). */
  'ai:learn:resetHints': CpChannel<[], { reset: boolean }>;
  /** Creates a new file (never overwrites) inside the opened folder; the path is approved afterwards. */
  'files:create': CpChannel<[path: string, content: string], CpFileOpResult<{ path: string }>>;
  /** Creates an empty file `name` (bare name) in `parentDir` inside the opened folder; never overwrites; the path is approved. */
  'files:newFile': CpChannel<[parentDir: string, name: string], CpFileOpResult<{ path: string }>>;
  /** `newName` is a bare name; the file or folder stays in its folder and nothing is overwritten. Approvals under the old path are withdrawn. `userInitiated: true` (Explorer) skips the assistant-only name blocklist. */
  'files:rename': CpChannel<[path: string, newName: string, userInitiated?: boolean], CpFileOpResult<{ path: string }>>;
  /** Copies files/folders (1 to 200, inside the opened folder) into `destDir`; a taken name gets " copy" / " copy 2". One result per source. */
  'files:copy': CpChannel<[paths: string[], destDir: string], CpFileOpResult<{ items: CpTransferItem[] }>>;
  /** Moves files/folders into `destDir` (cut+paste, drag and drop); a taken name fails with code `exists`. One result per source. */
  'files:moveEntries': CpChannel<[paths: string[], destDir: string], CpFileOpResult<{ items: CpTransferItem[] }>>;
  /** Close Folder: forgets the opened folder. `keepPaths` (open tabs' files) are re-approved individually first so they stay saveable. */
  'folder:close': CpChannel<[keepPaths: string[]], { ok: true }>;
  /** Native "name the new folder" dialog for when no folder is open: creates it and opens it as the folder. `cancelled` when dismissed. */
  'dialog:newFolder': CpChannel<[], CpFileOpResult<{ path: string }>>;
  /** Moves a file into another folder inside the opened folder, keeping its name; nothing is overwritten. */
  'files:move': CpChannel<[path: string, destDir: string], CpFileOpResult<{ path: string }>>;
  /** Creates the folder `name` (a bare folder name) in `parentDir` inside the opened folder; never reuses an existing one. */
  'files:mkdir': CpChannel<[parentDir: string, name: string, userInitiated?: boolean], CpFileOpResult<{ path: string }>>;
  /** Main asks Yes/No in a native box, then moves the file or folder to the OS trash (never the opened folder). */
  'files:trash': CpChannel<[path: string], CpFileOpResult>;
  'ai:models:list': CpChannel<[], { ok: true; models: CpAiModelEntry[] }>;
  /** A `gguf-file` spec opens a native file dialog in main; the path never reaches the renderer. */
  'ai:models:add': CpChannel<[spec: CpAiModelSpec], CpAiResult<{ model: CpAiModelEntry }>>;
  'ai:models:update': CpChannel<[id: string, patch: CpAiModelPatch], CpAiResult<{ model: CpAiModelEntry }>>;
  'ai:models:remove': CpChannel<[id: string], CpAiResult>;
  'ai:models:setEnabled': CpChannel<[id: string, enabled: boolean], CpAiResult>;
  /** `null` selects the built-in model. */
  'ai:models:setActive': CpChannel<[id: string | null], CpAiResult>;
  /** Write-only; an empty key removes the stored one. */
  'ai:models:setKey': CpChannel<[id: string, key: string], CpAiResult>;
  'ai:models:test': CpChannel<[id: string], CpAiResult>;
  'ai:models:consent': CpChannel<[id: string, granted?: boolean], CpAiResult>;
  'ai:models:pull': CpChannel<[request: CpAiPullRequest], CpAiResult>;
  'ai:models:pull:cancel': CpChannel<[modelName: string], boolean>;

  /** `path` must already be approved; every other `large:*` call takes only the opaque handle it returns. */
  'large:open': CpChannel<[path: string, options?: { encoding?: string | null }], CpLargeResult<CpLargeOpenOk>>;
  'large:window': CpChannel<[handle: string, request: CpLargeWindowRequest], CpLargeResult<{ window: CpLargeWindow }>>;
  'large:locate': CpChannel<
    [handle: string, windowId: number, modelLine: number],
    CpLargeResult<{ anchor: CpLargeAnchor; line: number; exact: boolean; byte: number }>
  >;
  'large:commit': CpChannel<
    [handle: string, commit: CpLargeCommit],
    CpLargeResult<{ changed: boolean; revision: number; dirty: boolean; window: CpLargeWindow }>
  >;
  'large:undo': CpChannel<
    [handle: string],
    CpLargeResult<{ anchor: CpLargeAnchor; revision: number; dirty: boolean } | { empty: true }>
  >;
  'large:redo': CpChannel<
    [handle: string],
    CpLargeResult<{ anchor: CpLargeAnchor; revision: number; dirty: boolean } | { empty: true }>
  >;
  'large:find': CpChannel<
    [handle: string, reqId: number, query: CpLargeFindQuery, from: CpLargeAnchor, direction: 'next' | 'prev', wrap: boolean],
    CpLargeResult<{ match: CpLargeMatch | null; wrapped: boolean }>
  >;
  'large:count': CpChannel<
    [handle: string, reqId: number, query: CpLargeFindQuery],
    CpLargeResult<{ count: number; capped: boolean }>
  >;
  'large:cancel': CpChannel<[handle: string, reqId: number], boolean>;
  'large:save': CpChannel<[handle: string, reqId: number, options: CpLargeSaveOptions], CpLargeSaveResult>;
  'large:saveAs': CpChannel<
    [handle: string, reqId: number, targetPath: string, options: { allowLossy: boolean }],
    CpLargeSaveResult
  >;
  'large:refresh': CpChannel<
    [handle: string],
    CpLargeResult<{ kind: CpLargeDiskKind; size: number; mtimeMs: number }>
  >;
  'large:close': CpChannel<[handle: string], boolean>;
}

/** A function that invokes channel `C`. */
type CpInvoke<C extends keyof CpIpcChannels> = (
  ...args: CpIpcChannels[C]['args']
) => Promise<CpIpcChannels[C]['result']>;

/** Subscribes to a main -> renderer event; the callback receives the payload only (there is no unsubscribe). */
type CpSubscribe<T> = (callback: (payload: T) => void) => void;

// ---------- window.codepad ----------

interface CodePadApi {
  openFiles: CpInvoke<'dialog:openFiles'>;
  openFolder: CpInvoke<'dialog:openFolder'>;
  saveAsDialog: CpInvoke<'dialog:saveAs'>;
  confirmClose: CpInvoke<'dialog:confirmClose'>;
  readFile: CpInvoke<'fs:read'>;
  readBinary: CpInvoke<'fs:readBinary'>;
  mdImage: CpInvoke<'md:image'>;
  writeBinary: CpInvoke<'fs:writeBinary'>;
  writeFile: CpInvoke<'fs:write'>;
  readDir: CpInvoke<'fs:readDir'>;
  appInfo: CpInvoke<'app:info'>;
  statFile: CpInvoke<'fs:stat'>;
  isSameFile: CpInvoke<'fs:isSameFile'>;
  hashFile: CpInvoke<'fs:hash'>;
  reveal: CpInvoke<'shell:reveal'>;
  saveSession: CpInvoke<'session:save'>;
  loadSession: CpInvoke<'session:load'>;
  approveClose: () => void;
  /** Tells main the user cancelled the close, so a later approval is not honored without a new request. */
  cancelClose: () => void;
  /** Tells main the session restore finished, so queued command-line files can be opened. */
  ready: () => void;
  encodings: { list: CpInvoke<'encoding:list'>; check: CpInvoke<'encoding:check'> };
  search: {
    start: CpInvoke<'search:start'>;
    cancel: CpInvoke<'search:cancel'>;
    onEvent: CpSubscribe<CpSearchEvent>;
  };
  watch: {
    add: CpInvoke<'watch:add'>;
    remove: CpInvoke<'watch:remove'>;
    onEvent: CpSubscribe<CpWatchEvent>;
  };
  files: {
    create: CpInvoke<'files:create'>;
    rename: CpInvoke<'files:rename'>;
    trash: CpInvoke<'files:trash'>;
    move: CpInvoke<'files:move'>;
    mkdir: CpInvoke<'files:mkdir'>;
    newFile: CpInvoke<'files:newFile'>;
    copy: CpInvoke<'files:copy'>;
    moveEntries: CpInvoke<'files:moveEntries'>;
  };
  closeFolder: CpInvoke<'folder:close'>;
  newFolderDialog: CpInvoke<'dialog:newFolder'>;
  spell: { check: CpInvoke<'spell:check'>; addWord: CpInvoke<'spell:addWord'> };
  grammar: { check: CpInvoke<'grammar:check'> };
  web: {
    search: CpInvoke<'web:search'>;
    fetch: CpInvoke<'web:fetch'>;
    cancel: CpInvoke<'web:cancel'>;
    status: CpInvoke<'web:status'>;
  };
  chats: {
    list: CpInvoke<'chats:list'>;
    load: CpInvoke<'chats:load'>;
    save: CpInvoke<'chats:save'>;
    remove: CpInvoke<'chats:delete'>;
  };
  settings: {
    get: CpInvoke<'settings:get'>;
    patch: CpInvoke<'settings:set'>;
    /** Main's validated values after any window changed a setting. */
    onChanged: CpSubscribe<SettingsValues>;
  };
  commands: { table: CpInvoke<'commands:table'> };
  recent: {
    list: CpInvoke<'recent:list'>;
    add: CpInvoke<'recent:add'>;
    approveAt: CpInvoke<'recent:approveAt'>;
    clear: CpInvoke<'recent:clear'>;
  };
  macros: { get: CpInvoke<'macros:get'>; set: CpInvoke<'macros:set'> };
  sessions: {
    list: CpInvoke<'sessions:list'>;
    save: CpInvoke<'sessions:save'>;
    load: CpInvoke<'sessions:load'>;
    delete: CpInvoke<'sessions:delete'>;
  };
  window: {
    setFullScreen: CpInvoke<'window:setFullScreen'>;
    setAlwaysOnTop: CpInvoke<'window:setAlwaysOnTop'>;
    newWindow: CpInvoke<'window:new'>;
    info: CpInvoke<'window:info'>;
  };
  ai: {
    status: CpInvoke<'ai:getStatus'>;
    onEvent: CpSubscribe<CpAiEvent>;
    model: {
      download: CpInvoke<'ai:model:download'>;
      pause: CpInvoke<'ai:model:pause'>;
      resume: CpInvoke<'ai:model:resume'>;
      cancel: CpInvoke<'ai:model:cancel'>;
      remove: CpInvoke<'ai:model:delete'>;
      checkConnection: CpInvoke<'ai:model:checkConnection'>;
    };
    suggest: CpInvoke<'ai:suggest'>;
    cancelSuggest: CpInvoke<'ai:suggest:cancel'>;
    summarize: CpInvoke<'ai:summarize'>;
    cancelSummary: CpInvoke<'ai:summarize:cancel'>;
    clearSummaryCache: CpInvoke<'ai:summaryCache:clear'>;
    retryDefault: CpInvoke<'ai:summarize:retryDefault'>;
    rewrite: CpInvoke<'ai:rewrite:start'>;
    cancelRewrite: CpInvoke<'ai:rewrite:cancel'>;
    chat: CpInvoke<'ai:chat:start'>;
    cancelChat: CpInvoke<'ai:chat:cancel'>;
    chatLimits: CpInvoke<'ai:chat:limits'>;
    learn: {
      record: CpInvoke<'ai:learn:record'>;
      info: CpInvoke<'ai:learn:info'>;
      instructions: CpInvoke<'ai:learn:instructions'>;
      clear: CpInvoke<'ai:learn:clear'>;
      details: CpInvoke<'ai:learn:details'>;
      remove: CpInvoke<'ai:learn:remove'>;
      setCustom: CpInvoke<'ai:learn:setCustom'>;
      resetHints: CpInvoke<'ai:learn:resetHints'>;
    };
    models: {
      list: CpInvoke<'ai:models:list'>;
      add: CpInvoke<'ai:models:add'>;
      update: CpInvoke<'ai:models:update'>;
      remove: CpInvoke<'ai:models:remove'>;
      setEnabled: CpInvoke<'ai:models:setEnabled'>;
      setActive: CpInvoke<'ai:models:setActive'>;
      setKey: CpInvoke<'ai:models:setKey'>;
      test: CpInvoke<'ai:models:test'>;
      consent: CpInvoke<'ai:models:consent'>;
      pull: CpInvoke<'ai:models:pull'>;
      cancelPull: CpInvoke<'ai:models:pull:cancel'>;
    };
  };
  large: {
    open: CpInvoke<'large:open'>;
    window: CpInvoke<'large:window'>;
    locate: CpInvoke<'large:locate'>;
    commit: CpInvoke<'large:commit'>;
    undo: CpInvoke<'large:undo'>;
    redo: CpInvoke<'large:redo'>;
    find: CpInvoke<'large:find'>;
    count: CpInvoke<'large:count'>;
    cancel: CpInvoke<'large:cancel'>;
    save: CpInvoke<'large:save'>;
    saveAs: CpInvoke<'large:saveAs'>;
    refresh: CpInvoke<'large:refresh'>;
    close: CpInvoke<'large:close'>;
    onEvent: CpSubscribe<CpLargeEvent>;
  };
  onCommand: CpSubscribe<CpCommandEvent>;
  onOpenPaths: CpSubscribe<CpOpenPathsEvent>;
  onRequestClose: (callback: () => void) => void;
}

/** Progress of the model-install window: the status of the model download. */
type CpInstallProgress = Omit<CpAiModelStatus, 'modelId'>;

/** `window.codepadInstall`, exposed by src/preloadInstall.ts to the model-install window only. */
interface CodePadInstallApi {
  onProgress: CpSubscribe<CpInstallProgress>;
  cancel: () => void;
}

interface Window {
  codepad: CodePadApi;
  codepadInstall: CodePadInstallApi;
}
