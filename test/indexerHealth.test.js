// Failing indexers are skipped for a while, then tried again.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

process.env.DATA_FOLDER = mkdtempSync(path.join(tmpdir(), 'jackettio-test-'));
process.env.JACKETT_URL = 'http://jackett.test';
process.env.JACKETT_API_KEY = 'k';
process.env.INDEXER_GRACE_SEC = '0';
process.env.INDEXER_FAILURE_LIMIT = '2';
process.env.INDEXER_COOLDOWN_SEC = '1';

const INDEXERS = `<?xml version="1.0" encoding="UTF-8"?><indexers>
${['good', 'down'].map(id => `<indexer id="${id}" configured="true"><title>${id}</title><type>public</type>
<caps><searching><search available="yes" supportedParams="q"/><tv-search available="yes" supportedParams="q,season,ep"/><movie-search available="yes" supportedParams="q"/></searching>
<categories><category id="2000" name="Movies"/></categories></caps></indexer>`).join('\n')}</indexers>`;

const EMPTY = '<?xml version="1.0" encoding="UTF-8"?><rss><channel></channel></rss>';
const JACKETT_ERROR = `<?xml version="1.0" encoding="UTF-8"?><error code="900" description="Jackett.Common.IndexerException: Exception (down): Request to https://down.example failed (Error GatewayTimeout) - The tracker seems to be down.&#xA; ---> System.Exception: stack trace line&#xA;   at Jackett.Something"/>`;

const searched = [];
const logs = [];
const originalLog = console.log;
const originalWarn = console.warn;
// Warnings and info lines are both captured
console.log = console.warn = (...args) => { logs.push(args.join(' ')); };

globalThis.fetch = async (input) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  const xml = (body) => new Response(body, {headers: {'content-type': 'application/xml'}});
  if(url.host == 'jackett.test'){
    if(url.searchParams.get('t') == 'indexers')return xml(INDEXERS);
    const id = url.pathname.split('/')[4];
    searched.push(id);
    return xml(id == 'down' ? JACKETT_ERROR : EMPTY);
  }
  if(url.host == 'v3-cinemeta.strem.io'){
    return new Response(JSON.stringify({meta: {name: `Movie ${url.pathname}`, releaseInfo: '2020', imdb_id: 'tt1'}}), {headers: {'content-type': 'application/json'}});
  }
  throw new Error(`Unexpected fetch ${url}`);
};

const jackettio = await import('../src/lib/jackettio.js');
const userConfig = {debridId: 'realdebrid', debridApiKey: 'k', qualities: [0, 720, 1080], indexers: ['all'], maxTorrents: 5};
// A different movie each time so that searches are not cached
let n = 0;
const search = () => jackettio.getStreams({...userConfig}, 'movie', `tt${1000 + (++n)}`, 'http://addon.test');
const downSearches = () => searched.filter(id => id == 'down').length;

test('a failing indexer is skipped after the failure limit, then retried after the cooldown', async () => {
  await search();
  await search();
  assert.equal(downSearches(), 2);

  await search();
  assert.equal(downSearches(), 2, 'the failing indexer should be skipped');
  assert.ok(searched.filter(id => id == 'good').length >= 3);

  await new Promise(resolve => setTimeout(resolve, 1100));
  await search();
  assert.equal(downSearches(), 3, 'retried after the cooldown');
  await search();
  assert.equal(downSearches(), 3, 'one more failure skips it again');

  // Short log lines, without the Jackett stack trace
  const failureLogs = logs.filter(line => line.includes('Indexer down failed'));
  assert.ok(failureLogs.length > 0);
  assert.ok(failureLogs.every(line => !line.includes('stack trace') && line.includes('The tracker seems to be down')), failureLogs[0]);
  console.log = originalLog;
  console.warn = originalWarn;
});
