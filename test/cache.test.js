import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

process.env.DATA_FOLDER = mkdtempSync(path.join(tmpdir(), 'jackettio-test-'));
process.env.CACHE_TYPE = 'sqlite';

const {default: cache, clean, vacuum} = await import('../src/lib/cache.js');

test('sqlite cache stores JSON values with expiration', async () => {
  assert.ok(existsSync(path.join(process.env.DATA_FOLDER, 'jackettio-cache.db')));
  await cache.set('object', {a: [1, 'two', {three: true}]}, {ttl: 60});
  assert.deepEqual(await cache.get('object'), {a: [1, 'two', {three: true}]});
  await cache.set('string', 'value', {ttl: 60});
  assert.equal(await cache.get('string'), 'value');
  assert.equal(await cache.get('missing'), undefined);

  await cache.set('short', 'x', {ttl: 0.05});
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(await cache.get('short'), undefined);

  await cache.set('object', {replaced: 1}, {ttl: 60});
  assert.deepEqual(await cache.get('object'), {replaced: 1});

  await clean();
  await vacuum();
  assert.equal(await cache.get('string'), 'value');
});
