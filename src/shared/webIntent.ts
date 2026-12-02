/*
 * Deterministic detection of a chat message that needs the web (no AI): an explicit request to search, a time-sensitive
 * question, a pasted http(s) address, or a general-world-knowledge request the open file cannot answer. It is
 * conservative on purpose: a message about the open file or selection (an '@' reference, "this file", an edit verb, a
 * slash command), chit-chat, and a message whose words mostly come from the file never need the web. The result only
 * says what to search for; whether the web may be used (setting, consent) is decided by main.
 * No DOM, no Node API: the same file is a Node module and a renderer <script> (window.CodePadWebIntent).
 * Types in types/web-intent.d.ts.
 */
(function (root: { CodePadWebIntent?: CodePadWebIntentApi }, factory: () => CodePadWebIntentApi) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.CodePadWebIntent = factory();
  }
})(globalThis, () => {
  const MAX_QUERY = 200;
  /** Fewer words than this are chit-chat (an address alone is the exception). */
  const MIN_WORDS = 3;
  /** The file is the subject when at least this many words of the message are in its text and they are at least half of them. */
  const MIN_OVERLAP = 2;
  const FILE_SAMPLE_CHARS = 4000;

  const NONE: CodePadWebNeed = Object.freeze({ needed: false, query: '', reason: null });

  const URL_PATTERN = /\bhttps?:\/\/[^\s<>"'`]+/i;
  const URL_TRAILING = /[.,;:!?)\]}'"]+$/;
  /** Words that ask to read or discuss a page (an address next to them is fetched). */
  const URL_QUESTION = /\b(?:what|which|who|why|how|summari[sz]e|summary|explain|read|tell|says?|about|fetch|check|visit|show|describe|contents?|page|site|website|article|link|review|translate|extract|key points?|main points?)\b/i;

  /** A message about the open file, the selection or an '@' reference. */
  const FILE_REFERENCE =
    /(?:^|[\s(])@|\b(?:this|the|current|my|that|selected)\s+(?:file|document|doc|text|tab|selection|paragraph|section|code|script|note|notes)\b|\bthe\s+selected\b|\bselected\s+(?:text|lines?|part|words?)\b|\bselection\b|\bin\s+(?:the|this|my)\s+(?:file|document|text)\b|\b(?:above|below)\s+text\b/i;
  /** Verbs that work on the open file (checked at the start of the message and for the always-edit words). */
  const EDIT_START =
    /^(?:rewrite|rephrase|paraphrase|translate|fix|correct|proofread|format|reformat|delete|remove|erase|clear|empty|replace|append|insert|prepend|summari[sz]e|shorten|expand|continue|rename|save|open|close|create|move|copy|paste|merge|sort|capitali[sz]e|uppercase|lowercase|indent|edit|change|improve|polish|simplify|elaborate|complete|finish|add|make|convert|compare|undo|redo|duplicate|list files|list the files)\b/i;
  /** Verbs that put something into the file; a pasted address next to them is not a question for the web. */
  const URL_BLOCK = /^(?:append|insert|add|replace|delete|remove|save|close|create|rename|move|copy|paste|merge|write|put)\b/i;
  const EDIT_ANYWHERE = /\b(?:rewrite|rephrase|paraphrase|translate|proofread|reformat|grammar|spelling)\b/i;
  /** Words naming parts of a document: "list the headings of Chapter 2" is about the file. */
  const DOCUMENT_NOUN = /\b(?:headings?|paragraphs?|sentences?|sections?|lines?|words?|titles?|chapters?|tables?|bullets?|summary|text|content|contents|tabs?|folders?|code|functions?|variables?|typos?|errors?)\b/i;
  const CHIT_CHAT = /^(?:hi|hello|hey|yo|thanks?|thank you|ok(?:ay)?|cool|nice|great|good (?:morning|evening|night)|bye|who are you|what can you do|help)\b[\s!.?]*$/i;

  const EXPLICIT: readonly RegExp[] = [
    /\b(?:search|look(?:\s*up)?|find|check|browse|research|surf|query)\b[^.?!]{0,24}\b(?:the\s+)?(?:web|internet|online|google|bing|duckduckgo)\b/i,
    /\b(?:on|from|via|using)\s+(?:the\s+)?(?:web|internet|google|bing|duckduckgo)\b/i,
    /^(?:please\s+|can you\s+|could you\s+)?google\s+\S/i,
    /\blook\s*(?:it\s+|this\s+|that\s+)?up\b/i,
    /\bfind\b[^.?!]{0,40}\bonline\b/i,
    /\bbrowse\b/i,
    /\bsearch\s+online\b/i,
  ];

  const LOOKUP = /\blook\s*(?:it\s+|this\s+|that\s+)?up\b/i;

  const RECENT: readonly RegExp[] = [
    /\b(?:latest|newest|most recent|breaking|trending)\b/i,
    /\bcurrent(?:ly)?\s+(?:price|prices|weather|version|president|prime minister|ceo|champion|temperature|rate|status|time|date|population|score|news|law|rules?|leader)\b/i,
    /\bwho\s+(?:is|are)\s+the\s+current\b/i,
    /\b(?:today|tonight|tomorrow|yesterday)(?:'s)?\b/i,
    /\b(?:right now|as of now|currently|nowadays|these days)\b/i,
    /\bthis\s+(?:year|week|month|weekend|season|morning|evening)\b/i,
    /\b(?:news|headlines|weather|forecast|temperature|stock price|share price|exchange rate|scores?|fixtures|standings)\b/i,
    /\bprices?\s+of\b/i,
    /\brelease\s+date\b/i,
  ];
  /** Recent words that are so general that the document-noun guard applies to them. */
  const WEAK_RECENT = /^(?:latest|newest|most recent|breaking|trending|currently|right now|as of now|these days|nowadays|this (?:year|week|month|weekend|season|morning|evening)|today|tonight|tomorrow|yesterday)/i;

  const PLACE_NOUN =
    '(?:places?|things|spots?|attractions?|sights?|destinations?|restaurants?|cafes?|cafés?|hotels?|beaches|temples|museums|parks|hospitals?|schools?|colleges?|universities|gyms?|shops?|markets?|laptops?|phones?|smartphones?|cars?|books?|movies?|films?|courses?|tools?|apps?|stocks?|resorts?|trips?|hikes?|trails?)';
  const KNOWLEDGE: readonly RegExp[] = [
    new RegExp(`\\b${PLACE_NOUN}\\b[^.?!]{0,30}\\bto\\s+(?:visit|see|eat|stay|do|explore|buy|watch|read|try|learn)\\b`, 'i'),
    /\b(?:points?|places?|things?|spots?|attractions?|sights?|destinations?)\b[^.?!]{0,20}\bto\s+(?:visit|see|explore)\b/i,
    /\bvisit(?:ing)?\s+(?:places?|spots?|attractions?|sights?|destinations?)\b/i,
    /\b(?:plan(?:ning)?|going)\b[^.?!]{0,30}\b(?:trip|travel|tour|vacation|holiday|journey)\b/i,
    new RegExp(`\\bbest\\s+(?:\\w+\\s+){0,2}${PLACE_NOUN}\\b`, 'i'),
    /^how\s+(?:do|can|to|does|should)\b\s*\S+(?:\s+\S+){2,}/i,
    /\bwhat(?:'s|\s+is|\s+are|\s+was)\s+the\s+(?:population|capital|area|height|distance|age|gdp|currency|time zone|phone code|opening hours|timings?|fees?|cost|salary|speed|weight|length|depth|climate|best time)\s+(?:of|in|to|for)\b/i,
    // Not case-insensitive: the place after of/in/near must be a proper noun (capital letter).
    /\b(?:[Ll]ist|[Ss]uggest|[Rr]ecommend)\b[^.?!]{0,40}\b(?:of|in|near|around|for)\s+(?:the\s+)?\p{Lu}\p{L}+/u,
    /\bwhen\s+(?:was|is|did|does)\b[^.?!]{0,40}\b(?:born|founded|released|invented|discovered|held|start|begin|launched)\b/i,
  ];

  const FILLER_START =
    /^(?:(?:please|pls|plz|hey|hi|hello|bob|kindly|just|so|and|also|then|ok|okay|well|now)\b[\s,.:;-]*|(?:can|could|would|will)\s+you\b[\s,]*|i\s+(?:want|need|would like|'d like)\s+(?:you\s+)?to\b[\s,]*|help\s+me(?:\s+to)?\b[\s,]*|tell\s+me\b[\s,]*)+/i;
  const FILLER_SEARCH =
    /\b(?:please\s+)?(?:search|look(?:\s*up)?|find|check|browse|research|google)\s+(?:for\s+|about\s+|up\s+)?(?:(?:it|this|that)\s+)?(?:(?:on|in|from|using|via)\s+)?(?:the\s+)?(?:web|internet|online|net|google|bing|duckduckgo)?\s*(?:for|about)?\b/i;
  const FILLER_END = /\s*\b(?:on|from|in|via|using)\s+(?:the\s+)?(?:web|internet|google|bing|duckduckgo)\b\s*$|\s*\bonline\b\s*$|\s*\bfor me\b\s*$|\s*\bplease\b\s*$/i;

  const STOP_WORDS = new Set([
    'the', 'and', 'for', 'with', 'that', 'this', 'from', 'what', 'which', 'have', 'about', 'there', 'their', 'would', 'could', 'should', 'some', 'more', 'than',
    'then', 'them', 'they', 'into', 'your', 'you', 'are', 'was', 'were', 'will', 'how', 'who', 'when', 'where', 'list', 'out', 'give', 'tell', 'show', 'please',
  ]);

  /** The text the message is checked against: words of 4 or more letters in lower case. */
  function wordsOf(text: string): string[] {
    return (text.toLowerCase().match(/\p{L}{4,}/gu) ?? []).filter((word) => !STOP_WORDS.has(word));
  }

  /** True when most of the message's words are in the file text (the file is the subject, not the world). */
  function fileIsSubject(message: string, fileSample: string | undefined): boolean {
    if (!fileSample) {
      return false;
    }
    const words = [...new Set(wordsOf(message))];
    if (words.length === 0) {
      return false;
    }
    const inFile = new Set(wordsOf(fileSample.slice(0, FILE_SAMPLE_CHARS)));
    const common = words.filter((word) => inFile.has(word)).length;
    return common >= MIN_OVERLAP && common * 2 >= words.length;
  }

  function cap(text: string): string {
    const line = text.replace(/\s+/g, ' ').trim();
    return line.length > MAX_QUERY ? line.slice(0, MAX_QUERY).trim() : line;
  }

  /** The message as a search query: filler (please, can you, search the web for) removed, at most 200 characters. */
  function cleanQuery(message: string): string {
    let text = message.replace(/\s+/g, ' ').trim();
    text = text.replace(FILLER_START, '');
    text = text.replace(FILLER_SEARCH, ' ');
    text = text.replace(FILLER_START, '');
    text = text.replace(FILLER_END, '');
    text = text.replace(/^[\s,.:;!?-]+|[\s,;:-]+$/g, '').replace(/\s+([.?!,])/g, '$1');
    return cap(text.replace(/\s+\.$/, '').trim());
  }

  /** The first http(s) address of the message without trailing punctuation, or null. */
  function urlOf(message: string): string | null {
    const match = URL_PATTERN.exec(message);
    if (!match) {
      return null;
    }
    const url = match[0].replace(URL_TRAILING, '');
    try {
      const parsed = new URL(url);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? url : null;
    } catch {
      return null;
    }
  }

  function yearsAbove(message: string, year: number): boolean {
    return (message.match(/\b20\d\d\b/g) ?? []).some((value) => Number(value) >= year - 1);
  }

  function detectWebNeed(message: string, context: CodePadWebIntentContext): CodePadWebNeed {
    const text = typeof message === 'string' ? message.trim() : '';
    if (text === '' || text.startsWith('/')) {
      return NONE;
    }
    const url = urlOf(text);
    const bare = text.replace(URL_PATTERN, ' ').replace(/\s+/g, ' ').trim();
    if (url) {
      const only = bare === '' || bare.replace(/[\p{P}\s]/gu, '') === '';
      if ((only || URL_QUESTION.test(bare)) && !URL_BLOCK.test(bare.replace(FILLER_START, '')) && !FILE_REFERENCE.test(bare)) {
        return { needed: true, query: url, reason: 'url' };
      }
      return NONE;
    }
    if (CHIT_CHAT.test(text) || (text.match(/\S+/g) ?? []).length < MIN_WORDS) {
      return NONE;
    }
    const core = text.replace(FILLER_START, '');
    if (FILE_REFERENCE.test(text) || EDIT_START.test(core) || EDIT_ANYWHERE.test(text)) {
      return NONE;
    }
    if ((context.openNames ?? []).some((name) => name !== '' && text.toLowerCase().includes(name.toLowerCase()))) {
      return NONE;
    }
    if (EXPLICIT.some((pattern) => pattern.test(text))) {
      const query = cleanQuery(text);
      return query === '' ? NONE : { needed: true, query, reason: LOOKUP.test(text) ? 'lookup' : 'explicit' };
    }
    if (fileIsSubject(text, context.fileSample)) {
      return NONE;
    }
    const documentWords = DOCUMENT_NOUN.test(text);
    const recent = RECENT.find((pattern) => pattern.test(text));
    if (recent && !(documentWords && WEAK_RECENT.test((recent.exec(text) ?? [''])[0]))) {
      return { needed: true, query: cleanQuery(text), reason: 'recent' };
    }
    if (yearsAbove(text, context.year) && !documentWords) {
      return { needed: true, query: cleanQuery(text), reason: 'recent' };
    }
    // "list the headings of Chapter 2" names a part of a document: it is about the file.
    if (!documentWords && KNOWLEDGE.some((pattern) => pattern.test(text) || pattern.test(core))) {
      return { needed: true, query: cleanQuery(text), reason: 'knowledge' };
    }
    return NONE;
  }

  return { detectWebNeed, cleanQuery, urlOf };
});
