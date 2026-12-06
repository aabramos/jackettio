import test from 'node:test';
import assert from 'node:assert/strict';
import bencode from 'bencode';
import parseTorrent from 'parse-torrent';
import {replacePasskey} from '../src/lib/passkey.js';

const info = {
  name: 'Show S01 1080p',
  'piece length': 16384,
  pieces: Buffer.alloc(20, 7),
  private: 1,
  // The passkey text inside the info dictionary must not change (it would change the info hash)
  source: 'OWNERKEY',
  files: [{length: 100, path: ['Show.S01E01.mkv']}]
};
const torrent = Buffer.from(bencode.encode({
  announce: 'https://tracker.example/OWNERKEY/announce',
  'announce-list': [['https://tracker.example/OWNERKEY/announce'], ['https://backup.example/announce?passkey=OWNERKEY']],
  comment: 'uploaded',
  'creation date': 1700000000,
  info
}));

test('passkey is replaced in the tracker URLs, the info hash stays the same', async () => {
  const before = await parseTorrent(torrent);
  const result = replacePasskey(torrent, /OWNERKEY/g, 'userkey1234567890');
  const after = await parseTorrent(result);

  assert.equal(after.infoHash, before.infoHash);
  assert.deepEqual(after.announce.sort(), [
    'https://backup.example/announce?passkey=userkey1234567890',
    'https://tracker.example/userkey1234567890/announce'
  ]);
  assert.equal(Buffer.from(bencode.decode(result).info.source).toString(), 'OWNERKEY');
  assert.equal(bencode.decode(result)['creation date'], 1700000000);
});

test('passkey replacement accepts ArrayBuffer and rejects invalid files', () => {
  const arrayBuffer = torrent.buffer.slice(torrent.byteOffset, torrent.byteOffset + torrent.byteLength);
  assert.ok(replacePasskey(arrayBuffer, /OWNERKEY/g, 'x').includes(Buffer.from('/x/announce')));
  assert.throws(() => replacePasskey(Buffer.from('d8:announce'), /a/g, 'b'), /Invalid torrent file/);
  assert.throws(() => replacePasskey(Buffer.from('<html>'), /a/g, 'b'), /Invalid torrent file/);
  assert.throws(() => replacePasskey(Buffer.from('d3:keyi1'), /a/g, 'b'), /Invalid torrent file/);
});
