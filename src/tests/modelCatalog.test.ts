/* Tests of modelCatalog.ts: the pinned built-in model, the host allow-list, the legacy cleanup list and the install exit code. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BUILTIN_MODEL_KEY, INSTALL_EXIT, LEGACY_MODEL_FILES, MODEL_CATALOG, hostAllowed, installExitCode } from '../modelCatalog';

const def = MODEL_CATALOG[BUILTIN_MODEL_KEY];

test('the only built-in model is Qwen3.5-0.8B', () => {
  assert.deepEqual(Object.keys(MODEL_CATALOG), ['qwen3.5-0.8b']);
  assert.equal(BUILTIN_MODEL_KEY, 'qwen3.5-0.8b');
  assert.equal(def.family, 'qwen35');
});

test('the entry is pinned: size, sha256, https URL on an allowed host, no mirror', () => {
  assert.equal(def.entries.length, 1);
  const [entry] = def.entries;
  assert.equal(entry.size, 811843520);
  assert.equal(entry.sha256, '889ea3b9143cdc32146c7d530ce5f3d452ec18069086f6f4167ce9ae72a9691f');
  assert.match(entry.sha256, /^[0-9a-f]{64}$/);
  const url = new URL(entry.url);
  assert.equal(url.protocol, 'https:');
  assert.equal(hostAllowed(url.hostname, entry.hosts), true);
  assert.ok(entry.url.endsWith(`sha256:${entry.sha256}`));
  assert.equal(def.markerFile, 'model-qwen3.5.json');
  assert.equal(def.lockFile, 'download-qwen3.5.lock');
});

test('the legacy cleanup list names only files of the former Qwen3-0.6B', () => {
  assert.ok(LEGACY_MODEL_FILES.includes('qwen3-0.6b-q4_k_m.gguf'));
  assert.ok(LEGACY_MODEL_FILES.includes('model.json'));
  for (const name of LEGACY_MODEL_FILES) {
    assert.ok(!name.includes('/') && !name.includes('\\'), `${name} must be a plain file name`);
    assert.ok(!def.entries.some((entry) => entry.file === name), 'the current model file must never be listed');
    assert.notEqual(name, def.markerFile);
    assert.notEqual(name, def.lockFile);
  }
});

test('hostAllowed matches exact hosts and wildcard subdomains only', () => {
  const hosts = ['registry.ollama.ai', '*.r2.cloudflarestorage.com'];
  assert.equal(hostAllowed('Registry.Ollama.ai', hosts), true);
  assert.equal(hostAllowed('abc.r2.cloudflarestorage.com', hosts), true);
  assert.equal(hostAllowed('r2.cloudflarestorage.com', hosts), false);
  assert.equal(hostAllowed('evil.com', hosts), false);
  assert.equal(hostAllowed('registry.ollama.ai.evil.com', hosts), false);
});

test('installExitCode maps a download error to the installer exit code', () => {
  assert.equal(installExitCode(), INSTALL_EXIT.OK);
  assert.equal(installExitCode('cancelled'), 2);
  assert.equal(installExitCode('offline'), 3);
  assert.equal(installExitCode('integrity'), 4);
  assert.equal(installExitCode('disk'), 5);
  assert.equal(installExitCode('locked'), 6);
  assert.equal(installExitCode('something else'), 1);
  assert.ok(!('PARTIAL' in INSTALL_EXIT));
});
