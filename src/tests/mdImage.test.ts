import { test } from 'node:test';
import assert from 'node:assert/strict';
import { imageDataUrl, localImageReference, matchesImageType } from '../mdImage';

test('relative image references are reduced to a safe relative path', () => {
  assert.deepEqual(localImageReference('img/a.png'), { ok: true, relative: 'img/a.png', ext: '.png' });
  assert.deepEqual(localImageReference('./My%20Pic.JPG?raw=1#top'), { ok: true, relative: './My Pic.JPG', ext: '.jpg' });
  assert.deepEqual(localImageReference('..\\up\\x.svg'), { ok: true, relative: '../up/x.svg', ext: '.svg' });
});

test('remote, absolute, UNC, scheme and stream references are refused', () => {
  assert.deepEqual(localImageReference('https://a.example/x.png'), { ok: false, code: 'remote' });
  assert.deepEqual(localImageReference('HTTP://a.example/x.png'), { ok: false, code: 'remote' });
  for (const bad of ['//host/share/x.png', '\\\\host\\share\\x.png', '/etc/x.png', 'C:\\x.png', 'file:///c:/x.png', 'data:image/png;base64,AA', 'a.png:stream.png', '', '   ']) {
    assert.deepEqual(localImageReference(bad), { ok: false, code: 'invalid' }, bad);
  }
  assert.deepEqual(localImageReference('a%00.png'), { ok: false, code: 'invalid' });
  assert.deepEqual(localImageReference('a%ZZ.png'), { ok: false, code: 'invalid' });
  assert.deepEqual(localImageReference('x'.repeat(2000) + '.png'), { ok: false, code: 'invalid' });
  assert.equal(localImageReference(42).ok, false);
});

test('only image extensions are served', () => {
  assert.deepEqual(localImageReference('notes.txt'), { ok: false, code: 'type' });
  assert.deepEqual(localImageReference('noext'), { ok: false, code: 'type' });
  assert.deepEqual(localImageReference('.png'), { ok: false, code: 'type' });
  assert.deepEqual(localImageReference('a.exe'), { ok: false, code: 'type' });
});

test('bytes must match the image type of the extension', () => {
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
  assert.equal(matchesImageType('.png', png), true);
  assert.equal(matchesImageType('.jpg', png), false);
  assert.equal(matchesImageType('.svg', Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>')), true);
  assert.equal(matchesImageType('.svg', Buffer.from('just text')), false);
  const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBP')]);
  assert.equal(matchesImageType('.webp', webp), true);
  assert.equal(matchesImageType('.txt', png), false);
});

test('data URLs carry the mime type and refuse mismatching bytes', () => {
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47]);
  assert.deepEqual(imageDataUrl('.png', png), { dataUrl: `data:image/png;base64,${Buffer.from(png).toString('base64')}`, mime: 'image/png' });
  assert.equal(imageDataUrl('.png', Uint8Array.from([1, 2, 3])), null);
  assert.equal(imageDataUrl('.html', png), null);
});
