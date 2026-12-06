// When Jackett is unreachable: no crash, no results, and the cause is logged.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

process.env.DATA_FOLDER = mkdtempSync(path.join(tmpdir(), 'jackettio-test-'));
process.env.JACKETT_URL = 'http://jackett.test';
process.env.INDEXER_GRACE_SEC = '0';

const json = (data) => new Response(JSON.stringify(data), {headers: {'content-type': 'application/json'}});
const logs = [];
const originalLog = console.log;
const originalWarn = console.warn;
// Warnings and info lines are both captured
console.log = console.warn = (...args) => logs.push(args.join(' '));

globalThis.fetch = async (input) => {
  const url = new URL(`${input}`);
  if(url.host == 'jackett.test'){
    throw new TypeError('fetch failed', {cause: Object.assign(new Error('getaddrinfo ENOTFOUND jackett.test'), {code: 'ENOTFOUND', hostname: 'jackett.test'})});
  }
  if(url.host == 'v3-cinemeta.strem.io')return json({meta: {name: 'Some Movie', releaseInfo: '2024', imdb_id: 'tt5'}});
  throw new Error(`Unexpected fetch ${url}`);
};

const jackettio = await import('../src/lib/jackettio.js');

test('Jackett down: empty result, cause of the network error in the logs', async () => {
  const streams = await jackettio.getStreams({debridId: 'torbox', debridApiKey: 'k', qualities: [1080]}, 'movie', 'tt5', 'http://addon.test');
  console.log = originalLog;
  console.warn = originalWarn;
  assert.deepEqual(streams, []);
  assert.ok(logs.some(line => line.includes('Jackett : fetch failed (ENOTFOUND jackett.test)')), logs.join('\n'));
});
