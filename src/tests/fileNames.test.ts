/* Tests of fileNames.ts (name rules, copy names, inside-itself check). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import { copyName, isSameOrInside, nameProblem } from '../fileNames';

test('nameProblem accepts bare names and rejects separators, dots and blanks', () => {
  assert.equal(nameProblem('notes.txt'), null);
  assert.equal(nameProblem(''), 'length');
  assert.equal(nameProblem('a'.repeat(256)), 'length');
  assert.equal(nameProblem('..'), 'edge');
  assert.equal(nameProblem(' x'), 'edge');
  assert.equal(nameProblem('a/b'), 'chars');
  assert.equal(nameProblem('a\\b'), 'chars');
  assert.equal(nameProblem(5), 'length');
});

test('copyName numbers the copies and keeps the extension', () => {
  assert.equal(copyName('a.txt', 1, false), 'a copy.txt');
  assert.equal(copyName('a.txt', 2, false), 'a copy 2.txt');
  assert.equal(copyName('src', 1, true), 'src copy');
  assert.equal(copyName('v1.2', 3, true), 'v1.2 copy 3');
  assert.equal(copyName('.env', 1, false), '.env copy');
});

test('isSameOrInside detects the folder itself and its descendants only', () => {
  const base = path.resolve('proj', 'src');
  assert.equal(isSameOrInside(base, base), true);
  assert.equal(isSameOrInside(base, path.join(base, 'a', 'b')), true);
  assert.equal(isSameOrInside(base, path.resolve('proj', 'src2')), false);
  assert.equal(isSameOrInside(base, path.resolve('proj')), false);
});
