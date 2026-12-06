// HTTP routes of the addon, with Jackett, Cinemeta and TorBox replaced by fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

process.env.DATA_FOLDER = mkdtempSync(path.join(tmpdir(), 'jackettio-test-'));
process.env.JACKETT_URL = 'http://jackett.test/';
process.env.JACKETT_API_KEY = 'secret-jackett-key';
process.env.INDEXER_GRACE_SEC = '0';
process.env.RATE_LIMIT_REQUEST = '9';

const realFetch = globalThis.fetch;
const calls = [];
const hash = (name) => crypto.createHash('sha1').update(name).digest('hex');
const RELEASE = 'Quillmoor S02E03 1080p WEB-DL H264';

const INDEXERS = `<?xml version="1.0" encoding="UTF-8"?><indexers>
<indexer id="evil" configured="true"><title>Evil &lt;/script&gt;&lt;script&gt;alert(1)&lt;/script&gt;</title><type>public</type>
<caps><searching><search available="yes" supportedParams="q"/><tv-search available="yes" supportedParams="q,season,ep"/><movie-search available="yes" supportedParams="q"/></searching>
<categories><category id="5000" name="TV"/></categories></caps></indexer></indexers>`;

const RSS = `<?xml version="1.0" encoding="UTF-8"?><rss xmlns:torznab="http://torznab.com/schemas/2015/feed"><channel>
<item><title>${RELEASE}</title><guid>g1</guid><size>2000000000</size><type>public</type>
<link>magnet:?xt=urn:btih:${hash(RELEASE)}</link>
<torznab:attr name="seeders" value="10"/><torznab:attr name="infohash" value="${hash(RELEASE)}"/>
<torznab:attr name="magneturl" value="magnet:?xt=urn:btih:${hash(RELEASE)}"/></item></channel></rss>`;

const json = (data, status = 200) => new Response(JSON.stringify(data), {status, headers: {'content-type': 'application/json'}});

globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  if(url.hostname == '127.0.0.1')return realFetch(input, init);
  calls.push(url);
  if(url.host == 'jackett.test'){
    const body = url.searchParams.get('t') == 'indexers' ? INDEXERS : RSS;
    return new Response(body, {headers: {'content-type': 'application/xml'}});
  }
  if(url.host == 'v3-cinemeta.strem.io'){
    return json({meta: {name: 'Quillmoor', releaseInfo: '2022-', imdb_id: 'tt99999901',
      videos: [1, 2].flatMap(season => Array.from({length: 10}, (_, i) => ({season, number: i + 1})))}});
  }
  if(url.host == 'api.torbox.app'){
    const route = url.pathname.replace('/v1/api', '');
    if(route == '/torrents/checkcached')return json({success: true, data: []});
    if(route == '/torrents/mylist' && !url.searchParams.get('id'))return json({success: true, data: []});
    // Torrent added, still downloading
    if(route == '/torrents/createtorrent')return json({success: true, data: {torrent_id: 5}});
    if(route == '/torrents/mylist')return json({success: true, data: {id: 5, download_finished: false, download_present: false,
      files: [{id: 0, name: `${RELEASE}.mkv`, size: 2e9}]}});
  }
  throw new Error(`Unexpected fetch ${url}`);
};

const {app} = await import('../src/app.js');
const server = app.listen(0, '127.0.0.1');
await new Promise(resolve => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
test.after(() => server.close());

const encode = (config) => Buffer.from(JSON.stringify(config)).toString('base64url');
const userConfig = encode({debridId: 'torbox', debridApiKey: 'secret-debrid-key', qualities: [0, 1080], indexers: ['all'], maxTorrents: '8'});
const get = (route) => realFetch(`${base}${route}`, {redirect: 'manual'});

test('health, status and 404', async () => {
  const health = await get('/health');
  assert.equal(health.status, 200);
  // Addon URLs contain the user config: never sent as referrer
  assert.equal(health.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
  const status = await (await get('/status.json')).json();
  assert.equal(status.jackett.ok, true);
  assert.doesNotMatch(JSON.stringify(status), /secret-jackett-key/);
  assert.equal((await get('/nothing/here')).status, 404);
});

test('configure page escapes values injected in its script', async () => {
  const html = await (await get('/configure')).text();
  assert.match(html, /const config = /);
  assert.doesNotMatch(html, /<\/script><script>alert/);
  assert.match(html, /\\u003c\/script>/);
});

test('manifest works with a valid, invalid or missing config', async () => {
  assert.equal((await (await get(`/${userConfig}/manifest.json`)).json()).name, 'Jackettio TB');
  assert.equal((await (await get('/not-base64!/manifest.json')).json()).name, 'Jackettio');
  assert.equal((await (await get('/manifest.json')).json()).name, 'Jackettio');
});

test('stream: invalid requests give no streams and no search', async () => {
  const before = calls.length;
  for(const route of [
    `/${userConfig}/stream/series/tt99999901.json`,         // series without episode
    `/${userConfig}/stream/movie/tt1:1:1.json`,              // movie with episode
    `/${userConfig}/stream/channel/tt1.json`,                // unknown type
    `/${userConfig}/stream/series/tt1%3A1%3Aabc.json`,       // invalid episode
    `/garbage/stream/movie/tt1.json`                         // invalid config
  ]){
    const res = await get(route);
    assert.equal(res.status, 200, route);
    assert.deepEqual((await res.json()).streams, [], route);
  }
  assert.equal(calls.slice(before).filter(url => url.host == 'jackett.test' && url.searchParams.get('t') != 'indexers').length, 0);
  assert.match((await (await get('/stream/movie/tt1.json')).json()).streams[0].title, /configure/);
});

test('stream: valid request, numbers given as strings are converted', async () => {
  const res = await get(`/${userConfig}/stream/series/tt99999901%3A2%3A3.json`);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  const {streams} = await res.json();
  assert.equal(streams.length, 1);
  assert.ok(streams[0].title.startsWith(RELEASE));
  // The stream link holds the sanitized config, without the client IP
  const config = JSON.parse(Buffer.from(new URL(streams[0].url).pathname.split('/')[1], 'base64url').toString());
  assert.equal(config.maxTorrents, 8);
  assert.equal(config.ip, undefined);
});

test('download: errors are shown as videos, local IPs are not sent to the debrid', async () => {
  const {streams} = await (await get(`/${userConfig}/stream/series/tt99999901%3A2%3A3.json`)).json();
  const res = await get(new URL(streams[0].url).pathname);
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/videos/not_ready.mp4');
  assert.ok(calls.some(url => url.pathname.endsWith('/torrents/createtorrent')));
  assert.ok(!calls.some(url => url.searchParams.has('user_ip')));

  assert.equal((await get(`/${userConfig}/download/series/tt99999901:2:3/unknown-torrent/x.mkv`)).headers.get('location'), '/videos/error.mp4');
  assert.equal((await get(`/${userConfig}/download/series/tt99999901:2:3/bad%2F..%2Fid/x.mkv`)).headers.get('location'), '/videos/error.mp4');
  assert.equal((await get(`/garbage/download/movie/tt1/abc/x.mkv`)).headers.get('location'), '/videos/error.mp4');
});

test('stream: rate limit answers with a message stream', async () => {
  let last;
  for(let i = 0; i < 10; i++){
    last = await (await get(`/${userConfig}/stream/movie/tt99${i}.json`)).json();
  }
  assert.match(last.streams[0].title, /Too many requests/);
});
