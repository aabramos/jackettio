import crypto from 'crypto';
import {Parser} from 'xml2js';
import config from './config.js';
import cache from './cache.js';
import {numberPad, parseWords} from './util.js';
import log from './log.js';

const CATEGORY = {
  MOVIE: 2000,
  SERIES: 5000
};

const INDEXERS_CACHE_MS = 5 * 60e3;
const REQUEST_TIMEOUT_MS = 120e3;
// Results are fresh for 36h. After that they are still served (stale) for up to 7 days
// while a refresh runs in the background. Empty results are retried after 1 minute.
const FRESH_MS_FOUND = 36 * 3600e3;
const FRESH_MS_EMPTY = 60e3;
const CACHE_TTL_STALE = 7 * 86400;

let indexersCache = {date: 0, value: null};
// Searches running now, by cache key: identical concurrent searches share one request
const inflight = new Map();

export async function searchMovieTorrents({indexer, name}){
  // The year parameter is buggy with some indexers, results are filtered by year afterwards
  return search(indexer, `movie:${name}`, {t: 'search', cat: CATEGORY.MOVIE, q: name});
}

/**
 * Searches a single episode. Uses the structured tv search (season, ep and imdbid parameters)
 * when the indexer supports it, otherwise a text search "Name S01E05".
 */
export async function searchEpisodeTorrents({indexer, name, imdbId, season, episode}){
  const params = tvSearchParams(indexer, name, imdbId, {season, ep: episode})
    || {t: 'search', cat: CATEGORY.SERIES, q: `${name} S${numberPad(season)}E${numberPad(episode)}`};
  return search(indexer, `episode:${JSON.stringify(params)}`, params);
}

/**
 * Searches a whole season, to find season packs.
 */
export async function searchSeasonTorrents({indexer, name, imdbId, season}){
  const params = tvSearchParams(indexer, name, imdbId, {season})
    || {t: 'search', cat: CATEGORY.SERIES, q: `${name} S${numberPad(season)}`};
  return search(indexer, `season:${JSON.stringify(params)}`, params);
}

/**
 * Searches the series name only, to find complete series packs (S01-S05, Complete ...).
 */
export async function searchSerieTorrents({indexer, name}){
  return search(indexer, `serie:${name}`, {t: 'search', cat: CATEGORY.SERIES, q: name});
}

export async function getIndexers(){

  if(indexersCache.value && Date.now() - indexersCache.date < INDEXERS_CACHE_MS){
    return indexersCache.value;
  }

  const res = await jackettApi(
    '/api/v2.0/indexers/all/results/torznab/api',
    {t: 'indexers', configured: 'true'}
  );

  const indexers = normalizeIndexers(res?.indexers?.indexer || []);
  indexersCache = {date: Date.now(), value: indexers};
  return indexers;

}

function tvSearchParams(indexer, name, imdbId, extra){
  const supported = indexer?.searching?.series?.available ? indexer.searching.series.supportedParams : [];
  if(!Object.keys(extra).every(key => supported.includes(key)))return null;
  const params = {t: 'tvsearch', cat: CATEGORY.SERIES, ...extra};
  if(imdbId && supported.includes('imdbid')){
    params.imdbid = imdbId;
  }else if(supported.includes('q')){
    params.q = name;
  }else{
    return null;
  }
  return params;
}

async function search(indexer, key, params){

  const indexerId = indexer?.id || indexer || 'all';
  const cacheKey = `jackettItems:5:${indexerId}:${key}`;
  const entry = await cache.get(cacheKey);

  let items;
  const validEntry = entry && Array.isArray(entry.items);
  if(validEntry && Date.now() < entry.freshUntil){
    items = entry.items;
  }else if(validEntry && entry.items.length){
    // Stale: answer now, refresh in the background
    items = entry.items;
    fetchItems(indexerId, cacheKey, params).catch(err => log.warn(`Background refresh failed for ${indexerId}: ${err.message || err}`));
  }else{
    items = await fetchItems(indexerId, cacheKey, params);
  }

  return items.map(item => createTorrentItem(expandItem(item, indexerId)));

}

function fetchItems(indexerId, cacheKey, params){
  if(inflight.has(cacheKey))return inflight.get(cacheKey);
  const promise = (async () => {
    const res = await jackettApi(`/api/v2.0/indexers/${indexerId}/results/torznab/api`, params);
    const items = normalizeItems(res?.rss?.channel?.item || [], indexerId).map(item => compactItem(item, indexerId));
    const freshUntil = Date.now() + (items.length ? FRESH_MS_FOUND : FRESH_MS_EMPTY);
    await cache.set(cacheKey, {items, freshUntil}, {ttl: items.length ? CACHE_TTL_STALE : FRESH_MS_EMPTY / 1000});
    return items;
  })().finally(() => inflight.delete(cacheKey));
  inflight.set(cacheKey, promise);
  return promise;
}

/**
 * Search results are cached with only the fields Jackettio uses (about 3 times smaller than the Jackett item).
 * Values that can be found again are left out: guid equal to the link, link equal to the magnet, empty values.
 */
function compactItem(item, indexerId){
  const compact = {
    name: item.name,
    guid: item.guid !== item.link ? item.guid : undefined,
    indexerId: item.indexerId !== indexerId ? item.indexerId : undefined,
    size: item.size,
    link: item.link !== item.magnetUrl ? item.link : undefined,
    seeders: item.seeders,
    peers: item.peers,
    infoHash: item.infoHash,
    magnetUrl: item.magnetUrl,
    type: item.type
  };
  return Object.fromEntries(Object.entries(compact).filter(([, value]) => value !== undefined && value !== '' && value !== 0));
}

function expandItem(item, indexerId){
  const link = item.link ?? item.magnetUrl ?? '';
  return {...item, link, guid: item.guid ?? link, indexerId: item.indexerId ?? indexerId};
}

async function jackettApi(path, query){

  const params = new URLSearchParams(query || {});
  params.set('apikey', config.jackettApiKey);

  const url = `${config.jackettUrl}${path}?${params.toString()}`;
  const safeUrl = url.replace(/apikey=[a-z0-9\-]+/i, 'apikey=****');

  const res = await fetch(url, {signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)});
  const text = await res.text();

  let data;
  if((res.headers.get('content-type') || '').includes('application/json')){
    data = JSON.parse(text);
  }else{
    const parser = new Parser({explicitArray: false, ignoreAttrs: false});
    data = await parser.parseStringPromise(text).catch(() => null);
  }

  if(!data){
    throw new Error(`jackettApi: ${safeUrl} : invalid response (status ${res.status})`);
  }

  if(data.error){
    throw new Error(`jackettApi: ${safeUrl} : ${data.error?.$?.description || data.error}`);
  }

  return data;

}

// XML values with attributes are parsed as {_: value, ...attributes}
const text = (value) => `${(value && typeof value === 'object' ? value._ : value) ?? ''}`.trim();

// Jackett items with the values used by Jackettio (arguments of createTorrentItem)
function normalizeItems(items, indexerId){
  return forceArray(items).filter(item => item && text(item.title)).map(item => {
    item = mergeDollarKeys(item);
    const attr = forceArray(item['torznab:attr'] || []).reduce((obj, item) => {
      if(item?.name)obj[item.name] = item.value;
      return obj;
    }, {});
    const link = text(item.link) || text(attr.magneturl);
    return {
      name: text(item.title),
      guid: text(item.guid) || link || text(item.title),
      indexerId: text(item.jackettindexer?.id) || indexerId,
      size: parseInt(text(item.size)) || 0,
      link,
      seeders: parseInt(text(attr.seeders)) || 0,
      peers: parseInt(text(attr.peers)) || 0,
      infoHash: text(attr.infohash).toLowerCase(),
      magnetUrl: text(attr.magneturl),
      type: text(item.type)
    };
  });
}

/**
 * Search result in the format used by Jackettio (from a Jackett result or a previously played torrent)
 */
export function createTorrentItem({name, guid, indexerId, size, link, seeders, peers, infoHash, magnetUrl, type}){
  name = `${name ?? ''}`;
  guid = `${guid || name}`;
  const quality = name.match(/(2160|1080|720|480|360)p/);
  // Accents removed so that "Português" matches "portugues"
  const titleWords = ` ${parseWords(name.normalize('NFD').replace(/[\u0300-\u036f]/g, '')).join(' ')} `;
  const year = name.replace(quality ? quality[1] : '', '').match(/\b(19\d{2}|20\d{2})\b/);
  return {
    name,
    guid,
    indexerId,
    id: crypto.createHash('sha1').update(guid).digest('hex'),
    size: parseInt(size) || 0,
    link: link || magnetUrl || '',
    seeders: parseInt(seeders || 0) || 0,
    peers: parseInt(peers || 0) || 0,
    infoHash: `${infoHash || ''}`.toLowerCase(),
    magnetUrl: magnetUrl || '',
    type,
    quality: quality ? parseInt(quality[1]) : 0,
    year: year ? parseInt(year[0]) : 0,
    languages: config.languages.filter(lang => titleWords.match(lang.pattern))
  };
}

function normalizeIndexers(items){
  return forceArray(items).map(item => {
    item = mergeDollarKeys(item);
    const searching = item.caps?.searching || {};
    const searchType = (key) => ({
      available: searching[key]?.available == 'yes',
      supportedParams: `${searching[key]?.supportedParams || ''}`.split(',').map(p => p.trim()).filter(Boolean)
    });
    return {
      id: item.id,
      configured: item.configured == 'true',
      title: item.title,
      language: item.language,
      type: item.type,
      categories: forceArray(item.caps?.categories?.category || []).map(category => parseInt(category.id)),
      searching: {
        movie: searchType('movie-search'),
        series: searchType('tv-search')
      }
    };
  });
}

function mergeDollarKeys(item){
  if(item.$){
    item = {...item.$, ...item};
    delete item.$;
  }
  for(let key in item){
    if(item[key] && typeof(item[key]) === 'object'){
      item[key] = mergeDollarKeys(item[key]);
    }
  }
  return item;
}

function forceArray(value){
  return Array.isArray(value) ? value : [value];
}
