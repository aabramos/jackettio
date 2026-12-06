// Early response, stale-while-revalidate cache, magnet fast path, labels and filters.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

process.env.DATA_FOLDER = mkdtempSync(path.join(tmpdir(), 'jackettio-test-'));
process.env.JACKETT_URL = 'http://jackett.test';
process.env.JACKETT_API_KEY = 'jackett-key';
process.env.INDEXER_GRACE_SEC = '0.3';

const SLOW_MS = 1500;
const hash = (name) => crypto.createHash('sha1').update(name).digest('hex');
const xmlEscape = (str) => str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));

const FAST = [
  'Quillmoor S02E03 1080p WEB-DL DDP5.1 DV HDR10 H.265-FAST',
  'Quillmoor S02E03 1080p HDCAM x264-CAMGROUP',
  'Quillmoor S02E03 1080p WEB H264-HUGE'
];
const SLOW = ['Quillmoor S02E03 720p WEB x264-SLOW'];
const SIZES = {[FAST[2]]: 30 * 1024 ** 3};

const calls = [];

function rss(titles, indexerId){
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:torznab="http://torznab.com/schemas/2015/feed"><channel>
${titles.map(title => {
  const infoHash = hash(title);
  const magnet = `magnet:?xt=urn:btih:${infoHash}&dn=${encodeURIComponent(title)}`;
  return `<item><title>${xmlEscape(title)}</title><guid>${infoHash}</guid>
<jackettindexer id="${indexerId}">${indexerId}</jackettindexer><size>${SIZES[title] || 2e9}</size><type>public</type>
<link>http://jackett.test/dl/${indexerId}/${infoHash}</link>
<torznab:attr name="seeders" value="50"/><torznab:attr name="infohash" value="${infoHash}"/>
<torznab:attr name="magneturl" value="${xmlEscape(magnet)}"/></item>`;
}).join('\n')}
</channel></rss>`;
}

const INDEXERS = `<?xml version="1.0" encoding="UTF-8"?><indexers>
${['fast', 'slow'].map(id => `<indexer id="${id}" configured="true"><title>${id}</title><type>public</type>
<caps><searching><search available="yes" supportedParams="q"/><tv-search available="yes" supportedParams="q,season,ep"/><movie-search available="yes" supportedParams="q"/></searching>
<categories><category id="5000" name="TV"/></categories></caps></indexer>`).join('\n')}</indexers>`;

const CINEMETA = {meta: {
  name: 'Quillmoor', releaseInfo: '2022-', imdb_id: 'tt99999901', description: 'A long description',
  videos: [1, 2].flatMap(season => Array.from({length: 10}, (_, i) => ({season, number: i + 1, id: `tt99999901:${season}:${i + 1}`, overview: 'Episode summary', thumbnail: 'https://img/x.jpg'})))
}};

const xml = (body) => new Response(body, {headers: {'content-type': 'application/xml'}});

globalThis.fetch = async (input) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  calls.push(url);
  if(url.host == 'jackett.test'){
    if(url.pathname.startsWith('/dl/'))throw new Error('.torrent download should not happen for public magnets');
    if(url.searchParams.get('t') == 'indexers')return xml(INDEXERS);
    if(url.pathname.includes('/indexers/slow/')){
      await wait(SLOW_MS);
      return xml(rss(SLOW, 'slow'));
    }
    return xml(rss(FAST, 'fast'));
  }
  if(url.host == 'api.real-debrid.com' && url.pathname == '/rest/1.0/torrents'){
    // Progress of the torrents in the account: none
    return new Response('[]', {headers: {'content-type': 'application/json'}});
  }
  if(url.host == 'v3-cinemeta.strem.io'){
    return new Response(JSON.stringify(CINEMETA), {headers: {'content-type': 'application/json'}});
  }
  throw new Error(`Unexpected fetch ${url}`);
};

const jackettio = await import('../src/lib/jackettio.js');
const jackett = await import('../src/lib/jackett.js');
const {default: cache} = await import('../src/lib/cache.js');

// Real-Debrid: no cache check, only the progress of the account's torrents is requested
const userConfig = {debridId: 'realdebrid', debridApiKey: 'k', qualities: [0, 720, 1080], indexers: ['all'], maxTorrents: 10, maxFileSizeGb: 20};
const titlesOf = (streams) => streams.map(stream => stream.title.split('\n')[0]);

test('responds without waiting for the slow indexer, then serves its cached results', async () => {
  const start = Date.now();
  const first = await jackettio.getStreams({...userConfig}, 'series', 'tt99999901:2:3', 'http://addon.test');
  const elapsed = Date.now() - start;

  assert.ok(elapsed < SLOW_MS, `took ${elapsed}ms, the slow indexer was awaited`);
  assert.ok(titlesOf(first).includes(FAST[0]));
  assert.ok(!titlesOf(first).includes(SLOW[0]));

  // The slow search finishes in the background and is cached
  await wait(SLOW_MS + 300);
  const second = await jackettio.getStreams({...userConfig}, 'series', 'tt99999901:2:3', 'http://addon.test');
  assert.ok(titlesOf(second).includes(SLOW[0]));

  // Magnet fast path: no .torrent file downloaded
  assert.ok(!calls.some(url => url.pathname.startsWith('/dl/')));
});

test('labels and filters', async () => {
  const streams = await jackettio.getStreams({...userConfig}, 'series', 'tt99999901:2:3', 'http://addon.test');
  const titles = titlesOf(streams);

  // CAM hidden by default, 30 GB episode above the 20 GB limit
  assert.ok(!titles.includes(FAST[1]));
  assert.ok(!titles.includes(FAST[2]));
  const dv = streams.find(stream => stream.title.startsWith(FAST[0]));
  assert.match(dv.title, /✨ DV HDR10/);

  // Filters can be turned off
  const all = titlesOf(await jackettio.getStreams({...userConfig, excludeLowQuality: false, maxFileSizeGb: 0}, 'series', 'tt99999901:2:3', 'http://addon.test'));
  assert.ok(all.includes(FAST[1]));
  assert.ok(all.includes(FAST[2]));

  assert.ok(jackettio.isLowQuality('Movie 2025 HDTS x264'));
  assert.ok(jackettio.isLowQuality('Movie.2025.CAM.mkv'));
  assert.ok(!jackettio.isLowQuality('Movie 2025 1080p WEB-DL'));
  assert.ok(!jackettio.isLowQuality('Show.S01E01.1080p.WEB.ts'));
});

test('stale results are served immediately and refreshed in the background', async () => {
  const indexer = {id: 'fast', searching: {series: {available: true, supportedParams: ['q']}}};
  const key = 'jackettItems:5:fast:serie:Stale Show';
  const staleItem = {name: 'Stale Show S01 1080p', guid: 'stale', size: 1, link: 'magnet:?xt=urn:btih:' + hash('stale')};
  await cache.set(key, {items: [staleItem], freshUntil: Date.now() - 1000}, {ttl: 3600});

  const before = calls.length;
  const items = await jackett.searchSerieTorrents({indexer, name: 'Stale Show'});
  assert.deepEqual(items.map(item => item.name), ['Stale Show S01 1080p']);

  await wait(100);
  assert.ok(calls.slice(before).some(url => url.searchParams.get('q') == 'Stale Show'), 'background refresh not started');
  const refreshed = await cache.get(key);
  assert.ok(refreshed.freshUntil > Date.now());
  assert.ok(refreshed.items.some(item => item.name == FAST[0]));
});

test('identical concurrent searches share one request', async () => {
  const indexer = {id: 'fast', searching: {series: {available: true, supportedParams: ['q']}}};
  const before = calls.length;
  await Promise.all([1, 2, 3].map(() => jackett.searchSerieTorrents({indexer, name: 'Shared Search'})));
  assert.equal(calls.slice(before).filter(url => url.searchParams.get('q') == 'Shared Search').length, 1);
});

test('search results are cached with only the used fields, and give the same torrents', async () => {
  const indexer = {id: 'fast', searching: {series: {available: true, supportedParams: ['q']}}};
  const fresh = await jackett.searchSerieTorrents({indexer, name: 'Compact Show'});
  const before = calls.length;
  const cached = await jackett.searchSerieTorrents({indexer, name: 'Compact Show'});
  assert.equal(calls.length, before, 'the second search should come from the cache');
  assert.deepEqual(cached, fresh);

  const first = cached.find(item => item.name == FAST[0]);
  assert.equal(first.guid, hash(FAST[0]));
  assert.equal(first.id, crypto.createHash('sha1').update(hash(FAST[0])).digest('hex'));
  assert.equal(first.link, `http://jackett.test/dl/fast/${hash(FAST[0])}`);
  assert.ok(first.magnetUrl.startsWith('magnet:?xt=urn:btih:'));
  assert.equal(first.infoHash, hash(FAST[0]));
  assert.equal(first.indexerId, 'fast');
  assert.equal(first.seeders, 50);
  assert.equal(first.size, 2e9);
  assert.equal(first.type, 'public');

  const entry = await cache.get('jackettItems:5:fast:serie:Compact Show');
  assert.deepEqual(Object.keys(entry.items[0]).sort(), ['guid', 'infoHash', 'link', 'magnetUrl', 'name', 'seeders', 'size', 'type']);
});

test('series metadata is cached without descriptions and pictures', async () => {
  await jackettio.getStreams({...userConfig}, 'series', 'tt99999901:1:4', 'http://addon.test');
  const cached = await cache.get('cinemeta:2:series:tt99999901');
  assert.equal(cached.meta.name, 'Quillmoor');
  assert.equal(cached.meta.description, undefined);
  assert.deepEqual(cached.meta.videos[0], {season: 1, number: 1, id: 'tt99999901:1:1'});
});
