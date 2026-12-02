/* Tests of chatStore.ts (saved Bob conversations): validation, limits, web cards, ids and the store round trip. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createChatStore, sanitizeInput, titleFor, MAX_SESSIONS, MAX_ENTRIES, MAX_HISTORY_ITEMS, WEB_CARD_TITLE } from '../chatStore';
import type { ChatFileStore } from '../chatStore';

const entry = (role: 'user' | 'assistant', text: string, extra: Partial<CpChatEntry> = {}): CpChatEntry => ({ role, at: 1000, text, clicked: [], ...extra });

/** In-memory stand-in for userStore. */
function fakeFiles(): ChatFileStore & { data: Map<string, Record<string, unknown>> } {
  const data = new Map<string, Record<string, unknown>>();
  return {
    data,
    async readJson(name) {
      const found = data.get(name);
      return found ? { data: JSON.parse(JSON.stringify(found)) as Record<string, unknown>, integrity: 'ok' } : { data: null, integrity: 'none' };
    },
    async writeJson(name, value) {
      data.set(name, JSON.parse(JSON.stringify(value)) as Record<string, unknown>);
    },
    async listNames() {
      return [...data.keys()].map((name) => name.replace('chats/', ''));
    },
    async remove(name) {
      data.delete(name);
    },
  };
}

test('titleFor uses the given name, else the first question', () => {
  assert.equal(titleFor('  My   chat ', []), 'My chat');
  assert.equal(titleFor('', [entry('assistant', 'hi'), entry('user', 'What is\n a hash?')]), 'What is a hash?');
  assert.equal(titleFor(undefined, []), 'New chat');
  assert.equal(titleFor('x'.repeat(200), []).length, 80);
});

test('sanitizeInput refuses malformed content and bad ids', () => {
  assert.equal(sanitizeInput(null), null);
  assert.equal(sanitizeInput({ title: 't', log: 'x', history: [] }), null);
  assert.equal(sanitizeInput({ id: '../evil', title: 't', log: [], history: [] }), null);
  assert.equal(sanitizeInput({ title: 't', log: [{ role: 'system', at: 1, text: 'x', clicked: [] }], history: [] }), null);
  assert.equal(sanitizeInput({ title: 't', log: [], history: [{ role: 'user', content: 5 }] }), null);
  assert.equal(sanitizeInput({ title: 't', log: new Array(MAX_ENTRIES + 1).fill(entry('user', 'a')), history: [] }), null);
});

test('sanitizeInput drops web-source cards and keeps only the newest history items', () => {
  const history = Array.from({ length: MAX_HISTORY_ITEMS + 10 }, (_, index) => ({ role: 'user' as const, content: `q${index}` }));
  const clean = sanitizeInput({ title: 't', log: [entry('user', 'q'), entry('assistant', 'secret page text', { title: WEB_CARD_TITLE })], history });
  assert.ok(clean);
  assert.equal(clean.log.length, 1);
  assert.equal(clean.history.length, MAX_HISTORY_ITEMS);
  assert.equal(clean.history[clean.history.length - 1].content, `q${MAX_HISTORY_ITEMS + 9}`);
});

test('save creates an id, update keeps createdAt, list is newest first, load round-trips', async () => {
  let clock = 100;
  const store = createChatStore(fakeFiles(), () => clock);
  const first = await store.save({ title: 'One', log: [entry('user', 'a')], history: [{ role: 'user', content: 'a' }] });
  assert.ok(first.ok);
  assert.match(first.id, /^[a-f0-9]{16}$/);
  clock = 200;
  const second = await store.save({ title: 'Two', log: [entry('user', 'b')], history: [] });
  assert.ok(second.ok);
  clock = 300;
  const again = await store.save({ id: first.id, title: 'One v2', createdAt: 5, log: [entry('user', 'a'), entry('assistant', 'b')], history: [] });
  assert.ok(again.ok);
  const loaded = await store.load(first.id);
  assert.ok(loaded);
  assert.equal(loaded.createdAt, 100);
  assert.equal(loaded.updatedAt, 300);
  assert.equal(loaded.title, 'One v2');
  assert.equal(loaded.log.length, 2);
  const rows = await store.list();
  assert.deepEqual(rows.map((row) => row.title), ['One v2', 'Two']);
});

test('load and remove refuse anything that is not a generated id', async () => {
  const files = fakeFiles();
  const store = createChatStore(files);
  assert.equal(await store.load('../../settings'), null);
  assert.equal(await store.remove('../x'), false);
  assert.equal(await store.load(42), null);
});

test('a file with a failed signature or a foreign id is not loaded', async () => {
  const files = fakeFiles();
  const store = createChatStore(files);
  const saved = await store.save({ title: 't', log: [], history: [] });
  assert.ok(saved.ok);
  const stored = files.data.get(`chats/${saved.id}.json`);
  assert.ok(stored);
  stored.id = '0123456789abcdef';
  assert.equal(await store.load(saved.id), null);
});

test('save is refused beyond the limit for new chats, and remove frees a slot', async () => {
  const files = fakeFiles();
  for (let index = 0; index < MAX_SESSIONS; index += 1) {
    files.data.set(`chats/${index.toString(16).padStart(16, '0')}.json`, {});
  }
  const store = createChatStore(files);
  assert.deepEqual(await store.save({ title: 't', log: [], history: [] }), { ok: false, code: 'limit' });
  assert.equal(await store.remove('0000000000000000'), true);
  assert.equal((await store.save({ title: 't', log: [], history: [] })).ok, true);
});
