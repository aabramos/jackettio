// Debrid modules against mocked APIs: request flow, file lists and error mapping.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

process.env.DATA_FOLDER = mkdtempSync(path.join(tmpdir(), 'jackettio-test-'));

const {ERROR} = await import('../src/lib/debrid/const.js');
const {default: RealDebrid} = await import('../src/lib/debrid/realdebrid.js');
const {default: AllDebrid} = await import('../src/lib/debrid/alldebrid.js');
const {default: Premiumize} = await import('../src/lib/debrid/premiumize.js');
const {default: StremThru} = await import('../src/lib/debrid/stremthru.js');
const {default: TorBox} = await import('../src/lib/debrid/torbox.js');

const HASH = 'a'.repeat(40);
let routes = {};
let calls = [];

const json = (data, status = 200) => new Response(JSON.stringify(data), {status, headers: {'content-type': 'application/json'}});

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  const key = `${init.method || 'GET'} ${url.host}${url.pathname}`;
  calls.push({key, url, init});
  const handler = routes[key];
  if(!handler)throw new Error(`Unexpected request ${key}`);
  return typeof handler === 'function' ? handler(url, init) : json(handler);
};

const mock = (table) => { routes = table; calls = []; };

test('Real-Debrid: add magnet, select files, unrestrict the episode link', async () => {
  const rd = new RealDebrid({debridApiKey: 'k', ip: '1.2.3.4'});
  const files = [{id: 1, path: '/Show/S01E01.mkv', bytes: 100, selected: 1}, {id: 2, path: '/Show/S01E02.mkv', bytes: 200, selected: 1}];
  let selected = false;
  mock({
    'GET api.real-debrid.com/rest/1.0/torrents': [],
    'POST api.real-debrid.com/rest/1.0/torrents/addMagnet': {id: 'RD1'},
    'GET api.real-debrid.com/rest/1.0/torrents/info/RD1': () => json(selected
      ? {id: 'RD1', status: 'downloaded', files, links: ['https://rd/l1', 'https://rd/l2']}
      : {id: 'RD1', status: 'waiting_files_selection', files}),
    'POST api.real-debrid.com/rest/1.0/torrents/selectFiles/RD1': () => { selected = true; return new Response(null, {status: 204}); },
    'POST api.real-debrid.com/rest/1.0/unrestrict/link': (url, init) => json({download: `https://download/${init.body.get('link').split('/').pop()}`})
  });

  const result = await rd.getFilesFromMagnet(`magnet:?xt=urn:btih:${HASH}`, HASH);
  assert.deepEqual(result.map(f => [f.name, f.path, f.id]), [['S01E01.mkv', '/Show/S01E01.mkv', 'RD1:1'], ['S01E02.mkv', '/Show/S01E02.mkv', 'RD1:2']]);
  assert.equal(await rd.getDownload(result[1]), 'https://download/l2');
  // The client IP is sent with the requests
  assert.equal(calls.find(c => c.key.endsWith('unrestrict/link')).init.body.get('ip'), '1.2.3.4');
});

test('Real-Debrid: video files are selected whatever the case of their extension', async () => {
  const rd = new RealDebrid({debridApiKey: 'k'});
  const selections = [];
  const run = async (files) => {
    let selected = false;
    mock({
      'GET api.real-debrid.com/rest/1.0/torrents/info/RD2': () => json(selected
        ? {id: 'RD2', status: 'downloaded', files: files.map(f => ({...f, selected: 1})), links: files.map((f, i) => `https://rd/l${i}`)}
        : {id: 'RD2', status: 'waiting_files_selection', files}),
      'POST api.real-debrid.com/rest/1.0/torrents/selectFiles/RD2': (url, init) => { selected = true; selections.push(init.body.get('files')); return new Response(null, {status: 204}); },
      'POST api.real-debrid.com/rest/1.0/unrestrict/link': () => json({download: 'https://download/x'})
    });
    await rd.getDownload({id: 'RD2:1'});
  };
  await run([{id: 1, path: '/Show.S01E01.MKV', bytes: 100}, {id: 2, path: '/Show.nfo', bytes: 1}, {id: 3, path: '/Show.S01E02.Mp4', bytes: 100}]);
  await run([{id: 1, path: '/Show.iso', bytes: 100}]);
  assert.deepEqual(selections, ['1,3', 'all']);
});

test('Real-Debrid: errors', async () => {
  const rd = new RealDebrid({debridApiKey: 'k'});
  mock({'GET api.real-debrid.com/rest/1.0/torrents': {error: 'bad_token', error_code: 8}});
  await assert.rejects(rd.getProgressTorrents([]), {message: ERROR.EXPIRED_API_KEY});
  mock({'GET api.real-debrid.com/rest/1.0/torrents': () => new Response('<html>down</html>', {status: 503})});
  await assert.rejects(rd.getProgressTorrents([]), /Invalid RD api result/);
});

test('AllDebrid: v4.1 status and files tree', async () => {
  const ad = new AllDebrid({debridApiKey: 'k'});
  mock({
    'POST api.alldebrid.com/v4/magnet/upload': {status: 'success', data: {magnets: [{id: 9}]}},
    'POST api.alldebrid.com/v4.1/magnet/status': {status: 'success', data: {magnets: {id: 9, status: 'Ready', statusCode: 4}}},
    'POST api.alldebrid.com/v4/magnet/files': {status: 'success', data: {magnets: [{id: '9', files: [
      {n: 'Show S01', e: [{n: 'S01E01.mkv', s: 100, l: 'https://ad/l1'}, {n: 'Subs', e: [{n: 'en.srt', s: 1, l: 'https://ad/s'}]}]}
    ]}]}},
    'GET api.alldebrid.com/v4/link/unlock': (url) => json({status: 'success', data: {link: `${url.searchParams.get('link')}/unlocked`}})
  });
  const files = await ad.getFilesFromMagnet(`magnet:?xt=urn:btih:${HASH}`, HASH);
  assert.deepEqual(files.map(f => [f.name, f.path, f.url]), [
    ['S01E01.mkv', 'Show S01/S01E01.mkv', 'https://ad/l1'],
    ['en.srt', 'Show S01/Subs/en.srt', 'https://ad/s']
  ]);
  assert.equal(await ad.getDownload(files[0]), 'https://ad/l1/unlocked');
});

test('AllDebrid: former status format, not ready, errors', async () => {
  const ad = new AllDebrid({debridApiKey: 'k'});
  mock({
    'POST api.alldebrid.com/v4/magnet/upload': {status: 'success', data: {magnets: [{id: 9}]}},
    'POST api.alldebrid.com/v4.1/magnet/status': {status: 'success', data: {magnets: {id: 9, status: 'Ready', links: [{filename: 'a.mkv', size: 1, link: 'https://ad/a'}]}}}
  });
  assert.equal((await ad.getFilesFromHash(HASH))[0].url, 'https://ad/a');

  mock({
    'POST api.alldebrid.com/v4/magnet/upload': {status: 'success', data: {magnets: [{id: 9}]}},
    'POST api.alldebrid.com/v4.1/magnet/status': {status: 'success', data: {magnets: {id: 9, status: 'Downloading', statusCode: 1}}}
  });
  await assert.rejects(ad.getFilesFromHash(HASH), {message: ERROR.NOT_READY});

  mock({'POST api.alldebrid.com/v4/magnet/upload': {status: 'error', error: {code: 'AUTH_BAD_APIKEY'}}});
  await assert.rejects(ad.getFilesFromHash(HASH), {message: ERROR.EXPIRED_API_KEY});
  mock({'POST api.alldebrid.com/v4/magnet/upload': () => new Response('oops', {status: 502})});
  await assert.rejects(ad.getFilesFromHash(HASH), /HTTP_502/);
});

test('Premiumize: cache check keeps the torrents order', async () => {
  const pm = new Premiumize({debridApiKey: 'k'});
  const torrents = ['b', 'c', 'd'].map(c => ({infos: {infoHash: c.repeat(40)}}));
  mock({'GET www.premiumize.me/api/cache/check': (url) => {
    assert.deepEqual(url.searchParams.getAll('items[]'), torrents.map(t => t.infos.infoHash));
    return json({status: 'success', response: [true, false, true]});
  }});
  assert.deepEqual(await pm.getTorrentsCached(torrents), [torrents[0], torrents[2]]);
  mock({'GET www.premiumize.me/api/cache/check': {status: 'error', message: 'Not logged in.'}});
  await assert.rejects(pm.getTorrentsCached(torrents), {message: ERROR.EXPIRED_API_KEY});
});

test('StremThru: cache check with files, magnet files, link generation, errors', async () => {
  assert.throws(() => new StremThru({debridApiKey: 'k'}), /StremThru URL is not configured/);
  const st = new StremThru({debridApiKey: 'k', stremthruUrl: 'http://st.local:8080/', stremthruStore: 'realdebrid'});
  assert.equal(st.shortName, 'RD');
  st.setStremioId('tt1:1:2');
  const torrents = [{infos: {infoHash: HASH}}, {infos: {infoHash: 'b'.repeat(40)}}];
  mock({
    'GET st.local:8080/v0/store/magnets/check': (url, init) => {
      assert.equal(url.searchParams.get('sid'), 'tt1:1:2');
      assert.equal(url.searchParams.has('client_ip'), false);
      assert.equal(init.headers['X-StremThru-Store-Name'], 'realdebrid');
      return json({data: {items: [
        {hash: HASH.toUpperCase(), status: 'cached', files: [{index: 0, name: 'S01E02.mkv', path: '/Show/S01E02.mkv', size: 5}]},
        {hash: 'b'.repeat(40), status: 'downloading', files: []}
      ]}});
    },
    'POST st.local:8080/v0/store/magnets': {data: {id: 'm1', status: 'downloaded', files: [{index: 3, name: 'S01E02.mkv', path: '/Show/S01E02.mkv', size: 5, link: 'https://st/link'}]}},
    'POST st.local:8080/v0/store/link/generate': (url, init) => json({data: {link: `${JSON.parse(init.body).link}/direct`}})
  });
  const cached = await st.getTorrentsCached(torrents);
  assert.deepEqual(cached, [torrents[0]]);
  assert.equal(torrents[0].cachedFiles[0].path, '/Show/S01E02.mkv');

  const files = await st.getFilesFromHash(HASH);
  assert.equal(files[0].id, 'm1:3');
  assert.equal(await st.getDownload(files[0]), 'https://st/link/direct');
  await assert.rejects(st.getDownload({...files[0], ready: false}), {message: ERROR.NOT_READY});

  mock({'POST st.local:8080/v0/store/magnets': {error: {code: 'UNAUTHORIZED', message: 'bad key'}}});
  await assert.rejects(st.getFilesFromHash(HASH), {message: ERROR.EXPIRED_API_KEY});
  mock({'POST st.local:8080/v0/store/magnets': {error: {code: 'FORBIDDEN', message: 'An email has been sent'}}});
  await assert.rejects(st.getFilesFromHash(HASH), {message: ERROR.TWO_FACTOR_AUTH});
});

test('TorBox: queued torrent, not ready, errors', async () => {
  const tb = new TorBox({debridApiKey: 'k', ip: '8.8.8.8'});
  mock({
    'GET api.torbox.app/v1/api/torrents/mylist': {success: true, data: []},
    // Active downloads limit: the torrent is queued, no torrent id
    'POST api.torbox.app/v1/api/torrents/createtorrent': {success: true, data: {queued_id: 4}}
  });
  await assert.rejects(tb.getFilesFromHash(HASH), {message: ERROR.NOT_READY});

  mock({
    'GET api.torbox.app/v1/api/torrents/mylist': (url) => json({success: true, data: url.searchParams.get('id')
      ? {id: 3, hash: HASH, download_finished: false, download_present: false, files: [{id: 0, name: 'Show/S01E01.mkv', size: 1}]}
      : [{id: 3, hash: HASH}]})
  });
  const files = await tb.getFilesFromHash(HASH);
  assert.deepEqual([files[0].id, files[0].ready, files[0].path], ['3:0', false, 'Show/S01E01.mkv']);
  await assert.rejects(tb.getDownload(files[0]), {message: ERROR.NOT_READY});

  mock({'GET api.torbox.app/v1/api/torrents/mylist': () => json({success: false, error: 'BAD_TOKEN', detail: 'Invalid'}, 403)});
  await assert.rejects(tb.getFilesFromHash(HASH), {message: ERROR.EXPIRED_API_KEY});

});
