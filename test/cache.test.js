import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

process.env.DATA_FOLDER = mkdtempSync(path.join(tmpdir(), 'jackettio-test-'));
process.env.CACHE_TYPE = 'sqlite';

const {default: cache, clean, SqliteCache} = await import('../src/lib/cache.js');
const {DatabaseSync} = await import('node:sqlite');

const tempFile = (name) => path.join(process.env.DATA_FOLDER, name);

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
  assert.equal(await cache.get('string'), 'value');
});

test('sqlite cache stays under its maximum size, entries closest to expiring are removed first', async () => {
  const maxBytes = 512 * 1024;
  const db = new SqliteCache(tempFile('limit.db'), {maxBytes});
  const value = 'x'.repeat(4000);
  // 400 entries of 4 KB = 1.6 MB, entry i expires after i+1 hours
  for(let i = 0; i < 400; i++){
    await db.set(`key${i}`, {value}, {ttl: 3600 * (i + 1)});
  }
  const before = await db.stats();
  assert.ok(before.usedBytes > maxBytes);

  await db.clean();
  const after = await db.stats();
  assert.ok(after.usedBytes <= maxBytes, `${after.usedBytes} > ${maxBytes}`);
  assert.ok(after.usedBytes > maxBytes * 0.5, 'too many entries removed');
  assert.ok(after.sizeBytes < before.sizeBytes, 'disk space not given back');
  assert.equal(after.maxBytes, maxBytes);
  assert.equal(await db.get('key0'), undefined);
  assert.deepEqual(await db.get('key399'), {value});
  db.close();
});

test('sqlite cache without size limit keeps everything', async () => {
  const db = new SqliteCache(tempFile('nolimit.db'));
  for(let i = 0; i < 50; i++)await db.set(`key${i}`, 'x'.repeat(4000), {ttl: 60});
  await db.clean();
  assert.equal((await db.stats()).entries, 50);
  db.close();
});

test('a cache database of an older version is converted to incremental vacuum and keeps its data', async () => {
  const file = tempFile('old.db');
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE cache (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at INTEGER NOT NULL);`);
  old.prepare('INSERT INTO cache VALUES (?, ?, ?)').run('kept', JSON.stringify({ok: true}), Date.now() + 60e3);
  assert.equal(old.prepare('PRAGMA auto_vacuum').get().auto_vacuum, 0);
  old.close();

  const db = new SqliteCache(file);
  assert.deepEqual(await db.get('kept'), {ok: true});
  db.close();
  const check = new DatabaseSync(file);
  assert.equal(check.prepare('PRAGMA auto_vacuum').get().auto_vacuum, 2);
  check.close();
});
