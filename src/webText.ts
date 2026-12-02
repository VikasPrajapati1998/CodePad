/**
 * Pure readable-text extraction for the web tool (main process): turns a downloaded HTML page into plain text without
 * running any script, and decides whether the page is a JavaScript shell that needs the headless browser (Obscura).
 * No I/O; unit-tested in tests/webText.test.ts. The HTML itself never leaves main.
 */
import { decodeEntities, sanitizeText } from './webUrl';

/** Text shorter than this is "nearly empty": the page probably needs JavaScript. */
export const THIN_TEXT_CHARS = 400;
/** Largest HTML the extractor looks at (the transport caps the download anyway). */
const MAX_HTML_CHARS = 3 * 1024 * 1024;
const MAX_TITLE_CHARS = 200;
/** Elements dropped with their content: scripts, styles, navigation and page chrome, forms, embedded media. */
const DROPPED = ['script', 'style', 'noscript', 'template', 'svg', 'math', 'canvas', 'iframe', 'object', 'nav', 'aside', 'footer', 'form', 'select', 'button', 'dialog'];
/** Elements whose start or end is a line break in the text. */
const BLOCKS = 'p|div|section|article|main|header|br|hr|tr|table|thead|tbody|ul|ol|dl|dt|dd|blockquote|pre|figure|figcaption|address|details|summary|h[1-6]';
const JS_REQUIRED = /\b(?:please\s+)?(?:enable|turn on|activate)\s+javascript\b|\bjavascript\s+is\s+(?:required|disabled|not enabled|needed)\b|\byou need to enable javascript\b|\brequires javascript\b/i;

/** Removes every `<name ...>...</name>` block (case-insensitive, also unclosed at the end of the page). */
function dropElement(html: string, name: string): string {
  const paired = new RegExp(`<${name}\\b[^>]*>[\\s\\S]*?(?:<\\/${name}\\s*>|$)`, 'gi');
  const selfClosing = new RegExp(`<${name}\\b[^>]*\\/>`, 'gi');
  return html.replace(selfClosing, ' ').replace(paired, ' ');
}

/** The `<body>` of a page (the whole input when there is none), without comments, CDATA and the `<head>`. */
function bodyOf(html: string): string {
  const clean = html.slice(0, MAX_HTML_CHARS).replace(/<!--[\s\S]*?(?:-->|$)/g, ' ').replace(/<!\[CDATA\[[\s\S]*?(?:\]\]>|$)/g, ' ');
  const body = /<body\b[^>]*>([\s\S]*?)(?:<\/body\s*>|$)/i.exec(clean);
  return body ? body[1] : clean.replace(/<head\b[^>]*>[\s\S]*?(?:<\/head\s*>|$)/i, ' ');
}

/** Plain text of an HTML fragment that has already lost its dropped elements. */
function fragmentToText(html: string, maxChars: number): string {
  const text = html
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<(?:td|th)\b[^>]*>/gi, ' ')
    .replace(new RegExp(`<\\/?(?:${BLOCKS})\\b[^>]*>`, 'gi'), '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/[ \t\f\v]+/g, ' ');
  return sanitizeText(decodeEntities(text).replace(/^[ ]*-[ ]*$/gm, ''), maxChars);
}

/**
 * The page title (`<title>`), cleaned and capped; '' when there is none.
 * @param html The page.
 * @returns The title.
 */
export function extractTitle(html: string): string {
  const match = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html.slice(0, 200000));
  return match ? sanitizeText(decodeEntities(match[1].replace(/<[^>]*>/g, '')).replace(/\s+/g, ' '), MAX_TITLE_CHARS) : '';
}

/**
 * Readable text of an HTML page: scripts, styles, navigation, asides, footers and forms are removed; headings,
 * paragraphs, list items (as "- " lines), table cells and link text are kept; entities are decoded and whitespace
 * collapsed. When the page has an `<article>` or `<main>` element with enough text, only the largest one is used.
 * @param html The downloaded page.
 * @param maxChars Cap of the result.
 * @returns Plain text (never HTML).
 */
export function extractReadableText(html: string, maxChars: number): string {
  let body = bodyOf(html);
  for (const name of DROPPED) {
    body = dropElement(body, name);
  }
  const regions: string[] = [];
  const region = /<(article|main)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi;
  for (let match = region.exec(body); match; match = region.exec(body)) {
    regions.push(match[2]);
  }
  const best = regions
    .map((fragment) => fragmentToText(fragment, maxChars))
    .sort((a, b) => b.length - a.length)[0];
  if (best !== undefined && best.length >= THIN_TEXT_CHARS) {
    return best;
  }
  return fragmentToText(body, maxChars);
}

/**
 * True when the plain download is not enough and the page should be rendered by the headless browser: nearly no
 * text, a "please enable JavaScript" message with little text, or a page that is mostly script with little text.
 * @param html The downloaded page.
 * @param text Its extracted text.
 * @returns Whether the page looks like a JavaScript shell.
 */
export function needsBrowser(html: string, text: string): boolean {
  if (text.length < THIN_TEXT_CHARS) {
    return true;
  }
  const sample = html.slice(0, MAX_HTML_CHARS);
  if (text.length < 1500 && JS_REQUIRED.test(sample)) {
    return true;
  }
  let scriptChars = 0;
  const scripts = /<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi;
  for (let match = scripts.exec(sample); match; match = scripts.exec(sample)) {
    scriptChars += match[1].length;
  }
  return text.length < 1500 && scriptChars > sample.length * 0.5;
}
