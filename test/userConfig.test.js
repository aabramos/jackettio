import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

process.env.DATA_FOLDER = mkdtempSync(path.join(tmpdir(), 'jackettio-test-'));
process.env.IMMULATABLE_USER_CONFIG_KEYS = 'stremthruUrl';
process.env.STREMTHRU_URL = 'http://stremthru.owner:8080';

const {sanitizeUserConfig} = await import('../src/lib/userConfig.js');
const {decodeUserConfig, isPublicIp, bytesToSize, promiseTimeout} = await import('../src/lib/util.js');

test('numbers given as strings are converted and limited', () => {
  const config = sanitizeUserConfig({maxTorrents: '8', indexerTimeoutSec: '9999', priotizePackTorrents: '-3', maxFileSizeGb: 'abc'});
  assert.equal(config.maxTorrents, 8);
  assert.equal(config.indexerTimeoutSec, 120);
  assert.equal(config.priotizePackTorrents, 0);
  assert.equal(config.maxFileSizeGb, 0);
  assert.equal(sanitizeUserConfig({maxTorrents: 1e9}).maxTorrents, 50);
  assert.equal(sanitizeUserConfig({maxTorrents: 'x'}).maxTorrents, 8);
});

test('wrong types fall back to defaults', () => {
  const config = sanitizeUserConfig({
    qualities: 'all', excludeKeywords: {a: 1}, indexers: 'tgx', sortCached: [['evil', true]],
    sortUncached: [['seeders', 'true'], ['size', false], 'x'], priotizeLanguages: ['portuguese', 'klingon'],
    hideUncached: 'yes', excludeLowQuality: 'true', debridApiKey: {key: 1}
  });
  assert.deepEqual(config.qualities, [0, 720, 1080]);
  assert.deepEqual(config.excludeKeywords, []);
  assert.deepEqual(config.indexers, ['all']);
  assert.deepEqual(config.sortCached, [['quality', true], ['size', true]]);
  assert.deepEqual(config.sortUncached, [['seeders', true], ['size', false]]);
  assert.deepEqual(config.priotizeLanguages, ['portuguese']);
  assert.equal(config.hideUncached, false);
  assert.equal(config.excludeLowQuality, true);
  assert.equal(config.debridApiKey, '');
  assert.deepEqual(sanitizeUserConfig({qualities: [1080, 9999, '720']}).qualities, [1080, 720]);
});

test('only http(s) URLs, and locked keys keep the server value', () => {
  assert.equal(sanitizeUserConfig({mediaflowProxyUrl: 'file:///etc/passwd'}).mediaflowProxyUrl, '');
  assert.equal(sanitizeUserConfig({mediaflowProxyUrl: 'javascript:alert(1)'}).mediaflowProxyUrl, '');
  assert.equal(sanitizeUserConfig({mediaflowProxyUrl: 'https://mf.example'}).mediaflowProxyUrl, 'https://mf.example');
  assert.equal(sanitizeUserConfig({stremthruUrl: 'http://attacker.example'}).stremthruUrl, 'http://stremthru.owner:8080');
});

test('unknown keys and prototype keys are dropped', () => {
  const decoded = decodeUserConfig(Buffer.from('{"debridId":"torbox","__proto__":{"polluted":true},"extra":1}').toString('base64url'));
  const config = sanitizeUserConfig(decoded);
  assert.equal(config.debridId, 'torbox');
  assert.equal(config.extra, undefined);
  assert.equal(({}).polluted, undefined);
  assert.equal(config.polluted, undefined);
  assert.throws(() => decodeUserConfig('%%%'), /Invalid user config/);
  assert.throws(() => decodeUserConfig(Buffer.from('[1,2]').toString('base64')), /Invalid user config/);
});

test('util helpers', async () => {
  assert.equal(isPublicIp('1.1.1.1'), true);
  assert.equal(isPublicIp('192.168.1.1'), false);
  assert.equal(isPublicIp('::ffff:10.0.0.1'), false);
  assert.equal(bytesToSize(0), '0 Byte');
  assert.equal(bytesToSize(undefined), '0 Byte');
  assert.equal(bytesToSize(1536), '1.5 KB');
  await assert.rejects(promiseTimeout(new Promise(() => {}), 20), /Max execution time/);
  assert.equal(await promiseTimeout(Promise.resolve(5), 1000), 5);
});

test('keyed lock: same key runs one at a time in order, other keys in parallel', async () => {
  const {keyedLock} = await import('../src/lib/util.js');
  const lock = keyedLock();
  const events = [];
  const task = (name, ms) => async () => {
    events.push(`start ${name}`);
    await new Promise(resolve => setTimeout(resolve, ms));
    events.push(`end ${name}`);
    return name;
  };
  const results = await Promise.all([
    lock('a', task('a1', 30)),
    lock('a', task('a2', 1)),
    lock('b', task('b1', 1)),
    lock('a', async () => { throw new Error('a3 failed'); }).catch(err => err.message),
    lock('a', task('a4', 1))
  ]);
  assert.deepEqual(results, ['a1', 'a2', 'b1', 'a3 failed', 'a4']);
  assert.ok(events.indexOf('end b1') < events.indexOf('end a1'), 'other keys must not wait');
  assert.ok(events.indexOf('end a1') < events.indexOf('start a2'));
  assert.ok(events.indexOf('end a2') < events.indexOf('start a4'));
});
