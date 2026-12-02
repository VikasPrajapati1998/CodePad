/*
 * Slash commands and '@' file references of the AI chat input. `parse` reads a line such as
 * `/copy @a.txt lines 3-10` or `/merge @a @"my file.txt" into @all.txt` into the command, its references, flags and the
 * remaining free text; `tokenAt` finds the '/command' or '@reference' being typed at the caret (for the autocomplete
 * popup); `refsOf` reads the references of a normal (non-slash) message. Names are only words here: which tab or file a
 * reference means is decided by the renderer (open tabs, files of the opened folder) and every path by main.
 * No AI, no DOM, no Node API: the same file is a Node module and a renderer <script> (window.CodePadChatCommands).
 * Types in types/chat-commands.d.ts.
 */
(function (root: { CodePadChatCommands?: CodePadChatCommandsApi }, factory: () => CodePadChatCommandsApi) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.CodePadChatCommands = factory();
  }
})(globalThis, () => {
  /** Most references (including `new @x`, `into @x`, `from @x`) in one message. */
  const MAX_REFS = 10;

  /** The command registry, in the order /help lists it (grouped). Aliases run the same command. */
  const COMMANDS: readonly CodePadSlashSpec[] = Object.freeze([
    {
      name: 'copy',
      group: 'Content',
      usage: '/copy [@source] [@target] [lines 3-10 | selection]',
      description: 'Copy text into the chat clipboard, or straight into another file (asks Append / Replace first).',
      examples: ['/copy @notes.txt', '/copy @notes.txt lines 3-10', '/copy @a.txt @b.txt'],
      minRefs: 0,
      maxRefs: 2,
      ai: false,
    },
    {
      name: 'paste',
      group: 'Content',
      usage: '/paste [@target] | /paste new @name',
      description: 'Paste the chat clipboard into a file (asks Append / Replace first) or into a new file.',
      examples: ['/paste @b.txt', '/paste new @copy.txt'],
      minRefs: 0,
      maxRefs: 1,
      ai: false,
    },
    {
      name: 'move',
      group: 'Content',
      usage: '/move @source @target | /move @file @folder/',
      description: 'Move the text of one file to the end of (or over) another and remove it from the source; with a folder (ending in /), move the file itself.',
      examples: ['/move @draft.txt @final.txt', '/move @notes.txt @archive/'],
      minRefs: 2,
      maxRefs: 2,
      ai: false,
    },
    {
      name: 'new',
      group: 'Content',
      usage: '/new [@name] [text | from @source]',
      description: 'Propose a new file in the opened folder (an untitled tab without a folder), with text or a copy of another file; Create opens it.',
      examples: ['/new @todo.txt Buy milk', '/new @summary.txt from @Trip.txt'],
      minRefs: 0,
      maxRefs: 1,
      ai: false,
    },
    {
      name: 'append',
      group: 'Content',
      usage: '/append @source @target [lines 3-10 | selection]',
      description: 'Add the text of the first file at the end of the second (asks first).',
      examples: ['/append @notes.txt @journal.txt'],
      minRefs: 2,
      maxRefs: 2,
      ai: false,
    },
    {
      name: 'merge',
      group: 'Content',
      usage: '/merge @a @b [@c ...] [into @name]',
      description: 'Join files in order (a blank line between) into a NEW file (merged.txt by default); the sources stay as they are.',
      examples: ['/merge @a.txt @b.txt', '/merge @a.txt @b.txt into @all.txt'],
      minRefs: 2,
      maxRefs: MAX_REFS,
      ai: false,
    },
    {
      name: 'empty',
      group: 'Content',
      usage: '/empty [@file]',
      description: 'Remove all content of a file (the current one without a reference): diff card, Apply, one undo step; Edit Mode needed.',
      examples: ['/empty @draft.txt', '/empty'],
      minRefs: 0,
      maxRefs: 1,
      ai: false,
    },
    {
      name: 'compare',
      group: 'Content',
      usage: '/compare @a [@b]',
      description: 'Open the side-by-side compare view of two files (one reference: the current file with it). Nothing is changed.',
      examples: ['/compare @old.txt @new.txt'],
      minRefs: 1,
      maxRefs: 2,
      ai: false,
    },
    {
      name: 'create',
      group: 'Files and folders',
      aliases: ['mkdir'],
      usage: '/create [file | folder] @name [text]  (/mkdir @name)',
      description: 'Create a file (with optional text) or a folder in the opened folder right away; the parent folder must exist and nothing is replaced. Without "file"/"folder", a trailing / means a folder and an extension a file.',
      examples: ['/create file @notes.txt', '/create folder @drafts', '/create @docs/plan.md First line', '/mkdir @archive'],
      minRefs: 1,
      maxRefs: 1,
      ai: false,
    },
    {
      name: 'delete',
      group: 'Files and folders',
      usage: '/delete @file | @folder/ [...]',
      description: 'Move files or folders to the trash after a confirmation card and the system Yes/No. Open tabs of them stay open without a file.',
      examples: ['/delete @old.txt', '/delete @drafts/ @tmp.txt'],
      minRefs: 1,
      maxRefs: MAX_REFS,
      ai: false,
    },
    {
      name: 'rename',
      group: 'Files and folders',
      usage: '/rename @old newname',
      description: 'Rename a file or folder in its own folder (asks first; nothing is replaced).',
      examples: ['/rename @notes.txt ideas.txt', '/rename @drafts/ old-drafts'],
      minRefs: 1,
      maxRefs: 2,
      ai: false,
    },
    {
      name: 'duplicate',
      group: 'Files and folders',
      aliases: ['cp'],
      usage: '/duplicate @file [newname]  (/cp)',
      description: 'Copy a file or folder next to itself ("name copy.txt"); with a new name, a text file is copied under that name (asks first).',
      examples: ['/duplicate @notes.txt', '/cp @notes.txt notes-backup.txt'],
      minRefs: 1,
      maxRefs: 2,
      ai: false,
    },
    {
      name: 'list',
      group: 'Files and folders',
      aliases: ['ls'],
      usage: '/list [@folder/]  (/ls)',
      description: 'List a folder of the opened folder (its top level without a reference), with Open buttons for files.',
      examples: ['/list', '/ls @docs/'],
      minRefs: 0,
      maxRefs: 1,
      ai: false,
    },
    { name: 'open', group: 'Files and folders', usage: '/open @file', description: 'Open a file of the opened folder in a tab (or switch to it).', examples: ['/open @notes.txt'], minRefs: 1, maxRefs: 1, ai: false },
    { name: 'close', group: 'Files and folders', usage: '/close [@file]', description: 'Close a tab (the current one without a reference); asks about unsaved changes.', examples: ['/close @notes.txt', '/close'], minRefs: 0, maxRefs: 1, ai: false },
    { name: 'save', group: 'Files and folders', usage: '/save [@file]', description: 'Save an open file (the current one without a reference).', examples: ['/save', '/save @notes.txt'], minRefs: 0, maxRefs: 1, ai: false },
    {
      name: 'summarize',
      group: 'AI',
      usage: '/summarize [@a @b ...]',
      description: 'AI summary of the files in order (the selection or the current file without references), each part labelled by file name.',
      examples: ['/summarize @report.txt @notes.txt'],
      minRefs: 0,
      maxRefs: MAX_REFS,
      ai: true,
    },
    {
      name: 'explain',
      group: 'AI',
      usage: '/explain [@a] [question]',
      description: 'AI explanation of a file (the selection or the current file without a reference).',
      examples: ['/explain @script.py', '/explain @config.json what does the timeout do?'],
      minRefs: 0,
      maxRefs: 1,
      ai: true,
    },
    {
      name: 'rewrite',
      group: 'AI',
      usage: '/rewrite [@a] [instruction]',
      description: 'AI rewrite of a whole file (or of the selection without a reference), shown as a diff; Edit Mode and Apply needed.',
      examples: ['/rewrite @letter.txt in a friendly tone'],
      minRefs: 0,
      maxRefs: 1,
      ai: true,
    },
    {
      name: 'web',
      group: 'Web',
      usage: '/web <question or address> | /web on | /web off',
      description: 'Search the web (or read the page you name) and answer from the sources, with a source list. "on" / "off" turn web search on or off. Off by default; nothing leaves your computer until you turn it on.',
      examples: ['/web what is the weather in Pune today', '/web https://example.com what does this page say', '/web on'],
      minRefs: 0,
      maxRefs: 0,
      ai: true,
    },
    {
      name: 'search',
      group: 'Web',
      aliases: ['google'],
      usage: '/search <words>  (/google)',
      description: 'Search the web and show only the numbered sources (no answer); each has an Open button.',
      examples: ['/search best cafes in Pune', '/google latest Node.js version'],
      minRefs: 0,
      maxRefs: 0,
      ai: false,
    },
    {
      name: 'read',
      group: 'Web',
      usage: '/read <address> | /read @2',
      description: 'Read one web page (or the numbered source of the last /search) and summarize it from its text.',
      examples: ['/read https://example.com', '/read @1'],
      minRefs: 0,
      maxRefs: 1,
      ai: true,
    },
    { name: 'help', group: 'Chat', usage: '/help [command]', description: 'List the commands with usage and examples.', examples: ['/help', '/help copy'], minRefs: 0, maxRefs: 0, ai: false },
    { name: 'clear', group: 'Chat', usage: '/clear', description: 'Start a new chat (same as the New chat button).', examples: ['/clear'], minRefs: 0, maxRefs: 0, ai: false },
    { name: 'export', group: 'Chat', usage: '/export', description: 'Download the chat as a Word document (.docx).', examples: ['/export'], minRefs: 0, maxRefs: 0, ai: false },
  ] as CodePadSlashSpec[]);

  /** Commands whose source text can be narrowed with `lines 3-10` or the word `selection`. */
  const RANGE_COMMANDS = new Set<CodePadSlashName>(['copy', 'append', 'move']);
  /** Commands where `to` / `into` before a reference is only a connector word ("copy @a to @b"). */
  const CONNECTOR_COMMANDS = new Set<CodePadSlashName>(['copy', 'append', 'move', 'paste']);

  const BOUNDARY = /[\s(]/;
  const TRAILING_PUNCTUATION = /[,;:!?)\]]+$/;

  interface Token {
    type: 'ref' | 'word';
    /** The word, or the reference name without '@' and quotes. */
    value: string;
    quoted: boolean;
    start: number;
    end: number;
  }

  function find(name: string): CodePadSlashSpec | null {
    const wanted = name.toLowerCase();
    return COMMANDS.find((spec) => spec.name === wanted || (spec.aliases ?? []).includes(wanted)) ?? null;
  }

  /** True when '@' at `index` starts a reference (start of the text or after white space / '('), so e-mail addresses are not references. */
  const refStart = (text: string, index: number): boolean => text[index] === '@' && (index === 0 || BOUNDARY.test(text[index - 1]));

  /** Splits `text` from `from` into words and references; `error` for an unclosed quote. */
  function tokenize(text: string, from: number): { tokens: Token[]; error: string | null } {
    const tokens: Token[] = [];
    let index = from;
    while (index < text.length) {
      if (/\s/.test(text[index])) {
        index += 1;
        continue;
      }
      const start = index;
      if (refStart(text, index)) {
        if (text[index + 1] === '"') {
          const close = text.indexOf('"', index + 2);
          if (close === -1) {
            return { tokens, error: 'A quoted reference needs a closing quote, for example @"my file.txt".' };
          }
          tokens.push({ type: 'ref', value: text.slice(index + 2, close), quoted: true, start, end: close + 1 });
          index = close + 1;
          continue;
        }
        let end = index + 1;
        while (end < text.length && !/\s/.test(text[end])) {
          end += 1;
        }
        let value = text.slice(index + 1, end).replace(TRAILING_PUNCTUATION, '');
        // "@notes.txt." at the end of a sentence: the dot is not part of the name ("@.." stays as it is).
        value = value.replace(/(?<=[^.])\.+$/, '');
        tokens.push({ type: 'ref', value, quoted: false, start, end: index + 1 + value.length });
        index = end;
        continue;
      }
      let end = index;
      while (end < text.length && !/\s/.test(text[end])) {
        end += 1;
      }
      tokens.push({ type: 'word', value: text.slice(index, end), quoted: false, start, end });
      index = end;
    }
    return { tokens, error: null };
  }

  /** A reference token as a reference; `error` for '@new' (a keyword, not a file). */
  function toRef(token: Token): { ref: CodePadChatRef | null; error: string | null } {
    const raw = token.value.trim();
    const lower = raw.toLowerCase();
    if (!token.quoted && lower === 'new') {
      return { ref: null, error: '@new is not a file. To make a new file use /new @name or /paste new @name.' };
    }
    const folder = /[\\/]$/.test(raw) && raw.replace(/[\\/]+$/, '') !== '';
    const name = folder ? raw.replace(/[\\/]+$/, '') : raw;
    let kind: CodePadChatRef['kind'] = 'name';
    if (!token.quoted && (raw === '' || lower === 'selection')) {
      kind = 'selection';
    } else if (!token.quoted && (lower === 'file' || lower === 'this')) {
      kind = 'current';
    }
    return { ref: { name: kind === 'name' ? name : '', kind, folder, start: token.start, end: token.end }, error: null };
  }

  /** `lines 3-10`, `line 4`, `lines 3 to 10` at `index` (the word lines/line): the range and how many tokens it used. */
  function readLines(tokens: Token[], index: number): { lines: { from: number; to: number } | null; used: number; error: string | null } {
    const next = tokens[index + 1];
    if (!next || next.type !== 'word') {
      return { lines: null, used: 0, error: null };
    }
    const match = /^(\d{1,9})(?:-(\d{1,9}))?$/.exec(next.value);
    if (!match) {
      return { lines: null, used: 0, error: null };
    }
    let used = 2;
    const from = Number(match[1]);
    let to = Number(match[2] ?? match[1]);
    if (match[2] === undefined) {
      const word = tokens[index + 2];
      const last = tokens[index + 3];
      if (word && word.type === 'word' && word.value.toLowerCase() === 'to' && last && last.type === 'word' && /^\d{1,9}$/.test(last.value)) {
        to = Number(last.value);
        used = 4;
      }
    }
    if (from < 1 || to < from) {
      return { lines: null, used, error: `"${tokens.slice(index, index + used).map((token) => token.value).join(' ')}" is not a valid line range (for example lines 3-10).` };
    }
    return { lines: { from, to }, used, error: null };
  }

  /** The text without the used tokens; white space is only trimmed where a token was cut out. */
  function remainder(text: string, from: number, used: Token[]): string {
    let rest = '';
    let at = from;
    used
      .slice()
      .sort((a, b) => a.start - b.start)
      .forEach((token) => {
        rest += text.slice(at, token.start);
        at = token.end;
        // The gap left by a token does not double the space around it.
        while (at < text.length && /[ \t]/.test(text[at]) && /[ \t]$/.test(rest)) {
          at += 1;
        }
      });
    rest += text.slice(at);
    return rest.trim();
  }

  const emptyFlags = (): CodePadSlashFlags => ({ lines: null, selection: false, newName: null, into: null, from: null, createKind: null });

  function parse(input: string): CodePadSlashParse {
    const text = input.replace(/^\s+/, '');
    const head = /^\/([A-Za-z][\w-]*)(?=\s|$)/.exec(text);
    const base: CodePadSlashParse = { slash: head !== null, command: null, word: head ? head[1].toLowerCase() : '', refs: [], flags: emptyFlags(), rest: '', error: null };
    const spec = head ? find(head[1]) : null;
    if (!head || !spec) {
      return base;
    }
    const result: CodePadSlashParse = { ...base, command: spec.name };
    if (base.word === 'mkdir') {
      result.flags.createKind = 'folder';
    }
    const bodyStart = head[0].length;
    const { tokens, error } = tokenize(text, bodyStart);
    if (error) {
      return { ...result, error };
    }
    const used: Token[] = [];
    const keyword = (token: Token | undefined): string => (token && token.type === 'word' ? token.value.toLowerCase() : '');
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index];
      const word = keyword(token);
      const next = tokens[index + 1];
      if (token.type === 'ref') {
        const { ref, error: refError } = toRef(token);
        if (refError || !ref) {
          return { ...result, error: refError };
        }
        result.refs.push(ref);
        used.push(token);
        continue;
      }
      // "/create file @a" / "/create folder @a": the kind is the first word.
      if (spec.name === 'create' && index === 0 && result.flags.createKind === null && ['file', 'folder', 'directory', 'dir'].includes(word)) {
        result.flags.createKind = word === 'file' ? 'file' : 'folder';
        used.push(token);
        continue;
      }
      const flagRef = next && next.type === 'ref' ? toRef(next) : null;
      if (flagRef && flagRef.error) {
        return { ...result, error: flagRef.error };
      }
      const named = flagRef ? flagRef.ref : null;
      if (named && word === 'new' && spec.name === 'paste' && !result.flags.newName) {
        result.flags.newName = named;
      } else if (named && word === 'into' && spec.name === 'merge' && !result.flags.into) {
        result.flags.into = named;
      } else if (named && word === 'from' && spec.name === 'new' && !result.flags.from) {
        result.flags.from = named;
      } else if (named && (word === 'to' || word === 'into') && CONNECTOR_COMMANDS.has(spec.name)) {
        // "copy @a to @b": only a connector; the reference itself is read on the next round.
        used.push(token);
        continue;
      } else if ((word === 'lines' || word === 'line') && RANGE_COMMANDS.has(spec.name)) {
        const range = readLines(tokens, index);
        if (range.error) {
          return { ...result, error: range.error };
        }
        if (range.lines) {
          result.flags.lines = range.lines;
          used.push(...tokens.slice(index, index + range.used));
          index += range.used - 1;
        }
        continue;
      } else if (word === 'selection' && RANGE_COMMANDS.has(spec.name)) {
        result.flags.selection = true;
        used.push(token);
        continue;
      } else {
        continue;
      }
      used.push(token, next);
      index += 1;
    }
    result.rest = remainder(text, bodyStart, used);
    const total = result.refs.length + [result.flags.newName, result.flags.into, result.flags.from].filter((ref) => ref !== null).length;
    if (total > MAX_REFS) {
      return { ...result, error: `Too many references: at most ${MAX_REFS} per message.` };
    }
    if (result.refs.length < spec.minRefs || result.refs.length > spec.maxRefs) {
      const count = spec.maxRefs === 0 ? 'no' : spec.minRefs === spec.maxRefs ? `${spec.minRefs}` : `${spec.minRefs} to ${spec.maxRefs}`;
      return { ...result, error: `/${spec.name} takes ${count} file reference${spec.maxRefs === 1 ? '' : 's'}. Usage: ${spec.usage}` };
    }
    if (result.flags.lines && result.flags.selection) {
      return { ...result, error: 'Use either a line range or the selection, not both.' };
    }
    if (spec.name === 'new' && result.flags.from && result.rest !== '') {
      return { ...result, error: 'Give either the text of the new file or from @file, not both.' };
    }
    if (spec.name === 'paste' && result.flags.newName && result.refs.length > 0) {
      return { ...result, error: 'Paste goes either into @file or into new @name, not both.' };
    }
    return result;
  }

  /** The references of any message (for '@' in a normal chat message). */
  function refsOf(input: string): { refs: CodePadChatRef[]; error: string | null } {
    const { tokens, error } = tokenize(input, 0);
    if (error) {
      return { refs: [], error };
    }
    const refs: CodePadChatRef[] = [];
    for (const token of tokens) {
      if (token.type === 'ref') {
        const converted = toRef(token);
        if (converted.error || !converted.ref) {
          return { refs, error: converted.error };
        }
        refs.push(converted.ref);
      }
    }
    return { refs, error: refs.length > MAX_REFS ? `Too many references: at most ${MAX_REFS} per message.` : null };
  }

  /**
   * The '/command' (only as the first word) or '@reference' that ends at the caret: what the autocomplete replaces,
   * from `start` to `end` (the end of the token after the caret), and the typed part without '/', '@' or '"'.
   */
  function tokenAt(text: string, caret: number): CodePadChatToken | null {
    const at = Math.max(0, Math.min(caret, text.length));
    // A quoted reference may hold spaces: an '@"' before the caret on this line without its closing quote.
    const lineStart = text.lastIndexOf('\n', at - 1) + 1;
    const quoted = text.lastIndexOf('@"', at - 1);
    if (quoted >= lineStart && quoted + 2 <= at && refStart(text, quoted) && !text.slice(quoted + 2, at).includes('"')) {
      const close = text.indexOf('"', at);
      const lineEnd = text.indexOf('\n', at);
      const end = close !== -1 && (lineEnd === -1 || close < lineEnd) ? close + 1 : at;
      return { kind: 'ref', start: quoted, end, query: text.slice(quoted + 2, at) };
    }
    let start = at;
    while (start > 0 && !/\s/.test(text[start - 1])) {
      start -= 1;
    }
    let end = at;
    while (end < text.length && !/\s/.test(text[end])) {
      end += 1;
    }
    const word = text.slice(start, at);
    if (word.startsWith('@') && refStart(text, start)) {
      return { kind: 'ref', start, end, query: word.slice(1) };
    }
    if (word.startsWith('/') && text.slice(0, start).trim() === '' && /^\/[A-Za-z]*$/.test(word)) {
      return { kind: 'command', start, end, query: word.slice(1) };
    }
    return null;
  }

  /** How a reference is written back into a message: plain, or quoted when it holds a space or a quote-free special character. */
  function formatRef(name: string): string {
    return /^[^\s"]+$/.test(name) && !/[,;:!?)\]]$/.test(name) && !/^(?:new|selection|file|this)$/i.test(name) ? `@${name}` : `@"${name.replace(/"/g, '')}"`;
  }

  return {
    MAX_REFS,
    commands: () => COMMANDS,
    find,
    parse,
    refsOf,
    tokenAt,
    formatRef,
  };
});
