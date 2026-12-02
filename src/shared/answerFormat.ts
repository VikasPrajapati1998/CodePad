/*
 * Local, deterministic formatting of a chat answer (the Format button and the automatic format on Insert/Replace).
 * It only moves line breaks and drops repeated items: it never rewrites a word and never changes a number inside the
 * text. A one-line answer such as "1. a, 2. b, 3. c" becomes one item per line, repeated items are removed, a long
 * run of sentences becomes short paragraphs; text that already has line structure is only trimmed.
 * No AI, no DOM, no Node API: the same file is a Node module and a renderer <script> (window.CodePadAnswerFormat).
 * Types in types/answer-format.d.ts.
 */
(function (root: { CodePadAnswerFormat?: CodePadAnswerFormatApi }, factory: () => CodePadAnswerFormatApi) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.CodePadAnswerFormat = factory();
  }
})(globalThis, () => {
  /** A one-line answer longer than this is worth formatting on its own. */
  const LONG_LINE = 120;
  const MAX_SENTENCES_PER_PARAGRAPH = 3;
  const MIN_PARAGRAPH_SENTENCES = 4;
  /** Items of at least this many words count as the same when their word sets overlap this much. */
  const NEAR_MIN_WORDS = 4;
  const NEAR_SIMILARITY = 0.8;
  const ABBREVIATION = /\b(?:Mr|Mrs|Ms|Dr|Prof|St|vs|etc|e\.g|i\.e)\.$/i;
  const NUMBER_MARKER = /(?<![\p{L}\p{N}.])(\d{1,3})([.)])\s+(?=\S)/gu;

  interface InlineList {
    lead: string;
    items: string[];
    /** Marker written before item `index` (0-based) of the result. */
    marker: (index: number) => string;
  }

  const wordsOf = (value: string): string[] => value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const keyOf = (value: string): string => wordsOf(value).join('');

  /** True when two items say the same: equal ignoring case and punctuation, or long and almost the same words. */
  function sameItem(a: string, b: string): boolean {
    if (keyOf(a) === keyOf(b)) {
      return true;
    }
    const first = wordsOf(a);
    const second = wordsOf(b);
    if (first.length < NEAR_MIN_WORDS || second.length < NEAR_MIN_WORDS) {
      return false;
    }
    const left = new Set(first);
    const right = new Set(second);
    let shared = 0;
    left.forEach((word) => {
      if (right.has(word)) {
        shared += 1;
      }
    });
    return shared / (left.size + right.size - shared) >= NEAR_SIMILARITY;
  }

  /** The items without repeats; the first of a group is kept. */
  function dropRepeats(items: string[]): string[] {
    const kept: string[] = [];
    items.forEach((item) => {
      if (!kept.some((other) => sameItem(other, item))) {
        kept.push(item);
      }
    });
    return kept;
  }

  const cleanItem = (value: string): string => value.trim().replace(/[\s,;]+$/, '');

  /** Splits a text into sentences; a full stop after a common abbreviation does not end one. */
  function sentencesOf(text: string): string[] {
    const sentences: string[] = [];
    text
      .split(/(?<=[.!?])\s+/)
      .filter((part) => part !== '')
      .forEach((part) => {
        const last = sentences.length - 1;
        if (last >= 0 && ABBREVIATION.test(sentences[last])) {
          sentences[last] = `${sentences[last]} ${part}`;
        } else {
          sentences.push(part);
        }
      });
    return sentences;
  }

  /** Numbered inline list: "lead 1. a, 2. b, 3. c" or "1) a 2) b" (numbers 1, 2, 3 in order). */
  function numberedList(text: string): InlineList | null {
    const found: { index: number; end: number; separator: string }[] = [];
    let expected = 1;
    Array.from(text.matchAll(NUMBER_MARKER)).forEach((match) => {
      if (Number(match[1]) === expected) {
        found.push({ index: match.index ?? 0, end: (match.index ?? 0) + match[0].length, separator: match[2] });
        expected += 1;
      }
    });
    if (found.length < 2) {
      return null;
    }
    const items = found.map((marker, position) => cleanItem(text.slice(marker.end, position + 1 < found.length ? found[position + 1].index : text.length)));
    const { separator } = found[0];
    return { lead: text.slice(0, found[0].index).trim(), items, marker: (index) => `${index + 1}${separator} ` };
  }

  /** Bullet inline list: "- a - b", "* a * b" or "• a • b". */
  function bulletList(text: string): InlineList | null {
    for (const bullet of ['•', '-', '*']) {
      const escaped = bullet === '•' ? bullet : `\\${bullet}`;
      const markers = Array.from(text.matchAll(new RegExp(`(?:^|\\s)${escaped}\\s+`, 'g')));
      if (markers.length < 2) {
        continue;
      }
      const lead = text.slice(0, markers[0].index ?? 0).trim();
      if (bullet !== '•' && lead !== '' && !lead.endsWith(':')) {
        continue;
      }
      const items = markers.map((marker, position) => {
        const from = (marker.index ?? 0) + marker[0].length;
        return cleanItem(text.slice(from, position + 1 < markers.length ? markers[position + 1].index : text.length));
      });
      return { lead, items, marker: () => `${bullet} ` };
    }
    return null;
  }

  const inlineList = (text: string): InlineList | null => numberedList(text) ?? bulletList(text);

  /** Short paragraphs of 2 to 3 sentences, split evenly, blank line between. */
  function paragraphsOf(sentences: string[]): string {
    const count = Math.ceil(sentences.length / MAX_SENTENCES_PER_PARAGRAPH);
    const base = Math.floor(sentences.length / count);
    const extra = sentences.length % count;
    const groups: string[] = [];
    let at = 0;
    for (let index = 0; index < count; index += 1) {
      const size = base + (index < extra ? 1 : 0);
      groups.push(sentences.slice(at, at + size).join(' '));
      at += size;
    }
    return groups.join('\n\n');
  }

  /** Removes the request from the start of an answer that begins by repeating it (ignoring case and punctuation). */
  function stripEcho(text: string, prompt: string): string {
    const asked = wordsOf(prompt);
    if (asked.length === 0) {
      return text;
    }
    const seen = Array.from(text.matchAll(/[\p{L}\p{N}]+/gu));
    if (seen.length < asked.length || !asked.every((word, index) => seen[index][0].toLowerCase() === word)) {
      return text;
    }
    const last = seen[asked.length - 1];
    const rest = text.slice((last.index ?? 0) + last[0].length).replace(/^[\s:;,.!?\-–—]+/, '');
    return rest === '' ? text : rest;
  }

  /** True when a text is a single long line that has an inline list or more than three sentences. */
  function needsFormat(text: string): boolean {
    const body = text.trim();
    if (body.length <= LONG_LINE || /\n/.test(body)) {
      return false;
    }
    return inlineList(body) !== null || sentencesOf(body).length >= MIN_PARAGRAPH_SENTENCES;
  }

  /**
   * Formats an answer locally.
   * @param text The answer.
   * @param prompt The user's request; an answer that starts by repeating it loses that start.
   * @returns The formatted text ending with one newline, or '' for an empty answer.
   */
  function formatAnswer(text: string, prompt?: string): string {
    const normalized = text.replace(/\r\n?/g, '\n').trim();
    if (normalized === '') {
      return '';
    }
    const body = prompt ? stripEcho(normalized, prompt) : normalized;
    if (/\n/.test(body)) {
      return `${body}\n`;
    }
    const list = inlineList(body);
    if (list) {
      const items = dropRepeats(list.items.filter((item) => item !== ''));
      const lines = items.map((item, index) => `${list.marker(index)}${item}`);
      return `${[...(list.lead === '' ? [] : [list.lead]), ...lines].join('\n')}\n`;
    }
    const sentences = sentencesOf(body);
    if (sentences.length < MIN_PARAGRAPH_SENTENCES) {
      return `${body}\n`;
    }
    return `${paragraphsOf(dropRepeats(sentences))}\n`;
  }

  return { formatAnswer, needsFormat };
});
