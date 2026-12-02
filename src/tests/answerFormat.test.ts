/* Tests of shared/answerFormat.ts (local, deterministic formatting of a chat answer). */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const answerFormat: CodePadAnswerFormatApi = require('../shared/answerFormat');
const { formatAnswer, needsFormat } = answerFormat;

const digitsOf = (value: string): string => (value.match(/\d/g) ?? []).sort().join('');

test('the evidence answer becomes a list with one item per line and no repeats', () => {
  const answer = "List out the points to visit India: 1. India's capital is New Delhi, 2. The Indian capital is New Delhi, 3. India's capital is New Delhi, 4. The Taj Mahal is in Agra,";
  const result = formatAnswer(answer, 'List out the points to visit India');
  assert.equal(result, "1. India's capital is New Delhi\n2. The Indian capital is New Delhi\n3. The Taj Mahal is in Agra\n");
});

test('without a prompt the lead-in stays as its own line', () => {
  assert.equal(formatAnswer('Places to see: 1. Delhi, 2. Agra, 3. Jaipur'), 'Places to see:\n1. Delhi\n2. Agra\n3. Jaipur\n');
});

test('numbered lists with a parenthesis keep their numbering style', () => {
  assert.equal(formatAnswer('1) apples 2) pears 3) plums'), '1) apples\n2) pears\n3) plums\n');
});

test('bulleted inline lists get one bullet per line', () => {
  assert.equal(formatAnswer('Fruit: - apples - pears - plums'), 'Fruit:\n- apples\n- pears\n- plums\n');
  assert.equal(formatAnswer('• red • green • blue'), '• red\n• green\n• blue\n');
});

test('repeated items are removed ignoring case and punctuation, then renumbered', () => {
  assert.equal(formatAnswer('1. Visit Delhi, 2. visit delhi! 3. Visit Agra'), '1. Visit Delhi\n2. Visit Agra\n');
});

test('items that differ in a number are not repeats', () => {
  assert.equal(formatAnswer('1. Day 1 in Delhi, 2. Day 2 in Delhi'), '1. Day 1 in Delhi\n2. Day 2 in Delhi\n');
});

test('a long run of sentences becomes short paragraphs', () => {
  const result = formatAnswer('One is first. Two is second. Three is third. Four is fourth. Five is fifth.');
  assert.equal(result, 'One is first. Two is second. Three is third.\n\nFour is fourth. Five is fifth.\n');
});

test('text that already has line structure is only trimmed', () => {
  const text = '# Title\n\n- one\n- two\n\n```js\nconst a = 1; const b = 2;\n```';
  assert.equal(formatAnswer(`  ${text}  \n\n`), `${text}\n`);
});

test('a short one-line answer is unchanged apart from the end', () => {
  assert.equal(formatAnswer('Just one. Two sentences.'), 'Just one. Two sentences.\n');
});

test('an echo of the request is removed, ignoring case and punctuation', () => {
  assert.equal(formatAnswer('list out the POINTS to visit india: Delhi, Agra.', 'List out the points to visit India!'), 'Delhi, Agra.\n');
  assert.equal(formatAnswer('Something else entirely.', 'List out the points'), 'Something else entirely.\n');
});

test('empty input gives an empty result', () => {
  assert.equal(formatAnswer(''), '');
  assert.equal(formatAnswer('  \n '), '');
});

test('words and digits are preserved', () => {
  const text = 'Costs: 1. 3.5 liters of water, 2. 120 grams of rice, 3. 7 days of food';
  const result = formatAnswer(text);
  assert.ok(result.includes('3.5 liters of water'));
  assert.ok(result.includes('120 grams of rice'));
  assert.equal(digitsOf(result), digitsOf(text));
});

test('needsFormat is true only for a long single line with a list or many sentences', () => {
  const list = `${'x'.repeat(100)}: 1. one, 2. two, 3. three`;
  assert.equal(needsFormat(list), true);
  assert.equal(needsFormat('1. one, 2. two'), false);
  assert.equal(needsFormat(`${list}\nsecond line`), false);
  assert.equal(needsFormat('This is a fairly long sentence about nothing in particular. And another one follows it here. A third. A fourth sentence ends it all.'), true);
});
