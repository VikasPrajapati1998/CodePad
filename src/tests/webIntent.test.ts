/* Tests of shared/webIntent.ts (deterministic detection of a chat message that needs the web). */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const webIntent: CodePadWebIntentApi = require('../shared/webIntent');
const { detectWebNeed } = webIntent;

const CONTEXT: CodePadWebIntentContext = { year: 2026 };
const need = (message: string, context: CodePadWebIntentContext = CONTEXT): CodePadWebNeed => detectWebNeed(message, context);

test('the real user messages about visiting India need the web', () => {
  const first = need('list out the points to visit india');
  assert.equal(first.needed, true);
  assert.equal(first.reason, 'knowledge');
  assert.equal(first.query, 'list out the points to visit india');
  const second = need('I am planning for the trip of the India. so list out some visit places of India .');
  assert.equal(second.needed, true);
  assert.equal(second.reason, 'knowledge');
  assert.ok(second.query.includes('visit places of India'));
  assert.ok(second.query.length <= 200);
});

test('time-sensitive questions are recent', () => {
  const weather = need('what is the weather in Pune today');
  assert.deepEqual(weather, { needed: true, query: 'what is the weather in Pune today', reason: 'recent' });
  for (const message of [
    'what is the latest version of Node.js',
    'who is the current prime minister of India',
    'news about the election this year',
    'what is the price of gold',
    'when is the release date of the next iPhone',
    'who won the world cup in 2026',
  ]) {
    const result = need(message);
    assert.equal(result.needed, true, message);
    assert.equal(result.reason, 'recent', message);
  }
});

test('an explicit request to search needs the web and the filler is dropped from the query', () => {
  assert.deepEqual(need('search the web for best cafes in Pune'), { needed: true, query: 'best cafes in Pune', reason: 'explicit' });
  assert.deepEqual(need('google best laptops under 50000'), { needed: true, query: 'best laptops under 50000', reason: 'explicit' });
  assert.deepEqual(need('find hotels in Goa online'), { needed: true, query: 'hotels in Goa', reason: 'explicit' });
  assert.deepEqual(need('Please can you search online for cheap flights to Delhi'), { needed: true, query: 'cheap flights to Delhi', reason: 'explicit' });
  const lookup = need('look up the capital of Australia');
  assert.equal(lookup.reason, 'lookup');
  assert.ok(lookup.query.includes('capital of Australia'));
});

test('general world knowledge that cannot come from a file needs the web', () => {
  for (const message of [
    'what is the population of Brazil',
    'best cafes in Pune',
    'how to cook pasta at home',
    'suggest some restaurants in Mumbai',
  ]) {
    const result = need(message);
    assert.equal(result.needed, true, message);
    assert.equal(result.reason, 'knowledge', message);
  }
});

test('an http(s) address is fetched', () => {
  assert.deepEqual(need('https://example.com/a what does this page say'), { needed: true, query: 'https://example.com/a', reason: 'url' });
  assert.deepEqual(need('summarize https://example.com/post'), { needed: true, query: 'https://example.com/post', reason: 'url' });
  assert.deepEqual(need('https://example.com'), { needed: true, query: 'https://example.com', reason: 'url' });
  assert.equal(need('what is on https://example.com/x.').query, 'https://example.com/x');
});

test('other schemes and an address that goes into the file are not fetched', () => {
  assert.equal(need('ftp://example.com what is this').needed, false);
  assert.equal(need('javascript:alert(1) what is this').needed, false);
  assert.equal(need('add https://example.com about the page').needed, false);
  assert.equal(need('append https://example.com to the end').needed, false);
});

test('requests about the file never need the web', () => {
  for (const message of [
    'delete all the content of this file @file',
    'summarize this file',
    'fix the grammar',
    'what does this file do',
    'rewrite the selected text in a friendly tone',
    'translate this to Hindi',
    'list the headings of Chapter 2',
    'what does the latest section say',
    'what is the weather in the selected text',
    'tell me the latest news in @notes.txt',
  ]) {
    assert.equal(need(message).needed, false, message);
  }
});

test('slash commands, chit-chat and unclear messages never need the web', () => {
  for (const message of ['', '   ', '/web latest news', '/search best cafes in Pune', 'hi', 'thanks', 'what can you do', 'ok', 'what is a closure', 'explain the second paragraph']) {
    assert.deepEqual(need(message), { needed: false, query: '', reason: null }, message);
  }
});

test('a message that names an open file is about that file', () => {
  assert.equal(need('what is the latest in notes.txt', { year: 2026, openNames: ['notes.txt'] }).needed, false);
});

test('a message whose words come from the open file is about the file', () => {
  const sample = 'Kerala trip plan: places to visit in Kerala include Munnar and Alleppey.';
  assert.equal(need('list out the places to visit in Kerala', { year: 2026, fileSample: sample }).needed, false);
  assert.equal(need('list out the places to visit in Kerala', { year: 2026, fileSample: 'Shopping list: milk and eggs' }).needed, true);
});

test('years before last year are not recent', () => {
  assert.equal(need('what happened in 2019 in the world').needed, false);
});

test('the query is cut to 200 characters', () => {
  const result = need(`search the web for ${'a'.repeat(300)}`);
  assert.equal(result.needed, true);
  assert.ok(result.query.length <= 200);
});
