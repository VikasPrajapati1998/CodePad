/*
 * Types of the chat slash commands and '@' references (shared/chatCommands.ts, window.CodePadChatCommands) and of the
 * renderer part that runs them (renderer/features/ai-chat-slash.ts, window.CodePadChatSlash). Nothing here is a module.
 */

type CodePadSlashName =
  | 'copy'
  | 'paste'
  | 'move'
  | 'new'
  | 'append'
  | 'merge'
  | 'empty'
  | 'compare'
  | 'create'
  | 'delete'
  | 'rename'
  | 'duplicate'
  | 'list'
  | 'open'
  | 'close'
  | 'save'
  | 'summarize'
  | 'explain'
  | 'rewrite'
  | 'web'
  | 'search'
  | 'read'
  | 'help'
  | 'clear'
  | 'export';

/** The /help sections. */
type CodePadSlashGroup = 'Content' | 'Files and folders' | 'AI' | 'Web' | 'Chat';

/** One '@' reference as typed. Offsets count in the message without its leading white space. */
interface CodePadChatRef {
  /** The name or relative path without '@' and quotes ('' for the aliases). */
  name: string;
  /** 'selection' = '@' alone or '@selection'; 'current' = '@file' / '@this' (the current file); 'name' = a tab or file name. */
  kind: 'name' | 'selection' | 'current';
  /** The name ended with / or \ (a folder, for /move). */
  folder: boolean;
  start: number;
  end: number;
}

interface CodePadSlashSpec {
  name: CodePadSlashName;
  group: CodePadSlashGroup;
  /** Other words that run the command (/mkdir = /create folder, /cp, /ls, /google = /search). */
  aliases?: string[];
  usage: string;
  description: string;
  examples: string[];
  /** Plain references allowed (not counting `new @x`, `into @x`, `from @x`). */
  minRefs: number;
  maxRefs: number;
  /** True when the command asks the AI model. */
  ai: boolean;
}

interface CodePadSlashFlags {
  /** `lines 3-10` (1-based, inclusive) of the first source. */
  lines: { from: number; to: number } | null;
  /** The word `selection`: only the selected text of the first source. */
  selection: boolean;
  /** /paste new @name */
  newName: CodePadChatRef | null;
  /** /merge ... into @name */
  into: CodePadChatRef | null;
  /** /new @name from @source */
  from: CodePadChatRef | null;
  /** /create file|folder (or /mkdir): what to create; null = guess from the name. */
  createKind: 'file' | 'folder' | null;
}

interface CodePadSlashParse {
  /** The message starts with '/' and a word. */
  slash: boolean;
  /** The known command (case-insensitive; an alias gives its command), else null (an unknown /word or no slash: a normal chat message). */
  command: CodePadSlashName | null;
  /** The word after '/' in lower case ('' without a slash). */
  word: string;
  refs: CodePadChatRef[];
  flags: CodePadSlashFlags;
  /** The free text left (the text of /new, the instruction of /rewrite, the question of /explain). */
  rest: string;
  /** Why the command cannot run (usage, too many references...), else null. */
  error: string | null;
}

/** The '/command' or '@reference' at the caret: the autocomplete replaces `start`..`end`. */
interface CodePadChatToken {
  kind: 'ref' | 'command';
  start: number;
  end: number;
  /** What is typed so far, without '/', '@' or the opening quote. */
  query: string;
}

interface CodePadChatCommandsApi {
  readonly MAX_REFS: number;
  commands(): readonly CodePadSlashSpec[];
  find(name: string): CodePadSlashSpec | null;
  parse(text: string): CodePadSlashParse;
  refsOf(text: string): { refs: CodePadChatRef[]; error: string | null };
  tokenAt(text: string, caret: number): CodePadChatToken | null;
  /** A name as a reference to type: @name, or @"name" when it needs quotes. */
  formatRef(name: string): string;
}

declare var CodePadChatCommands: CodePadChatCommandsApi;

/** What the slash runner needs from the chat window beyond the tool services. */
interface CodePadChatSlashHost {
  /** Shows the resolved references as chips under the user's message and records their names for the export. */
  showRefs(names: string[]): void;
  /** Sends a message as if the user typed it (a choice on an ambiguity card). */
  resend(text: string): void;
  /** Puts a template into the input. */
  fillInput(text: string): void;
  newChat(): void;
  exportChat(): Promise<void>;
}

/** The autocomplete popup of the chat input. */
interface CodePadChatAutocomplete {
  /** Handles the popup keys; true when the event was used (the input must not act on it). */
  onKeyDown(event: KeyboardEvent): boolean;
  close(): void;
}

interface CodePadChatSlashApi {
  /** Runs a known slash command (`parsed.command` not null). */
  run(parsed: CodePadSlashParse, text: string, services: CodePadChatServices, host: CodePadChatSlashHost): Promise<void>;
  /**
   * A normal message with '@' references: resolves them and returns the message to hand to the intent parser (one
   * open file: its tab name instead of the reference), or null when it was handled here (several files are answered
   * with their texts, a problem was reported).
   */
  withRefs(text: string, services: CodePadChatServices, host: CodePadChatSlashHost): Promise<string | null>;
  /** Adds the '/' and '@' popup to the chat input; `anchor` is the positioned box it opens above. */
  autocomplete(input: HTMLTextAreaElement, anchor: HTMLElement, services: CodePadChatServices): CodePadChatAutocomplete;
}

interface Window {
  CodePadChatSlash: CodePadChatSlashApi;
}
