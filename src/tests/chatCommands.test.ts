/* Tests of shared/chatCommands.ts (slash commands and '@' references of the AI chat input). */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const chatCommands: CodePadChatCommandsApi = require('../shared/chatCommands');
const { parse, refsOf, tokenAt, find, formatRef } = chatCommands;
const names = (parsed: CodePadSlashParse): string[] => parsed.refs.map((ref) => ref.name);

test('a copy with one reference', () => {
  const parsed = parse('/copy @a.txt');
  assert.equal(parsed.slash, true);
  assert.equal(parsed.command, 'copy');
  assert.deepEqual(names(parsed), ['a.txt']);
  assert.equal(parsed.error, null);
  assert.equal(parsed.rest, '');
});

test('commands are case-insensitive', () => {
  assert.equal(parse('/COPY @a.txt').command, 'copy');
  assert.equal(parse('/Paste @b.txt').command, 'paste');
  assert.equal(find('MERGE')?.name, 'merge');
});

test('quoted references keep their spaces', () => {
  const parsed = parse('/append @"my file.txt" @"other notes.md"');
  assert.deepEqual(names(parsed), ['my file.txt', 'other notes.md']);
  assert.equal(parsed.error, null);
});

test('an unclosed quote is an error', () => {
  assert.match(parse('/copy @"my file.txt').error ?? '', /closing quote/);
});

test('an unknown command is not a command but still a slash word', () => {
  const parsed = parse('/frobnicate @a.txt');
  assert.equal(parsed.slash, true);
  assert.equal(parsed.command, null);
  assert.equal(parsed.word, 'frobnicate');
  assert.equal(parsed.error, null);
});

test('paths such as /usr/bin are not slash commands', () => {
  const parsed = parse('/usr/bin is where it lives');
  assert.equal(parsed.slash, false);
  assert.equal(parsed.command, null);
  assert.equal(parse('what is in /etc/hosts?').slash, false);
});

test('too many references are refused', () => {
  const refs = Array.from({ length: 11 }, (_, index) => `@f${index}.txt`).join(' ');
  assert.match(parse(`/merge ${refs}`).error ?? '', /at most 10/);
  assert.match(refsOf(`compare ${refs}`).error ?? '', /at most 10/);
});

test('reference counts follow the command', () => {
  assert.match(parse('/move @a.txt').error ?? '', /takes 2 file references/);
  assert.match(parse('/merge @a.txt').error ?? '', /\/merge takes 2 to 10/);
  assert.match(parse('/help @a.txt').error ?? '', /no file reference/);
  assert.equal(parse('/copy').error, null);
});

test('line ranges', () => {
  assert.deepEqual(parse('/copy @a.txt lines 3-10').flags.lines, { from: 3, to: 10 });
  assert.deepEqual(parse('/copy @a.txt line 4').flags.lines, { from: 4, to: 4 });
  assert.deepEqual(parse('/copy @a.txt lines 3 to 10 @b.txt').flags.lines, { from: 3, to: 10 });
  assert.deepEqual(names(parse('/copy @a.txt lines 3 to 10 @b.txt')), ['a.txt', 'b.txt']);
  assert.match(parse('/copy @a.txt lines 10-3').error ?? '', /not a valid line range/);
  assert.match(parse('/copy @a.txt lines 0-3').error ?? '', /not a valid line range/);
  assert.equal(parse('/copy @a.txt lines 3-10').rest, '');
});

test('the selection word and the aliases', () => {
  assert.equal(parse('/copy @a.txt selection').flags.selection, true);
  const aliases = parse('/summarize @ @selection @file');
  assert.deepEqual(aliases.refs.map((ref) => ref.kind), ['selection', 'selection', 'current']);
  assert.match(parse('/copy selection lines 1-2').error ?? '', /not both/);
});

test('@new is not a file', () => {
  assert.match(parse('/paste @new').error ?? '', /@new is not a file/);
  assert.equal(parse('/paste new @copy.txt').flags.newName?.name, 'copy.txt');
  assert.deepEqual(names(parse('/paste new @copy.txt')), []);
  assert.equal(parse('/new @"new"').refs[0].name, 'new');
});

test('new with text, new from a file', () => {
  const withText = parse('/new @todo.txt Buy milk\nand bread');
  assert.deepEqual(names(withText), ['todo.txt']);
  assert.equal(withText.rest, 'Buy milk\nand bread');
  const from = parse('/new @summary.txt from @Trip.txt');
  assert.deepEqual(names(from), ['summary.txt']);
  assert.equal(from.flags.from?.name, 'Trip.txt');
  assert.match(parse('/new @a.txt hello from @b.txt').error ?? '', /not both/);
});

test('merge into a name', () => {
  const parsed = parse('/merge @a @b @c into @all.txt');
  assert.deepEqual(names(parsed), ['a', 'b', 'c']);
  assert.equal(parsed.flags.into?.name, 'all.txt');
});

test('connector words and the free text', () => {
  assert.deepEqual(names(parse('/copy @a.txt to @b.txt')), ['a.txt', 'b.txt']);
  assert.equal(parse('/copy @a.txt to @b.txt').rest, '');
  const rewrite = parse('/rewrite @letter.txt in a friendly tone');
  assert.deepEqual(names(rewrite), ['letter.txt']);
  assert.equal(rewrite.rest, 'in a friendly tone');
  assert.equal(parse('/explain @a.py what does   the loop do?').rest, 'what does   the loop do?');
});

test('folder references and trailing punctuation', () => {
  const parsed = parse('/move @notes.txt @archive/');
  assert.equal(parsed.refs[1].name, 'archive');
  assert.equal(parsed.refs[1].folder, true);
  assert.deepEqual(refsOf('compare @a.txt, @b.txt.').refs.map((ref) => ref.name), ['a.txt', 'b.txt']);
});

test('reference offsets point at the typed token', () => {
  const text = '/copy @a.txt @"b c.txt"';
  const [first, second] = parse(text).refs;
  assert.equal(text.slice(first.start, first.end), '@a.txt');
  assert.equal(text.slice(second.start, second.end), '@"b c.txt"');
});

test('e-mail addresses are not references', () => {
  assert.deepEqual(refsOf('write to me@example.com about @plan.md').refs.map((ref) => ref.name), ['plan.md']);
});

test('tokenAt finds the command and the reference at the caret', () => {
  assert.deepEqual(tokenAt('/co', 3), { kind: 'command', start: 0, end: 3, query: 'co' });
  assert.equal(tokenAt('hello /co', 9), null);
  assert.deepEqual(tokenAt('/copy @no', 9), { kind: 'ref', start: 6, end: 9, query: 'no' });
  assert.deepEqual(tokenAt('see @"my fi', 11), { kind: 'ref', start: 4, end: 11, query: 'my fi' });
  assert.deepEqual(tokenAt('@', 1), { kind: 'ref', start: 0, end: 1, query: '' });
  assert.equal(tokenAt('me@exa', 6), null);
});

test('formatRef quotes names that need it', () => {
  assert.equal(formatRef('a.txt'), '@a.txt');
  assert.equal(formatRef('my file.txt'), '@"my file.txt"');
  assert.equal(formatRef('new'), '@"new"');
  assert.equal(formatRef('docs/a.txt'), '@docs/a.txt');
});

test('create: file, folder, guess and the mkdir alias', () => {
  const file = parse('/create file @notes.txt Hello there');
  assert.equal(file.command, 'create');
  assert.equal(file.flags.createKind, 'file');
  assert.deepEqual(names(file), ['notes.txt']);
  assert.equal(file.rest, 'Hello there');
  const folder = parse('/create folder @a/b');
  assert.equal(folder.flags.createKind, 'folder');
  assert.deepEqual(names(folder), ['a/b']);
  assert.equal(folder.refs[0].folder, false);
  const guessed = parse('/create @drafts/');
  assert.equal(guessed.flags.createKind, null);
  assert.equal(guessed.refs[0].folder, true);
  assert.equal(guessed.refs[0].name, 'drafts');
  const mkdir = parse('/MKDIR @"new stuff"');
  assert.equal(mkdir.command, 'create');
  assert.equal(mkdir.word, 'mkdir');
  assert.equal(mkdir.flags.createKind, 'folder');
  assert.deepEqual(names(mkdir), ['new stuff']);
  assert.match(parse('/create file').error ?? '', /\/create takes 1 file reference\b/);
  assert.match(parse('/create @a @b').error ?? '', /\/create takes 1/);
});

test('delete takes 1 to 10 references, files and folders', () => {
  const parsed = parse('/delete @old.txt @drafts/ @"my file.txt"');
  assert.equal(parsed.command, 'delete');
  assert.deepEqual(names(parsed), ['old.txt', 'drafts', 'my file.txt']);
  assert.equal(parsed.refs[1].folder, true);
  assert.match(parse('/delete').error ?? '', /\/delete takes 1 to 10/);
  assert.match(parse(`/delete ${Array.from({ length: 11 }, (_, index) => `@f${index}`).join(' ')}`).error ?? '', /at most 10/);
});

test('rename and duplicate take the new name as text or a second reference', () => {
  const rename = parse('/rename @notes.txt ideas.txt');
  assert.equal(rename.command, 'rename');
  assert.deepEqual(names(rename), ['notes.txt']);
  assert.equal(rename.rest, 'ideas.txt');
  assert.deepEqual(names(parse('/rename @drafts/ @"old drafts"')), ['drafts', 'old drafts']);
  assert.match(parse('/rename').error ?? '', /\/rename takes 1 to 2/);
  const copy = parse('/cp @notes.txt backup.txt');
  assert.equal(copy.command, 'duplicate');
  assert.equal(copy.word, 'cp');
  assert.equal(copy.rest, 'backup.txt');
  assert.equal(parse('/duplicate @notes.txt').error, null);
});

test('list, open, close, save and empty', () => {
  assert.equal(parse('/ls').command, 'list');
  assert.equal(parse('/list @docs/').refs[0].folder, true);
  assert.match(parse('/list @a @b').error ?? '', /\/list takes 0 to 1/);
  assert.equal(parse('/open @notes.txt').command, 'open');
  assert.match(parse('/open').error ?? '', /\/open takes 1 file reference\b/);
  assert.equal(parse('/close').error, null);
  assert.equal(parse('/Save @notes.txt').command, 'save');
  assert.equal(parse('/empty').error, null);
  assert.equal(parse('/empty @file').refs[0].kind, 'current');
  assert.match(parse('/empty @a @b').error ?? '', /\/empty takes 0 to 1/);
});

test('every command and alias has help text, a group and examples', () => {
  const specs = chatCommands.commands();
  assert.equal(new Set(specs.map((spec) => spec.name)).size, specs.length);
  specs.forEach((spec) => {
    assert.ok(spec.usage.startsWith(`/${spec.name}`), spec.name);
    assert.ok(spec.examples.length > 0, spec.name);
    assert.ok(['Content', 'Files and folders', 'AI', 'Web', 'Chat'].includes(spec.group), spec.name);
    spec.examples.forEach((example) => assert.equal(parse(example).error, null, example));
  });
  assert.equal(find('mkdir')?.name, 'create');
  assert.equal(find('LS')?.name, 'list');
  assert.equal(find('google')?.name, 'search');
});

test('web commands: /web, /search (alias /google) and /read keep their free text', () => {
  const web = parse('/web what is the weather in Pune today');
  assert.equal(web.command, 'web');
  assert.equal(web.rest, 'what is the weather in Pune today');
  assert.equal(web.error, null);
  assert.equal(parse('/WEB on').rest, 'on');
  const search = parse('/google best cafes in Pune');
  assert.equal(search.command, 'search');
  assert.equal(search.word, 'google');
  assert.equal(search.rest, 'best cafes in Pune');
  assert.equal(parse('/web https://example.com/a what does it say').rest, 'https://example.com/a what does it say');
  const read = parse('/read @2');
  assert.equal(read.command, 'read');
  assert.equal(read.refs[0].name, '2');
  assert.equal(parse('/read https://example.com').rest, 'https://example.com');
  assert.match(parse('/web @a.txt').error ?? '', /\/web takes no file references/);
});
