import config from './config.js';
import cache from './cache.js';
import {getIndexers} from './jackett.js';
import {getIndexerHealth} from './jackettio.js';
import {bytesToSize} from './util.js';

const startedAt = Date.now();

/**
 * State of the addon for the /status page. Contains no secret (no API keys, no user config).
 */
export async function getStatus(version){
  const health = getIndexerHealth();
  let jackettError = '';
  const indexers = await getIndexers().catch(err => {
    jackettError = `${err.message || err}`.split('\n')[0];
    return [];
  });

  const describe = (id, title, extra = {}) => {
    const h = health[id] || {};
    return {
      id,
      title,
      ...extra,
      status: h.skippedUntil ? 'skipped' : (h.failures ? 'failing' : (h.lastSuccessAt ? 'ok' : 'unused')),
      failures: h.failures || 0,
      skippedUntil: h.skippedUntil || 0,
      lastError: h.lastError || '',
      lastFailureAt: h.lastFailureAt || 0,
      lastSuccessAt: h.lastSuccessAt || 0,
      lastDurationMs: h.lastDuration || 0
    };
  };

  const indexerIds = new Set(indexers.map(indexer => indexer.id));
  return {
    version,
    startedAt,
    uptimeSec: Math.round((Date.now() - startedAt) / 1000),
    node: process.version,
    jackett: {ok: !jackettError, error: jackettError, indexers: indexers.length},
    indexers: indexers.map(indexer => describe(indexer.id, indexer.title, {
      movies: indexer.searching.movie.available,
      series: indexer.searching.series.available
    })),
    // Sources that are not Jackett indexers (TorBox search ...)
    sources: Object.keys(health).filter(id => !indexerIds.has(id)).map(id => describe(id, id)),
    cache: await cache.stats().catch(err => ({error: `${err.message || err}`})),
    settings: {
      indexerGraceSec: config.indexerGraceSec,
      indexerFailureLimit: config.indexerFailureLimit,
      indexerCooldownSec: config.indexerCooldownSec,
      slowIndexerSec: config.slowIndexerDuration / 1000
    }
  };
}

const escapeHtml = (value) => `${value ?? ''}`.replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));

function ago(timestamp){
  if(!timestamp)return '-';
  const seconds = Math.round((Date.now() - timestamp) / 1000);
  if(seconds < 60)return `${seconds}s ago`;
  if(seconds < 3600)return `${Math.round(seconds / 60)} min ago`;
  if(seconds < 86400)return `${Math.round(seconds / 3600)} h ago`;
  return `${Math.round(seconds / 86400)} d ago`;
}

function duration(seconds){
  const d = Math.floor(seconds / 86400), h = Math.floor(seconds % 86400 / 3600), m = Math.floor(seconds % 3600 / 60);
  return [d && `${d}d`, (d || h) && `${h}h`, `${m}min`].filter(Boolean).join(' ');
}

const BADGES = {
  ok: ['success', 'OK'],
  failing: ['warning', 'Failing'],
  skipped: ['danger', 'Skipped'],
  unused: ['secondary', 'Not used yet']
};

function row(item){
  const [color, label] = BADGES[item.status];
  const skipped = item.skippedUntil ? ` until ${new Date(item.skippedUntil).toLocaleTimeString('en-GB')}` : '';
  const types = [item.movies && 'movies', item.series && 'series'].filter(Boolean).join(', ');
  return `<tr>
    <td>${escapeHtml(item.title)}${types ? `<div class="small text-muted">${escapeHtml(types)}</div>` : ''}</td>
    <td><span class="badge text-bg-${color}">${label}${escapeHtml(skipped)}</span>${item.failures ? `<div class="small text-muted">${item.failures} failure(s) in a row</div>` : ''}</td>
    <td class="small">${escapeHtml(ago(item.lastSuccessAt))}${item.lastDurationMs ? `<div class="text-muted">last answer ${(item.lastDurationMs / 1000).toFixed(1)}s</div>` : ''}</td>
    <td class="small">${item.lastError ? `${escapeHtml(item.lastError)}<div class="text-muted">${escapeHtml(ago(item.lastFailureAt))}</div>` : '-'}</td>
  </tr>`;
}

export function renderStatus(status, addonName){
  const table = (items) => items.length ? `<div class="table-responsive"><table class="table table-sm align-middle">
    <thead><tr><th>Name</th><th>Status</th><th>Last success</th><th>Last error</th></tr></thead>
    <tbody>${items.map(row).join('')}</tbody></table></div>` : '<p class="text-muted">None</p>';
  const cacheInfo = status.cache.error
    ? `<span class="text-danger">${escapeHtml(status.cache.error)}</span>`
    : `${escapeHtml(status.cache.type)}, ${status.cache.entries} entries${status.cache.sizeBytes ? `, ${escapeHtml(bytesToSize(status.cache.sizeBytes))}` : ''}`;
  return `<!doctype html>
<html lang="en" data-bs-theme="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(addonName)} status</title><link rel="icon" href="/icon"><link href="/css/bootstrap.min.css" rel="stylesheet">
<style>.container{max-width:900px}</style></head>
<body><div class="container my-5">
<h1 class="mb-1">${escapeHtml(addonName)} <span style="font-size:.6em">v${escapeHtml(status.version)}</span></h1>
<p class="text-muted">Up for ${escapeHtml(duration(status.uptimeSec))} · Node ${escapeHtml(status.node)} · <a href="/status.json">JSON</a></p>
<div class="row g-3 mb-4">
  <div class="col-md-6"><div class="p-3 rounded bg-dark-subtle"><div class="small text-muted">Jackett</div>${status.jackett.ok ? `<span class="badge text-bg-success">OK</span> ${status.jackett.indexers} indexers` : `<span class="badge text-bg-danger">Error</span> ${escapeHtml(status.jackett.error)}`}</div></div>
  <div class="col-md-6"><div class="p-3 rounded bg-dark-subtle"><div class="small text-muted">Cache</div>${cacheInfo}</div></div>
</div>
<h5>Indexers</h5>${table(status.indexers)}
<h5 class="mt-4">Other sources</h5>${table(status.sources)}
<p class="small text-muted mt-4">Health is kept in memory since the last restart. An indexer is skipped for ${Math.round(status.settings.indexerCooldownSec / 60)} min after ${status.settings.indexerFailureLimit} failed or slow (over ${status.settings.slowIndexerSec}s) searches in a row.</p>
</div></body></html>`;
}
