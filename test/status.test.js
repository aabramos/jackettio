import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

process.env.DATA_FOLDER = mkdtempSync(path.join(tmpdir(), 'jackettio-test-'));
process.env.JACKETT_URL = 'http://jackett.test';
process.env.JACKETT_API_KEY = 'secret-jackett-key';
process.env.INDEXER_GRACE_SEC = '0';
process.env.INDEXER_FAILURE_LIMIT = '1';

const INDEXERS = `<?xml version="1.0" encoding="UTF-8"?><indexers>
${['good', 'down'].map(id => `<indexer id="${id}" configured="true"><title>${id == 'good' ? 'Good &lt;b&gt;' : 'Down'}</title><type>public</type>
<caps><searching><search available="yes" supportedParams="q"/><tv-search available="yes" supportedParams="q,season,ep"/><movie-search available="yes" supportedParams="q"/></searching>
<categories><category id="2000" name="Movies"/></categories></caps></indexer>`).join('\n')}</indexers>`;

globalThis.fetch = async (input) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  const xml = (body) => new Response(body, {headers: {'content-type': 'application/xml'}});
  if(url.host == 'jackett.test'){
    if(url.searchParams.get('t') == 'indexers')return xml(INDEXERS);
    if(url.pathname.includes('/down/'))return xml('<?xml version="1.0"?><error code="900" description="Jackett.Common.IndexerException: Exception (down): Request to https://down.example failed - The tracker seems to be down."/>');
    return xml('<?xml version="1.0"?><rss><channel></channel></rss>');
  }
  if(url.host == 'v3-cinemeta.strem.io'){
    return new Response(JSON.stringify({meta: {name: 'Movie', releaseInfo: '2020', imdb_id: 'tt1'}}), {headers: {'content-type': 'application/json'}});
  }
  throw new Error(`Unexpected fetch ${url}`);
};

const jackettio = await import('../src/lib/jackettio.js');
const {getStatus, renderStatus} = await import('../src/lib/status.js');

test('status page shows indexer health and cache, without secrets', async () => {
  await jackettio.getStreams({debridId: 'realdebrid', debridApiKey: 'secret-debrid-key', qualities: [0, 1080], indexers: ['all'], maxTorrents: 5}, 'movie', 'tt1', 'http://addon.test');

  const status = await getStatus('1.11.0');
  const good = status.indexers.find(i => i.id == 'good');
  const down = status.indexers.find(i => i.id == 'down');
  assert.equal(good.status, 'ok');
  assert.equal(down.status, 'skipped');
  assert.match(down.lastError, /The tracker seems to be down/);
  assert.equal(status.cache.type, 'sqlite');
  assert.ok(status.cache.entries > 0);
  assert.equal(status.jackett.ok, true);

  const html = renderStatus(status, 'Jackettio');
  assert.match(html, /Skipped until/);
  assert.match(html, /limit 1 GB \(\d+% used\)/);
  assert.equal(status.settings.logLevel, 'info');
  assert.match(html, /Good &lt;b&gt;/, 'indexer titles must be escaped');
  const all = html + JSON.stringify(status);
  assert.doesNotMatch(all, /secret-jackett-key|secret-debrid-key/);
});
