import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import bencode from 'bencode';

process.env.DATA_FOLDER = mkdtempSync(path.join(tmpdir(), 'jackettio-test-'));

const torrentInfos = await import('../src/lib/torrentInfos.js');
await torrentInfos.createTorrentFolder();

// A small private .torrent with two files
const torrentFile = Buffer.from(bencode.encode({
  announce: 'https://tracker.example/announce/PASSKEY',
  info: {
    name: 'Show S01 1080p',
    'piece length': 16384,
    pieces: Buffer.alloc(20),
    private: 1,
    files: [{length: 100, path: ['Show.S01E01.mkv']}, {length: 200, path: ['Show.S01E02.mkv']}]
  }
}));

let responses = {};
const fetched = [];
globalThis.fetch = async (input) => {
  const url = `${input}`;
  fetched.push(url);
  const response = responses[url];
  if(!response)throw new Error(`Unexpected fetch ${url}`);
  return response();
};

const MAGNET = `magnet:?xt=urn:btih:${'c'.repeat(40)}&dn=from-magnet`;

test('public torrent with a magnet: no download', async () => {
  const infos = await torrentInfos.get({id: 'pub1', link: 'http://jackett/dl/1', magnetUrl: MAGNET, name: 'Show S01E01 1080p', size: 1e9, type: 'public'});
  assert.equal(infos.infoHash, 'c'.repeat(40));
  assert.equal(infos.name, 'Show S01E01 1080p');
  assert.equal(infos.magnetUrl, MAGNET);
  assert.deepEqual(infos.files, []);
  assert.equal(fetched.length, 0);
  // Cached by id
  assert.equal((await torrentInfos.getById('pub1')).infoHash, 'c'.repeat(40));
});

test('private torrent: the .torrent file is downloaded and lists the files', async () => {
  responses = {'http://jackett/dl/2': () => new Response(torrentFile, {headers: {'content-type': 'application/x-bittorrent'}})};
  const infos = await torrentInfos.get({id: 'priv1', link: 'http://jackett/dl/2', magnetUrl: MAGNET, name: 'Show S01', size: 300, type: 'private'});
  assert.equal(infos.private, true);
  assert.equal(infos.magnetUrl, '');
  assert.deepEqual(infos.files.map(f => [f.name, f.size]), [['Show.S01E01.mkv', 100], ['Show.S01E02.mkv', 200]]);
  assert.ok(infos.torrentLocation.endsWith('priv1.torrent'));
  assert.ok((await torrentInfos.getTorrentFile(infos)).length > 0);
});

test('redirect to a magnet, invalid answers, too big files', async () => {
  responses = {'http://jackett/dl/3': () => new Response(null, {status: 302, headers: {location: MAGNET}})};
  const redirected = await torrentInfos.get({id: 'redir', link: 'http://jackett/dl/3', name: 'X', type: 'semi-private'});
  assert.equal(redirected.magnetUrl, MAGNET);

  responses = {'http://jackett/dl/4': () => new Response('<html>login</html>', {headers: {'content-type': 'text/html'}})};
  await assert.rejects(torrentInfos.get({id: 'html', link: 'http://jackett/dl/4', type: 'private'}), /Invalid content-type/);

  responses = {'http://jackett/dl/5': () => new Response('x', {headers: {'content-type': 'application/x-bittorrent', 'content-length': `${50 * 1024 * 1024}`}})};
  await assert.rejects(torrentInfos.get({id: 'big', link: 'http://jackett/dl/5', type: 'private'}), /too big/);

  // No content-length: the download stops once over the limit
  let sent = 0;
  const endless = new ReadableStream({pull(controller){ sent += 1024 * 1024; controller.enqueue(new Uint8Array(1024 * 1024)); }});
  responses = {'http://jackett/dl/6': () => new Response(endless, {headers: {'content-type': 'application/x-bittorrent'}})};
  await assert.rejects(torrentInfos.get({id: 'endless', link: 'http://jackett/dl/6', type: 'private'}), /too big/);
  assert.ok(sent < 20 * 1024 * 1024, `${sent} bytes read`);

  await assert.rejects(torrentInfos.getById('missing'), /expired/);
});
