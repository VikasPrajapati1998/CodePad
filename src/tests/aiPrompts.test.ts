/* Tests of the model-family parts of aiPrompts.ts: sampling profile, the /no_think suffix and the generation limits. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { genProfile, sanitizeGen, specForFamily } from '../aiPrompts';
import type { ChatSpec } from '../aiPrompts';

const chat = (user: string): ChatSpec => ({ kind: 'chat', system: 'S', user, assistantPrefix: '' });

test('genProfile: the qwen35 family gets a profile per task, qwen3 and user models none', () => {
  assert.deepEqual(genProfile('qwen35', 'chat'), { temperature: 0.7, topK: 20, topP: 0.8, presencePenalty: 1.5 });
  assert.deepEqual(genProfile('qwen35', 'summary'), { presencePenalty: 0.5 });
  assert.deepEqual(genProfile('qwen35', 'rewrite'), { presencePenalty: 0 });
  assert.deepEqual(genProfile('qwen35', 'grammar'), { presencePenalty: 0 });
  for (const task of ['chat', 'summary', 'rewrite', 'grammar'] as const) {
    assert.deepEqual(genProfile('qwen3', task), {});
  }
});

test('specForFamily removes /no_think for qwen35 only', () => {
  const spec = chat('Question? /no_think');
  assert.equal(specForFamily(spec, 'qwen35').user, 'Question?');
  assert.equal(specForFamily(spec, 'qwen3'), spec);
  const plain = chat('Question?');
  assert.equal(specForFamily(plain, 'qwen35'), plain);
});

test('sanitizeGen clamps the presence penalty and never combines it with the repeat penalty', () => {
  const gen = sanitizeGen({ maxTokens: 50, presencePenalty: 9, repeatPenalty: { penalty: 1.3, lastTokens: 64 } });
  assert.deepEqual(gen.repeatPenalty, { penalty: 1, lastTokens: 64, presencePenalty: 2 });
  const negative = sanitizeGen({ maxTokens: 50, presencePenalty: -3, repeatPenalty: { penalty: 1.3, lastTokens: 64 } });
  assert.deepEqual(negative.repeatPenalty, { penalty: 1.3, lastTokens: 64 });
  assert.equal(sanitizeGen({ maxTokens: 50 }).repeatPenalty, false);
  assert.equal(sanitizeGen(null).maxTokens, 32);
});
