/*
 * Types of the AI chat tools (renderer/features/ai-chat-tools.ts registers them in window.CodePadChatTools,
 * renderer/features/ai-chat.ts dispatches to them). Nothing here is a module.
 */

/** A card button; the card shows `busy` while the handler runs. */
interface CodePadChatCardAction {
  label: string;
  primary?: boolean;
  run(): Promise<void> | void;
}

/** What a tool is asked to do: the parsed intent and the user's own sentence. */
interface CodePadChatRequest {
  intent: CodePadChatIntent;
  question: string;
  /** What CodePadWebIntent found (set only for the web-answer tool). */
  web?: CodePadWebNeed;
}

/** One request to the AI model; `onDone` gets the whole answer when it arrives. */
interface CodePadChatAiOptions {
  instruction: string;
  /** The text tab whose text is sent as context (null = none). */
  tab: CodePadTextTab | null;
  /** Text to send as the file text instead of a tab's text (for example an answer that is being revised). */
  text?: string;
  /** 'file' = the complete new text and nothing else, 'write' = new content for a file of the type the instruction names, 'answer' = a normal reply. */
  output: 'answer' | 'file' | 'write';
  /** Send the earlier turns of the conversation (answers only). */
  withHistory?: boolean;
  /** Web sources block (CodePadWebContext.build); sent with answers only. */
  webContext?: string;
  onDone(text: string, warnings: string[]): void;
  /** Called instead of `onDone` when the request failed, was refused or was cancelled (a message was already shown). */
  onFail?(): void;
}

/** The chat window and helpers a tool may use. Tools never touch the DOM of the window directly. */
interface CodePadChatServices {
  readonly ctx: CodePadCtx;
  /** The opened Explorer folder, or null. */
  folder(): string | null;
  /** Longest file text sent to the model. */
  readonly maxFileChars: number;
  el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K];
  /** Adds a bot message. */
  bot(text: string): HTMLElement;
  /** Adds a final note (same look as a bot message). */
  doneNote(text: string): void;
  /** Adds a node (for example a preformatted block) to the transcript. */
  showNode(node: HTMLElement): void;
  /** A proposal card; buttons are disabled once one has run, unless `reusable`. */
  addCard(title: string, body: HTMLElement[], actions: CodePadChatCardAction[], reusable?: boolean): HTMLElement;
  diffBlock(before: string, after: string): HTMLElement;
  collapsible(summary: string, text: string): HTMLElement;
  warningNodes(warnings: string[]): HTMLElement[];
  /** The open tab the intent names, else the active one; says why when there is none. */
  resolveTab(intent: CodePadChatIntent): CodePadTab | null;
  /** Like resolveTab, but only plain text tabs (tabs in Edit Mode when `forEdit`; a tab in Read Mode gets the Read Mode notice). */
  resolveTextTab(intent: CodePadChatIntent, forEdit: boolean): CodePadTextTab | null;
  /** Says a tab is in Read Mode (content is not changed there) and offers a Switch to Edit Mode button; summaries and insights stay possible. */
  readModeNotice(tab: CodePadTextTab): void;
  /** The text tab an answer / new file may use as context when the intent asks for it; `aborted` when a named file is missing. */
  contextTab(intent: CodePadChatIntent): { aborted: boolean; tab: CodePadTextTab | null };
  /** The text of a tab with LF line breaks. */
  lfText(tab: CodePadTextTab): string;
  /** Sends a request to the model; the result arrives in `options.onDone`. */
  runAi(options: CodePadChatAiOptions): Promise<void>;
  /** One request in a series: resolves the answer, or null when it failed or was cancelled (a message was already shown). */
  runPart(options: Omit<CodePadChatAiOptions, 'onDone' | 'onFail'>): Promise<{ text: string; warnings: string[] } | null>;
  /** The chat's reading mode (the `ai.chatScope` setting): 'selection' = only the selected text, 'visible' = only the lines on screen, 'all' = the whole file (a long one in batches). Answers use it; edits never do: they work on the selection. */
  scope(): 'selection' | 'visible' | 'all';
  /** Adds a one-time Helpful / Not helpful rating row to an answer card while personal learning is on. */
  addRating(card: HTMLElement, answer: string): void;
  /** Shows (text) or hides (null) the busy state of a web step: the Stop button and the status line; Stop calls CodePadChatWeb.stop. */
  setWebBusy(text: string | null): void;
  /** Adds a question and its answer to the conversation history. */
  remember(question: string, answer: string): void;
}

interface CodePadChatTool {
  /** Equals the `CodePadChatAction` the parser returns for this tool. */
  id: CodePadChatAction;
  title: string;
  /** One short line for the welcome text. */
  description: string;
  /** A sentence that triggers the tool; it fills the input when the welcome entry is clicked. */
  example: string;
  /** True when the tool asks the model to write text. */
  needsAi: boolean;
  execute(request: CodePadChatRequest, services: CodePadChatServices): Promise<void> | void;
}

/** Options of a new-file card (create, extract, duplicate, /new, /merge, /paste new). */
interface CodePadChatNewFile {
  title: string;
  suggested: string;
  fallbackExt: string;
  content: string;
  warnings: string[];
  /** Folder the file is created in; null opens an untitled tab instead. */
  dir: string | null;
}

/** The cards and AI steps of the tools, shared with the slash commands (features/ai-chat-slash.ts). */
interface CodePadChatKit {
  /** Per-hunk diff card (Accept/Reject each change); Apply keeps a version first and is one undo step. */
  proposeEdit(s: CodePadChatServices, tab: CodePadTextTab, fullBefore: string, proposed: string, warnings: string[], summary?: string, label?: string): void;
  /** The answer card (Insert, Replace selection, Copy, Format, Shorten...). */
  proposeInsert(s: CodePadChatServices, answer: string, warnings: string[], options?: { title?: string; prompt?: string; regenerate?: () => Promise<void> }): void;
  /** Asks the active model (built-in or any other) to answer from web sources and shows the answer card with its Sources line; Regenerate re-runs the model with the same sources. */
  answerWithWeb(s: CodePadChatServices, request: { question: string; instruction: string; acquired: CodePadWebFound; title?: string }, variant?: number): Promise<void>;
  /** The new-file card: editable name, preview, Create (never overwrites) and open. */
  proposeNewFile(s: CodePadChatServices, proposal: CodePadChatNewFile): void;
  /** Edits `before` with the AI, part by part sized for the active model; null when it stopped (a message was shown). */
  computeEdit(s: CodePadChatServices, tab: CodePadTextTab, before: string, instruction: string, completion: boolean): Promise<{ text: string; warnings: string[]; note?: string } | null>;
  /** The size of one part of a document for the active model (ai:chat:limits). */
  sizing(s: CodePadChatServices): Promise<{ chunkTokens: number; chunkChars: number }>;
  /** The non-empty selection of a tab shown in the editor as LF offsets, else null. */
  selectionOffsets(s: CodePadChatServices, tab: CodePadTextTab): { start: number; end: number } | null;
  /** A file name without path characters, with `fallbackExt` when it has no extension ('' when nothing is left). */
  cleanName(name: string, fallbackExt: string): string;
  joinPath(dir: string, name: string): string;
  /** files:trash (main asks Yes/No); open tabs of the removed file/folder stay open without a file; the Explorer is re-read. */
  trashPath(s: CodePadChatServices, target: string): Promise<CpFileOpResult>;
  /** Re-reads the Explorer tree after a chat file operation. */
  refreshExplorer(s: CodePadChatServices): void;
}

interface CodePadChatToolsApi {
  /** @throws {Error} on a duplicate id. */
  register(tool: CodePadChatTool): void;
  get(id: string): CodePadChatTool | undefined;
  /** In registration order. */
  list(): CodePadChatTool[];
  /** Forgets the pending answer and other per-conversation state (New conversation / Clear chat). */
  reset(): void;
  readonly kit: CodePadChatKit;
}

interface Window {
  CodePadChatTools: CodePadChatToolsApi;
  CodePadChatWeb: CodePadChatWebApi;
}

/** What the web step of a request should get: a search, one address, or the Nth source of the last search. */
interface CodePadWebRequest {
  kind: 'search' | 'url' | 'result';
  /** The search words or the address ('' for `result`). */
  text: string;
  /** 0-based source of the last search (`result` only). */
  index?: number;
  /** The wording of the card shown while the web is off: 'detected' = "This looks like it needs the web", 'asked' = the user typed a web command. */
  offer: 'detected' | 'asked';
  /** True when a normal answer without the web makes sense if the web cannot be used (the card then offers "Answer without the web"). */
  canAnswerWithout: boolean;
}

/** A successful web step: the result and the character budget its text was fetched for. */
interface CodePadWebFound {
  result: CpWebResult;
  budget: number;
}

/** `ok`: use `found`; `without`: answer normally without the web; `stopped`: nothing more to do (a message was shown). */
type CodePadWebAcquired = { status: 'ok'; found: CodePadWebFound } | { status: 'without' } | { status: 'stopped' };

/** The web step of the chat (features/ai-chat-web.ts): status and consent flow, search / fetch, the Web sources card. */
interface CodePadChatWebApi {
  acquire(s: CodePadChatServices, request: CodePadWebRequest): Promise<CodePadWebAcquired>;
  /** Number of sources of this window's last successful search (what `/read @n` may name). */
  lastCount(): number;
  /** Stop button: cancels the running web job (the flow ends with a "stopped" message). */
  stop(): void;
  /** New chat / window closed: cancels the running web job and drops a pending offer without a message. */
  reset(): void;
  busy(): boolean;
}
