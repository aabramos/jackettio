import pLimit from 'p-limit';
import {sortBy, bytesToSize, wait, promiseTimeout, encodeUserConfig} from './util.js';
import config from './config.js';
import cache from './cache.js';
import {updateUserConfigWithMediaFlowIp, applyMediaflowProxyIfNeeded} from './mediaflowProxy.js';
import * as meta from './meta.js';
import * as jackett from './jackett.js';
import * as debrid from './debrid.js';
import * as torrentInfos from './torrentInfos.js';
import {parseRelease, titleMatches, matchEpisode, locateEpisodeFile, applySeasonInference, absoluteEpisodeNumber, isVideoFile} from './releaseParser.js';
import {sanitizeUserConfig} from './userConfig.js';

// Indexer health: after several failed or slow searches in a row, an indexer is skipped for a while
const indexerHealth = {};

const actionInProgress = {
  getTorrents: {},
  getDownload: {}
};

// Codec, source and audio shown in the stream description
function extractMediaInfo(name){
  const find = (patterns) => (patterns.find(([pattern]) => pattern.test(name)) || [null, ''])[1];
  return {
    codecInfo: find([
      [/\bhevc\b|\b[xh][ .]?265\b/i, 'H265'],
      [/\bavc\b|\b[xh][ .]?264\b/i, 'H264'],
      [/\bav1\b/i, 'AV1']
    ]),
    sourceInfo: find([
      [/remux/i, 'REMUX'],
      [/blu-?ray|bdrip/i, 'BLURAY'],
      [/web[ ._-]?dl/i, 'WEB-DL'],
      [/webrip/i, 'WEBRIP'],
      [/\bweb\b/i, 'WEB'],
      [/hdtv/i, 'HDTV'],
      [/dvdrip/i, 'DVDRIP']
    ]),
    audioInfo: find([
      [/dts[ ._-]?hd/i, 'DTS-HD'],
      [/dts[ ._-]?x/i, 'DTS:X'],
      [/atmos/i, 'ATMOS'],
      [/truehd/i, 'TRUEHD'],
      [/dd\+|ddp|e[-_]?ac[-_]?3/i, 'DD+'],
      [/\bdd\b|\bac3\b/i, 'DD'],
      [/\bdts\b/i, 'DTS'],
      [/\baac/i, 'AAC']
    ]),
    // Several values can apply (Dolby Vision with an HDR10 fallback layer, 10-bit ...)
    videoInfo: [
      [/\b(dv|dovi|dolby[ ._-]?vision)\b/i, 'DV'],
      [/\bhdr10(\+|plus)/i, 'HDR10+'],
      [/\bhdr10(?![+p])/i, 'HDR10'],
      [/\bhdr\b(?![ ._-]?10)/i, 'HDR'],
      [/\b10[ ._-]?bits?\b/i, '10-bit']
    ].filter(([pattern]) => pattern.test(name)).map(([, label]) => label)
  };
}

// Camera recordings and screeners
const LOW_QUALITY_PATTERN = /(^|[^a-z0-9])(cam|camrip|hdcam|hdts|telesync|ts|tc|hdtc|telecine|scr|screener|dvdscr|bdscr|r5)([^a-z0-9]|$)/i;

export function isLowQuality(name){
  // "TS" is also a video file extension: only check the release name without extension
  return LOW_QUALITY_PATTERN.test(`${name || ''}`.replace(/\.(ts|m2ts)$/i, ''));
}

function parseStremioId(stremioId){
  const [id, season, episode] = `${stremioId}`.split(':');
  return {id, season: parseInt(season || 0), episode: parseInt(episode || 0)};
}

async function getMetaInfos(type, stremioId, language){
  const {id, season, episode} = parseStremioId(stremioId);
  if(type == 'movie'){
    return meta.getMovieById(id, language);
  }else if(type == 'series'){
    const metaInfos = await meta.getEpisodeById(id, season, episode, language);
    metaInfos.absoluteEpisode = absoluteEpisodeNumber(metaInfos.episodes, season, episode);
    return metaInfos;
  }else{
    throw new Error(`Unsupported type ${type}`);
  }
}

function episodeTarget(metaInfos){
  const episodeCounts = {};
  (metaInfos.episodes || []).filter(e => e.season > 0).forEach(e => episodeCounts[e.season] = (episodeCounts[e.season] || 0) + 1);
  return {
    season: metaInfos.season,
    episode: metaInfos.episode,
    absoluteEpisode: metaInfos.absoluteEpisode || 0,
    names: metaInfos.names?.length ? metaInfos.names : [metaInfos.name],
    seasonNames: metaInfos.seasonNames || {},
    episodeCounts
  };
}

// Releases without season information are shown after the verified ones, with a warning
const VERIFIED_MATCHES = ['episode', 'pack'];

// Last pack played by a user for a series, used for the next episodes
const LAST_PACK_TTL = 7 * 86400;
const lastPackKey = (userHash, seriesId) => `lastPack:1:${userHash}:${seriesId}`;

function continuedFirst(torrents){
  return torrents.filter(t => t.continued).concat(torrents.filter(t => !t.continued));
}

function isPack(torrent){
  const videos = (files) => (files || []).filter(file => isVideoFile(file.name)).length;
  return torrent.match == 'pack' || videos(torrent.infos?.files) > 1 || videos(torrent.cachedFiles) > 1;
}

/**
 * Adds the pack played for the previous episode when the search did not return it,
 * and marks it so it is shown first.
 */
async function addLastPlayedPack(torrents, metaInfos, target, debridInstance){
  try {
    const last = await cache.get(lastPackKey(await debridInstance.getUserHash(), metaInfos.id));
    if(!last)return torrents;

    let torrent = torrents.find(t => t.infos.infoHash == last.infoHash);
    if(!torrent){
      const infos = await torrentInfos.getById(last.torrentId).catch(() => null);
      if(!infos)return torrents;
      const item = Object.assign(jackett.createTorrentItem({
        name: infos.name,
        guid: `last:${infos.infoHash}`,
        indexerId: 'previous episode',
        size: infos.size,
        link: infos.link,
        infoHash: infos.infoHash,
        magnetUrl: infos.magnetUrl,
        type: infos.private ? 'private' : 'public'
      }), {id: last.torrentId, infos});
      item.parsed = applySeasonInference(parseRelease(item.name), target);
      item.match = matchEpisode(item.parsed, target);
      if(!item.match)return torrents;
      item.unverified = !VERIFIED_MATCHES.includes(item.match);
      if(infos.files?.length && !checkEpisodeFiles(item, infos.files, target))return torrents;
      torrents = torrents.concat(item);
      torrent = item;
    }
    torrent.continued = true;
  }catch(err){
    console.log(`${metaInfos.stremioId} : last pack : ${shortError(err)}`);
  }
  return torrents;
}

function ownedFirst(torrents){
  return torrents.filter(t => t.owned).concat(torrents.filter(t => !t.owned));
}

/**
 * Extra sources searched together with the Jackett indexers (TorBox search ...).
 * Each source has an id (used for its health, like an indexer) and a search function returning torrent items.
 */
function debridSearchSources(userConfig, metaInfos, debridInstance){
  if(!debridInstance?.searchTorrents || userConfig.torboxSearch === false || !metaInfos.imdb_id)return [];
  const id = debridInstance.constructor.id;
  return [{
    id,
    search: async () => (await debridInstance.searchTorrents({
      imdbId: metaInfos.imdb_id,
      season: metaInfos.type == 'series' ? metaInfos.season : 0,
      episode: metaInfos.type == 'series' ? metaInfos.episode : 0
    })).map(torrent => Object.assign(jackett.createTorrentItem({
      name: torrent.name,
      guid: `${id}:${torrent.hash}`,
      indexerId: id,
      size: torrent.size,
      link: torrent.magnet,
      seeders: torrent.seeders,
      peers: torrent.peers,
      infoHash: torrent.hash,
      magnetUrl: torrent.magnet,
      type: 'public'
    }), {owned: torrent.owned}))
  }];
}

function verifiedFirst(torrents){
  return torrents.filter(t => !t.unverified).concat(torrents.filter(t => t.unverified));
}

// Episode file of a series torrent from a file list. Returns false when the torrent must be removed.
function checkEpisodeFiles(torrent, files, target){
  const result = locateEpisodeFile(files, target, torrent.parsed);
  if(!result)return false;
  torrent.file = result.file;
  torrent.unverified = !result.verified && !VERIFIED_MATCHES.includes(torrent.match);
  return true;
}

async function mergeDefaultUserConfig(userConfig){
  return updateUserConfigWithMediaFlowIp(sanitizeUserConfig(userConfig));
}

// Moves the items matching `filter` (max `max` items) to the top of the list
function priotizeItems(allItems, filter, max){
  max = max || 0;
  const items = allItems.filter(filter);
  if(max > 0)items.splice(max);
  if(!items.length)return allItems;
  return items.concat(allItems.filter(item => !items.includes(item)));
}

function isIndexerDisabled(indexerId){
  const health = indexerHealth[indexerId];
  if(!health?.disabledUntil)return false;
  if(Date.now() < health.disabledUntil)return true;
  // Cooldown over: try again, one more failure disables it again
  health.disabledUntil = 0;
  health.failures = Math.max(0, config.indexerFailureLimit - 1);
  return false;
}

function recordIndexerResult(indexerId, {failed, error, duration}){
  const health = indexerHealth[indexerId] = indexerHealth[indexerId] || {failures: 0, disabledUntil: 0};
  const slow = duration > config.slowIndexerDuration;
  health.lastDuration = duration;
  if(!failed && !slow){
    health.failures = 0;
    health.lastSuccessAt = Date.now();
    return;
  }
  health.failures++;
  health.lastFailureAt = Date.now();
  health.lastError = failed ? error : `Slow answer: ${duration}ms`;
  console.log(`Indexer ${indexerId} ${failed ? `failed: ${error}` : `is slow: ${duration}ms`} (${health.failures}/${config.indexerFailureLimit})`);
  if(config.indexerFailureLimit > 0 && health.failures >= config.indexerFailureLimit && !health.disabledUntil){
    health.disabledUntil = Date.now() + config.indexerCooldownSec * 1000;
    console.log(`Indexer ${indexerId} skipped for ${Math.round(config.indexerCooldownSec / 60)} min`);
  }
}

// Health of the indexers and other sources, for the status page
export function getIndexerHealth(){
  return Object.fromEntries(Object.entries(indexerHealth).map(([id, health]) => [id, {
    failures: health.failures,
    skippedUntil: health.disabledUntil > Date.now() ? health.disabledUntil : 0,
    lastError: health.lastError || '',
    lastFailureAt: health.lastFailureAt || 0,
    lastSuccessAt: health.lastSuccessAt || 0,
    lastDuration: health.lastDuration || 0
  }]));
}

// First line of an error, without the Jackett stack trace
function shortError(err){
  const message = `${err?.message || err}`;
  const jackettMessage = message.match(/Exception \([^)]*\): ([^\n]*)/);
  return (jackettMessage ? jackettMessage[1] : message.split('\n')[0]).slice(0, 200);
}

/**
 * Runs the searches of one indexer (with timeout) and records one result for the indexer health.
 * Never rejects: a failed search gives no results.
 */
async function searchIndexer(indexerId, searchFns, timeout){
  const start = Date.now();
  const errors = [];
  const results = await Promise.all(searchFns.map(fn =>
    promiseTimeout(fn(), timeout).catch(err => {
      errors.push(shortError(err));
      return null;
    })
  ));
  // Cached searches succeed even when the indexer is down: any failed search counts
  const failed = errors.length > 0;
  recordIndexerResult(indexerId, {failed, error: errors[0], duration: Date.now() - start});
  return results.filter(Boolean).flat();
}

async function selectIndexers(userConfig, type, stremioId){
  const indexers = await jackett.getIndexers();
  let availableIndexers = indexers.filter(indexer => indexer.searching[type].available);
  const healthyIndexers = availableIndexers.filter(indexer => !isIndexerDisabled(indexer.id));
  if(healthyIndexers.length)availableIndexers = healthyIndexers;
  const userIndexers = availableIndexers.filter(indexer => (userConfig.indexers.includes(indexer.id) || userConfig.indexers.includes('all')));

  if(userIndexers.length)return userIndexers;
  if(availableIndexers.length){
    console.log(`${stremioId} : User defined indexers "${userConfig.indexers.join(', ')}" not available, fallback to all "${type}" indexers`);
    return availableIndexers;
  }
  if(indexers.length)return indexers;
  throw new Error('No indexer configured in Jackett');
}

/**
 * Waits for the indexer searches, without waiting for the slowest indexers:
 * once half of the indexers have answered, the others get `graceMs` more.
 * Searches still running continue in the background and fill the cache for the next request.
 * @param {Promise<Array>[]} indexerPromises one promise per indexer (never rejects)
 */
function collectIndexerResults(indexerPromises, graceMs){
  if(!indexerPromises.length)return Promise.resolve([]);
  return new Promise(resolve => {
    const results = [];
    let settled = 0;
    let timer = null;
    let done = false;
    const finish = () => {
      if(done)return;
      done = true;
      clearTimeout(timer);
      if(settled < indexerPromises.length){
        console.log(`Responding without ${indexerPromises.length - settled} slow indexer(s), their results will be cached`);
      }
      resolve(results.flat());
    };
    indexerPromises.forEach(promise => promise.then(items => {
      if(done)return;
      results.push(items || []);
      settled++;
      if(settled == indexerPromises.length)return finish();
      if(!timer && graceMs > 0 && settled >= Math.ceil(indexerPromises.length / 2)){
        timer = setTimeout(finish, graceMs);
      }
    }));
  });
}

function uniqueTorrents(torrents){
  const seen = new Set();
  return torrents.filter(torrent => {
    const keys = [torrent.guid, torrent.infoHash].filter(Boolean);
    if(!keys.length || keys.some(key => seen.has(key)))return false;
    keys.forEach(key => seen.add(key));
    return true;
  });
}

async function searchMovie(userConfig, metaInfos, indexers, sources){
  const {indexerTimeoutSec} = userConfig;
  if(!metaInfos.name)return [];

  const results = await collectIndexerResults([
    ...indexers.map(indexer =>
      searchIndexer(indexer.id, [() => jackett.searchMovieTorrents({indexer, name: metaInfos.name})], indexerTimeoutSec*1000)
    ),
    ...sources.map(source => searchIndexer(source.id, [source.search], indexerTimeoutSec*1000))
  ], config.indexerGraceSec * 1000);

  // Allow if the detected year is within the range [requested year - 1, requested year + 1]
  const filterYear = (torrent) => !torrent.year || !metaInfos.year || Math.abs(torrent.year - metaInfos.year) <= 1;
  return uniqueTorrents(results).filter(filterYear);
}

async function searchSeries(userConfig, metaInfos, indexers, sources){
  const {indexerTimeoutSec} = userConfig;
  const {name, imdb_id: imdbId, season, episode} = metaInfos;
  const target = episodeTarget(metaInfos);
  const timeout = indexerTimeoutSec*1000;

  // Season and series searches are shared by all the episodes of a season/series (cached),
  // so most of the time only the episode search reaches the indexer.
  const searches = indexers.map(indexer => searchIndexer(indexer.id, [
    () => jackett.searchEpisodeTorrents({indexer, name, imdbId, season, episode}),
    () => jackett.searchSeasonTorrents({indexer, name, imdbId, season}),
    () => jackett.searchSerieTorrents({indexer, name})
  ], timeout)).concat(sources.map(source => searchIndexer(source.id, [source.search], timeout)));

  const torrents = uniqueTorrents(await collectIndexerResults(searches, config.indexerGraceSec * 1000));

  return torrents.filter(torrent => {
    torrent.parsed = parseRelease(torrent.name);
    if(!titleMatches(torrent.parsed.title, target.names))return false;
    applySeasonInference(torrent.parsed, target);
    torrent.match = matchEpisode(torrent.parsed, target);
    if(!torrent.match)return false;
    torrent.unverified = !VERIFIED_MATCHES.includes(torrent.match);
    // A release can't be older than the series
    if(torrent.year && metaInfos.year && torrent.year < metaInfos.year - 1)return false;
    return true;
  });
}

async function getTorrents(userConfig, metaInfos, debridInstance){

  while(actionInProgress.getTorrents[metaInfos.stremioId]){
    await wait(500);
  }
  actionInProgress.getTorrents[metaInfos.stremioId] = true;

  try {

    const {qualities, excludeKeywords, maxTorrents, sortCached, sortUncached, priotizePackTorrents, priotizeLanguages} = userConfig;
    const {type, stremioId} = metaInfos;
    const target = type == 'series' ? episodeTarget(metaInfos) : null;

    const maxBytes = (parseFloat(userConfig.maxFileSizeGb) || 0) * 1024 ** 3;
    // Size of the video that would be played, when it is known
    const playedSize = (torrent) => torrent.file?.size || ((type == 'movie' || torrent.match == 'episode') ? torrent.size : 0);
    const filterSize = (torrent) => !maxBytes || !(playedSize(torrent) > maxBytes);

    const filterSearch = (torrent) => {
      if(!qualities.includes(torrent.quality))return false;
      if(userConfig.excludeLowQuality && isLowQuality(torrent.name))return false;
      const normalize = (str) => `${str}`.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      const torrentWords = ` ${normalize(torrent.name)} `;
      return !excludeKeywords.map(normalize).filter(Boolean).find(word => torrentWords.includes(` ${word} `));
    };
    const filterLanguage = (torrent) => {
      if(priotizeLanguages.length == 0)return true;
      return torrent.languages.find(lang => ['multi'].concat(priotizeLanguages).includes(lang.value));
    };

    // When Jackett is down, the other sources (TorBox search) still give results
    const indexers = await selectIndexers(userConfig, type, stremioId).catch(err => {
      console.log(`${stremioId} : Jackett : ${shortError(err)}`);
      return [];
    });
    const sources = debridSearchSources(userConfig, metaInfos, debridInstance).filter(source => !isIndexerDisabled(source.id));
    console.log(`${stremioId} : ${indexers.length} indexers selected : ${indexers.map(indexer => indexer.title).join(', ')}`);

    let torrents = type == 'movie'
      ? await searchMovie(userConfig, metaInfos, indexers, sources)
      : await searchSeries(userConfig, metaInfos, indexers, sources);

    torrents = torrents.filter(filterSearch).filter(filterSize).sort(sortBy('seeders', true));

    if(type == 'series'){
      // Releases without season information (anime parts ...) are kept in addition to the verified ones
      const known = priotizeItems(torrents.filter(t => !t.unverified), filterLanguage, Math.max(1, Math.round(maxTorrents * 0.33)));
      const unverified = priotizeItems(torrents.filter(t => t.unverified), filterLanguage).slice(0, Math.max(2, Math.round(maxTorrents / 2)));
      const selected = known.slice(0, maxTorrents + 2);
      const packs = known.filter(t => t.match == 'pack');
      if(priotizePackTorrents > 0 && packs.length && !selected.find(t => t.match == 'pack')){
        const bestPacks = packs.slice(0, priotizePackTorrents);
        selected.splice(Math.max(0, selected.length - bestPacks.length), bestPacks.length, ...bestPacks);
      }
      torrents = selected.concat(unverified);
    }else{
      torrents = priotizeItems(torrents, filterLanguage, Math.max(1, Math.round(maxTorrents * 0.33)))
        .slice(0, maxTorrents + 2);
    }

    const limit = pLimit(5);
    torrents = await Promise.all(torrents.map(torrent => limit(async () => {
      try {
        torrent.infos = await promiseTimeout(torrentInfos.get(torrent), Math.min(30, userConfig.indexerTimeoutSec)*1000);
        return torrent;
      }catch(err){
        console.log(`${stremioId} Failed getting torrent infos for ${torrent.id} from indexer ${torrent.indexerId}: ${err.message || err}`);
        return false;
      }
    })));

    torrents = torrents.filter(torrent => torrent && torrent.infos && torrent.infos.infoHash)
      .filter((torrent, index, items) => items.findIndex(t => t.infos.infoHash == torrent.infos.infoHash) === index);

    if(type == 'series'){
      // When the torrent file lists its files, the episode file must be inside
      torrents = torrents.filter(torrent => !torrent.infos.files?.length || checkEpisodeFiles(torrent, torrent.infos.files, target));
    }

    if(type == 'series' && debridInstance){
      torrents = await addLastPlayedPack(torrents, metaInfos, target, debridInstance);
    }

    if(debridInstance && torrents.length){

      try {

        debridInstance.setStremioId?.(stremioId);
        const cachedTorrents = await debridInstance.getTorrentsCached(torrents);

        cachedTorrents.forEach(torrent => torrent.isCached = true);

      }catch(err){

        console.log(`${stremioId} : ${debridInstance.shortName} : ${shortError(err)}`);

        if(err.message == debrid.ERROR.EXPIRED_API_KEY){
          torrents.forEach(torrent => {
            torrent.disabled = true;
            torrent.infoText = 'Unable to verify cache: Expired Debrid API Key.';
          });
        }

      }

      // Torrents already in the debrid account: downloaded ones play instantly, like cached torrents
      if(debridInstance.getOwnedTorrents){
        try {
          const owned = await debridInstance.getOwnedTorrents();
          torrents.forEach(torrent => {
            const item = owned.get(torrent.infos.infoHash);
            if(!item)return;
            torrent.owned = true;
            if(item.ready && !torrent.isCached){
              torrent.isCached = true;
              if(item.files.length)torrent.cachedFiles = item.files;
            }
          });
        }catch(err){
          console.log(`${stremioId} : ${debridInstance.shortName} : owned torrents : ${shortError(err)}`);
        }
      }

      if(type == 'series'){
        torrents.forEach(torrent => {
          // The cached torrent does not contain the episode
          if(torrent.isCached && !torrent.file && torrent.cachedFiles?.length && !checkEpisodeFiles(torrent, torrent.cachedFiles, target)){
            torrent.invalid = true;
          }
        });
      }

    }

    // The episode file size is now known for more torrents
    torrents = torrents.filter(torrent => !torrent.invalid).filter(filterSize);

    if(debridInstance){

      if(config.replacePasskey && !(userConfig.passkey && userConfig.passkey.match(new RegExp(config.replacePasskeyPattern)))){
        torrents.forEach(torrent => {
          if(!torrent.isCached && torrent.infos.private){
            torrent.disabled = true;
            torrent.infoText = 'Uncached torrent requires a passkey configuration';
          }
        });
      }

      const cached = torrents.filter(torrent => torrent.isCached);
      let uncached = torrents.filter(torrent => !torrent.isCached);
      if(userConfig.hideUncached && debridInstance.cacheCheckAvailable){
        uncached = [];
      }

      // Order: cached, then verified episode, then already in the account
      torrents = [].concat(
        continuedFirst(verifiedFirst(ownedFirst(priotizeItems(cached.sort(sortBy(...sortCached)), filterLanguage)))),
        continuedFirst(verifiedFirst(ownedFirst(priotizeItems(uncached.sort(sortBy(...sortUncached)), filterLanguage))))
      );

      // Progress is only shown for uncached torrents
      if(torrents.some(torrent => !torrent.isCached)) try {
        const progress = await debridInstance.getProgressTorrents(torrents);
        torrents.forEach(torrent => torrent.progress = progress[torrent.infos.infoHash] || null);
      }catch(err){
        console.log(`${stremioId} : ${debridInstance.shortName} : progress : ${shortError(err)}`);
      }

    }

    if(!debridInstance)torrents = verifiedFirst(torrents);

    return torrents.slice(0, maxTorrents);

  }finally{

    delete actionInProgress.getTorrents[metaInfos.stremioId];

  }

}

function getFile(files, type, target, torrentParsed){
  if(type == 'movie'){
    const videos = files.filter(file => isVideoFile(file.name));
    return (videos.length ? videos : files).sort(sortBy('size', true))[0] || false;
  }
  return locateEpisodeFile(files, target, torrentParsed)?.file || false;
}

async function prepareNextEpisode(userConfig, metaInfos, debridInstance){

  try {

    const {stremioId} = metaInfos;
    const nextEpisodeIndex = metaInfos.episodes.findIndex(e => e.episode == metaInfos.episode && e.season == metaInfos.season) + 1;
    const nextEpisode = nextEpisodeIndex > 0 ? metaInfos.episodes[nextEpisodeIndex] : null;

    if(nextEpisode){

      const nextMetaInfos = await getMetaInfos('series', `${metaInfos.id}:${nextEpisode.season}:${nextEpisode.episode}`, userConfig.metaLanguage);
      const torrents = await getTorrents(userConfig, nextMetaInfos, debridInstance);

      // Cache next episode on debrid when not cached
      if(userConfig.forceCacheNextEpisode && torrents.length && !torrents.find(torrent => torrent.isCached)){
        console.log(`${stremioId} : Force cache next episode (${nextMetaInfos.episode}) on debrid`);
        const bestTorrent = torrents.find(torrent => !torrent.disabled);
        if(bestTorrent)await getDebridFiles(userConfig, bestTorrent.infos, debridInstance);
      }

    }

  }catch(err){

    if(err.message != debrid.ERROR.NOT_READY){
      console.log('cache next episode:', err.message || err);
    }

  }

}

async function getDebridFiles(userConfig, infos, debridInstance){

  if(infos.magnetUrl){

    return debridInstance.getFilesFromMagnet(infos.magnetUrl, infos.infoHash);

  }

  let buffer = await torrentInfos.getTorrentFile(infos);

  if(config.replacePasskey){

    if(infos.private && !userConfig.passkey){
      return debridInstance.getFilesFromHash(infos.infoHash);
    }

    if(!userConfig.passkey.match(new RegExp(config.replacePasskeyPattern))){
      throw new Error(`Invalid user passkey, pattern not match: ${config.replacePasskeyPattern}`);
    }

    const from = Buffer.from(buffer).toString('binary');
    let to = from.replace(new RegExp(config.replacePasskey, 'g'), userConfig.passkey);
    const diffLength = from.length - to.length;
    const announceLength = from.match(/:announce([\d]+):/);
    if(diffLength && announceLength && announceLength[1]){
      to = to.replace(announceLength[0], `:announce${parseInt(announceLength[1]) - diffLength}:`);
    }
    buffer = Buffer.from(to, 'binary');

  }

  return debridInstance.getFilesFromBuffer(buffer, infos.infoHash);

}

function streamTitle(torrent, file, type){
  const rows = [torrent.name];

  if(type == 'series'){
    if(file?.name){
      rows.push(`📄 ${file.name}`);
    }else if(torrent.match != 'episode'){
      rows.push('📦 Pack, episode file checked when played');
    }
    if(torrent.unverified){
      rows.push('❔ Season not verified (release without season number)');
    }
  }

  if(torrent.continued)rows.push('▶️ Same release as your last episode');
  if(torrent.owned)rows.push('📥 Already in your debrid account');
  if(torrent.infoText)rows.push(`ℹ️ ${torrent.infoText}`);

  rows.push([
    `💾 ${bytesToSize(file?.size || torrent.size)}`,
    `👥 ${torrent.seeders}`,
    `⚙️ ${torrent.indexerId}`,
    ...(torrent.languages || []).map(lang => lang.emoji)
  ].join(' '));

  const {codecInfo, sourceInfo, audioInfo, videoInfo} = extractMediaInfo(torrent.name);
  const mediaInfo = [];
  if(videoInfo.length)mediaInfo.push(`✨ ${videoInfo.join(' ')}`);
  if(codecInfo)mediaInfo.push(`🎬 ${codecInfo}`);
  if(sourceInfo)mediaInfo.push(`📀 ${sourceInfo}`);
  if(audioInfo)mediaInfo.push(`🔊 ${audioInfo}`);
  if(mediaInfo.length)rows.push(mediaInfo.join(' '));

  if(torrent.progress && !torrent.isCached && (torrent.progress.percent > 0 || torrent.progress.speed > 0)){
    rows.push(`⬇️ ${torrent.progress.percent}% ${bytesToSize(torrent.progress.speed)}/s`);
  }

  return rows.join('\n');
}

export async function getStreams(userConfig, type, stremioId, publicUrl){

  userConfig = await mergeDefaultUserConfig(userConfig);
  const debridInstance = debrid.instance(userConfig);
  const metaInfos = await getMetaInfos(type, stremioId, userConfig.metaLanguage);
  const target = type == 'series' ? episodeTarget(metaInfos) : null;

  const torrents = await getTorrents(userConfig, metaInfos, debridInstance);

  if(type == 'series'){
    prepareNextEpisode({...userConfig, forceCacheNextEpisode: false}, metaInfos, debridInstance);
  }

  // The client IP is added again on each request
  const urlUserConfig = {...userConfig};
  delete urlUserConfig.ip;
  const encodedUserConfig = encodeUserConfig(urlUserConfig);

  return torrents.map(torrent => {
    const file = torrent.file || getFile(torrent.infos.files || [], type, target, torrent.parsed) || null;
    const qualityLabel = config.qualities.find(q => q.value == torrent.quality)?.label;
    const quality = torrent.quality > 0 && qualityLabel ? `(${qualityLabel})` : '';
    const statusIcon = torrent.isCached ? '⚡' : '⬇️';
    const fileName = file?.name || torrent.name;

    return {
      name: `[${debridInstance.shortName}${statusIcon}] ${userConfig.enableMediaFlow ? '🕵🏼‍♂️ ' : ''}${config.addonName} ${quality}`.trim(),
      title: streamTitle(torrent, file, type),
      url: torrent.disabled ? '#' : `${publicUrl}/${encodedUserConfig}/download/${type}/${stremioId}/${torrent.id}/${encodeURIComponent(fileName)}`,
      infoHash: torrent.infos.infoHash,
      behaviorHints: {
        // Autoplay of the next episode keeps the same pack, or the same quality for single episodes
        bingeGroup: type == 'series' && isPack(torrent) ? `${config.addonId}|${torrent.infos.infoHash}` : `${config.addonId}|${torrent.quality}`,
        filename: fileName,
        ...(file?.size ? {videoSize: file.size} : {})
      }
    };
  });

}

export async function getDownload(userConfig, type, stremioId, torrentId){

  userConfig = await mergeDefaultUserConfig(userConfig);
  const debridInstance = debrid.instance(userConfig);
  const infos = await torrentInfos.getById(torrentId);
  const userHash = await debridInstance.getUserHash();
  const cacheKey = `download:3:${userHash}${userConfig.enableMediaFlow ? ':mfp' : ''}:${stremioId}:${torrentId}`;
  let waitMs = 0;

  while(actionInProgress.getDownload[cacheKey]){
    await wait(Math.min(300, waitMs += 50));
  }
  actionInProgress.getDownload[cacheKey] = true;

  try {

    let target = null;
    if(type == 'series'){
      const {season, episode} = parseStremioId(stremioId);
      target = {season, episode, absoluteEpisode: 0, names: [], seasonNames: {}, episodeCounts: {}};
      const metaInfos = await getMetaInfos(type, stremioId, userConfig.metaLanguage).catch(err => {
        console.log(`${stremioId} : meta : ${err.message || err}`);
        return null;
      });
      if(metaInfos){
        target = episodeTarget(metaInfos);
        // Prepare next episode debrid cache
        if(userConfig.forceCacheNextEpisode){
          prepareNextEpisode(userConfig, metaInfos, debridInstance);
        }
      }
      // Remember the pack, so the next episodes are shown with the same release first
      const parsed = applySeasonInference(parseRelease(infos.name), target);
      if(matchEpisode(parsed, target) != 'episode' || infos.files?.filter(file => isVideoFile(file.name)).length > 1){
        await cache.set(lastPackKey(userHash, parseStremioId(stremioId).id), {torrentId, infoHash: infos.infoHash}, {ttl: LAST_PACK_TTL});
      }
    }

    const cached = await cache.get(cacheKey);
    if(cached)return cached;

    console.log(`${stremioId} : ${debridInstance.shortName} : ${infos.infoHash} : get files ...`);
    const files = await getDebridFiles(userConfig, infos, debridInstance);
    console.log(`${stremioId} : ${debridInstance.shortName} : ${infos.infoHash} : ${files.length} files found`);

    const torrentParsed = parseRelease(infos.name);
    if(target)applySeasonInference(torrentParsed, target);
    const file = getFile(files, type, target, torrentParsed);
    if(!file){
      throw new Error(`No file matching ${stremioId} in torrent ${infos.name}`);
    }

    let download = await debridInstance.getDownload(file);
    download = applyMediaflowProxyIfNeeded(download, userConfig);
    await cache.set(cacheKey, download, {ttl: 3600});
    return download;

  }finally{

    delete actionInProgress.getDownload[cacheKey];

  }

}
