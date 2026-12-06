// When Jackett is unreachable, the TorBox search still gives streams.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

process.env.DATA_FOLDER = mkdtempSync(path.join(tmpdir(), 'jackettio-test-'));
process.env.JACKETT_URL = 'http://jackett.test';
process.env.INDEXER_GRACE_SEC = '0';

const HASH = 'd'.repeat(40);
const json = (data) => new Response(JSON.stringify(data), {headers: {'content-type': 'application/json'}});

globalThis.fetch = async (input) => {
  const url = new URL(`${input}`);
  if(url.host == 'jackett.test')throw new TypeError('fetch failed');
  if(url.host == 'v3-cinemeta.strem.io')return json({meta: {name: 'Some Movie', releaseInfo: '2024', imdb_id: 'tt5'}});
  if(url.host == 'search-api.torbox.app')return json({success: true, data: {torrents: [
    {hash: HASH, raw_title: 'Some Movie 2024 1080p WEB-DL', magnet: `magnet:?xt=urn:btih:${HASH}`, size: 2e9, last_known_seeders: 3}
  ]}});
  if(url.host == 'api.torbox.app'){
    if(url.pathname.endsWith('/checkcached'))return json({success: true, data: [{hash: HASH, files: [{name: 'Some.Movie.mkv', size: 2e9}]}]});
    if(url.pathname.endsWith('/mylist'))return json({success: true, data: []});
  }
  throw new Error(`Unexpected fetch ${url}`);
};

const jackettio = await import('../src/lib/jackettio.js');

test('Jackett down: TorBox search results are still returned', async () => {
  const streams = await jackettio.getStreams({debridId: 'torbox', debridApiKey: 'k', qualities: [1080]}, 'movie', 'tt5', 'http://addon.test');
  assert.equal(streams.length, 1);
  assert.match(streams[0].name, /⚡/);
  assert.match(streams[0].title, /⚙️ torbox/);
});
