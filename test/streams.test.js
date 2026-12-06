// End-to-end test of getStreams/getDownload with Jackett, Cinemeta and TorBox replaced by fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

process.env.DATA_FOLDER = mkdtempSync(path.join(tmpdir(), 'jackettio-test-'));
process.env.JACKETT_URL = 'http://jackett.test';
process.env.JACKETT_API_KEY = 'jackett-key';

const hash = (name) => crypto.createHash('sha1').update(name).digest('hex');
const xmlEscape = (str) => str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

// Torrents returned by the indexer for The Crowns of Dawn S2E2 (from the Nuvio screenshot) + valid ones
const RELEASES = [
  'The Keeper of the Crowns The Crowns of Dawn S03 Season 3 1080p WEBRip AAC5.1 10bits x265-Rapta',
  'The Keeper of the Crowns The Crowns of Dawn S03E02 The Gift of Rivers 1080p AMZN WEB-DL DDP5 1 Atmos H 264-FLUX',
  'The Keeper of the Crowns The Crowns of Dawn S03E06 1080p WEB H264-CAKES',
  'The Keeper of the Crowns The Crowns of Dawn S03E02 1080p HEVC x265-MeGusta EZTV',
  'The Keeper of the Crowns The Crowns of Dawn S02E02 1080p HEVC x265-MeGusta',
  'The Keeper of the Crowns The Crowns of Dawn S02 1080p AMZN WEB-DL DDP5.1 H.264-NTb',
  'The Keeper of the Crowns The Crowns of Dawn S02 COMPLETE 1080p WEB-DL x264-INCOMPLETE',
  'The Keeper of the Crowns The Fall of the Tower 2003 1080p BluRay x264'
];

// Kiko S3E18 (Silver is Unbending): part-named packs without season number
const KIKO_RELEASES = [
  'Kiko\'s Curious Journey S03 MULTi 1080p WEB AV1 AAC -Tsundere-Raws (NF)',
  '[Grp] Kiko\'s Curious Journey Silver is Unbending [1080p]',
  '[Grp] Kiko\'s Curious Journey Moonlit Wanderers [1080p]',
  '[Other] Kiko\'s Curious Journey Amber Tide [1080p]',
  'Kiko\'s Curious Journey - S05E18'
];
const partFiles = (count) => Array.from({length: count}, (_, i) => ({name: `[Grp] Kiko - ${String(i + 1).padStart(2, '0')} [1080p].mkv`, size: 1e9 + i}));

// Only found by the TorBox search
const TORBOX_ONLY = 'The Keeper of the Crowns The Crowns of Dawn S02E02 2160p WEB-DL DV HDR10 H265-TBONLY';

const files = (season, episodes) => episodes.map(e => ({
  name: `Crowns.of.Dawn/The.Crowns.of.Dawn.S0${season}E0${e}.1080p.mkv`,
  size: 2e9 + e
}));

// What TorBox has in cache
const TORBOX_CACHE = {
  [hash(RELEASES[5])]: files(2, [1, 2, 3, 4, 5, 6, 7, 8]),
  // Season pack missing episode 2: must not be shown as a valid stream
  [hash(RELEASES[6])]: files(2, [1, 3, 4, 5, 6, 7, 8]),
  [hash(RELEASES[2])]: files(3, [6]),
  [hash(KIKO_RELEASES[2])]: partFiles(48)
};

const calls = [];

function rss(items){
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:torznab="http://torznab.com/schemas/2015/feed"><channel>
${items.map(title => {
  const infoHash = hash(title);
  const magnet = `magnet:?xt=urn:btih:${infoHash}&dn=${encodeURIComponent(title)}`;
  return `<item><title>${xmlEscape(title)}</title><guid>${infoHash}</guid>
<jackettindexer id="tgx">TGx</jackettindexer><size>4000000000</size><type>public</type>
<link>${xmlEscape(magnet)}</link>
<torznab:attr name="seeders" value="${100 + title.length}"/><torznab:attr name="peers" value="5"/>
<torznab:attr name="infohash" value="${infoHash}"/><torznab:attr name="magneturl" value="${xmlEscape(magnet)}"/></item>`;
}).join('\n')}
</channel></rss>`;
}

const INDEXERS = `<?xml version="1.0" encoding="UTF-8"?><indexers>
<indexer id="tgx" configured="true"><title>TGx</title><type>public</type><language>en-US</language>
<caps><searching><search available="yes" supportedParams="q"/><tv-search available="yes" supportedParams="q,season,ep"/><movie-search available="yes" supportedParams="q"/></searching>
<categories><category id="5000" name="TV"/></categories></caps></indexer></indexers>`;

const KIKO_CINEMETA = {
  meta: {
    name: 'Kiko\'s Curious Journey',
    releaseInfo: '2012-',
    imdb_id: 'tt99999903',
    videos: [[1, 26], [2, 48], [3, 39], [4, 39], [5, 38]].flatMap(([season, count]) => Array.from({length: count}, (_, i) => ({season, number: i + 1, id: `tt99999903:${season}:${i + 1}`})))
  }
};

const CINEMETA = {
  meta: {
    name: 'The Keeper of the Crowns: The Crowns of Dawn',
    releaseInfo: '2022-',
    imdb_id: 'tt99999902',
    videos: [1, 2, 3].flatMap(season => Array.from({length: 8}, (_, i) => ({season, number: i + 1, id: `tt99999902:${season}:${i + 1}`})))
  }
};

const json = (data, status = 200) => new Response(JSON.stringify(data), {status, headers: {'content-type': 'application/json'}});

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  calls.push({url, init});

  if(url.host == 'jackett.test'){
    if(url.searchParams.get('t') == 'indexers'){
      return new Response(INDEXERS, {headers: {'content-type': 'application/xml'}});
    }
    const releases = /kiko/i.test(url.searchParams.get('q') || '') ? KIKO_RELEASES : RELEASES;
    return new Response(rss(releases), {headers: {'content-type': 'application/xml'}});
  }

  if(url.host == 'v3-cinemeta.strem.io'){
    return json(url.pathname.includes('tt99999903') ? KIKO_CINEMETA : CINEMETA);
  }

  if(url.host == 'search-api.torbox.app'){
    assert.match(url.pathname, /^\/torrents\/imdb:tt\d+$/);
    assert.equal(url.searchParams.get('check_owned'), 'true');
    const releases = url.pathname.includes('tt99999902') && url.searchParams.get('season') == '2' && url.searchParams.get('episode') == '2'
      ? [TORBOX_ONLY, RELEASES[0]]
      : [];
    return json({success: true, data: {torrents: releases.map(title => ({
      hash: hash(title), raw_title: title, title, magnet: `magnet:?xt=urn:btih:${hash(title)}`,
      size: 3e9, last_known_seeders: 12, cached: false, owned: false
    }))}});
  }

  if(url.host == 'api.torbox.app'){
    const route = url.pathname.replace('/v1/api', '');
    if(route == '/torrents/checkcached'){
      const {hashes} = JSON.parse(init.body);
      const data = hashes.filter(h => TORBOX_CACHE[h]).map(h => ({hash: h, name: 'x', size: 1, files: TORBOX_CACHE[h]}));
      return json({success: true, data});
    }
    if(route == '/torrents/mylist' && !url.searchParams.get('id')){
      // In the account: the single S02E02 release (downloaded) and the TorBox-only release (downloading)
      return json({success: true, data: [
        {id: 7, hash: hash(RELEASES[4]), download_finished: true, download_present: true,
          files: [{id: 0, name: 'Crowns/The.Crowns.of.Dawn.S02E02.1080p.HEVC.mkv', short_name: 'The.Crowns.of.Dawn.S02E02.1080p.HEVC.mkv', size: 9e8}]},
        {id: 8, hash: hash(TORBOX_ONLY), download_finished: false, download_present: false, progress: 0.4, files: []}
      ]});
    }
    if(route == '/torrents/createtorrent'){
      return json({success: true, data: {torrent_id: 42, hash: hash(RELEASES[5])}});
    }
    if(route == '/torrents/mylist' && url.searchParams.get('id') == '42'){
      return json({success: true, data: {
        id: 42, hash: hash(RELEASES[5]), download_finished: true, download_present: true,
        files: TORBOX_CACHE[hash(RELEASES[5])].map((file, i) => ({id: i, name: file.name, short_name: file.name.split('/').pop(), size: file.size}))
      }});
    }
    if(route == '/torrents/requestdl'){
      return json({success: true, data: `https://cdn.torbox.test/${url.searchParams.get('torrent_id')}/${url.searchParams.get('file_id')}`});
    }
  }

  throw new Error(`Unexpected fetch ${url}`);
};

const jackettio = await import('../src/lib/jackettio.js');
const torrentInfos = await import('../src/lib/torrentInfos.js');
const {default: cache} = await import('../src/lib/cache.js');

const userConfig = {
  debridId: 'torbox',
  debridApiKey: 'torbox-key',
  qualities: [0, 720, 1080, 2160],
  indexers: ['all'],
  maxTorrents: 10
};

test('series streams only contain releases with the requested episode', async () => {
  const streams = await jackettio.getStreams({...userConfig}, 'series', 'tt99999902:2:2', 'http://addon.test');
  const titles = streams.map(stream => stream.title.split('\n')[0]);

  assert.ok(!titles.some(title => / S03/.test(title)), `season 3 releases found: ${titles.join(' | ')}`);
  assert.ok(!titles.some(title => /Fall of the Tower/.test(title)));
  assert.ok(!titles.some(title => /INCOMPLETE/.test(title)), 'cached pack without the episode must be removed');
  assert.ok(titles.includes(RELEASES[4]));
  assert.ok(titles.includes(RELEASES[5]));

  const pack = streams.find(stream => stream.title.startsWith(RELEASES[5]));
  assert.match(pack.name, /^\[TB⚡\]/);
  assert.match(pack.title, /📄 The\.Crowns\.of\.Dawn\.S02E02\.1080p\.mkv/);
  assert.equal(pack.behaviorHints.filename, 'The.Crowns.of.Dawn.S02E02.1080p.mkv');

  const single = streams.find(stream => stream.title.startsWith(RELEASES[4]));
  // Already downloaded in the account: instant
  assert.match(single.name, /^\[TB⚡\]/);

  // User config in URLs is base64url (no "/" or "+") and the client IP is not stored
  const encoded = new URL(pack.url).pathname.split('/')[1];
  assert.doesNotMatch(encoded, /[+/=]/);
  assert.equal(JSON.parse(Buffer.from(encoded, 'base64url').toString()).ip, undefined);

  // Structured tv search was used
  assert.ok(calls.some(({url}) => url.host == 'jackett.test' && url.searchParams.get('t') == 'tvsearch' && url.searchParams.get('ep') == '2'));
});

test('download picks the episode file inside the season pack', async () => {
  const streams = await jackettio.getStreams({...userConfig}, 'series', 'tt99999902:2:2', 'http://addon.test');
  const pack = streams.find(stream => stream.title.startsWith(RELEASES[5]));
  const torrentId = new URL(pack.url).pathname.split('/')[5];

  const url = await jackettio.getDownload({...userConfig}, 'series', 'tt99999902:2:2', torrentId);
  // File index 1 is S02E02 in the TorBox file list
  assert.equal(url, 'https://cdn.torbox.test/42/1');
});

test('next episode: the pack played for the previous episode comes first', async () => {
  // The previous test played S02E02 from the RELEASES[5] season pack
  const streams = await jackettio.getStreams({...userConfig}, 'series', 'tt99999902:2:3', 'http://addon.test');
  assert.ok(streams[0].title.startsWith(RELEASES[5]), streams[0].title);
  assert.match(streams[0].title, /▶️ Same release as your last episode/);
  assert.match(streams[0].title, /📄 The\.Crowns\.of\.Dawn\.S02E03\.1080p\.mkv/);
  // Autoplay keeps the same pack
  assert.equal(streams[0].behaviorHints.bingeGroup, `community.stremio.jackettio|${hash(RELEASES[5])}`);
  const single = streams.find(stream => !stream.title.includes('▶️') && / S02E03 /.test(stream.title));
  if(single)assert.doesNotMatch(single.behaviorHints.bingeGroup, /[0-9a-f]{40}/);
});

test('next episode: the previous pack is added even when the search does not return it', async () => {
  const name = 'Crowns of Dawn S02 2160p REMUX PREVIOUS';
  const infoHash = hash(name);
  const infos = await torrentInfos.get({id: 'previous-pack', name, size: 5e10, type: 'public', magnetUrl: `magnet:?xt=urn:btih:${infoHash}&dn=x`});
  const userHash = crypto.createHash('md5').update(userConfig.debridApiKey).digest('hex');
  await cache.set(`lastPack:1:${userHash}:tt99999902`, {torrentId: infos.id, infoHash}, {ttl: 60});

  const streams = await jackettio.getStreams({...userConfig}, 'series', 'tt99999902:2:4', 'http://addon.test');
  const previous = streams.find(stream => stream.title.startsWith(name));
  assert.ok(previous, 'previous pack missing');
  assert.match(previous.title, /▶️ Same release as your last episode/);
  assert.match(previous.url, /\/previous-pack\//);
  assert.equal(streams.find(stream => stream.name.includes('⬇️')), previous);
});

test('anime: part-named packs are shown as unverified after verified releases', async () => {
  const streams = await jackettio.getStreams({...userConfig}, 'series', 'tt99999903:3:18', 'http://addon.test');
  const titles = streams.map(stream => stream.title.split('\n')[0]);

  // Explicit other season, and cached pack with 48 episodes (another part): removed
  assert.ok(!titles.includes(KIKO_RELEASES[4]));
  assert.ok(!titles.includes(KIKO_RELEASES[2]));

  // Verified S03 pack first, then the part-named packs without season, with a warning
  assert.equal(titles[0], KIKO_RELEASES[0]);
  assert.ok(titles.includes(KIKO_RELEASES[1]));
  const diamond = streams.find(stream => stream.title.startsWith(KIKO_RELEASES[1]));
  assert.match(diamond.title, /❔ Season not verified/);
  assert.doesNotMatch(streams[0].title, /❔/);
});

test('TorBox search results are merged and validated like Jackett results', async () => {
  const streams = await jackettio.getStreams({...userConfig}, 'series', 'tt99999902:2:2', 'http://addon.test');
  const titles = streams.map(stream => stream.title.split('\n')[0]);

  const torboxOnly = streams.find(stream => stream.title.startsWith(TORBOX_ONLY));
  assert.ok(torboxOnly, 'TorBox search result missing');
  assert.match(torboxOnly.title, /⚙️ torbox/);
  // The season 3 release also returned by TorBox is still rejected
  assert.ok(!titles.includes(RELEASES[0]));

  // Can be disabled
  const withoutSearch = await jackettio.getStreams({...userConfig, torboxSearch: false}, 'series', 'tt99999902:2:2', 'http://addon.test');
  assert.ok(!withoutSearch.some(stream => stream.title.startsWith(TORBOX_ONLY)));
});

test('torrents in the TorBox account: downloaded ones are instant, others come first among uncached', async () => {
  const streams = await jackettio.getStreams({...userConfig}, 'series', 'tt99999902:2:2', 'http://addon.test');

  const downloaded = streams.find(stream => stream.title.startsWith(RELEASES[4]));
  assert.match(downloaded.name, /⚡/);
  assert.match(downloaded.title, /📥 Already in your debrid account/);
  assert.match(downloaded.title, /📄 The\.Crowns\.of\.Dawn\.S02E02\.1080p\.HEVC\.mkv/);

  const downloading = streams.find(stream => stream.title.startsWith(TORBOX_ONLY));
  assert.match(downloading.name, /⬇️/);
  // First uncached torrent, after the release of the previous episode (set by an earlier test)
  assert.equal(streams.find(stream => stream.name.includes('⬇️') && !stream.title.includes('▶️')), downloading);
});
