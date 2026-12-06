import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

test('parse-torrent uses the fetch built into Node.js, node-fetch is not installed', async () => {
  const {fetch, default: defaultFetch} = await import('cross-fetch-ponyfill');
  assert.equal(fetch, globalThis.fetch);
  assert.equal(defaultFetch, globalThis.fetch);
  await assert.rejects(import('node-fetch'), {code: 'ERR_MODULE_NOT_FOUND'});
  await assert.rejects(import('node-domexception'), {code: 'ERR_MODULE_NOT_FOUND'});
  const {default: parseTorrent} = await import('parse-torrent');
  assert.equal((await parseTorrent('magnet:?xt=urn:btih:' + 'a'.repeat(40))).infoHash, 'a'.repeat(40));
});

test('the cache loads SQLite without warning (Node.js 24.15 or newer)', () => {
  const script = `
    await import(${JSON.stringify(new URL('../src/lib/cache.js', import.meta.url).href)});
    setTimeout(() => process.exit(0), 50);
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    env: {...process.env, DATA_FOLDER: mkdtempSync(path.join(tmpdir(), 'jackettio-test-'))},
    encoding: 'utf8'
  });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stderr, /Warning/);
});
