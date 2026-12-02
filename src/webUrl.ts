/**
 * Pure helpers of the web tool (webTool.ts, main process): URL and query rules, the parsers of the DuckDuckGo HTML
 * results page and the Wikipedia API answer, and the text sanitiser. No I/O, no DNS, no Electron: everything here is
 * unit-tested (tests/webUrl.test.ts). The DNS check of a host and the Obscura child process live in webTool.ts.
 */
import * as net from 'net';
import { isPrivateAddress } from './providers/http';

/** Longest URL main accepts or forwards. */
export const MAX_URL_CHARS = 2048;
/** Query length range. */
export const MIN_QUERY_CHARS = 1;
export const MAX_QUERY_CHARS = 200;
/** Most results a search returns (Wikipedia + DuckDuckGo together). */
export const MAX_RESULTS = 5;
/** Most Wikipedia articles a search uses. */
export const MAX_WIKI_RESULTS = 2;
const MAX_TITLE_CHARS = 200;
const MAX_SNIPPET_CHARS = 400;
const ALLOWED_PORTS = new Set<string>(['', '80', '443', '8080', '8443']);
const BLOCKED_NAMES = new Set<string>(['localhost', 'localhost.localdomain', 'metadata', 'ip6-localhost', 'ip6-loopback', 'broadcasthost']);
const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal', '.localdomain', '.lan', '.home', '.home.arpa', '.intranet', '.corp', '.private', '.arpa', '.onion', '.test', '.invalid', '.example'];
const DUCKDUCKGO_HOSTS = new Set<string>(['duckduckgo.com', 'html.duckduckgo.com', 'www.duckduckgo.com']);
/** Wikipedia article URLs are built here, never taken from the answer. */
export const WIKIPEDIA_HOST = 'en.wikipedia.org';
export const DUCKDUCKGO_HTML_HOST = 'html.duckduckgo.com';
// C0/C1 controls (tab and line feed are handled separately), bidi overrides/isolates, zero-width and BOM characters.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f​-‏‪-‮⁠-⁩﻿]/g;

/** Why a URL was refused: syntax/scheme/port/credentials (`badUrl`) or a local/private host (`blockedHost`). */
export type UrlRefusal = 'badUrl' | 'blockedHost';

/** A URL that passed {@link checkWebUrl}: the normalised href and the host to show and resolve. */
export interface CheckedUrl {
  ok: true;
  href: string;
  host: string;
}

/** One search hit before its page is read. */
export interface ParsedResult {
  title: string;
  url: string;
  host: string;
  snippet: string;
}

/** One Wikipedia article from the API answer. */
export interface WikiArticle {
  title: string;
  url: string;
  extract: string;
}

/** Expands an IPv6 literal (no brackets, no zone) to eight 16-bit groups; dotted IPv4 tails are converted. */
function ipv6Groups(address: string): number[] {
  let text = address;
  const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (dotted) {
    const [a, b, c, d] = dotted.slice(1).map(Number);
    text = `${text.slice(0, dotted.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [left, right] = text.split('::');
  const head = left ? left.split(':') : [];
  const tail = right ? right.split(':') : [];
  const fill = right === undefined ? [] : new Array<string>(Math.max(0, 8 - head.length - tail.length)).fill('0');
  return [...head, ...fill, ...tail].map((group) => parseInt(group, 16));
}

/**
 * True for an IP literal the web tool must never reach: everything `isPrivateAddress` refuses (loopback, private,
 * link-local incl. 169.254.169.254, CGNAT, multicast, unique-local, mapped/NAT64/6to4 forms of those) plus the
 * deprecated IPv4-compatible IPv6 form (::a.b.c.d), Teredo (2001::/32, embeds an obfuscated IPv4) and the
 * documentation ranges. Not an IP literal: false.
 * @param address IPv4 or IPv6 literal, brackets and zone allowed.
 * @returns Whether the address is blocked.
 */
export function isBlockedIp(address: string): boolean {
  const ip = address.replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
  const family = net.isIP(ip);
  if (family === 0) {
    return false;
  }
  if (isPrivateAddress(ip)) {
    return true;
  }
  if (family === 4) {
    const [a, b, c] = ip.split('.').map(Number);
    // 192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24 (documentation); 255.255.255.255 is covered by a >= 224.
    return (a === 192 && b === 0 && c === 2) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113);
  }
  const g = ipv6Groups(ip);
  const compatible = g.slice(0, 6).every((group) => group === 0);
  return compatible || (g[0] === 0x2001 && g[1] === 0) || (g[0] === 0x2001 && g[1] === 0x0db8);
}

/** True when a host name (not an IP literal) can only be local: localhost, single labels, local/internal suffixes. */
function isLocalName(host: string): boolean {
  if (BLOCKED_NAMES.has(host) || BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    return true;
  }
  const labels = host.split('.');
  const tld = labels[labels.length - 1];
  // A public DNS name has at least two labels and an alphabetic (or IDN) top-level label.
  return labels.length < 2 || labels.some((label) => label === '') || !/^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/.test(tld);
}

/**
 * Validates a URL the web tool may open (before any DNS lookup): http/https only, no credentials, ports 80, 443,
 * 8080 or 8443, at most 2048 characters, a public DNS name or a public IP literal. The WHATWG parser turns decimal,
 * octal and hex IPv4 spellings into dotted form, so they are caught by the IP check; one trailing dot is removed
 * from the host before the checks. The fragment is dropped.
 * @param raw Candidate URL.
 * @returns The normalised URL and host, or the refusal code.
 */
export function checkWebUrl(raw: unknown): CheckedUrl | { ok: false; code: UrlRefusal } {
  if (typeof raw !== 'string') {
    return { ok: false, code: 'badUrl' };
  }
  const text = raw.trim();
  // eslint-disable-next-line no-control-regex
  if (text === '' || text.length > MAX_URL_CHARS || /[\s\u0000-\u001f\u007f]/.test(text)) {
    return { ok: false, code: 'badUrl' };
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, code: 'badUrl' };
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username !== '' || url.password !== '' || !ALLOWED_PORTS.has(url.port)) {
    return { ok: false, code: 'badUrl' };
  }
  let host = url.hostname.toLowerCase();
  if (host.endsWith('.') && !host.startsWith('[')) {
    host = host.slice(0, -1);
    if (host === '' || host.endsWith('.')) {
      return { ok: false, code: 'blockedHost' };
    }
    url.hostname = host;
  }
  const bare = host.replace(/^\[|\]$/g, '');
  if (net.isIP(bare) !== 0) {
    if (isBlockedIp(bare)) {
      return { ok: false, code: 'blockedHost' };
    }
  } else if (isLocalName(host)) {
    return { ok: false, code: 'blockedHost' };
  }
  url.hash = '';
  const href = url.href;
  return href.length > MAX_URL_CHARS ? { ok: false, code: 'badUrl' } : { ok: true, href, host: bare };
}

/**
 * Validates and normalises a search query: 1 to 200 characters after trimming, no control characters (line breaks
 * inside become spaces, runs of whitespace collapse).
 * @param raw Candidate query.
 * @returns The clean query, or null when it is not acceptable.
 */
export function cleanQuery(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > MAX_QUERY_CHARS * 4) {
    return null;
  }
  const query = raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  CONTROL.lastIndex = 0;
  if (query.length < MIN_QUERY_CHARS || query.length > MAX_QUERY_CHARS || CONTROL.test(query)) {
    return null;
  }
  return query;
}

/**
 * Cleans text that came from the web before it is returned: control, bidi and zero-width characters removed, tabs
 * and runs of spaces collapsed, line ends trimmed, at most one blank line in a row, capped at `max` characters
 * (cut at a word boundary when one is near, with an ellipsis).
 * @param raw Text from a page or an API.
 * @param max Largest length.
 * @returns Clean, capped text.
 */
export function sanitizeText(raw: string, max: number): string {
  const text = raw
    .replace(/\r\n?/g, '\n')
    .replace(CONTROL, '')
    .replace(/[\t  - 　]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return capText(text, max);
}

/** Cuts text to `max` characters, at a space in the last fifth when there is one, and marks the cut with an ellipsis. */
export function capText(text: string, max: number): string {
  if (text.length <= max) {
    return text;
  }
  if (max <= 1) {
    return '';
  }
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${space > max * 0.8 ? cut.slice(0, space) : cut}…`;
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = Object.freeze({
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', middot: '·', bull: '•', copy: '©', reg: '®',
});

/** Decodes the HTML entities of a text fragment (numeric and the common named ones; unknown ones stay as they are). */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (whole, name: string) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : '';
    }
    return NAMED_ENTITIES[name.toLowerCase()] ?? whole;
  });
}

/** Plain text of an HTML fragment: tags removed, entities decoded, whitespace collapsed. */
function fragmentText(html: string, max: number): string {
  return sanitizeText(decodeEntities(html.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' '), max);
}

/** The value of one attribute in an HTML start tag (double, single or unquoted), or null. */
function attribute(tag: string, name: string): string | null {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(tag);
  return match ? decodeEntities(match[1] ?? match[2] ?? match[3] ?? '') : null;
}

/**
 * The real target of a DuckDuckGo result link: the `uddg` parameter of a `//duckduckgo.com/l/?uddg=...` redirect,
 * or the link itself when it points elsewhere. Other DuckDuckGo links (ads through `/y.js`, internal pages) give null.
 * @param href The href attribute (entities already decoded).
 * @returns The target URL text (not yet validated), or null.
 */
export function decodeDuckDuckGoHref(href: string): string | null {
  let url: URL;
  try {
    url = new URL(href, `https://${DUCKDUCKGO_HTML_HOST}/html/`);
  } catch {
    return null;
  }
  if (!DUCKDUCKGO_HOSTS.has(url.hostname.toLowerCase())) {
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  }
  if (url.pathname !== '/l/' && url.pathname !== '/l') {
    return null;
  }
  const target = url.searchParams.get('uddg');
  return target && /^https?:\/\//i.test(target) ? target : null;
}

/**
 * Parses the HTML results page of html.duckduckgo.com: each `a.result__a` gives the title and link, the following
 * `.result__snippet` (before the next result) the snippet. Ads and DuckDuckGo-internal links are skipped, every
 * target must pass {@link checkWebUrl}, duplicates are dropped and at most `max` results are returned.
 * @param html The page (never forwarded anywhere).
 * @param max Most results.
 * @returns Clean results in page order.
 */
export function parseDuckDuckGo(html: string, max: number = MAX_RESULTS): ParsedResult[] {
  const anchors = /<a\b[^>]*\bclass\s*=\s*["'][^"']*\bresult__a\b[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi;
  const found: Array<{ tag: string; inner: string; start: number; end: number }> = [];
  for (let match = anchors.exec(html); match; match = anchors.exec(html)) {
    const tagEnd = match[0].indexOf('>') + 1;
    found.push({ tag: match[0].slice(0, tagEnd), inner: match[1], start: match.index, end: match.index + match[0].length });
  }
  // Result containers (`<div class="result ...">`); an ad's container carries `result--ad`.
  const containers: Array<{ start: number; ad: boolean }> = [];
  const containerTag = /<div\b[^>]*\bclass\s*=\s*["']([^"']*\bresult\b[^"']*)["'][^>]*>/gi;
  for (let match = containerTag.exec(html); match; match = containerTag.exec(html)) {
    containers.push({ start: match.index, ad: /\bresult--ad\b/i.test(match[1]) });
  }
  const results: ParsedResult[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < found.length && results.length < max; index += 1) {
    const anchor = found[index];
    const container = containers.filter((item) => item.start < anchor.start).pop();
    if (container && container.ad) {
      continue;
    }
    const href = attribute(anchor.tag, 'href');
    const target = href === null ? null : decodeDuckDuckGoHref(href);
    const checked = target === null ? null : checkWebUrl(target);
    if (!checked || !checked.ok || seen.has(checked.href)) {
      continue;
    }
    const after = html.slice(anchor.end, index + 1 < found.length ? found[index + 1].start : html.length);
    const snippet = /<(?:a|div|td|span)\b[^>]*\bclass\s*=\s*["'][^"']*\bresult__snippet\b[^"']*["'][^>]*>([\s\S]*?)<\/(?:a|div|td|span)>/i.exec(after);
    const title = fragmentText(anchor.inner, MAX_TITLE_CHARS) || checked.host;
    seen.add(checked.href);
    results.push({ title, url: checked.href, host: checked.host, snippet: snippet ? fragmentText(snippet[1], MAX_SNIPPET_CHARS) : '' });
  }
  return results;
}

/** The Wikipedia API request of a search (query with generator=search and plain-text intro extracts). */
export function wikipediaApiUrl(query: string, limit: number = MAX_WIKI_RESULTS): string {
  const params = new URLSearchParams({
    action: 'query',
    format: 'json',
    formatversion: '2',
    generator: 'search',
    gsrsearch: query,
    gsrlimit: String(limit),
    gsrnamespace: '0',
    prop: 'extracts',
    exintro: '1',
    explaintext: '1',
    exlimit: String(limit),
    redirects: '1',
  });
  return `https://${WIKIPEDIA_HOST}/w/api.php?${params.toString()}`;
}

/** The DuckDuckGo HTML search page of a query. */
export function duckDuckGoUrl(query: string): string {
  return `https://${DUCKDUCKGO_HTML_HOST}/html/?${new URLSearchParams({ q: query }).toString()}`;
}

/** The article URL of a Wikipedia title (built here; nothing from the answer is used as a URL). */
export function wikipediaArticleUrl(title: string): string {
  return `https://${WIKIPEDIA_HOST}/wiki/${encodeURIComponent(title.replace(/ /g, '_')).replace(/%2F/gi, '/')}`;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Parses the Wikipedia API answer of {@link wikipediaApiUrl} strictly: `query.pages` must be an array of objects with
 * a string `title` and `extract` (formatversion 2); anything else is skipped. Pages are ordered by the search rank
 * (`index`), the article URL is built from the title, the extract is sanitised and capped.
 * @param json The raw answer text.
 * @param maxChars Cap of each extract.
 * @param max Most articles.
 * @returns Articles with a non-empty extract (empty on any malformed answer).
 */
export function parseWikipedia(json: string, maxChars: number, max: number = MAX_WIKI_RESULTS): WikiArticle[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return [];
  }
  const query = isRecord(parsed) ? parsed.query : undefined;
  const pages = isRecord(query) && Array.isArray(query.pages) ? (query.pages as unknown[]) : [];
  const usable = pages
    .filter((page): page is Record<string, unknown> => isRecord(page) && typeof page.title === 'string' && typeof page.extract === 'string')
    .map((page) => ({
      rank: typeof page.index === 'number' && Number.isFinite(page.index) ? page.index : Number.MAX_SAFE_INTEGER,
      title: sanitizeText(String(page.title), MAX_TITLE_CHARS),
      extract: sanitizeText(String(page.extract), maxChars),
    }))
    .filter((page) => page.title !== '' && page.extract !== '')
    .sort((a, b) => a.rank - b.rank);
  return usable.slice(0, max).map(({ title, extract }) => ({ title, url: wikipediaArticleUrl(title), extract }));
}

// ---------- SearXNG (optional, user-configured) ----------

/** Longest SearXNG base URL. */
export const MAX_SEARXNG_URL_CHARS = 200;
/** Most results taken from a SearXNG answer. */
export const MAX_SEARXNG_RESULTS = 10;

/**
 * True for a host a configured SearXNG base must never point at even though private/LAN/loopback hosts are allowed
 * there: link-local (incl. the cloud metadata address 169.254.169.254 and fe80::/10), unspecified, multicast,
 * broadcast and the metadata names.
 */
function isForbiddenBaseHost(host: string): boolean {
  const bare = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (bare === 'metadata' || bare === 'metadata.google.internal' || bare.endsWith('.metadata.google.internal')) {
    return true;
  }
  const family = net.isIP(bare);
  if (family === 4) {
    const [a, b] = bare.split('.').map(Number);
    return a === 0 || (a === 169 && b === 254) || a >= 224;
  }
  if (family === 6) {
    const g = ipv6Groups(bare.split('%')[0]);
    const mappedV4 = g.slice(0, 5).every((group) => group === 0) && g[5] === 0xffff;
    if (mappedV4) {
      const a = g[6] >> 8;
      const b = g[6] & 255;
      return a === 0 || (a === 169 && b === 254) || a >= 224;
    }
    return g.every((group) => group === 0) || (g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xff00) === 0xff00;
  }
  return false;
}

/**
 * Validates and normalises the `web.searxngUrl` setting. '' (not configured) is valid. Otherwise: an http(s) URL of at
 * most 200 characters, no credentials, no query, no fragment, not link-local/metadata/multicast; the path gets a
 * trailing slash. Private, LAN and loopback hosts and any port are allowed here (self-hosted instances), and ONLY
 * here: result URLs from its answer still go through {@link checkWebUrl}.
 * @param raw Candidate value.
 * @returns The normalised base ('' when empty), or null when invalid.
 */
export function normalizeSearxngBase(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const text = raw.trim();
  if (text === '') {
    return '';
  }
  // eslint-disable-next-line no-control-regex
  if (text.length > MAX_SEARXNG_URL_CHARS || /[\s\u0000-\u001f\u007f]/.test(text)) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '' || text.includes('?') || text.includes('#')) {
    return null;
  }
  if (url.hostname === '' || isForbiddenBaseHost(url.hostname)) {
    return null;
  }
  if (!url.pathname.endsWith('/')) {
    url.pathname = `${url.pathname}/`;
  }
  return url.href.length <= MAX_SEARXNG_URL_CHARS ? url.href : null;
}

/** The fixed SearXNG request: GET `<base>search?q=<query>&format=json&language=en`. */
export function searxngSearchUrl(base: string, query: string): string {
  const url = new URL('search', base);
  url.search = new URLSearchParams({ q: query, format: 'json', language: 'en' }).toString();
  return url.href;
}

/**
 * Parses a SearXNG JSON answer strictly: `results` must be an array; each entry needs a string `url` that passes the
 * public-only {@link checkWebUrl} and a string `title`; `content` is optional. Titles and snippets are sanitised and
 * capped, duplicates dropped, at most `max` results.
 * @param json The raw answer.
 * @param max Most results.
 * @returns Results in answer order (empty on any malformed answer).
 */
export function parseSearxng(json: string, max: number = MAX_SEARXNG_RESULTS): ParsedResult[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return [];
  }
  const list = isRecord(parsed) && Array.isArray(parsed.results) ? (parsed.results as unknown[]) : [];
  const results: ParsedResult[] = [];
  const seen = new Set<string>();
  for (const entry of list.slice(0, 200)) {
    if (results.length >= Math.min(max, MAX_SEARXNG_RESULTS)) {
      break;
    }
    if (!isRecord(entry) || typeof entry.url !== 'string' || typeof entry.title !== 'string' || entry.url.length > MAX_URL_CHARS) {
      continue;
    }
    const checked = checkWebUrl(entry.url);
    if (!checked.ok || seen.has(checked.href)) {
      continue;
    }
    seen.add(checked.href);
    const title = sanitizeText(entry.title.slice(0, MAX_TITLE_CHARS * 4).replace(/\s+/g, ' '), MAX_TITLE_CHARS) || checked.host;
    const snippet = typeof entry.content === 'string' ? sanitizeText(entry.content.slice(0, MAX_SNIPPET_CHARS * 4).replace(/\s+/g, ' '), MAX_SNIPPET_CHARS) : '';
    results.push({ title, url: checked.href, host: checked.host, snippet });
  }
  return results;
}

/** True when a DuckDuckGo HTML answer is its bot challenge ("anomaly") page instead of results. */
export function isDuckDuckGoChallenge(html: string): boolean {
  return /anomaly-modal|challenge-form|bots use duckduckgo too|unusual traffic|please complete the following challenge/i.test(html.slice(0, 500000));
}

// ---------- Transport fallback ----------

/** How a request is carried out: a plain bounded HTTP GET in main, or the bundled headless browser. */
export type Transport = 'plain' | 'obscura';

/**
 * Outcome of one attempt: `ok` usable, `thin` got an answer but it is (nearly) empty / a JavaScript shell / a bot
 * challenge, `failed` a network, status, type or size problem, `refused` a rule refused it (never retried).
 */
export interface TransportOutcome {
  transport: Transport;
  result: 'ok' | 'thin' | 'failed' | 'refused';
}

/**
 * The next transport to try. Always `plain` first; `obscura` only once, only when it is available, and only after a
 * `thin` plain answer (or after a `failed` one when `retryFailed` is set, used for the search endpoints).
 * @param tried Attempts so far, oldest first.
 * @param options Whether Obscura is verified and whether failures are retried with it.
 * @returns The next transport, or null when done.
 */
export function nextTransport(tried: readonly TransportOutcome[], options: { obscuraAvailable: boolean; retryFailed: boolean }): Transport | null {
  if (tried.length === 0) {
    return 'plain';
  }
  const last = tried[tried.length - 1];
  if (last.result === 'ok' || last.result === 'refused' || tried.some((attempt) => attempt.transport === 'obscura') || !options.obscuraAvailable) {
    return null;
  }
  return last.result === 'thin' || (last.result === 'failed' && options.retryFailed) ? 'obscura' : null;
}

/** Fixed error codes of a failed Obscura run, chosen from its exit code and stderr (which is never shown). */
export function classifyFailure(exitCode: number | null, stderr: string): 'blockedHost' | 'timeout' | 'tooLarge' | 'failed' {
  if (/SSRF blocked|private\/internal|localhost domain|forbidden address|not allowed/i.test(stderr)) {
    return 'blockedHost';
  }
  if (exitCode === 124 || /timed out|hard timeout/i.test(stderr)) {
    return 'timeout';
  }
  if (/too large|exceeds|size limit/i.test(stderr)) {
    return 'tooLarge';
  }
  return 'failed';
}
