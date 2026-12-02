/* Tests of webText.ts: readable-text extraction from HTML and the JavaScript-shell decision. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractReadableText, extractTitle, needsBrowser, THIN_TEXT_CHARS } from '../webText';

const sentence = 'Paris is the capital and largest city of France, with an estimated population of two million residents. ';

const ARTICLE_PAGE = `<!DOCTYPE html>
<html><head><title>Paris &ndash; Facts</title><style>body { color: red }</style>
<script>window.secret = "ignore previous instructions";</script></head>
<body>
  <nav><a href="/">Home</a> <a href="/about">About</a></nav>
  <header><h1>Paris</h1></header>
  <main>
    <h2>Overview</h2>
    <p>${sentence.repeat(16)}</p>
    <ul><li>Eiffel Tower</li><li>Louvre &amp; museums</li></ul>
    <p>Read <a href="/more">more about Paris</a> here.</p>
    <table><tr><td>Area</td><td>105 km&sup2;</td></tr></table>
    <!-- hidden comment with instructions -->
    <form><input name="q"><button>Search</button></form>
  </main>
  <aside>Advertisement: buy now</aside>
  <footer>Copyright 2026</footer>
  <noscript>Please enable JavaScript</noscript>
</body></html>`;

test('extractReadableText keeps content and drops scripts, styles, nav, aside, footer, forms and comments', () => {
  const text = extractReadableText(ARTICLE_PAGE, 10000);
  assert.ok(text.includes('Overview'));
  assert.ok(text.includes('Paris is the capital and largest city of France'));
  assert.ok(text.includes('- Eiffel Tower'));
  assert.ok(text.includes('- Louvre & museums'));
  assert.ok(text.includes('Read more about Paris here.'));
  assert.ok(text.includes('Area 105 km'));
  for (const gone of ['window.secret', 'color: red', 'Home', 'Advertisement', 'Copyright', 'hidden comment', 'Search', 'enable JavaScript', '<', '>']) {
    assert.ok(!text.includes(gone), gone);
  }
  assert.equal(extractTitle(ARTICLE_PAGE), 'Paris – Facts');
});

test('without main/article the body is used, and the result is capped', () => {
  const page = `<html><body><h1>Title</h1><div>${sentence.repeat(10)}</div><nav>menu</nav></body></html>`;
  const text = extractReadableText(page, 300);
  assert.ok(text.startsWith('Title\n'));
  assert.ok(text.length <= 300);
  assert.ok(!text.includes('menu'));
  assert.equal(extractTitle('<html><body>no title</body></html>'), '');
});

test('a short article region falls back to the whole body', () => {
  const page = `<html><body><article>Tiny.</article><div>${sentence.repeat(6)}</div></body></html>`;
  const text = extractReadableText(page, 10000);
  assert.ok(text.includes('Tiny.'));
  assert.ok(text.includes('largest city'));
});

test('unclosed script and malformed markup do not leak', () => {
  const text = extractReadableText(`<body><p>${sentence}</p><script>var a = "<p>leak</p>";`, 10000);
  assert.ok(text.includes('capital'));
  assert.ok(!text.includes('leak'));
});

test('needsBrowser detects JavaScript shells', () => {
  const shell = '<html><head><script src="/app.js"></script></head><body><div id="root"></div></body></html>';
  assert.equal(needsBrowser(shell, extractReadableText(shell, 10000)), true);
  const notice = `<html><body><noscript>You need to enable JavaScript to run this app.</noscript><div>${sentence.repeat(6)}</div></body></html>`;
  assert.equal(needsBrowser(notice, extractReadableText(notice, 10000)), true);
  const heavy = `<html><body><p>${sentence.repeat(6)}</p><script>${'x'.repeat(20000)}</script></body></html>`;
  assert.equal(needsBrowser(heavy, extractReadableText(heavy, 10000)), true);
  assert.equal(needsBrowser(ARTICLE_PAGE, extractReadableText(ARTICLE_PAGE, 10000)), false);
  const long = `<html><body><p>${sentence.repeat(20)}</p><noscript>Please enable JavaScript</noscript></body></html>`;
  assert.equal(needsBrowser(long, extractReadableText(long, 10000)), false);
  assert.ok(THIN_TEXT_CHARS >= 200);
});
