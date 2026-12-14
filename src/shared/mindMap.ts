/*
 * Mind map of a document: text in, a small tree out. Fully deterministic and local (no AI, no network): Markdown
 * headings and list items, plain-text headings (numbered, ALL CAPS, "Title:", underlined) with paragraph topics, key
 * terms as a fallback, JSON/YAML/INI keys, code declarations (classes, functions, imports) and CSV columns.
 * Work is bounded: the input is cut at MAX_INPUT characters / MAX_LINES lines, labels at MAX_LABEL, every node keeps
 * at most MAX_CHILDREN children (the rest becomes one "+N more" node), the tree is at most MAX_DEPTH levels deep and
 * has at most MAX_NODES nodes, so huge files stay fast and the map stays readable.
 * No DOM, no Node API: the same file is a Node module and a renderer <script> (window.CodePadMindMap).
 * Types in types/shared-globals.d.ts.
 */
(function (root: { CodePadMindMap?: CodePadMindMapApi }, factory: () => CodePadMindMapApi) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.CodePadMindMap = factory();
  }
})(globalThis, () => {
  const MAX_INPUT = 400000;
  const MAX_LINES = 20000;
  const MAX_LINE = 400;
  const MAX_LABEL = 60;
  const MAX_CHILDREN = 12;
  const MAX_DEPTH = 5;
  const MAX_NODES = 2000;
  const MAX_VISIT = MAX_NODES * 4;
  const MAX_CSV_ROWS = 200;
  const KEY_TERMS_PER_TOPIC = 3;
  const KEY_TERMS_PER_DOCUMENT = 8;

  /** A node while the tree is built, before the limits and the ids are applied. */
  interface RawNode {
    label: string;
    line: number;
    children: RawNode[];
  }

  /** One entry of an outline: the node it becomes, its nesting level (root is 0) and whether it can have children. */
  interface Item {
    level: number;
    label: string;
    line: number;
    leaf: boolean;
  }

  interface CodeRule {
    re: RegExp;
    skip?: RegExp;
    container: boolean;
  }

  const STOP_WORDS = new Set((
    'a about above after again all also am an and any are as at be because been before being below between both but by ' +
    'can could did do does doing down during each few for from further had has have having he her here hers him his how ' +
    'i if in into is it its itself just me more most my no nor not now of off on once only or other our out over own same ' +
    'she should so some such than that the their them then there these they this those through to too under until up ' +
    'very was we were what when where which while who whom why will with would you your yours said says may might must ' +
    'shall one two like get got use used using new per via etc'
  ).split(' '));

  const NAME = '([A-Za-z_$][\\w$]*)';
  const JS_KEYWORD = /^\s*(?:if|for|while|switch|catch|function|return|else|do|with|await|new|throw|typeof)\b/;
  const JS_RULES: CodeRule[] = [
    { re: new RegExp(`^\\s*(?:export\\s+)?(?:default\\s+)?(?:abstract\\s+)?class\\s+${NAME}`), container: true },
    { re: new RegExp(`^\\s*(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?function\\s*\\*?\\s*${NAME}`), container: false },
    { re: new RegExp(`^\\s*(?:export\\s+)?(?:const|let|var)\\s+${NAME}\\s*=\\s*(?:async\\s*)?(?:function\\b|\\([^)]*\\)\\s*=>|${NAME}\\s*=>)`), container: false },
    { re: new RegExp(`^\\s*(?:export\\s+)?(?:interface|enum)\\s+${NAME}`), container: true },
    { re: new RegExp(`^\\s+(?:(?:public|private|protected|static|async|readonly|get|set)\\s+)*${NAME}\\s*\\([^)]*\\)\\s*(?::\\s*[^{]+)?\\{\\s*$`), skip: JS_KEYWORD, container: false },
  ];
  const C_TYPE = new RegExp(`^\\s*(?:(?:public|private|protected|internal|static|final|abstract|sealed|partial|export|data|open)\\s+)*(?:class|struct|interface|enum|namespace|object|record|trait|protocol|extension)\\s+${NAME}`);
  const C_FUNC = new RegExp(`^\\s*(?:(?:public|private|protected|internal|static|final|abstract|virtual|override|async|inline|extern|unsafe|synchronized|const)\\s+)*[A-Za-z_][\\w:<>,\\[\\]*&\\s]*?[\\s*&]${NAME}\\s*\\([^;]*$`);
  const C_SKIP = /^\s*(?:return|else|if|for|while|switch|catch|new|throw|delete|case|using)\b/;
  const CLIKE_RULES: CodeRule[] = [
    { re: C_TYPE, container: true },
    { re: C_FUNC, skip: C_SKIP, container: false },
  ];
  const SHELL_RULES: CodeRule[] = [
    { re: /^\s*function\s+([A-Za-z_][\w-]*)/, container: false },
    { re: /^\s*([A-Za-z_][\w-]*)\s*\(\)\s*\{?/, container: false },
  ];

  const CODE_RULES: Record<string, CodeRule[]> = {
    javascript: JS_RULES,
    typescript: JS_RULES,
    python: [
      { re: /^\s*class\s+([A-Za-z_]\w*)/, container: true },
      { re: /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/, container: false },
    ],
    go: [
      { re: /^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/, container: false },
      { re: /^type\s+([A-Za-z_]\w*)\s+(?:struct|interface)/, container: true },
    ],
    rust: [
      { re: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait|mod)\s+([A-Za-z_]\w*)/, container: true },
      { re: /^\s*impl(?:<[^>]*>)?\s+(?:[\w:<>]+\s+for\s+)?([A-Za-z_][\w:]*)/, container: true },
      { re: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+|unsafe\s+|const\s+)*fn\s+([A-Za-z_]\w*)/, container: false },
    ],
    java: CLIKE_RULES,
    csharp: CLIKE_RULES,
    c: CLIKE_RULES,
    cpp: CLIKE_RULES,
    kotlin: [
      { re: C_TYPE, container: true },
      { re: /^\s*(?:(?:public|private|protected|internal|override|open|suspend|inline)\s+)*fun\s+(?:<[^>]*>\s*)?(?:[\w.]+\.)?([A-Za-z_]\w*)/, container: false },
    ],
    swift: [
      { re: C_TYPE, container: true },
      { re: /^\s*(?:(?:public|private|fileprivate|internal|open|static|class|override|mutating)\s+)*func\s+([A-Za-z_]\w*)/, container: false },
    ],
    php: [
      { re: /^\s*(?:(?:abstract|final)\s+)?(?:class|interface|trait|enum)\s+([A-Za-z_]\w*)/, container: true },
      { re: /^\s*(?:(?:public|private|protected|static|final|abstract)\s+)*function\s+&?\s*([A-Za-z_]\w*)/, container: false },
    ],
    ruby: [
      { re: /^\s*(?:class|module)\s+([A-Za-z_][\w:]*)/, container: true },
      { re: /^\s*def\s+(?:self\.)?([A-Za-z_]\w*[?!=]?)/, container: false },
    ],
    lua: [{ re: /^\s*(?:local\s+)?function\s+([A-Za-z_][\w.:]*)/, container: false }],
    shell: SHELL_RULES,
    shellscript: SHELL_RULES,
    sql: [
      { re: /^\s*create\s+(?:or\s+replace\s+)?(?:temp(?:orary)?\s+)?(?:table|view|function|procedure|trigger|index|materialized\s+view)\s+(?:if\s+not\s+exists\s+)?([\w."`[\]]+)/i, container: false },
    ],
    bat: [{ re: /^\s*:([A-Za-z_][\w-]*)/, container: false }],
  };

  const IMPORT_RULES: Record<string, RegExp[]> = {
    javascript: [/^\s*import\b[^'"]*?['"]([^'"]+)['"]/, /\brequire\(\s*['"]([^'"]+)['"]\s*\)/],
    python: [/^\s*from\s+([\w.]+)\s+import\b/, /^\s*import\s+([\w.]+)/],
    go: [/^\s*import\s+(?:\w+\s+)?"([^"]+)"/],
    rust: [/^\s*(?:pub\s+)?use\s+([\w:]+)/],
    java: [/^\s*import\s+(?:static\s+)?([\w.*]+)/],
    csharp: [/^\s*using\s+(?:static\s+)?([\w.]+)\s*;/],
    c: [/^\s*#\s*include\s*[<"]([^>"]+)[>"]/],
    php: [/^\s*use\s+([\w\\]+)/],
    ruby: [/^\s*require(?:_relative)?\s+['"]([^'"]+)['"]/],
    swift: [/^\s*import\s+([\w.]+)/],
  };
  IMPORT_RULES.typescript = IMPORT_RULES.javascript;
  IMPORT_RULES.kotlin = IMPORT_RULES.java;
  IMPORT_RULES.cpp = IMPORT_RULES.c;

  // ---- helpers --------------------------------------------------------------------------------------------

  function truncate(text: string, max: number): string {
    return text.length <= max ? text : `${text.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
  }

  /** Removes the Markdown syntax that is noise in a label. */
  function stripMarkdown(text: string): string {
    return text
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/<\/?[a-z][^>]*>/gi, '')
      .replace(/(\*\*|__|~~|`)/g, '')
      .replace(/(^|\s)[*_]+(?=\S)/g, '$1')
      .replace(/(\S)[*_]+(?=\s|$)/g, '$1');
  }

  /** A label: syntax stripped (Markdown only), white space collapsed, trailing colon removed, cut to MAX_LABEL. */
  function label(text: string, markdown: boolean): string {
    const plain = (markdown ? stripMarkdown(text) : text).replace(/\s+/g, ' ').replace(/\s*:$/, '').trim();
    return truncate(plain, MAX_LABEL);
  }

  function baseName(fileName: string): string {
    const parts = fileName.split(/[\\/]/);
    return parts[parts.length - 1] || '';
  }

  function extensionOf(fileName: string): string {
    const match = /\.([A-Za-z0-9]+)$/.exec(baseName(fileName));
    return match ? match[1].toLowerCase() : '';
  }

  function newNode(text: string, line: number): RawNode {
    return { label: text, line, children: [] };
  }

  function splitLines(text: string): string[] {
    return text.slice(0, MAX_INPUT).split(/\r\n|\r|\n/, MAX_LINES).map((line) => (line.length > MAX_LINE ? line.slice(0, MAX_LINE) : line));
  }

  function indentOf(line: string): number {
    let width = 0;
    for (const char of line) {
      if (char === ' ') {
        width += 1;
      } else if (char === '\t') {
        width += 4;
      } else {
        break;
      }
    }
    return width;
  }

  /** Hangs the items under `rootNode` by level; leaf items never become parents. */
  function applyOutline(rootNode: RawNode, items: readonly Item[]): void {
    const stack: Array<{ level: number; leaf: boolean; node: RawNode }> = [{ level: 0, leaf: false, node: rootNode }];
    for (const item of items) {
      while (stack.length > 1 && (stack[stack.length - 1].leaf || stack[stack.length - 1].level >= item.level)) {
        stack.pop();
      }
      const node = newNode(item.label, item.line);
      stack[stack.length - 1].node.children.push(node);
      stack.push({ level: item.level, leaf: item.leaf, node });
    }
  }

  function firstSentence(paragraph: string): string {
    const match = /^(.+?[.!?])(?:\s|$)/.exec(paragraph);
    return (match ? match[1] : paragraph).replace(/[.!?]+$/, '');
  }

  // ---- key terms ------------------------------------------------------------------------------------------

  /** Most frequent non-stop words of a text (capitalised), with the first line each appears on. */
  function keyTerms(lines: ReadonlyArray<{ text: string; line: number }>, count: number): Array<{ term: string; line: number }> {
    const found = new Map<string, { count: number; first: number; line: number }>();
    let order = 0;
    for (const entry of lines) {
      for (const word of entry.text.toLowerCase().match(/[\p{L}][\p{L}'-]{2,}/gu) ?? []) {
        if (STOP_WORDS.has(word)) {
          continue;
        }
        const known = found.get(word);
        if (known) {
          known.count += 1;
        } else {
          found.set(word, { count: 1, first: order, line: entry.line });
          order += 1;
        }
      }
    }
    return [...found.entries()]
      .filter(([, info]) => info.count >= 2)
      .sort((a, b) => b[1].count - a[1].count || a[1].first - b[1].first)
      .slice(0, count)
      .map(([term, info]) => ({ term: term.charAt(0).toUpperCase() + term.slice(1), line: info.line }));
  }

  // ---- Markdown -------------------------------------------------------------------------------------------

  function fromMarkdown(lines: readonly string[], title: string): RawNode {
    const items: Item[] = [];
    let inFence = false;
    let headingLevel = 0;
    let headings = 0;
    let firstHeadingIndex = -1;
    let h1Count = 0;
    for (let index = 0; index < lines.length; index += 1) {
      const text = lines[index];
      if (/^\s*(```|~~~)/.test(text)) {
        inFence = !inFence;
        continue;
      }
      if (inFence || text.trim() === '') {
        continue;
      }
      const atx = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(text);
      const next = index + 1 < lines.length ? lines[index + 1] : '';
      const setext = !atx && !/^\s*(?:[-*+]|\d+[.)])\s/.test(text) && /^ {0,3}(=+|-{2,})\s*$/.exec(next);
      if (atx || setext) {
        const level = atx ? atx[1].length : (setext && setext[1].startsWith('=') ? 1 : 2);
        const raw = atx ? atx[2] : text;
        const heading = label(raw, true);
        if (heading !== '') {
          headingLevel = level;
          headings += 1;
          if (level === 1) {
            h1Count += 1;
          }
          if (firstHeadingIndex < 0) {
            firstHeadingIndex = items.length;
          }
          items.push({ level, label: heading, line: index + 1, leaf: false });
        }
        if (setext) {
          index += 1;
        }
        continue;
      }
      const bullet = /^(\s*)(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(\S.*)$/.exec(text);
      if (bullet) {
        const entry = label(bullet[2], true);
        if (entry !== '') {
          const depth = Math.min(2, Math.floor(indentOf(bullet[1]) / 2));
          items.push({ level: headingLevel + 1 + depth, label: entry, line: index + 1, leaf: false });
        }
      }
    }
    const rootNode = newNode(title, 0);
    if (h1Count === 1 && firstHeadingIndex >= 0 && items[firstHeadingIndex].level === 1 && headings > 0) {
      const lone = items[firstHeadingIndex];
      rootNode.label = lone.label;
      rootNode.line = lone.line;
      items.splice(firstHeadingIndex, 1);
    }
    applyOutline(rootNode, items);
    return rootNode;
  }

  // ---- plain text -----------------------------------------------------------------------------------------

  /** The heading a plain-text line is, or null. `next` is the following line (for underlined titles). */
  function plainHeading(text: string, next: string): { level: number; label: string; underline: boolean } | null {
    const trimmed = text.trim();
    if (trimmed === '' || trimmed.length > 70) {
      return null;
    }
    if (/^(?:=+|-{3,}|~{3,})\s*$/.test(trimmed)) {
      return null;
    }
    const underline = /^\s*(={3,}|-{3,}|~{3,})\s*$/.exec(next);
    if (underline && next.trim().length >= Math.min(3, trimmed.length)) {
      return { level: underline[1].startsWith('=') ? 1 : 2, label: trimmed, underline: true };
    }
    const numbered = /^(\d+(?:\.\d+)*)[.)]?\s+(\S.*)$/.exec(trimmed);
    if (numbered && !/[.;,]$/.test(trimmed)) {
      return { level: numbered[1].split('.').length, label: trimmed, underline: false };
    }
    if (/^(?:chapter|section|part|article|appendix)\s+[\dIVXLC]+\b/i.test(trimmed) && !/[.;,]$/.test(trimmed)) {
      return { level: 1, label: trimmed, underline: false };
    }
    if (/^[^\p{Ll}]*\p{Lu}[^\p{Ll}]*$/u.test(trimmed) && (trimmed.match(/\p{Lu}/gu) ?? []).length >= 3 && !/[.!?]$/.test(trimmed)) {
      return { level: 1, label: trimmed, underline: false };
    }
    if (/^\p{Lu}[^.!?]{1,58}:$/u.test(trimmed)) {
      return { level: 2, label: trimmed, underline: false };
    }
    return null;
  }

  function fromPlainText(lines: readonly string[], title: string): RawNode {
    const items: Item[] = [];
    let headings = 0;
    let level = 0;
    let paragraph: Array<{ text: string; line: number }> = [];
    const paragraphs: Array<Array<{ text: string; line: number }>> = [];
    const flush = (): void => {
      if (paragraph.length > 0) {
        paragraphs.push(paragraph);
        const joined = paragraph.map((entry) => entry.text.trim()).join(' ');
        items.push({ level: level + 1, label: label(firstSentence(joined), false), line: paragraph[0].line, leaf: true });
        paragraph = [];
      }
    };
    for (let index = 0; index < lines.length; index += 1) {
      const text = lines[index];
      if (text.trim() === '') {
        flush();
        continue;
      }
      const heading = paragraph.length === 0 ? plainHeading(text, index + 1 < lines.length ? lines[index + 1] : '') : null;
      if (heading) {
        flush();
        headings += 1;
        level = heading.level;
        items.push({ level, label: label(heading.label, false), line: index + 1, leaf: false });
        if (heading.underline) {
          index += 1;
        }
        continue;
      }
      paragraph.push({ text, line: index + 1 });
    }
    flush();

    const rootNode = newNode(title, 0);
    if (headings >= 2) {
      applyOutline(rootNode, items);
      return rootNode;
    }
    // No usable structure: paragraph topics, each with its key terms; one paragraph: the key terms of the text.
    if (paragraphs.length >= 2) {
      paragraphs.forEach((entries) => {
        const joined = entries.map((entry) => entry.text.trim()).join(' ');
        const topic = newNode(label(firstSentence(joined), false), entries[0].line);
        if (joined.split(/\s+/).length >= 12) {
          keyTerms(entries, KEY_TERMS_PER_TOPIC).forEach((term) => topic.children.push(newNode(term.term, term.line)));
        }
        rootNode.children.push(topic);
      });
    } else {
      const all = paragraphs.flat();
      keyTerms(all, KEY_TERMS_PER_DOCUMENT).forEach((term) => rootNode.children.push(newNode(term.term, term.line)));
      if (rootNode.children.length === 0 && all.length > 0) {
        rootNode.children.push(newNode(label(firstSentence(all.map((entry) => entry.text.trim()).join(' ')), false), all[0].line));
      }
    }
    return rootNode;
  }

  // ---- structured data ------------------------------------------------------------------------------------

  function scalarText(value: string | number | boolean | null): string {
    return value === null ? 'null' : String(value);
  }

  function fromJson(text: string, title: string): RawNode | null {
    let data: unknown;
    try {
      data = JSON.parse(text.slice(0, MAX_INPUT)) as unknown;
    } catch {
      return null;
    }
    const lineStarts: number[] = [0];
    for (let index = 0; index < text.length && lineStarts.length < MAX_LINES; index += 1) {
      if (text.charCodeAt(index) === 10) {
        lineStarts.push(index + 1);
      }
    }
    const lineAt = (offset: number): number => {
      let low = 0;
      let high = lineStarts.length - 1;
      while (low < high) {
        const mid = (low + high + 1) >> 1;
        if (lineStarts[mid] <= offset) {
          low = mid;
        } else {
          high = mid - 1;
        }
      }
      return low + 1;
    };
    let position = 0;
    let currentLine = 1;
    let visited = 0;
    const locate = (key: string): number => {
      const found = text.indexOf(JSON.stringify(key), position);
      if (found >= 0) {
        position = found + key.length + 2;
        currentLine = lineAt(found);
      }
      return currentLine;
    };
    const isScalar = (value: unknown): value is string | number | boolean | null =>
      value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';

    const describe = (name: string, value: unknown, line: number): RawNode => {
      visited += 1;
      if (isScalar(value)) {
        return newNode(label(`${name}: ${scalarText(value)}`, false), line);
      }
      const node = newNode(label(name, false), line);
      if (visited > MAX_VISIT) {
        return node;
      }
      if (Array.isArray(value)) {
        const list: unknown[] = value;
        list.slice(0, MAX_NODES).forEach((entry, index) => {
          if (isScalar(entry)) {
            visited += 1;
            node.children.push(newNode(label(scalarText(entry), false), currentLine));
            return;
          }
          const hint = entry && typeof entry === 'object' && !Array.isArray(entry) ? namedHint(entry as Record<string, unknown>) : '';
          node.children.push(describe(hint === '' ? `[${index}]` : `[${index}] ${hint}`, entry, currentLine));
        });
        return node;
      }
      const record = value as Record<string, unknown>;
      Object.keys(record).slice(0, MAX_NODES).forEach((key) => {
        node.children.push(describe(key, record[key], locate(key)));
      });
      return node;
    };

    const rootNode = newNode(title, 1);
    if (isScalar(data)) {
      return rootNode;
    }
    const top = describe(title, data, 1);
    rootNode.children = top.children;
    return rootNode;
  }

  function namedHint(record: Record<string, unknown>): string {
    for (const key of ['name', 'title', 'id', 'label']) {
      const value = record[key];
      if (typeof value === 'string' || typeof value === 'number') {
        return String(value);
      }
    }
    return '';
  }

  /** Indentation based key tree (YAML, and the fallback for code and broken JSON). */
  function fromIndentation(lines: readonly string[], title: string, maxIndentLevels: number): RawNode {
    const rootNode = newNode(title, 0);
    const stack: Array<{ indent: number; node: RawNode }> = [{ indent: -1, node: rootNode }];
    let visited = 0;
    for (let index = 0; index < lines.length && visited < MAX_VISIT; index += 1) {
      const text = lines[index];
      const trimmed = text.trim();
      if (trimmed === '' || /^(?:#|\/\/|---$|\.\.\.$)/.test(trimmed)) {
        continue;
      }
      const indent = indentOf(text);
      while (stack.length > 1 && stack[stack.length - 1].indent >= indent) {
        stack.pop();
      }
      if (maxIndentLevels > 0 && stack.length > maxIndentLevels) {
        continue;
      }
      const body = trimmed.replace(/^-\s+/, '');
      const key = /^(['"]?)([^:'"]+)\1\s*:\s*(.*)$/.exec(body);
      let entryText = body;
      if (key) {
        const value = key[3].replace(/^[|>][-+]?$/, '').trim();
        entryText = value === '' || /^[&*!]/.test(value) ? key[2].trim() : `${key[2].trim()}: ${value}`;
      }
      const node = newNode(label(entryText, false), index + 1);
      if (node.label === '') {
        continue;
      }
      stack[stack.length - 1].node.children.push(node);
      stack.push({ indent, node });
      visited += 1;
    }
    return rootNode;
  }

  function fromIni(lines: readonly string[], title: string): RawNode {
    const rootNode = newNode(title, 0);
    let section: RawNode = rootNode;
    lines.forEach((text, index) => {
      const trimmed = text.trim();
      if (trimmed === '' || /^[#;]/.test(trimmed)) {
        return;
      }
      const header = /^\[+([^\]]+)\]+$/.exec(trimmed);
      if (header) {
        section = newNode(label(header[1], false), index + 1);
        rootNode.children.push(section);
        return;
      }
      const pair = /^([^=:]+?)\s*[=:]\s*(.*)$/.exec(trimmed);
      if (pair) {
        section.children.push(newNode(label(pair[2] === '' ? pair[1] : `${pair[1]}: ${pair[2]}`, false), index + 1));
      }
    });
    return rootNode;
  }

  // ---- code -----------------------------------------------------------------------------------------------

  function fromCode(lines: readonly string[], languageId: string, title: string): RawNode | null {
    const rules = CODE_RULES[languageId];
    if (!rules) {
      return null;
    }
    const importRules = IMPORT_RULES[languageId] ?? [];
    const rootNode = newNode(title, 0);
    const imports = newNode('Imports', 0);
    const stack: Array<{ indent: number; node: RawNode }> = [];
    let found = 0;
    let inGoImports = false;
    for (let index = 0; index < lines.length && found < MAX_VISIT; index += 1) {
      const text = lines[index];
      if (text.trim() === '') {
        continue;
      }
      if (languageId === 'go') {
        if (/^\s*import\s*\(\s*$/.test(text)) {
          inGoImports = true;
          continue;
        }
        if (inGoImports) {
          const member = /^\s*(?:\w+\s+)?"([^"]+)"/.exec(text);
          if (member) {
            imports.children.push(newNode(label(member[1], false), index + 1));
          } else if (/^\s*\)/.test(text)) {
            inGoImports = false;
          }
          continue;
        }
      }
      let imported = false;
      for (const re of importRules) {
        const match = re.exec(text);
        if (match) {
          if (imports.children.length === 0) {
            imports.line = index + 1;
          }
          imports.children.push(newNode(label(match[1], false), index + 1));
          imported = true;
          break;
        }
      }
      if (imported) {
        continue;
      }
      for (const rule of rules) {
        if (rule.skip && rule.skip.test(text)) {
          continue;
        }
        const match = rule.re.exec(text);
        if (!match) {
          continue;
        }
        const name = match[1];
        const indent = indentOf(text);
        while (stack.length > 0 && stack[stack.length - 1].indent >= indent) {
          stack.pop();
        }
        const node = newNode(label(rule.container ? name : `${name}()`, false), index + 1);
        (stack.length > 0 ? stack[stack.length - 1].node : rootNode).children.push(node);
        if (rule.container) {
          stack.push({ indent, node });
        }
        found += 1;
        break;
      }
    }
    if (imports.children.length > 0) {
      imports.label = `Imports (${imports.children.length})`;
      rootNode.children.unshift(imports);
    }
    return rootNode.children.length > 0 ? rootNode : null;
  }

  // ---- CSV ------------------------------------------------------------------------------------------------

  function splitCsvLine(text: string, delimiter: string): string[] {
    const cells: string[] = [];
    let cell = '';
    let quoted = false;
    for (let index = 0; index < text.length; index += 1) {
      const char = text[index];
      if (quoted) {
        if (char === '"' && text[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else if (char === '"') {
          quoted = false;
        } else {
          cell += char;
        }
      } else if (char === '"') {
        quoted = true;
      } else if (char === delimiter) {
        cells.push(cell);
        cell = '';
      } else {
        cell += char;
      }
    }
    cells.push(cell);
    return cells;
  }

  function fromCsv(lines: readonly string[], extension: string, title: string): RawNode {
    const rootNode = newNode(title, 0);
    const start = lines.findIndex((text) => text.trim() !== '');
    if (start < 0) {
      return rootNode;
    }
    const header = lines[start];
    const delimiter = extension === 'tsv' ? '\t' : [',', ';', '\t', '|'].reduce((best, candidate) =>
      (header.split(candidate).length > header.split(best).length ? candidate : best), ',');
    const names = splitCsvLine(header, delimiter);
    const samples: Set<string>[] = names.map(() => new Set<string>());
    for (let index = start + 1; index < lines.length && index <= start + MAX_CSV_ROWS; index += 1) {
      if (lines[index].trim() === '') {
        continue;
      }
      splitCsvLine(lines[index], delimiter).forEach((value, column) => {
        const set = samples[column];
        const cleaned = value.trim();
        if (set && cleaned !== '' && set.size < KEY_TERMS_PER_TOPIC) {
          set.add(cleaned);
        }
      });
    }
    names.forEach((name, column) => {
      const columnNode = newNode(label(name.trim() === '' ? `Column ${column + 1}` : name, false), start + 1);
      samples[column].forEach((value) => columnNode.children.push(newNode(label(value, false), start + 2)));
      rootNode.children.push(columnNode);
    });
    return rootNode;
  }

  // ---- limits and ids -------------------------------------------------------------------------------------

  /** Applies the depth, children and node limits (breadth first, so the top of the tree is kept) and assigns ids. */
  function finish(raw: RawNode): CodePadMindMapNode {
    const rootNode: CodePadMindMapNode = { id: 'r', label: raw.label, line: raw.line, children: [] };
    let budget = MAX_NODES - 1;
    const queue: Array<{ source: RawNode; target: CodePadMindMapNode; depth: number; rest?: boolean }> = [{ source: raw, target: rootNode, depth: 0 }];
    for (let head = 0; head < queue.length; head += 1) {
      const { source, target, depth, rest } = queue[head];
      if (depth >= MAX_DEPTH) {
        continue;
      }
      // A "+N more" node lists every hidden entry (the node limit still applies).
      const kept = source.children.slice(0, rest === true ? MAX_NODES : MAX_CHILDREN);
      for (const child of kept) {
        if (budget <= 0) {
          break;
        }
        budget -= 1;
        const node: CodePadMindMapNode = { id: `${target.id}.${target.children.length}`, label: child.label, line: child.line, children: [] };
        target.children.push(node);
        queue.push({ source: child, target: node, depth: depth + 1 });
      }
      const extra = source.children.length - kept.length;
      if (extra > 0 && budget > 0) {
        budget -= 1;
        // The rest hangs under an expandable "+N more" node (all of them, within the node limit).
        const more: CodePadMindMapNode = { id: `${target.id}.${target.children.length}`, label: `+${extra} more`, line: source.children[MAX_CHILDREN].line, children: [], more: true };
        target.children.push(more);
        queue.push({ source: { label: more.label, line: more.line, children: source.children.slice(MAX_CHILDREN) }, target: more, depth, rest: true });
      }
    }
    return rootNode;
  }

  // ---- full text of a node ---------------------------------------------------------------------------------

  const MAX_DETAIL = 6000;

  /**
   * The complete text behind a node: its source lines up to the line of the next node. A heading gives its own
   * text up to the next heading or item, a list item or paragraph its whole text, a "+N more" node its label.
   */
  function detailOf(text: string, tree: CodePadMindMapNode, id: string): string {
    let found: CodePadMindMapNode | null = null;
    const lineSet = new Set<number>();
    const stack: CodePadMindMapNode[] = [tree];
    while (stack.length > 0) {
      const node = stack.pop() as CodePadMindMapNode;
      if (node.id === id) {
        found = node;
      }
      if (node.line > 0) {
        lineSet.add(node.line);
      }
      stack.push(...node.children);
    }
    if (found === null) {
      return '';
    }
    if (found.more === true || found.line <= 0) {
      return found.label;
    }
    const lines = text.slice(0, MAX_INPUT).split(/\r\n|\r|\n/, MAX_LINES);
    const start = found.line;
    let end = lines.length;
    for (const line of lineSet) {
      if (line > start && line - 1 < end) {
        end = line - 1;
      }
    }
    const body = lines.slice(start - 1, end).join('\n').trim();
    if (body === '') {
      return found.label;
    }
    return body.length > MAX_DETAIL ? `${body.slice(0, MAX_DETAIL)}…` : body;
  }

  // ---- entry point ----------------------------------------------------------------------------------------

  function build(text: string, languageId: string, fileName: string): CodePadMindMapNode {
    const extension = extensionOf(fileName);
    const name = baseName(fileName);
    const title = label(name === '' ? 'Untitled' : name, false);
    const lines = splitLines(text);
    const language = languageId.toLowerCase();
    let raw: RawNode | null = null;
    if (language === 'markdown' || extension === 'md' || extension === 'markdown') {
      raw = fromMarkdown(lines, title);
    } else if (language === 'csv' || language === 'tsv' || extension === 'csv' || extension === 'tsv') {
      raw = fromCsv(lines, extension, title);
    } else if (language === 'json' || language === 'jsonc' || extension === 'json') {
      raw = fromJson(text, title) ?? fromIndentation(lines, title, 0);
    } else if (language === 'yaml' || extension === 'yml' || extension === 'yaml') {
      raw = fromIndentation(lines, title, 0);
    } else if (language === 'ini' || language === 'toml' || extension === 'ini' || extension === 'toml') {
      raw = fromIni(lines, title);
    } else if (language !== 'plaintext' && language !== '') {
      raw = fromCode(lines, language, title);
      if (raw === null && language in CODE_RULES) {
        raw = fromIndentation(lines, title, 3);
      }
    }
    return finish(raw ?? fromPlainText(lines, title));
  }

  return { MAX_INPUT, MAX_LINES, MAX_LABEL, MAX_CHILDREN, MAX_DEPTH, MAX_NODES, build, detailOf };
});
